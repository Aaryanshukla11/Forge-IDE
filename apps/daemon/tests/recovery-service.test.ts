import { openSqliteDatabase, runMigrations, WORKSPACE_MIGRATIONS } from '@forge/core-persistence';
import { AuditLogger } from '@forge/core-security';
import { ProcessTracker, type ProcessOps } from '@forge/core-terminal';
import { spawn } from 'node:child_process';
import { describe, expect, it } from 'vitest';
import { RecoveryService } from '../src/index.js';

function createMockOps(
  entries: Map<
    number,
    { alive: boolean; startTimeMs: number; killSucceeds?: boolean; accessDenied?: boolean }
  >,
): ProcessOps {
  return {
    queryStartTimeMs: (pid) => entries.get(pid)?.startTimeMs ?? null,
    probe: (pid, expectedStartTimeMs) => {
      const target = entries.get(pid);
      if (!target || !target.alive) {
        return { alive: false, pidReused: false, accessDenied: false };
      }
      if (target.accessDenied) {
        return { alive: true, pidReused: false, accessDenied: true };
      }
      const reused = expectedStartTimeMs != null && target.startTimeMs !== expectedStartTimeMs;
      return {
        alive: true,
        pidReused: reused,
        actualStartTimeMs: target.startTimeMs,
        accessDenied: false,
      };
    },
    openVerifiedHandle: (pid, expectedStartTimeMs) => {
      const target = entries.get(pid);
      if (!target || !target.alive) {
        return { status: 'absent' };
      }
      if (target.accessDenied) {
        return { status: 'unconfirmed', reason: 'EACCES' };
      }
      if (target.startTimeMs !== expectedStartTimeMs) {
        return { status: 'pid_reused', actualStartTimeMs: target.startTimeMs };
      }
      return {
        status: 'verified',
        handle: {
          pid,
          startTimeMs: expectedStartTimeMs,
          terminate: () => {
            if (target.killSucceeds ?? true) {
              target.alive = false;
              return { killAttempted: true, exitedConfirmed: true, alreadyExited: false };
            }
            return { killAttempted: true, exitedConfirmed: false, alreadyExited: false };
          },
          close: () => undefined,
        },
      };
    },
  };
}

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

  it('executes multi-stage recovery pausing stale runs, interrupting tools, and cleaning active terminal sessions', async () => {
    const { db, auditLogger } = setupTestDb();
    try {
      const now = Date.now();

      db.prepare(
        'INSERT INTO agent_threads (id, title, created_at, updated_at) VALUES (?, ?, ?, ?)',
      ).run('th-rec-1', 'Recovery Thread', now, now);

      db.prepare(
        `INSERT INTO agent_runs (id, thread_id, role, status, model_profile_id, prompt_summary, started_at)
         VALUES (?, ?, 'coordinator', 'executing', 'claude-sonnet', 'Crash test prompt', ?)`,
      ).run('run-rec-1', 'th-rec-1', now);

      db.prepare(
        `INSERT INTO tool_invocations (
          id, run_id, tool_name, permission_tier, args_json, idempotency_class, status, created_at
        ) VALUES (?, ?, 'write_file', 'write', '{}', 'non_idempotent', 'running', ?)`,
      ).run('tool-rec-1', 'run-rec-1', now);

      db.prepare(
        `INSERT INTO tool_invocations (
          id, run_id, tool_name, permission_tier, args_json, idempotency_class, status, created_at
        ) VALUES (?, ?, 'read_file', 'read', '{}', 'idempotent', 'running', ?)`,
      ).run('tool-rec-2', 'run-rec-1', now);

      db.prepare(
        `INSERT INTO terminal_sessions (
          id, owner, run_id, shell, cwd, pid, process_start_time_ms,
          status, termination_state, created_at
        ) VALUES (?, 'agent', ?, 'pwsh', 'C:\\Projects', 5555, ?, 'active', 'not_applicable', ?)`,
      ).run('sess-rec-1', 'run-rec-1', 100555, now);

      const toolUseContent = JSON.stringify([
        { type: 'tool_use', callId: 'call-rec-1', toolName: 'write_file' },
      ]);
      db.prepare(
        `INSERT INTO messages (id, thread_id, run_id, seq, role, content_json, is_compacted, created_at)
         VALUES (?, ?, ?, 0, 'assistant', ?, 0, ?)`,
      ).run('msg-rec-1', 'th-rec-1', 'run-rec-1', toolUseContent, now);

      const ops = createMockOps(
        new Map([[5555, { alive: true, startTimeMs: 100555, killSucceeds: true }]]),
      );

      const recovery = new RecoveryService(db, auditLogger, ops);
      const res = await recovery.runRecovery('boot-token-abc');

      expect(res.recovered).toBe(true);
      expect(res.hasUnconfirmedOrphans).toBe(false);

      const updatedRun = db.prepare('SELECT * FROM agent_runs WHERE id = ?').get('run-rec-1') as {
        status: string;
        previous_status: string;
        error_code: string;
      };
      expect(updatedRun.status).toBe('paused');
      expect(updatedRun.previous_status).toBe('executing');
      expect(updatedRun.error_code).toBe('DAEMON_RESTARTED');

      const updatedTool1 = db
        .prepare('SELECT * FROM tool_invocations WHERE id = ?')
        .get('tool-rec-1') as { status: string; side_effect_uncertainty: string };
      expect(updatedTool1.status).toBe('interrupted');
      expect(updatedTool1.side_effect_uncertainty).toBe('indeterminate');

      const updatedTool2 = db
        .prepare('SELECT * FROM tool_invocations WHERE id = ?')
        .get('tool-rec-2') as { status: string; side_effect_uncertainty: string };
      expect(updatedTool2.status).toBe('interrupted');
      expect(updatedTool2.side_effect_uncertainty).toBe('none');

      const updatedSess = db
        .prepare('SELECT * FROM terminal_sessions WHERE id = ?')
        .get('sess-rec-1') as { status: string; termination_state: string };
      expect(updatedSess.status).toBe('killed');
      expect(updatedSess.termination_state).toBe('forge_kill_confirmed');

      const repairedMsgs = db
        .prepare('SELECT * FROM messages WHERE thread_id = ? ORDER BY seq ASC')
        .all('th-rec-1') as Array<{ seq: number; role: string; content_json: string }>;
      expect(repairedMsgs).toHaveLength(2);
      expect(repairedMsgs[1]?.role).toBe('tool');
    } finally {
      db.close();
    }
  });

  it('tracks standalone command_executions independently, handling missing PID, PID reuse, and unconfirmed termination', async () => {
    const { db, auditLogger } = setupTestDb();
    try {
      const now = Date.now();
      const insertCmd = db.prepare(
        `INSERT INTO command_executions (
          id, terminal_session_id, run_id, command_redacted, cwd, policy_decision,
          pid, process_start_time_ms, termination_state, started_at, ended_at
        ) VALUES (?, NULL, NULL, ?, 'C:\\Projects', 'allow', ?, ?, 'not_applicable', ?, NULL)`,
      );

      // 1. Live standalone command whose handle kill succeeds
      insertCmd.run('cmd-live', 'pnpm dev', 7001, 200001, now);
      // 2. Standalone command whose PID was reused before recovery probed
      insertCmd.run('cmd-reused', 'pnpm build', 7002, 200002, now);
      // 3. Standalone command whose kill fails (remains unconfirmed orphan)
      insertCmd.run('cmd-orphan', 'node server.js', 7003, 200003, now);
      // 4. Standalone command missing PID completely (cannot establish safe termination)
      insertCmd.run('cmd-missing-pid', 'unknown cmd', null, null, now);
      // 5. Standalone command whose PID was already dead
      insertCmd.run('cmd-dead', 'git status', 7004, 200004, now);
      // 6. Active browser session without close confirmation delegate -> never falsely marked closed
      db.prepare(
        `INSERT INTO browser_sessions (id, run_id, driver_type, current_url, status, created_at)
         VALUES ('br-1', NULL, 'playwright', 'http://localhost:3000', 'active', ?)`,
      ).run(now);

      const ops = createMockOps(
        new Map([
          [7001, { alive: true, startTimeMs: 200001, killSucceeds: true }],
          [7002, { alive: true, startTimeMs: 999999, killSucceeds: true }], // PID reused!
          [7003, { alive: true, startTimeMs: 200003, killSucceeds: false }], // Unconfirmed kill
          [7004, { alive: false, startTimeMs: 200004 }], // Already absent
        ]),
      );

      const recovery = new RecoveryService(db, auditLogger, ops);
      const res = await recovery.runRecovery('boot-cmd-coverage');

      expect(res.recovered).toBe(true);
      expect(res.hasUnconfirmedOrphans).toBe(true);

      const getCmd = (id: string) =>
        db
          .prepare('SELECT termination_state, ended_at FROM command_executions WHERE id = ?')
          .get(id) as { termination_state: string; ended_at: number | null };

      expect(getCmd('cmd-live').termination_state).toBe('forge_kill_confirmed');
      expect(getCmd('cmd-reused').termination_state).toBe('pid_reused_detected');
      expect(getCmd('cmd-orphan').termination_state).toBe('unconfirmed_orphan');
      expect(getCmd('cmd-missing-pid').termination_state).toBe('unconfirmed_orphan');
      expect(getCmd('cmd-dead').termination_state).toBe('terminated_unattributed');

      // Ensure PID-reused process 7002 was NOT killed
      expect(ops.probe(7002, 999999).alive).toBe(true);

      // Browser session without cleanup verification MUST NOT be marked closed
      const browserRow = db
        .prepare('SELECT status, closed_at FROM browser_sessions WHERE id = ?')
        .get('br-1') as { status: string; closed_at: number | null };
      expect(browserRow.status).toBe('unconfirmed_orphan');
      expect(browserRow.closed_at).toBeNull();
    } finally {
      db.close();
    }
  });

  it('closes browser session cleanly only when browserCloseDelegate confirms closure', async () => {
    const { db, auditLogger } = setupTestDb();
    try {
      const now = Date.now();
      db.prepare(
        `INSERT INTO browser_sessions (id, run_id, driver_type, current_url, status, created_at)
         VALUES ('br-verified', NULL, 'playwright', 'http://localhost:5173', 'active', ?)`,
      ).run(now);

      const recovery = new RecoveryService(db, auditLogger, undefined, async () => {
        await Promise.resolve();
        return true;
      });
      const res = await recovery.runRecovery('boot-br-verified');
      expect(res.recovered).toBe(true);
      expect(res.hasUnconfirmedOrphans).toBe(false);

      const browserRow = db
        .prepare('SELECT status, closed_at FROM browser_sessions WHERE id = ?')
        .get('br-verified') as { status: string; closed_at: number | null };
      expect(browserRow.status).toBe('closed');
      expect(browserRow.closed_at).toBeGreaterThan(0);
    } finally {
      db.close();
    }
  });

  it('handles unconfirmed orphans correctly on active terminal sessions', async () => {
    const { db, auditLogger } = setupTestDb();
    try {
      const now = Date.now();

      db.prepare(
        'INSERT INTO agent_threads (id, title, created_at, updated_at) VALUES (?, ?, ?, ?)',
      ).run('th-orphan', 'Orphan Thread', now, now);

      db.prepare(
        `INSERT INTO terminal_sessions (
          id, owner, shell, cwd, pid, process_start_time_ms,
          status, termination_state, created_at
        ) VALUES (?, 'agent', 'cmd.exe', 'C:\\Projects', 9999, ?, 'active', 'not_applicable', ?)`,
      ).run('sess-orphan-1', 109999, now);

      const ops = createMockOps(
        new Map([[9999, { alive: true, startTimeMs: 109999, killSucceeds: false }]]),
      );

      const recovery = new RecoveryService(db, auditLogger, ops);
      const res = await recovery.runRecovery('boot-token-orphan');

      expect(res.recovered).toBe(true);
      expect(res.hasUnconfirmedOrphans).toBe(true);

      const updatedSess = db
        .prepare('SELECT * FROM terminal_sessions WHERE id = ?')
        .get('sess-orphan-1') as { status: string; termination_state: string };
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

  const runWin32Test = process.platform === 'win32' ? it : it.skip;

  runWin32Test(
    'real Windows integration: probes and terminates active terminal session AND standalone command execution using Win32 handles',
    async () => {
      const { db, auditLogger } = setupTestDb();
      const tracker = new ProcessTracker(db);

      const childTerm = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 30000)'], {
        stdio: 'ignore',
      });
      const childCmd = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 30000)'], {
        stdio: 'ignore',
      });

      const pidTerm = childTerm.pid;
      const pidCmd = childCmd.pid;
      expect(pidTerm).toBeTypeOf('number');
      expect(pidCmd).toBeTypeOf('number');
      if (!pidTerm || !pidCmd) {
        db.close();
        return;
      }

      const exitTerm = new Promise<void>((r) => {
        childTerm.once('exit', () => {
          r();
        });
      });
      const exitCmd = new Promise<void>((r) => {
        childCmd.once('exit', () => {
          r();
        });
      });

      try {
        const sess = tracker.createSession({
          owner: 'agent',
          shell: 'node.exe',
          cwd: process.cwd(),
        });
        tracker.bindProcess(sess.id, pidTerm);

        const cmdId = tracker.recordCommandExecution({
          command: 'node -e sleep',
          cwd: process.cwd(),
          policyDecision: 'allow',
          pid: pidCmd,
        });

        // Default RecoveryService (real Win32 native ProcessOps)
        const recovery = new RecoveryService(db, auditLogger);
        const res = await recovery.runRecovery('boot-win32-real');

        expect(res.recovered).toBe(true);
        expect(res.hasUnconfirmedOrphans).toBe(false);

        await Promise.all([exitTerm, exitCmd]);

        const sessRow = tracker.getSession(sess.id);
        expect(sessRow?.status).toBe('killed');
        expect(sessRow?.terminationState).toBe('forge_kill_confirmed');

        const cmdRow = db
          .prepare('SELECT termination_state, ended_at FROM command_executions WHERE id = ?')
          .get(cmdId) as { termination_state: string; ended_at: number | null };
        expect(cmdRow.termination_state).toBe('forge_kill_confirmed');
        expect(cmdRow.ended_at).toBeGreaterThan(0);
      } finally {
        try {
          childTerm.kill('SIGKILL');
        } catch {
          // ignore
        }
        try {
          childCmd.kill('SIGKILL');
        } catch {
          // ignore
        }
        db.close();
      }
    },
  );
});
