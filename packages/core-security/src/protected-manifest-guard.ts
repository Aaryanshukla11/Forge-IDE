import type Database from 'better-sqlite3';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { PathGuard } from './path-guard.js';

export interface ProtectedBaselineRow {
  relative_path: string;
  baseline_sha256: string | null;
  observed_sha256: string | null;
  state: 'clean' | 'drift_detected' | 'pending_reconciliation';
  detected_by:
    'pre_exec_hash' | 'post_exec_hash' | 'watcher' | 'user_save' | 'approved_tool' | null;
  last_run_id: string | null;
  updated_at: number;
}

export interface UserReconciliationAuthorization {
  authorizedBy: 'user';
  approvalId?: string;
}

export type CheckpointBackupResolver = (
  relativePath: string,
  expectedSha256: string,
) => Buffer | null;

export interface RevertBaselineResult {
  reverted: boolean;
  action: 'restored_file' | 'removed_created_file' | 'unavailable';
  reason?: string;
}

export function computeSha256(content: Buffer | string): string {
  return createHash('sha256').update(content).digest('hex');
}

export function hashFileOnDisk(filePath: string): string | null {
  try {
    const stat = fs.statSync(filePath);
    if (stat.isFile()) {
      const buffer = fs.readFileSync(filePath);
      return computeSha256(buffer);
    }
  } catch {
    // inaccessible, missing, or not a regular file
  }
  return null;
}

function readRegularFileBytes(filePath: string): Buffer | null {
  try {
    const stat = fs.statSync(filePath);
    if (stat.isFile()) {
      return fs.readFileSync(filePath);
    }
  } catch {
    // inaccessible or missing
  }
  return null;
}

export class ProtectedManifestGuard {
  constructor(
    private readonly db: Database.Database,
    private readonly externalCheckpointResolver?: CheckpointBackupResolver,
  ) {}

  private hasBackupTable(): boolean {
    const row = this.db
      .prepare(
        `SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'protected_manifest_backups'`,
      )
      .get() as { name: string } | undefined;
    return row !== undefined;
  }

  private storeBackupBytes(
    relativePath: string,
    sha256: string,
    content: Buffer,
    now: number,
  ): void {
    if (!this.hasBackupTable()) {
      return;
    }
    this.db
      .prepare(
        `INSERT INTO protected_manifest_backups (relative_path, sha256, content, created_at)
         VALUES (?, ?, ?, ?)
         ON CONFLICT(relative_path, sha256) DO UPDATE SET
           content = excluded.content,
           created_at = excluded.created_at`,
      )
      .run(relativePath, sha256, content, now);
  }

  private assertUserAuthorization(authorization: UserReconciliationAuthorization): void {
    // Runtime check protects JS/untyped callers trying to reconcile as 'agent' or 'system'
    const auth = authorization as Partial<UserReconciliationAuthorization> | undefined;
    if (!auth || auth.authorizedBy !== 'user') {
      throw new Error(
        'Protected manifest reconciliation requires explicit user authorization (authorizedBy === "user")',
      );
    }

    if (auth.approvalId !== undefined) {
      const approval = this.db
        .prepare('SELECT decision FROM approval_requests WHERE id = ?')
        .get(auth.approvalId) as { decision: string | null } | undefined;

      if (!approval || approval.decision === 'deny' || approval.decision === null) {
        throw new Error(
          `Reconciliation approval '${auth.approvalId}' is missing or not granted by user`,
        );
      }
    }
  }

  private walkProtectedFiles(workspaceRoot: string): string[] {
    if (!fs.existsSync(workspaceRoot)) {
      return [];
    }

    const walk = (dir: string, inGitDir: boolean): string[] => {
      const entries = fs.readdirSync(dir, { withFileTypes: true });
      const files: string[] = [];

      for (const entry of entries) {
        if (
          entry.name === 'node_modules' ||
          entry.name === 'dist' ||
          entry.name === '.turbo' ||
          entry.name === 'coverage'
        ) {
          continue;
        }

        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          if (entry.name === '.git' && !inGitDir) {
            files.push(...walk(full, true));
            continue;
          }
          if (inGitDir && entry.name !== 'hooks') {
            continue;
          }
          files.push(...walk(full, inGitDir));
        } else if (entry.isFile()) {
          const rel = path.relative(workspaceRoot, full).replace(/\\/g, '/');
          if (PathGuard.isProtectedManifestPath(rel)) {
            files.push(rel);
          }
        }
      }

      return files;
    };

