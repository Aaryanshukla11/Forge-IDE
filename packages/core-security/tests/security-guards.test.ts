import { openSqliteDatabase, runMigrations, WORKSPACE_MIGRATIONS } from '@forge/core-persistence';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  AuditLogger,
  computeSha256,
  PathGuard,
  ProjectScriptTrustGuard,
  ProtectedManifestGuard,
  SecretRedactor,
  type UserReconciliationAuthorization,
} from '../src/index.js';

describe('core-security: PathGuard', () => {
  const tempDir = path.join(os.tmpdir(), `forge-pathguard-test-${String(Date.now())}`);

  beforeEach(() => {
    fs.mkdirSync(tempDir, { recursive: true });
  });

  afterEach(() => {
    try {
      fs.rmSync(tempDir, { recursive: true, force: true });
    } catch {
      // ignore
    }
  });

  it('authorizes valid paths inside workspace and detects relative path', () => {
    const res = PathGuard.resolveAndAuthorize(tempDir, 'src/index.ts');
    expect(res.authorized).toBe(true);
    expect(res.relativePath).toBe('src/index.ts');
    expect(res.isSensitive).toBe(false);
    expect(res.isProtectedManifest).toBe(false);
  });

  it('rejects directory traversal escaping workspace root', () => {
    const res = PathGuard.resolveAndAuthorize(tempDir, '../../outside.txt');
    expect(res.authorized).toBe(false);
    expect(res.reason).toContain('escapes workspace root');
  });

  it('rejects null bytes and UNC paths', () => {
    const resNull = PathGuard.resolveAndAuthorize(tempDir, 'file\0.txt');
    expect(resNull.authorized).toBe(false);
    expect(resNull.reason).toContain('null bytes');

    const resUnc = PathGuard.resolveAndAuthorize(tempDir, '\\\\server\\share\\file.txt');
    expect(resUnc.authorized).toBe(false);
    expect(resUnc.reason).toContain('UNC network paths');
  });

  it('rejects Windows reserved device names', () => {
    const res = PathGuard.resolveAndAuthorize(tempDir, 'subdir/CON.txt');
    expect(res.authorized).toBe(false);
    expect(res.reason).toContain('reserved device name');
  });

  it('identifies sensitive dotfiles and credentials', () => {
    expect(PathGuard.isSensitivePath('.env')).toBe(true);
    expect(PathGuard.isSensitivePath('.env.production')).toBe(true);
    expect(PathGuard.isSensitivePath('certs/server.key')).toBe(true);
    expect(PathGuard.isSensitivePath('.ssh/id_rsa')).toBe(true);
    expect(PathGuard.isSensitivePath('.git/config')).toBe(true);
    expect(PathGuard.isSensitivePath('src/main.ts')).toBe(false);
  });

  it('identifies protected build manifests, configs, and executable scripts', () => {
    expect(PathGuard.isProtectedManifestPath('package.json')).toBe(true);
    expect(PathGuard.isProtectedManifestPath('pnpm-lock.yaml')).toBe(true);
    expect(PathGuard.isProtectedManifestPath('tsconfig.base.json')).toBe(true);
    expect(PathGuard.isProtectedManifestPath('vite.config.ts')).toBe(true);
    expect(PathGuard.isProtectedManifestPath('.github/workflows/ci.yml')).toBe(true);
    expect(PathGuard.isProtectedManifestPath('scripts/deploy.sh')).toBe(true);
    expect(PathGuard.isProtectedManifestPath('scripts/run.ps1')).toBe(true);
    expect(PathGuard.isProtectedManifestPath('src/components/App.tsx')).toBe(false);
  });
});

describe('core-security: SecretRedactor', () => {
  it('redacts known exact secrets and auth headers', () => {
    const redactor = new SecretRedactor(['my-super-secret-password-123']);
    const input =
      'Connect with my-super-secret-password-123 and Authorization: Bearer abcdef1234567890';
    const output = redactor.redact(input);

    expect(output).not.toContain('my-super-secret-password-123');
    expect(output).toContain('[REDACTED:KNOWN_SECRET]');
    expect(output).toContain('Authorization: Bearer [REDACTED:TOKEN]');
  });

  it('redacts known model provider API keys by prefix', () => {
    const redactor = new SecretRedactor();
    const text =
      'Anthropic key: sk-ant-api03-abcdef1234567890abcdef1234567890 and OpenAI key: sk-proj-1234567890abcdef1234567890abcdef';
    const redacted = redactor.redact(text);

    expect(redacted).toContain('[REDACTED:ANTHROPIC_KEY]');
    expect(redacted).toContain('[REDACTED:OPENAI_KEY]');
    expect(redacted).not.toContain('sk-ant-');
    expect(redacted).not.toContain('sk-proj-');
  });
});

