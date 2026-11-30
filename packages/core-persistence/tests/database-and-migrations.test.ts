import { describe, expect, it } from 'vitest';
import {
  DatabaseManager,
  GLOBAL_MIGRATIONS,
  getAppliedMigrations,
  openSqliteDatabase,
  runMigrations,
  WORKSPACE_MIGRATIONS,
} from '../src/index.js';

describe('core-persistence: SQLite Connection & Pragmas', () => {
  it('configures standard pragmas on database connection', () => {
    const db = openSqliteDatabase(':memory:');
    try {
      const fk = db.pragma('foreign_keys', { simple: true });
      expect(fk).toBe(1);

      const busyTimeout = db.pragma('busy_timeout', { simple: true });
      expect(busyTimeout).toBe(5000);
    } finally {
      db.close();
    }
  });
});

describe('core-persistence: Global Database Migrations', () => {
  it('applies Global v1 schema idempotently and records migrations', () => {
    const db = openSqliteDatabase(':memory:');
    try {
      const result1 = runMigrations(db, GLOBAL_MIGRATIONS);
      expect(result1.appliedCount).toBe(1);
      expect(result1.currentVersion).toBe(1);

      const applied = getAppliedMigrations(db);
      expect(applied).toHaveLength(1);
      expect(applied[0]?.name).toBe('global_initial_schema');
      expect(applied[0]?.version).toBe(1);

      // Re-running is idempotent
      const result2 = runMigrations(db, GLOBAL_MIGRATIONS);
      expect(result2.appliedCount).toBe(0);
      expect(result2.currentVersion).toBe(1);
    } finally {
      db.close();
    }
  });

  it('enforces table structure and foreign keys on global.db', () => {
    const db = openSqliteDatabase(':memory:');
    try {
      runMigrations(db, GLOBAL_MIGRATIONS);

      // Insert provider
      db.prepare(
        `INSERT INTO model_providers (id, provider_type, display_name, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?)`,
      ).run('anthropic-main', 'anthropic', 'Anthropic', Date.now(), Date.now());

      // Insert profile
      db.prepare(
        `INSERT INTO model_profiles (id, provider_id, model_name, context_window, max_output_tokens)
         VALUES (?, ?, ?, ?, ?)`,
      ).run('claude-sonnet', 'anthropic-main', 'claude-3-5-sonnet', 200000, 8192);

      // Insert role assignment
      db.prepare(
        `INSERT INTO role_assignments (role, profile_id, updated_at)
         VALUES (?, ?, ?)`,
      ).run('planner', 'claude-sonnet', Date.now());

      // Foreign key cascade: deleting provider cascades to profile and role assignment
      db.prepare('DELETE FROM model_providers WHERE id = ?').run('anthropic-main');

      const profiles = db.prepare('SELECT * FROM model_profiles').all();
      expect(profiles).toHaveLength(0);

      const roles = db.prepare('SELECT * FROM role_assignments').all();
      expect(roles).toHaveLength(0);
    } finally {
      db.close();
    }
  });
});