    return walk(workspaceRoot, false);
  }

  /**
   * Initializes an integrity baseline for a protected file ONLY if none exists yet.
   * Never overwrites an existing baseline and never clears detected drift.
   * Initial observation records detected_by = NULL (never mislabeled as 'user_save').
   */
  initializeBaselineForFile(
    workspaceRoot: string,
    relativePath: string,
    runId?: string,
  ): { created: boolean; relativePath: string } {
    const auth = PathGuard.resolveAndAuthorize(workspaceRoot, relativePath);
    if (!auth.authorized || !auth.relativePath) {
      throw new Error(
        `Protected manifest path '${relativePath}' is invalid or escapes workspaceRoot`,
      );
    }

    const existing = this.db
      .prepare('SELECT relative_path FROM protected_manifest_baselines WHERE relative_path = ?')
      .get(auth.relativePath) as { relative_path: string } | undefined;

    if (existing) {
      return { created: false, relativePath: auth.relativePath };
    }

    const content = readRegularFileBytes(auth.resolvedPath);
    if (content === null) {
      throw new Error(`Protected file not found or unreadable: ${auth.relativePath}`);
    }

    const hash = computeSha256(content);
    const now = Date.now();

    const tx = this.db.transaction(() => {
      this.storeBackupBytes(auth.relativePath, hash, content, now);
      this.db
        .prepare(
          `INSERT OR IGNORE INTO protected_manifest_baselines (
            relative_path, baseline_sha256, observed_sha256, state, detected_by, last_run_id, updated_at
          ) VALUES (?, ?, ?, 'clean', NULL, ?, ?)`,
        )
        .run(auth.relativePath, hash, hash, runId ?? null, now);
    });
    tx();

    return { created: true, relativePath: auth.relativePath };
  }

  /**
   * Scans workspace protected files.
   * On initial uninitialized DB, establishes initial baselines (detected_by = NULL) and backup snapshots.
   * On re-scan when baselines already exist, NEVER overwrites existing baselines or clears drift;
   * instead detects modifications, deletions, and newly created protected files.
   */
  scanAndInitializeBaselines(
    workspaceRoot: string,
    runId?: string,
  ): { initialized: string[]; clean: boolean; driftedFiles: string[] } {
    const countRow = this.db
      .prepare('SELECT COUNT(*) as count FROM protected_manifest_baselines')
      .get() as { count: number };

    if (countRow.count === 0) {
      const protectedFiles = this.walkProtectedFiles(workspaceRoot);
      const initialized: string[] = [];
      for (const rel of protectedFiles) {
        const res = this.initializeBaselineForFile(workspaceRoot, rel, runId);
        if (res.created) {
          initialized.push(res.relativePath);
        }
      }
      return {
        initialized,
        clean: true,
        driftedFiles: [],
      };
    }

    // Subsequent re-scans never overwrite baselines or silently clear drift
    const check = this.verifyBaselines(workspaceRoot, 'watcher');
    return {
      initialized: [],
      clean: check.clean,
      driftedFiles: check.driftedFiles,
    };
  }

  /**
   * Records an explicit user-authorized save of a protected manifest via IDE UI.
   */
  recordUserSave(
    workspaceRoot: string,
    relativePath: string,
    authorization: UserReconciliationAuthorization,
  ): void {
    this.assertUserAuthorization(authorization);
    const auth = PathGuard.resolveAndAuthorize(workspaceRoot, relativePath);
    if (!auth.authorized || !auth.relativePath) {
      throw new Error(`Protected file path '${relativePath}' escapes workspaceRoot`);
    }

    const content = readRegularFileBytes(auth.resolvedPath);
    if (content === null) {
      throw new Error(`Cannot record user save for missing file: ${auth.relativePath}`);
    }

    const hash = computeSha256(content);
    const now = Date.now();

    const tx = this.db.transaction(() => {
      this.storeBackupBytes(auth.relativePath, hash, content, now);
      this.db
        .prepare(
          `INSERT INTO protected_manifest_baselines (
            relative_path, baseline_sha256, observed_sha256, state, detected_by, last_run_id, updated_at
          ) VALUES (?, ?, ?, 'clean', 'user_save', NULL, ?)
          ON CONFLICT(relative_path) DO UPDATE SET
            baseline_sha256 = excluded.baseline_sha256,
            observed_sha256 = excluded.observed_sha256,
            state = 'clean',
            detected_by = 'user_save',
            updated_at = excluded.updated_at`,
        )
        .run(auth.relativePath, hash, hash, now);
    });
    tx();
  }

  /**
   * Performs synchronous pre-execution hash check across tracked baselines AND new disk protected files.
   */
  checkPreExecution(workspaceRoot: string): { clean: boolean; driftedFiles: string[] } {
    return this.verifyBaselines(workspaceRoot, 'pre_exec_hash');
  }

  /**
   * Performs synchronous post-execution hash check immediately after command exits.
   */
  checkPostExecution(workspaceRoot: string): { clean: boolean; driftedFiles: string[] } {
    return this.verifyBaselines(workspaceRoot, 'post_exec_hash');
  }

  private verifyBaselines(
    workspaceRoot: string,
    detectedBy: 'pre_exec_hash' | 'post_exec_hash' | 'watcher',
  ): { clean: boolean; driftedFiles: string[] } {
    const rows = this.db
      .prepare('SELECT * FROM protected_manifest_baselines')
      .all() as ProtectedBaselineRow[];

    const diskProtectedFiles = new Set(this.walkProtectedFiles(workspaceRoot));
    const trackedPaths = new Set<string>();
    const drifted = new Set<string>();
    const now = Date.now();

    const updateDriftStmt = this.db.prepare(
      `UPDATE protected_manifest_baselines
       SET observed_sha256 = ?, state = 'drift_detected', detected_by = ?, updated_at = ?
       WHERE relative_path = ?`,
    );

    const insertCreatedStmt = this.db.prepare(
      `INSERT INTO protected_manifest_baselines (
        relative_path, baseline_sha256, observed_sha256, state, detected_by, last_run_id, updated_at
      ) VALUES (?, NULL, ?, 'drift_detected', ?, NULL, ?)`,
    );

    const tx = this.db.transaction(() => {
      // 1. Verify existing tracked baselines (detects modifications AND deletions)
      for (const row of rows) {
        trackedPaths.add(row.relative_path);
        const auth = PathGuard.resolveAndAuthorize(workspaceRoot, row.relative_path);
        const diskHash = auth.authorized ? hashFileOnDisk(auth.resolvedPath) : null;

        if (row.baseline_sha256 === null) {
          // Untracked created file previously detected; remains drifted until user reconciles
          updateDriftStmt.run(diskHash, detectedBy, now, row.relative_path);
          drifted.add(row.relative_path);
          continue;
        }

        if (diskHash !== row.baseline_sha256) {
          // Modified (diskHash != baseline) OR Deleted (diskHash === null)
          updateDriftStmt.run(diskHash, detectedBy, now, row.relative_path);
          drifted.add(row.relative_path);
          continue;
        }

        if (row.state !== 'clean') {
          // Preserve un-reconciled drift/pending_reconciliation state
          drifted.add(row.relative_path);
        }
      }

      // 2. Detect newly created protected files not yet present in baselines
      for (const diskRel of diskProtectedFiles) {
        if (trackedPaths.has(diskRel)) {
          continue;
        }
        const auth = PathGuard.resolveAndAuthorize(workspaceRoot, diskRel);
        const diskHash = auth.authorized ? hashFileOnDisk(auth.resolvedPath) : null;
        if (diskHash !== null) {
          insertCreatedStmt.run(diskRel, diskHash, detectedBy, now);
          drifted.add(diskRel);
        }
      }
    });

    tx();

    const driftedList = [...drifted];
    return {
      clean: driftedList.length === 0,
      driftedFiles: driftedList,
    };
  }

  /**
   * User explicitly authorizes accepting the current on-disk state as the new baseline.
   */
  acceptBaseline(
    workspaceRoot: string,
    relativePath: string,
    authorization: UserReconciliationAuthorization,
  ): void {
    this.assertUserAuthorization(authorization);
    const auth = PathGuard.resolveAndAuthorize(workspaceRoot, relativePath);
    if (!auth.authorized || !auth.relativePath) {
      throw new Error(`Protected file path '${relativePath}' escapes workspaceRoot`);
    }

    const row = this.db
      .prepare('SELECT * FROM protected_manifest_baselines WHERE relative_path = ?')
      .get(auth.relativePath) as ProtectedBaselineRow | undefined;

    if (!row) {
      throw new Error(`Baseline not found for: ${auth.relativePath}`);
    }

    const diskContent = readRegularFileBytes(auth.resolvedPath);
    const diskHash = diskContent ? computeSha256(diskContent) : null;

    // Guard against TOCTOU modification between detection scan and user approval click
    if (diskHash !== row.observed_sha256) {
      throw new Error(
        `Protected file '${auth.relativePath}' changed on disk since last observation; re-scan before accepting baseline`,
      );
    }

    const now = Date.now();
    const tx = this.db.transaction(() => {
      if (diskContent === null || diskHash === null) {
        // User explicitly accepted deletion of this protected file
        this.db
          .prepare('DELETE FROM protected_manifest_baselines WHERE relative_path = ?')
          .run(auth.relativePath);
        if (this.hasBackupTable()) {
          this.db
            .prepare('DELETE FROM protected_manifest_backups WHERE relative_path = ?')
            .run(auth.relativePath);
        }
        return;
      }

      this.storeBackupBytes(auth.relativePath, diskHash, diskContent, now);
      this.db
        .prepare(
          `UPDATE protected_manifest_baselines
           SET baseline_sha256 = ?, observed_sha256 = ?, state = 'clean', detected_by = 'user_save', updated_at = ?
           WHERE relative_path = ?`,
        )
        .run(diskHash, diskHash, now, auth.relativePath);
    });

    tx();
  }

  /**
   * User explicitly authorizes reverting drifted protected file on disk from a verified
   * checkpoint/backup matching baseline_sha256 (or removing an unauthorized created file).
   * Never fakes revert by updating only SQLite metadata when backup bytes are unavailable.
   */
  revertBaseline(
    workspaceRoot: string,
    relativePath: string,
    authorization: UserReconciliationAuthorization,
    verifiedCheckpointBytes?: Buffer,
  ): RevertBaselineResult {
    this.assertUserAuthorization(authorization);
    const auth = PathGuard.resolveAndAuthorize(workspaceRoot, relativePath);
    if (!auth.authorized || !auth.relativePath) {
      throw new Error(`Protected file path '${relativePath}' escapes workspaceRoot`);
    }

    const row = this.db
      .prepare('SELECT * FROM protected_manifest_baselines WHERE relative_path = ?')
      .get(auth.relativePath) as ProtectedBaselineRow | undefined;

    if (!row) {
      throw new Error(`Baseline not found for: ${auth.relativePath}`);
    }

    // Newly created untracked file (did not exist in clean baseline) -> delete unauthorized file on disk
    if (row.baseline_sha256 === null) {
      if (fs.existsSync(auth.resolvedPath)) {
        fs.rmSync(auth.resolvedPath, { force: true });
      }
      if (fs.existsSync(auth.resolvedPath)) {
        return {
          reverted: false,
          action: 'unavailable',
          reason: `Could not remove unauthorized created protected file: ${auth.relativePath}`,
        };
      }

      this.db
        .prepare('DELETE FROM protected_manifest_baselines WHERE relative_path = ?')
        .run(auth.relativePath);
      if (this.hasBackupTable()) {
        this.db
          .prepare('DELETE FROM protected_manifest_backups WHERE relative_path = ?')
          .run(auth.relativePath);
      }
      return { reverted: true, action: 'removed_created_file' };
    }

    const expectedSha256 = row.baseline_sha256;
    let verifiedBytes: Buffer | null = null;

    if (
      verifiedCheckpointBytes &&
      computeSha256(verifiedCheckpointBytes).toLowerCase() === expectedSha256.toLowerCase()
    ) {
      verifiedBytes = verifiedCheckpointBytes;
    } else if (this.externalCheckpointResolver) {
      const candidate = this.externalCheckpointResolver(auth.relativePath, expectedSha256);
      if (candidate && computeSha256(candidate).toLowerCase() === expectedSha256.toLowerCase()) {
        verifiedBytes = candidate;
      }
    }

    if (!verifiedBytes && this.hasBackupTable()) {
      const backupRow = this.db
        .prepare(
          `SELECT content FROM protected_manifest_backups
           WHERE relative_path = ? AND sha256 = ?`,
        )
        .get(auth.relativePath, expectedSha256) as { content: Buffer } | undefined;

      if (
        backupRow &&
        Buffer.isBuffer(backupRow.content) &&
        computeSha256(backupRow.content).toLowerCase() === expectedSha256.toLowerCase()
      ) {
        verifiedBytes = backupRow.content;
      }
    }

    if (!verifiedBytes) {
      // Do NOT clear SQLite drift metadata when actual file restoration cannot be performed
      return {
        reverted: false,
        action: 'unavailable',
        reason: `Verified backup/checkpoint content unavailable for '${auth.relativePath}' (expected sha256 ${expectedSha256})`,
      };
    }

    // Restore original bytes to disk and verify written file hash matches baseline
    fs.mkdirSync(path.dirname(auth.resolvedPath), { recursive: true });
    fs.writeFileSync(auth.resolvedPath, verifiedBytes);

    const diskAfterRestore = hashFileOnDisk(auth.resolvedPath);
    if (diskAfterRestore?.toLowerCase() !== expectedSha256.toLowerCase()) {
      return {
        reverted: false,
        action: 'unavailable',
        reason: `Disk verification failed after writing backup for '${auth.relativePath}'`,
      };
    }

    const now = Date.now();
    this.db
      .prepare(
        `UPDATE protected_manifest_baselines
         SET observed_sha256 = baseline_sha256, state = 'clean', detected_by = 'user_save', updated_at = ?
         WHERE relative_path = ?`,
      )
      .run(now, auth.relativePath);

    return {
      reverted: true,
      action: 'restored_file',
    };
  }

  /**
   * Returns all baselines currently in drift or pending reconciliation.
   */
  getDriftedBaselines(): ProtectedBaselineRow[] {
    return this.db
      .prepare(
        `SELECT * FROM protected_manifest_baselines
         WHERE state IN ('drift_detected', 'pending_reconciliation')`,
      )
      .all() as ProtectedBaselineRow[];
  }
}