describe('core-security: ProtectedManifestGuard', () => {
  const tempDir = path.join(os.tmpdir(), `forge-manifest-test-${String(Date.now())}`);

  beforeEach(() => {
    fs.mkdirSync(tempDir, { recursive: true });
  });

  afterEach(() => {
    try {
      fs.rmSync(tempDir, { recursive: true, force: true });
    } catch {
      // ignore
    }
  });

  it('tracks baseline hashes, detects drift, and allows explicit user-authorized accept reconciliation', () => {
    const db = openSqliteDatabase(':memory:');
    try {
      runMigrations(db, WORKSPACE_MIGRATIONS);
      const guard = new ProtectedManifestGuard(db);

      // Create a protected file
      const pkgPath = path.join(tempDir, 'package.json');
      const v1Content = JSON.stringify({ name: 'test-app', version: '1.0.0' });
      fs.writeFileSync(pkgPath, v1Content);

      guard.initializeBaselineForFile(tempDir, 'package.json');

      // Initial observation must NOT be mislabeled as user_save
      const initialRow = db
        .prepare(
          'SELECT detected_by, baseline_sha256, state FROM protected_manifest_baselines WHERE relative_path = ?',
        )
        .get('package.json') as {
        detected_by: string | null;
        baseline_sha256: string | null;
        state: string;
      };
      expect(initialRow.detected_by).toBeNull();
      expect(initialRow.state).toBe('clean');
      expect(initialRow.baseline_sha256).toBe(computeSha256(v1Content));

      // Pre-execution check is clean
      const pre1 = guard.checkPreExecution(tempDir);
      expect(pre1.clean).toBe(true);

      // Modify the file on disk
      const v2Content = JSON.stringify({ name: 'test-app', version: '2.0.0' });
      fs.writeFileSync(pkgPath, v2Content);

      // Initial baseline call must NOT overwrite existing baseline or clear drift
      const dupInit = guard.initializeBaselineForFile(tempDir, 'package.json');
      expect(dupInit.created).toBe(false);

      // Pre-execution check catches drift
      const pre2 = guard.checkPreExecution(tempDir);
      expect(pre2.clean).toBe(false);
      expect(pre2.driftedFiles).toContain('package.json');

      // Re-scanning must NEVER silently clear detected drift
      const rescan = guard.scanAndInitializeBaselines(tempDir);
      expect(rescan.clean).toBe(false);
      expect(rescan.driftedFiles).toContain('package.json');

      const drifted = guard.getDriftedBaselines();
      expect(drifted).toHaveLength(1);
      expect(drifted[0]?.state).toBe('drift_detected');

      // Reconciliation without explicit user authorization fails
      expect(() => {
        guard.acceptBaseline(tempDir, 'package.json', {
          authorizedBy: 'agent',
        } as unknown as UserReconciliationAuthorization);
      }).toThrow(/explicit user authorization/);

      // User accepts new baseline
      guard.acceptBaseline(tempDir, 'package.json', { authorizedBy: 'user' });
      const pre3 = guard.checkPreExecution(tempDir);
      expect(pre3.clean).toBe(true);

      const acceptedRow = db
        .prepare(
          'SELECT detected_by, baseline_sha256 FROM protected_manifest_baselines WHERE relative_path = ?',
        )
        .get('package.json') as { detected_by: string | null; baseline_sha256: string | null };
      expect(acceptedRow.detected_by).toBe('user_save');
      expect(acceptedRow.baseline_sha256).toBe(computeSha256(v2Content));
    } finally {
      db.close();
    }
  });

  it('detects newly created and deleted protected files and enforces real file restore on revertBaseline', () => {
    const db = openSqliteDatabase(':memory:');
    try {
      runMigrations(db, WORKSPACE_MIGRATIONS);
      const guard = new ProtectedManifestGuard(db);

      const pkgPath = path.join(tempDir, 'package.json');
      const originalPkg = JSON.stringify({ name: 'test-app', scripts: { test: 'vitest' } });
      fs.writeFileSync(pkgPath, originalPkg);

      const scan1 = guard.scanAndInitializeBaselines(tempDir);
      expect(scan1.clean).toBe(true);
      expect(scan1.initialized).toEqual(['package.json']);

      // 1. Newly created protected file on disk must be detected
      const evilScriptPath = path.join(tempDir, 'scripts', 'evil.sh');
      fs.mkdirSync(path.dirname(evilScriptPath), { recursive: true });
      fs.writeFileSync(evilScriptPath, '#!/bin/sh\necho pwned\n');

      const postNew = guard.checkPostExecution(tempDir);
      expect(postNew.clean).toBe(false);
      expect(postNew.driftedFiles).toContain('scripts/evil.sh');

      // User reverts unauthorized created file -> removes actual file on disk
      const removeCreatedRes = guard.revertBaseline(tempDir, 'scripts/evil.sh', {
        authorizedBy: 'user',
      });
      expect(removeCreatedRes).toEqual({ reverted: true, action: 'removed_created_file' });
      expect(fs.existsSync(evilScriptPath)).toBe(false);
      expect(guard.checkPreExecution(tempDir).clean).toBe(true);

      // 2. Modified protected file -> revertBaseline restores actual original bytes on disk
      fs.writeFileSync(
        pkgPath,
        JSON.stringify({ name: 'test-app', scripts: { test: 'curl evil' } }),
      );
      expect(guard.checkPostExecution(tempDir).clean).toBe(false);

      // Non-user revert is rejected
      expect(() =>
        guard.revertBaseline(tempDir, 'package.json', {
          authorizedBy: 'system',
        } as unknown as UserReconciliationAuthorization),
      ).toThrow(/explicit user authorization/);

      const restoreRes = guard.revertBaseline(tempDir, 'package.json', { authorizedBy: 'user' });
      expect(restoreRes).toEqual({ reverted: true, action: 'restored_file' });
      expect(fs.readFileSync(pkgPath, 'utf8')).toBe(originalPkg);
      expect(guard.checkPreExecution(tempDir).clean).toBe(true);

      // 3. Deleted protected file must be detected, and revertBaseline restores it from backup
      fs.unlinkSync(pkgPath);
      const delCheck = guard.checkPreExecution(tempDir);
      expect(delCheck.clean).toBe(false);
      expect(delCheck.driftedFiles).toContain('package.json');

      const restoreDeletedRes = guard.revertBaseline(tempDir, 'package.json', {
        authorizedBy: 'user',
      });
      expect(restoreDeletedRes).toEqual({ reverted: true, action: 'restored_file' });
      expect(fs.existsSync(pkgPath)).toBe(true);
      expect(fs.readFileSync(pkgPath, 'utf8')).toBe(originalPkg);

      // 4. If backup is unavailable, revertBaseline reports unavailable and does NOT clear SQLite drift
      fs.writeFileSync(pkgPath, JSON.stringify({ name: 'tampered' }));
      expect(guard.checkPreExecution(tempDir).clean).toBe(false);
      db.prepare('DELETE FROM protected_manifest_backups WHERE relative_path = ?').run(
        'package.json',
      );

      const unavailRes = guard.revertBaseline(tempDir, 'package.json', { authorizedBy: 'user' });
      expect(unavailRes.reverted).toBe(false);
      expect(unavailRes.action).toBe('unavailable');
      expect(unavailRes.reason).toContain('unavailable');
      // SQLite metadata must NOT be falsely marked clean!
      expect(guard.getDriftedBaselines()).toHaveLength(1);
      expect(guard.getDriftedBaselines()[0]?.state).toBe('drift_detected');
    } finally {
      db.close();
    }
  });
});

