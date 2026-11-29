import { openSqliteDatabase, runMigrations, WORKSPACE_MIGRATIONS } from '@forge/core-persistence';
import { AuditLogger } from '@forge/core-security';
import { describe, expect, it } from 'vitest';
import { RecoveryService } from '../src/index.js';

describe('apps/daemon: RecoveryService (AUD-005 Multi-Stage Crash Recovery)', () => {
  function setupTestDb() {
    const db = openSqliteDatabase(':memory:');
    runMigrations(db, WORKSPACE_MIGRATIONS);
    const auditLogger = new AuditLogger(db);
    return { db, auditLogger };
  }

  it('skips recovery when workspace state is clean and no stale entities exist', async () => {
    const { db, auditLogger } = setupTestDb();
    try {
      const recovery = new RecoveryService(db, auditLogger);
      const res = await recovery.runRecovery();
      expect(res.recovered).toBe(false);

      const runs = db.prepare('SELECT * FROM daemon_recovery_runs').all();
      expect(runs).toHaveLength(0);
    } finally {
      db.close();
    }
  });

  it('executes multi-stage recovery pausing stale runs and marking interrupted tools', async () => {
    const { db, auditLogger } = setupTestDb();
    try {
      const now = Date.now();

      // 1. Insert thread, stale run, stale tool invocation
      db.prepare(
        'INSERT INTO agent_threads (id, title, created_at, updated_at) VALUES (?, ?, ?, ?)',
      ).run('th-rec-1', 'Recovery Thread', now, now);

      db.prepare(
        `INSERT INTO agent_runs (id, thread_id, role, status, model_profile_id, prompt_summary, started_at)
         VALUES (?, ?, 'coordinator', 'executing', 'claude-sonnet', 'Crash test prompt', ?)`,
      ).run('run-rec-1', 'th-rec-1', now);

      // Non-idempotent tool in running state
      db.prepare(
        `INSERT INTO tool_invocations (
          id, run_id, tool_name, permission_tier, args_json, idempotency_class, status, created_at
        ) VALUES (?, ?, 'write_file', 'write', '{}', 'non_idempotent', 'running', ?)`,
      ).run('tool-rec-1', 'run-rec-1', now);

      // Idempotent tool in running state
      db.prepare(
        `INSERT INTO tool_invocations (
          id, run_id, tool_name, permission_tier, args_json, idempotency_class, status, created_at
        ) VALUES (?, ?, 'read_file', 'read', '{}', 'idempotent', 'running', ?)`,
      ).run('tool-rec-2', 'run-rec-1', now);

      // Active terminal session with live PID
      db.prepare(
        `INSERT INTO terminal_sessions (
          id, owner, run_id, shell, cwd, pid, process_start_time_ms,
          status, termination_state, created_at
        ) VALUES (?, 'agent', ?, 'pwsh', 'C:\\Projects', 5555, ?, 'active', 'not_applicable', ?)`,
      ).run('sess-rec-1', 'run-rec-1', now, now);

      // Assistant message with unpaired tool_use
      const toolUseContent = JSON.stringify([
        { type: 'tool_use', callId: 'call-rec-1', toolName: 'write_file' },
      ]);
      db.prepare(
        `INSERT INTO messages (id, thread_id, run_id, seq, role, content_json, is_compacted, created_at)
         VALUES (?, ?, ?, 0, 'assistant', ?, 0, ?)`,
      ).run('msg-rec-1', 'th-rec-1', 'run-rec-1', toolUseContent, now);

      // 2. Mock OS delegate where kill succeeds and process terminates
      let isAlive = true;
      const osDelegate = {
        probe: () => ({ alive: isAlive, pidReused: false }),
        kill: () => {
          isAlive = false;
          return true;
        },
      };

      const recovery = new RecoveryService(db, auditLogger, osDelegate);
      const res = await recovery.runRecovery('boot-token-abc');

      expect(res.recovered).toBe(true);
      expect(res.hasUnconfirmedOrphans).toBe(false);

      // Verify agent_runs paused with DAEMON_RESTARTED
      const updatedRun = db.prepare('SELECT * FROM agent_runs WHERE id = ?').get('run-rec-1') as {
        status: string;
        previous_status: string;
        error_code: string;
      };
      expect(updatedRun.status).toBe('paused');
      expect(updatedRun.previous_status).toBe('executing');
      expect(updatedRun.error_code).toBe('DAEMON_RESTARTED');

      // Verify non-idempotent tool is interrupted with indeterminate uncertainty
      const updatedTool1 = db
        .prepare('SELECT * FROM tool_invocations WHERE id = ?')
        .get('tool-rec-1') as {
        status: string;
        side_effect_uncertainty: string;
      };
      expect(updatedTool1.status).toBe('interrupted');
      expect(updatedTool1.side_effect_uncertainty).toBe('indeterminate');

      // Verify idempotent tool is interrupted with none uncertainty
      const updatedTool2 = db
        .prepare('SELECT * FROM tool_invocations WHERE id = ?')
        .get('tool-rec-2') as {
        status: string;
        side_effect_uncertainty: string;
      };
      expect(updatedTool2.status).toBe('interrupted');
      expect(updatedTool2.side_effect_uncertainty).toBe('none');

      // Verify terminal session marked killed with forge_kill_confirmed
      const updatedSess = db
        .prepare('SELECT * FROM terminal_sessions WHERE id = ?')
        .get('sess-rec-1') as {
        status: string;
        termination_state: string;
      };
      expect(updatedSess.status).toBe('killed');
      expect(updatedSess.termination_state).toBe('forge_kill_confirmed');

      // Verify synthetic tool_result message was appended at seq 1 with isError: true
      const repairedMsgs = db
        .prepare('SELECT * FROM messages WHERE thread_id = ? ORDER BY seq ASC')
        .all('th-rec-1') as Array<{ seq: number; role: string; content_json: string }>;

      expect(repairedMsgs).toHaveLength(2);
      expect(repairedMsgs[1]?.role).toBe('tool');
      expect(repairedMsgs[1]?.seq).toBe(1);

      const parsedBlock = JSON.parse(repairedMsgs[1]?.content_json ?? '[]') as Array<{
        type: string;
        callId: string;
        isError: boolean;
        content: string;
      }>;
      expect(parsedBlock[0]?.isError).toBe(true);
      expect(parsedBlock[0]?.callId).toBe('call-rec-1');
      expect(parsedBlock[0]?.content).toContain('[INTERRUPTED]');
    } finally {
      db.close();
    }
  });

  it('handles unconfirmed orphans correctly when OS kill cannot be verified', async () => {
    const { db, auditLogger } = setupTestDb();
    try {
      const now = Date.now();

      db.prepare(
        'INSERT INTO agent_threads (id, title, created_at, updated_at) VALUES (?, ?, ?, ?)',
      ).run('th-orphan', 'Orphan Thread', now, now);

      // Active terminal session where kill fails and process stays alive
      db.prepare(
        `INSERT INTO terminal_sessions (
          id, owner, shell, cwd, pid, process_start_time_ms,
          status, termination_state, created_at
        ) VALUES (?, 'agent', 'cmd.exe', 'C:\\Projects', 9999, ?, 'active', 'not_applicable', ?)`,
      ).run('sess-orphan-1', now, now);

      const osDelegate = {
        probe: () => ({ alive: true, pidReused: false }), // stays alive
        kill: () => false, // kill fails
      };

      const recovery = new RecoveryService(db, auditLogger, osDelegate);
      const res = await recovery.runRecovery('boot-token-orphan');

      expect(res.recovered).toBe(true);
      expect(res.hasUnconfirmedOrphans).toBe(true);

      const updatedSess = db
        .prepare('SELECT * FROM terminal_sessions WHERE id = ?')
        .get('sess-orphan-1') as {
        status: string;
        termination_state: string;
      };
      expect(updatedSess.status).toBe('unconfirmed_orphan');
      expect(updatedSess.termination_state).toBe('unconfirmed_orphan');
    } finally {
      db.close();
    }
  });

  it('resumes cleanly from interrupted stage across repeated crashes (reentrancy)', async () => {
    const { db, auditLogger } = setupTestDb();
    try {
      const now = Date.now();

      db.prepare(
        'INSERT INTO agent_threads (id, title, created_at, updated_at) VALUES (?, ?, ?, ?)',
      ).run('th-reentrant', 'Reentrant Thread', now, now);

      // Simulate prior crash where Stage 1 finished and left stage = 'db_reconcile_pending'
      db.prepare(
        `INSERT INTO daemon_recovery_runs (
          id, workspace_boot_token, stage, os_cleanup_summary_json, started_at, updated_at
        ) VALUES (?, 'old-boot-token', 'db_reconcile_pending', '{}', ?, ?)`,
      ).run('recovery-mid-stage', now, now);

      const recovery = new RecoveryService(db, auditLogger);
      const res = await recovery.runRecovery('new-boot-token');

      expect(res.recovered).toBe(true);
      expect(res.recoveryRunId).toBe('recovery-mid-stage');

      const completedRow = db
        .prepare('SELECT * FROM daemon_recovery_runs WHERE id = ?')
        .get('recovery-mid-stage') as {
        stage: string;
        workspace_boot_token: string;
        completed_at: number | null;
      };

      expect(completedRow.stage).toBe('completed');
      expect(completedRow.workspace_boot_token).toBe('new-boot-token');
      expect(completedRow.completed_at).toBeGreaterThan(0);
    } finally {
      db.close();
    }
  });
});
