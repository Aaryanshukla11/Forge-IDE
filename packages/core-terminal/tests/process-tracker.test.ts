import { openSqliteDatabase, runMigrations, WORKSPACE_MIGRATIONS } from '@forge/core-persistence';
import { describe, expect, it } from 'vitest';
import { ProcessTracker } from '../src/index.js';

describe('core-terminal: ProcessTracker (AUD-005 & AUD-014)', () => {
  function setupTracker(probeState: { alive: boolean; pidReused: boolean }, killSucceeds: boolean) {
    const db = openSqliteDatabase(':memory:');
    runMigrations(db, WORKSPACE_MIGRATIONS);

    let currentAlive = probeState.alive;
    const probeFn = () => ({
      alive: currentAlive,
      pidReused: probeState.pidReused,
    });

    const killFn = () => {
      if (killSucceeds) {
        currentAlive = false;
        return true;
      }
      return false;
    };

    const tracker = new ProcessTracker(db, probeFn, killFn);
    return { db, tracker, setAlive: (val: boolean) => (currentAlive = val) };
  }

  it('creates active session and binds PID and processStartTimeMs', () => {
    const { db, tracker } = setupTracker({ alive: true, pidReused: false }, true);
    try {
      const session = tracker.createSession({
        owner: 'agent',
        shell: 'powershell.exe',
        cwd: 'C:\\Projects\\App',
      });

      expect(session.status).toBe('active');
      expect(session.terminationState).toBe('not_applicable');
      expect(tracker.getPid(session.id)).toBeNull();

      tracker.bindProcess(session.id, 1234, Date.now());
      expect(tracker.getPid(session.id)).toBe(1234);
    } finally {
      db.close();
    }
  });

  it('marks forge_kill_confirmed and status=killed when process exit is confirmed', () => {
    const { db, tracker } = setupTracker({ alive: true, pidReused: false }, true);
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

      const updated = tracker.getSession(session.id);
      expect(updated?.status).toBe('killed');
      expect(updated?.terminationState).toBe('forge_kill_confirmed');
      expect(updated?.endedAt).toBeGreaterThan(0);
    } finally {
      db.close();
    }
  });

  it('marks terminated_unattributed and status=exited if target process is already absent', () => {
    // Process was already dead before kill call
    const { db, tracker } = setupTracker({ alive: false, pidReused: false }, false);
    try {
      const session = tracker.createSession({
        owner: 'agent',
        shell: 'cmd.exe',
        cwd: 'C:\\Projects\\App',
      });
      tracker.bindProcess(session.id, 2002, Date.now());

      const res = tracker.terminateSession(session.id);
      // Absence does NOT imply kill!
      expect(res.status).toBe('exited');
      expect(res.terminationState).toBe('terminated_unattributed');

      const updated = tracker.getSession(session.id);
      expect(updated?.status).toBe('exited');
      expect(updated?.terminationState).toBe('terminated_unattributed');
    } finally {
      db.close();
    }
  });

  it('marks unconfirmed_orphan when process remains alive after kill attempt', () => {
    // Kill fails and process stays alive
    const { db, tracker } = setupTracker({ alive: true, pidReused: false }, false);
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

      const updated = tracker.getSession(session.id);
      expect(updated?.status).toBe('unconfirmed_orphan');
      expect(updated?.terminationState).toBe('unconfirmed_orphan');
    } finally {
      db.close();
    }
  });

  it('reconciles unconfirmed_orphan on subsequent probe to exited + terminated_unattributed (never killed)', () => {
    const { db, tracker, setAlive } = setupTracker({ alive: true, pidReused: false }, false);
    try {
      const session = tracker.createSession({
        owner: 'agent',
        shell: 'cmd.exe',
        cwd: 'C:\\Projects\\App',
      });
      tracker.bindProcess(session.id, 2004, Date.now());

      // Kill fails -> unconfirmed orphan
      tracker.terminateSession(session.id);
      expect(tracker.getSession(session.id)?.status).toBe('unconfirmed_orphan');

      // Subsequent probe: process is now absent
      setAlive(false);
      const rec = tracker.reconcileSession(session.id);
      expect(rec.status).toBe('exited');
      expect(rec.terminationState).toBe('terminated_unattributed');

      const updated = tracker.getSession(session.id);
      expect(updated?.status).toBe('exited');
      expect(updated?.terminationState).toBe('terminated_unattributed');
    } finally {
      db.close();
    }
  });

  it('detects pid_reused_detected when PID exists but start time differs', () => {
    const { db, tracker } = setupTracker({ alive: true, pidReused: true }, false);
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
    } finally {
      db.close();
    }
  });

  it('records and completes command execution tracking', () => {
    const { db, tracker } = setupTracker({ alive: true, pidReused: false }, true);
    try {
      const execId = tracker.recordCommandExecution({
        command: 'pnpm test',
        cwd: 'C:\\Projects\\App',
        policyDecision: 'allow',
        pid: 3001,
      });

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
});
