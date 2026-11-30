import { openSqliteDatabase, runMigrations, WORKSPACE_MIGRATIONS } from '@forge/core-persistence';
import { spawn } from 'node:child_process';
import { describe, expect, it } from 'vitest';
import { ProcessTracker, type ProcessOps } from '../src/index.js';

function createMockProcessOps(config: {
  alive: boolean;
  pidReused: boolean;
  killSucceeds: boolean;
  reuseBetweenProbeAndHandle?: boolean;
  alreadyExitedAtTerminate?: boolean;
}): {
  ops: ProcessOps;
  setAlive: (val: boolean) => void;
  getTerminateCalls: () => number;
  getOpenHandleCalls: () => number;
  getCloseCalls: () => number;
} {
  let currentAlive = config.alive;
  let terminateCalls = 0;
  let openHandleCalls = 0;
  let closeCalls = 0;

  const ops: ProcessOps = {
    queryStartTimeMs: () => 1000000,
    probe: () => ({
      alive: currentAlive,
      pidReused: config.pidReused,
      accessDenied: false,
    }),
    openVerifiedHandle: (pid, expectedStartTimeMs) => {
      openHandleCalls++;
      if (!currentAlive) {
        return { status: 'absent' };
      }
      if (config.pidReused || config.reuseBetweenProbeAndHandle) {
        return { status: 'pid_reused', actualStartTimeMs: expectedStartTimeMs + 5000 };
      }
      return {
        status: 'verified',
        handle: {
          pid,
          startTimeMs: expectedStartTimeMs,
          terminate: () => {
            terminateCalls++;
            if (config.alreadyExitedAtTerminate) {
              currentAlive = false;
              return { killAttempted: false, exitedConfirmed: false, alreadyExited: true };
            }
            if (config.killSucceeds) {
              currentAlive = false;
              return { killAttempted: true, exitedConfirmed: true, alreadyExited: false };
            }
            return { killAttempted: true, exitedConfirmed: false, alreadyExited: false };
          },
          close: () => {
            closeCalls++;
          },
        },
      };
    },
  };

  return {
    ops,
    setAlive: (val: boolean) => {
      currentAlive = val;
    },
    getTerminateCalls: () => terminateCalls,
    getOpenHandleCalls: () => openHandleCalls,
    getCloseCalls: () => closeCalls,
  };
}