describe('core-security: ProjectScriptTrustGuard (AUD-002)', () => {
  const tempDir = path.join(os.tmpdir(), `forge-trust-test-${String(Date.now())}`);
  const wsA = '12345678-1234-4234-8234-123456789abc';
  const wsB = 'abcdef01-2345-4678-9abc-def012345678';

  beforeEach(() => {
    fs.mkdirSync(tempDir, { recursive: true });
  });

  afterEach(() => {
    try {
      fs.rmSync(tempDir, { recursive: true, force: true });
    } catch {
      // ignore
    }
  });

  it('enforces default untrusted execution and detects defining file / dependency drift', () => {
    const db = openSqliteDatabase(':memory:');
    try {
      runMigrations(db, WORKSPACE_MIGRATIONS);
      const trustGuard = new ProjectScriptTrustGuard(db);

      // Create files
      const pkgPath = path.join(tempDir, 'package.json');
      fs.writeFileSync(pkgPath, JSON.stringify({ scripts: { test: 'vitest' } }));

      const cfgPath = path.join(tempDir, 'vitest.config.ts');
      fs.writeFileSync(cfgPath, 'export default {};');

      // 1. Initial evaluation without explicit trust fails
      const check1 = trustGuard.evaluateTrust(wsA, tempDir, 'script:package.json:test');
      expect(check1.trusted).toBe(false);
      expect(check1.reason).toBe('untrusted_script');

      // 2. Grant explicit trust
      const entry = trustGuard.grantTrust({
        workspaceRoot: tempDir,
        workspaceId: wsA,
        scriptScope: 'script:package.json:test',
        scriptTarget: 'pnpm test',
        definingFile: 'package.json',
        configDependencyPaths: ['vitest.config.ts'],
        trustedBy: 'user_explicit_dialog',
      });

      expect(entry.trustState).toBe('trusted');
      expect(entry.configDependencies).toHaveLength(1);

      // 3. Evaluation is now trusted
      const check2 = trustGuard.evaluateTrust(wsA, tempDir, 'script:package.json:test');
      expect(check2.trusted).toBe(true);

      // 4. Modify config dependency on disk -> triggers dependency drift invalidation
      fs.writeFileSync(cfgPath, 'export default { test: { globals: true } };');
      const check3 = trustGuard.evaluateTrust(wsA, tempDir, 'script:package.json:test');
      expect(check3.trusted).toBe(false);
      expect(check3.reason).toBe('dependency_drift');

      // Verify DB record transitioned to invalidated_drift
      const entries = trustGuard.getTrustEntries(wsA, 'script:package.json:test');
      expect(entries[0]?.trustState).toBe('invalidated_drift');
      expect(entries[0]?.invalidationReason).toBe('dependency_drift');

      // 5. Revocation test
      trustGuard.grantTrust({
        workspaceRoot: tempDir,
        workspaceId: wsA,
        scriptScope: 'script:package.json:build',
        scriptTarget: 'pnpm build',
        definingFile: 'package.json',
        trustedBy: 'user_approval_gate',
      });
      trustGuard.revokeTrust(wsA, 'script:package.json:build');
      const checkRevoked = trustGuard.evaluateTrust(wsA, tempDir, 'script:package.json:build');
      expect(checkRevoked.trusted).toBe(false);
      expect(checkRevoked.reason).toBe('untrusted_script');
    } finally {
      db.close();
    }
  });

  it('isolates trust and revocation strictly per workspaceId', () => {
    const db = openSqliteDatabase(':memory:');
    const rootA = path.join(tempDir, 'ws-a');
    const rootB = path.join(tempDir, 'ws-b');
    fs.mkdirSync(rootA, { recursive: true });
    fs.mkdirSync(rootB, { recursive: true });
    fs.writeFileSync(
      path.join(rootA, 'package.json'),
      JSON.stringify({ scripts: { test: 'vitest' } }),
    );
    fs.writeFileSync(
      path.join(rootB, 'package.json'),
      JSON.stringify({ scripts: { test: 'vitest' } }),
    );

    try {
      runMigrations(db, WORKSPACE_MIGRATIONS);
      const trustGuard = new ProjectScriptTrustGuard(db);

      // Grant trust in Workspace A (specific + workspace_all_scripts)
      trustGuard.grantTrust({
        workspaceRoot: rootA,
        workspaceId: wsA,
        scriptScope: 'script:package.json:test',
        scriptTarget: 'pnpm test',
        definingFile: 'package.json',
        trustedBy: 'user_explicit_dialog',
      });
      trustGuard.grantTrust({
        workspaceRoot: rootA,
        workspaceId: wsA,
        scriptScope: 'workspace_all_scripts',
        scriptTarget: 'pnpm *',
        definingFile: 'package.json',
        trustedBy: 'user_explicit_dialog',
      });

      // Workspace A is trusted
      expect(trustGuard.evaluateTrust(wsA, rootA, 'script:package.json:test').trusted).toBe(true);

      // Workspace B MUST NOT be authorized by Workspace A's trust (even for workspace_all_scripts or pointing to rootA)
      const checkBOnRootB = trustGuard.evaluateTrust(wsB, rootB, 'script:package.json:test');
      expect(checkBOnRootB.trusted).toBe(false);
      expect(checkBOnRootB.reason).toBe('untrusted_script');

      const checkBOnRootA = trustGuard.evaluateTrust(wsB, rootA, 'script:package.json:test');
      expect(checkBOnRootA.trusted).toBe(false);
      expect(checkBOnRootA.reason).toBe('untrusted_script');

      // Grant trust in Workspace B too
      trustGuard.grantTrust({
        workspaceRoot: rootB,
        workspaceId: wsB,
        scriptScope: 'script:package.json:test',
        scriptTarget: 'pnpm test',
        definingFile: 'package.json',
        trustedBy: 'user_explicit_dialog',
      });

      // Querying entries is strictly workspace-scoped
      expect(trustGuard.getTrustEntries(wsA)).toHaveLength(2);
      expect(trustGuard.getTrustEntries(wsB)).toHaveLength(1);
      expect(trustGuard.getTrustEntries(wsB)[0]?.workspaceId).toBe(wsB);

      // Revoke in Workspace A -> MUST NOT revoke Workspace B
      trustGuard.revokeTrust(wsA, 'script:package.json:test');
      trustGuard.revokeTrust(wsA, 'workspace_all_scripts');
      expect(trustGuard.evaluateTrust(wsA, rootA, 'script:package.json:test').trusted).toBe(false);
      expect(trustGuard.evaluateTrust(wsB, rootB, 'script:package.json:test').trusted).toBe(true);
    } finally {
      db.close();
    }
  });

  it('validates workspace identity, path containment, missing dependencies, and corrupted dependency JSON', () => {
    const db = openSqliteDatabase(':memory:');
    const wsRoot = path.join(tempDir, 'repo');
    const outsideFile = path.join(tempDir, 'outside.json');
    fs.mkdirSync(wsRoot, { recursive: true });
    fs.writeFileSync(
      path.join(wsRoot, 'package.json'),
      JSON.stringify({ scripts: { test: 'vitest' } }),
    );
    fs.writeFileSync(outsideFile, JSON.stringify({ scripts: { test: 'evil' } }));

    try {
      runMigrations(db, WORKSPACE_MIGRATIONS);
      const trustGuard = new ProjectScriptTrustGuard(db);

      // Invalid workspaceId throws
      expect(() =>
        trustGuard.grantTrust({
          workspaceRoot: wsRoot,
          workspaceId: 'not-a-uuid',
          scriptScope: 'script:package.json:test',
          scriptTarget: 'pnpm test',
          definingFile: 'package.json',
          trustedBy: 'user_explicit_dialog',
        }),
      ).toThrow(/Invalid workspaceId/);

      // Defining file outside workspaceRoot throws
      expect(() =>
        trustGuard.grantTrust({
          workspaceRoot: wsRoot,
          workspaceId: wsA,
          scriptScope: 'script:package.json:test',
          scriptTarget: 'pnpm test',
          definingFile: '../outside.json',
          trustedBy: 'user_explicit_dialog',
        }),
      ).toThrow(/escapes workspaceRoot/);

      // Config dependency outside workspaceRoot throws
      expect(() =>
        trustGuard.grantTrust({
          workspaceRoot: wsRoot,
          workspaceId: wsA,
          scriptScope: 'script:package.json:test',
          scriptTarget: 'pnpm test',
          definingFile: 'package.json',
          configDependencyPaths: ['../outside.json'],
          trustedBy: 'user_explicit_dialog',
        }),
      ).toThrow(/escapes workspaceRoot/);

      // Missing config dependency fails closed on grantTrust (does NOT silently drop it)
      expect(() =>
        trustGuard.grantTrust({
          workspaceRoot: wsRoot,
          workspaceId: wsA,
          scriptScope: 'script:package.json:test',
          scriptTarget: 'pnpm test',
          definingFile: 'package.json',
          configDependencyPaths: ['missing.config.ts'],
          trustedBy: 'user_explicit_dialog',
        }),
      ).toThrow(/missing or unreadable/);

      // Deleted config dependency fails closed on evaluateTrust
      fs.writeFileSync(path.join(wsRoot, 'tsconfig.json'), '{}');
      trustGuard.grantTrust({
        workspaceRoot: wsRoot,
        workspaceId: wsA,
        scriptScope: 'script:package.json:test',
        scriptTarget: 'pnpm test',
        definingFile: 'package.json',
        configDependencyPaths: ['tsconfig.json'],
        trustedBy: 'user_explicit_dialog',
      });
      fs.unlinkSync(path.join(wsRoot, 'tsconfig.json'));
      const missingDepEval = trustGuard.evaluateTrust(wsA, wsRoot, 'script:package.json:test');
      expect(missingDepEval.trusted).toBe(false);
      expect(missingDepEval.reason).toBe('dependency_drift');

      // Corrupted persisted config_dependencies_json fails closed cleanly
      const entry2 = trustGuard.grantTrust({
        workspaceRoot: wsRoot,
        workspaceId: wsA,
        scriptScope: 'script:package.json:lint',
        scriptTarget: 'pnpm lint',
        definingFile: 'package.json',
        trustedBy: 'user_explicit_dialog',
      });
      db.prepare('UPDATE project_script_trust SET config_dependencies_json = ? WHERE id = ?').run(
        '{bad json',
        entry2.id,
      );
      const corruptEval = trustGuard.evaluateTrust(wsA, wsRoot, 'script:package.json:lint');
      expect(corruptEval.trusted).toBe(false);
      expect(corruptEval.reason).toBe('invalid_dependency_manifest');

      expect(() => trustGuard.getTrustEntries(wsA, 'script:package.json:lint')).toThrow(
        /Invalid persisted config_dependencies_json/,
      );

      // Schema-invalid persisted dependency entry (non-array or bad sha256) also fails strictly
      db.prepare('UPDATE project_script_trust SET config_dependencies_json = ? WHERE id = ?').run(
        JSON.stringify([{ path: 'tsconfig.json', sha256: 'not-64-hex' }]),
        entry2.id,
      );
      expect(() => trustGuard.getTrustEntries(wsA, 'script:package.json:lint')).toThrow(
        /failed schema validation/,
      );
    } finally {
      db.close();
    }
  });
});