describe('core-persistence: Workspace Database Migrations', () => {
  it('applies Workspace migrations idempotently', () => {
    const db = openSqliteDatabase(':memory:');
    try {
      const result1 = runMigrations(db, WORKSPACE_MIGRATIONS);
      expect(result1.appliedCount).toBe(2);
      expect(result1.currentVersion).toBe(2);

      const applied = getAppliedMigrations(db);
      expect(applied).toHaveLength(2);
      expect(applied[0]?.name).toBe('workspace_initial_schema');
      expect(applied[1]?.name).toBe('workspace_protected_manifest_backups');

      const result2 = runMigrations(db, WORKSPACE_MIGRATIONS);
      expect(result2.appliedCount).toBe(0);
      expect(result2.currentVersion).toBe(2);
    } finally {
      db.close();
    }
  });

  it('verifies project_script_trust schema has no cross-db FK and no DEFAULT trusted', () => {
    const db = openSqliteDatabase(':memory:');
    try {
      runMigrations(db, WORKSPACE_MIGRATIONS);

      // 1. workspace_id does not reference an external workspaces table (none exists in workspace.db)
      const now = Date.now();
      const insertStmt = db.prepare(
        `INSERT INTO project_script_trust (
          id, workspace_id, script_scope, script_target, defining_file,
          defining_file_sha256, trust_state, trusted_by, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      );

      // Explicitly trusted row succeeds
      insertStmt.run(
        'trust-1',
        'c454e995-17a6-4b2a-874b-0123456789ab',
        'script:package.json:test',
        'pnpm test',
        'package.json',
        'abc123sha256',
        'trusted',
        'user_explicit_dialog',
        now,
      );

      const row = db.prepare('SELECT * FROM project_script_trust WHERE id = ?').get('trust-1') as {
        trust_state: string;
      };
      expect(row.trust_state).toBe('trusted');

      // 2. Attempting to insert without trust_state must fail (no implicit default)
      expect(() => {
        db.prepare(
          `INSERT INTO project_script_trust (
            id, workspace_id, script_scope, script_target, defining_file,
            defining_file_sha256, trusted_by, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        ).run(
          'trust-2',
          'c454e995-17a6-4b2a-874b-0123456789ab',
          'script:package.json:build',
          'pnpm build',
          'package.json',
          'abc123sha256',
          'user_approval_gate',
          now,
        );
      }).toThrow(/NOT NULL constraint failed/);

      // 3. Attempting to insert invalid trust_state fails check constraint
      expect(() => {
        insertStmt.run(
          'trust-3',
          'c454e995-17a6-4b2a-874b-0123456789ab',
          'script:package.json:start',
          'pnpm start',
          'package.json',
          'abc123sha256',
          'invalid_state',
          'user_approval_gate',
          now,
        );
      }).toThrow(/CHECK constraint failed/);
    } finally {
      db.close();
    }
  });

  it('supports FTS5 search on chunks_fts', () => {
    const db = openSqliteDatabase(':memory:');
    try {
      runMigrations(db, WORKSPACE_MIGRATIONS);

      db.prepare(
        `INSERT INTO chunks_fts (relative_path, symbol_name, content)
         VALUES (?, ?, ?)`,
      ).run(
        'src/auth.ts',
        'authenticateUser',
        'export function authenticateUser(token: string) { return verify(token); }',
      );

      const search = db
        .prepare('SELECT relative_path, symbol_name FROM chunks_fts WHERE chunks_fts MATCH ?')
        .all('authenticateUser') as Array<{ relative_path: string; symbol_name: string }>;

      expect(search).toHaveLength(1);
      expect(search[0]?.symbol_name).toBe('authenticateUser');
    } finally {
      db.close();
    }
  });

  it('cascades thread deletions to agent_runs and messages', () => {
    const db = openSqliteDatabase(':memory:');
    try {
      runMigrations(db, WORKSPACE_MIGRATIONS);

      const now = Date.now();
      db.prepare(
        'INSERT INTO agent_threads (id, title, created_at, updated_at) VALUES (?, ?, ?, ?)',
      ).run('th-1', 'Test Thread', now, now);

      db.prepare(
        `INSERT INTO agent_runs (id, thread_id, role, status, model_profile_id, prompt_summary, started_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      ).run('run-1', 'th-1', 'coordinator', 'executing', 'claude-sonnet', 'Initial prompt', now);

      db.prepare(
        `INSERT INTO messages (id, thread_id, run_id, seq, role, content_json, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        'msg-1',
        'th-1',
        'run-1',
        0,
        'user',
        JSON.stringify([{ type: 'text', text: 'hello' }]),
        now,
      );

      expect(db.prepare('SELECT * FROM agent_runs').all()).toHaveLength(1);
      expect(db.prepare('SELECT * FROM messages').all()).toHaveLength(1);

      db.prepare('DELETE FROM agent_threads WHERE id = ?').run('th-1');

      expect(db.prepare('SELECT * FROM agent_runs').all()).toHaveLength(0);
      expect(db.prepare('SELECT * FROM messages').all()).toHaveLength(0);
    } finally {
      db.close();
    }
  });
});

describe('core-persistence: DatabaseManager', () => {
  it('manages database instances and closes them cleanly', () => {
    const manager = new DatabaseManager();
    const globalDb = manager.getGlobalDatabase(':memory:');
    const wsDb = manager.getWorkspaceDatabase('ws-test', ':memory:');

    expect(globalDb.open).toBe(true);
    expect(wsDb.open).toBe(true);

    manager.closeWorkspace('ws-test');
    expect(wsDb.open).toBe(false);

    manager.closeAll();
    expect(globalDb.open).toBe(false);
  });
});