describe('core-terminal: ProcessTracker (AUD-005 & AUD-014)', () => {
  it('creates active session and binds (pid, process_start_time_ms) identity', () => {
    const db = openSqliteDatabase(':memory:');
    runMigrations(db, WORKSPACE_MIGRATIONS);
    const mock = createMockProcessOps({ alive: true, pidReused: false, killSucceeds: true });
    const tracker = new ProcessTracker(db, mock.ops);

    try {
      const session = tracker.createSession({
        owner: 'agent',
        shell: 'powershell.exe',
        cwd: 'C:\\Projects\\App',
      });

      expect(session.status).toBe('active');
      expect(session.terminationState).toBe('not_applicable');
      expect(tracker.getPid(session.id)).toBeNull();

      tracker.bindProcess(session.id, 1234, 1700000000000);
      expect(tracker.getPid(session.id)).toBe(1234);

      const row = db
        .prepare('SELECT pid, process_start_time_ms FROM terminal_sessions WHERE id = ?')
        .get(session.id) as { pid: number; process_start_time_ms: number };
      expect(row.pid).toBe(1234);
      expect(row.process_start_time_ms).toBe(1700000000000);
    } finally {
      db.close();
    }
  });

  it('marks forge_kill_confirmed and status=killed when handle-bound exit is confirmed', () => {
    const db = openSqliteDatabase(':memory:');
    runMigrations(db, WORKSPACE_MIGRATIONS);
    const mock = createMockProcessOps({ alive: true, pidReused: false, killSucceeds: true });
    const tracker = new ProcessTracker(db, mock.ops);

    try {
      const session = tracker.createSession({
        owner: 'agent',
        shell: 'pwsh',
        cwd: 'C:\\Projects\\App',
      });
      tracker.bindProcess(session.id, 2001, Date.now());

      const res = tracker.terminateSession(session.id);
      expect(res.status).toBe('killed');
      expect(res.terminationState).toBe('forge_kill_confirmed');
      expect(mock.getTerminateCalls()).toBe(1);
      expect(mock.getCloseCalls()).toBe(1);

      const updated = tracker.getSession(session.id);
      expect(updated?.status).toBe('killed');
      expect(updated?.terminationState).toBe('forge_kill_confirmed');
      expect(updated?.endedAt).toBeGreaterThan(0);
    } finally {
      db.close();
    }
  });

  it('marks terminated_unattributed and status=exited if target process is already absent', () => {
    const db = openSqliteDatabase(':memory:');
    runMigrations(db, WORKSPACE_MIGRATIONS);
    const mock = createMockProcessOps({ alive: false, pidReused: false, killSucceeds: false });
    const tracker = new ProcessTracker(db, mock.ops);

    try {
      const session = tracker.createSession({
        owner: 'agent',
        shell: 'cmd.exe',
        cwd: 'C:\\Projects\\App',
      });
      tracker.bindProcess(session.id, 2002, Date.now());

      const res = tracker.terminateSession(session.id);
      expect(res.status).toBe('exited');
      expect(res.terminationState).toBe('terminated_unattributed');
      expect(mock.getOpenHandleCalls()).toBe(0);
    } finally {
      db.close();
    }
  });

  it('marks unconfirmed_orphan when process remains alive after kill attempt', () => {
    const db = openSqliteDatabase(':memory:');
    runMigrations(db, WORKSPACE_MIGRATIONS);
    const mock = createMockProcessOps({ alive: true, pidReused: false, killSucceeds: false });
    const tracker = new ProcessTracker(db, mock.ops);

    try {
      const session = tracker.createSession({
        owner: 'agent',
        shell: 'cmd.exe',
        cwd: 'C:\\Projects\\App',
      });
      tracker.bindProcess(session.id, 2003, Date.now());

      const res = tracker.terminateSession(session.id);
      expect(res.status).toBe('unconfirmed_orphan');
      expect(res.terminationState).toBe('unconfirmed_orphan');
    } finally {
      db.close();
    }
  });

  it('reconciles unconfirmed_orphan on subsequent probe to exited + terminated_unattributed (never killed)', () => {
    const db = openSqliteDatabase(':memory:');
    runMigrations(db, WORKSPACE_MIGRATIONS);
    const mock = createMockProcessOps({ alive: true, pidReused: false, killSucceeds: false });
    const tracker = new ProcessTracker(db, mock.ops);

    try {
      const session = tracker.createSession({
        owner: 'agent',
        shell: 'cmd.exe',
        cwd: 'C:\\Projects\\App',
      });
      tracker.bindProcess(session.id, 2004, Date.now());

      tracker.terminateSession(session.id);
      expect(tracker.getSession(session.id)?.status).toBe('unconfirmed_orphan');

      mock.setAlive(false);
      const rec = tracker.reconcileSession(session.id);
      expect(rec.status).toBe('exited');
      expect(rec.terminationState).toBe('terminated_unattributed');
    } finally {
      db.close();
    }
  });

  it('detects pid_reused_detected during initial probe without terminating', () => {
    const db = openSqliteDatabase(':memory:');
    runMigrations(db, WORKSPACE_MIGRATIONS);
    const mock = createMockProcessOps({ alive: true, pidReused: true, killSucceeds: false });
    const tracker = new ProcessTracker(db, mock.ops);

    try {
      const session = tracker.createSession({
        owner: 'agent',
        shell: 'cmd.exe',
        cwd: 'C:\\Projects\\App',
      });
      tracker.bindProcess(session.id, 2005, Date.now());

      const res = tracker.terminateSession(session.id);
      expect(res.status).toBe('exited');
      expect(res.terminationState).toBe('pid_reused_detected');
      expect(mock.getOpenHandleCalls()).toBe(0);
      expect(mock.getTerminateCalls()).toBe(0);
    } finally {
      db.close();
    }
  });

  it('detects PID reuse occurring BETWEEN initial probe and handle acquisition and aborts kill', () => {
    const db = openSqliteDatabase(':memory:');
    runMigrations(db, WORKSPACE_MIGRATIONS);
    const mock = createMockProcessOps({
      alive: true,
      pidReused: false,
      killSucceeds: true,
      reuseBetweenProbeAndHandle: true,
    });
    const tracker = new ProcessTracker(db, mock.ops);

    try {
      const session = tracker.createSession({
        owner: 'agent',
        shell: 'pwsh.exe',
        cwd: 'C:\\Projects\\App',
      });
      tracker.bindProcess(session.id, 4444, Date.now());

      const res = tracker.terminateSession(session.id);
      expect(res.status).toBe('exited');
      expect(res.terminationState).toBe('pid_reused_detected');
      expect(mock.getOpenHandleCalls()).toBe(1);
      expect(mock.getTerminateCalls()).toBe(0);
    } finally {
      db.close();
    }
  });

  it('handles original process exiting AFTER handle acquisition without fabricating kill', () => {
    const db = openSqliteDatabase(':memory:');
    runMigrations(db, WORKSPACE_MIGRATIONS);
    const mock = createMockProcessOps({
      alive: true,
      pidReused: false,
      killSucceeds: true,
      alreadyExitedAtTerminate: true,
    });
    const tracker = new ProcessTracker(db, mock.ops);

    try {
      const session = tracker.createSession({
        owner: 'agent',
        shell: 'pwsh.exe',
        cwd: 'C:\\Projects\\App',
      });
      tracker.bindProcess(session.id, 5555, Date.now());

      const res = tracker.terminateSession(session.id);
      expect(res.status).toBe('exited');
      expect(res.terminationState).toBe('terminated_unattributed');
    } finally {
      db.close();
    }
  });

  it('refuses blind PID-only termination when process_start_time_ms is null', () => {
    const db = openSqliteDatabase(':memory:');
    runMigrations(db, WORKSPACE_MIGRATIONS);
    const mock = createMockProcessOps({ alive: true, pidReused: false, killSucceeds: true });
    const tracker = new ProcessTracker(db, mock.ops);

    try {
      const session = tracker.createSession({
        owner: 'agent',
        shell: 'cmd.exe',
        cwd: 'C:\\Projects\\App',
      });
      // Inject a PID-only DB row missing process_start_time_ms
      db.prepare(
        'UPDATE terminal_sessions SET pid = ?, process_start_time_ms = NULL WHERE id = ?',
      ).run(6666, session.id);

      const res = tracker.terminateSession(session.id);
      expect(res.status).toBe('unconfirmed_orphan');
      expect(res.terminationState).toBe('unconfirmed_orphan');
      expect(mock.getOpenHandleCalls()).toBe(0);
      expect(mock.getTerminateCalls()).toBe(0);
    } finally {
      db.close();
    }
  });

  it('records and completes standalone command execution tracking', () => {
    const db = openSqliteDatabase(':memory:');
    runMigrations(db, WORKSPACE_MIGRATIONS);
    const mock = createMockProcessOps({ alive: true, pidReused: false, killSucceeds: true });
    const tracker = new ProcessTracker(db, mock.ops);

    try {
      const execId = tracker.recordCommandExecution({
        command: 'pnpm test',
        cwd: 'C:\\Projects\\App',
        policyDecision: 'allow',
        pid: 3001,
      });

      const recorded = db
        .prepare('SELECT pid, process_start_time_ms FROM command_executions WHERE id = ?')
        .get(execId) as { pid: number; process_start_time_ms: number | null };
      expect(recorded.pid).toBe(3001);
      expect(recorded.process_start_time_ms).toBe(1000000);

      tracker.completeCommandExecution({
        executionId: execId,
        exitCode: 0,
        terminationState: 'not_applicable',
        durationMs: 1500,
      });

      const row = db.prepare('SELECT * FROM command_executions WHERE id = ?').get(execId) as {
        exit_code: number;
        termination_state: string;
        duration_ms: number;
        timed_out: number;
      };

      expect(row.exit_code).toBe(0);
      expect(row.termination_state).toBe('not_applicable');
      expect(row.duration_ms).toBe(1500);
      expect(row.timed_out).toBe(0);
    } finally {
      db.close();
    }
  });

  const runWin32Test = process.platform === 'win32' ? it : it.skip;

  runWin32Test(
    'real Windows integration: verifies (pid, GetProcessTimes) identity and kills live child via retained Win32 HANDLE',
    async () => {
      const db = openSqliteDatabase(':memory:');
      runMigrations(db, WORKSPACE_MIGRATIONS);
      const tracker = new ProcessTracker(db); // Uses real Win32 N-API ProcessOps

      const child = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 30000)'], {
        stdio: 'ignore',
      });
      const pid = child.pid;
      expect(pid).toBeTypeOf('number');
      if (!pid) {
        db.close();
        return;
      }

      const exitPromise = new Promise<void>((resolve) => {
        child.once('exit', () => {
          resolve();
        });
      });

      try {
        const realStartTime = tracker.queryProcessStartTimeMs(pid);
        expect(realStartTime).not.toBeNull();
        expect(realStartTime).toBeGreaterThan(0);

        const session = tracker.createSession({
          owner: 'agent',
          shell: 'node.exe',
          cwd: process.cwd(),
        });
        tracker.bindProcess(session.id, pid);

        const verdict = tracker.terminateSession(session.id);
        expect(verdict.status).toBe('killed');
        expect(verdict.terminationState).toBe('forge_kill_confirmed');

        await exitPromise;
      } finally {
        try {
          child.kill('SIGKILL');
        } catch {
          // already exited
        }
        db.close();
      }
    },
  );

  runWin32Test(
    'real Windows integration: refuses to kill live OS process when GetProcessTimes start time mismatches (PID reuse protection)',
    async () => {
      const db = openSqliteDatabase(':memory:');
      runMigrations(db, WORKSPACE_MIGRATIONS);
      const tracker = new ProcessTracker(db); // Uses real Win32 N-API ProcessOps

      const child = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 30000)'], {
        stdio: 'ignore',
      });
      const pid = child.pid;
      expect(pid).toBeTypeOf('number');
      if (!pid) {
        db.close();
        return;
      }

      try {
        const realStartTime = tracker.queryProcessStartTimeMs(pid);
        expect(realStartTime).not.toBeNull();
        if (!realStartTime) return;

        // Bind with an OLDER recorded start time, simulating pid reuse by the newly spawned OS child
        const session = tracker.createSession({
          owner: 'agent',
          shell: 'node.exe',
          cwd: process.cwd(),
        });
        tracker.bindProcess(session.id, pid, realStartTime - 60000);

        const verdict = tracker.terminateSession(session.id);
        expect(verdict.status).toBe('exited');
        expect(verdict.terminationState).toBe('pid_reused_detected');

        // Confirm the live OS process holding the recycled PID is STILL ALIVE and untouched
        expect(() => process.kill(pid, 0)).not.toThrow();
      } finally {
        const exitPromise = new Promise<void>((resolve) => {
          child.once('exit', () => {
            resolve();
          });
        });
        try {
          child.kill('SIGKILL');
        } catch {
          // ignore
        }
        await exitPromise;
        db.close();
      }
    },
  );

  runWin32Test(
    'real Windows integration: classifies exited process before termination as terminated_unattributed',
    async () => {
      const db = openSqliteDatabase(':memory:');
      runMigrations(db, WORKSPACE_MIGRATIONS);
      const tracker = new ProcessTracker(db);

      const child = spawn(process.execPath, ['-e', 'setTimeout(() => process.exit(0), 20)'], {
        stdio: 'ignore',
      });
      const pid = child.pid;
      expect(pid).toBeTypeOf('number');
      if (!pid) {
        db.close();
        return;
      }

      const startMs = tracker.queryProcessStartTimeMs(pid) ?? Date.now();
      const session = tracker.createSession({
        owner: 'agent',
        shell: 'node.exe',
        cwd: process.cwd(),
      });
      tracker.bindProcess(session.id, pid, startMs);

      await new Promise<void>((resolve) => {
        child.once('exit', () => {
          resolve();
        });
      });

      try {
        const verdict = tracker.terminateSession(session.id);
        expect(verdict.status).toBe('exited');
        expect(verdict.terminationState).toBe('terminated_unattributed');
      } finally {
        db.close();
      }
    },
  );
});