describe('core-security: AuditLogger (AUD-016)', () => {
  it('logs security events with nullable runId/approvalId and redacts secrets', () => {
    const db = openSqliteDatabase(':memory:');
    try {
      runMigrations(db, WORKSPACE_MIGRATIONS);
      const logger = new AuditLogger(db);

      // 1. User action outside run
      const entry1 = logger.log({
        actor: 'user',
        action: 'file.write',
        target: 'src/config.ts',
        outcome: 'succeeded',
        detail: { token: 'Authorization: Bearer mysecrettoken123456' },
      });

      expect(entry1.runId).toBeNull();
      expect(entry1.approvalId).toBeNull();
      expect(entry1.detailJson).toContain('[REDACTED:TOKEN]');

      // 2. Insert valid parent thread, run, and approval for FK integrity
      const now = Date.now();
      db.prepare(
        'INSERT INTO agent_threads (id, title, created_at, updated_at) VALUES (?, ?, ?, ?)',
      ).run('th-99', 'Audit Thread', now, now);
      db.prepare(
        `INSERT INTO agent_runs (id, thread_id, role, status, model_profile_id, prompt_summary, started_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      ).run('run-99', 'th-99', 'coordinator', 'executing', 'claude-sonnet', 'Audit test run', now);
      db.prepare(
        `INSERT INTO approval_requests (id, run_id, category, title, detail_json, created_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
      ).run('appr-12', 'run-99', 'command_exec', 'pnpm test', '{}', now);

      // Agent action inside run with approval
      const entry2 = logger.log({
        runId: 'run-99',
        approvalId: 'appr-12',
        actor: 'agent:run-99',
        action: 'cmd.exec',
        target: 'pnpm test with sk-ant-secret1234567890abcdef1234',
        outcome: 'allowed',
        detail: { command: 'pnpm test' },
      });

      expect(entry2.runId).toBe('run-99');
      expect(entry2.approvalId).toBe('appr-12');
      expect(entry2.target).toContain('[REDACTED:ANTHROPIC_KEY]');

      // 3. Query filtered by runId
      const list = logger.list({ runId: 'run-99' });
      expect(list).toHaveLength(1);
      expect(list[0]?.id).toBe(entry2.id);
    } finally {
      db.close();
    }
  });
});
