import type { TerminalSessionSummary } from '@forge/protocol';
import type Database from 'better-sqlite3';
import { randomUUID } from 'node:crypto';

export type TerminationState =
  | 'not_applicable'
  | 'forge_kill_confirmed'
  | 'terminated_unattributed'
  | 'unconfirmed_orphan'
  | 'pid_reused_detected';

export interface TerminalSessionRow {
  id: string;
  owner: 'user' | 'agent';
  run_id: string | null;
  shell: string;
  cwd: string;
  pid: number | null;
  process_start_time_ms: number | null;
  status: 'active' | 'exited' | 'killed' | 'unconfirmed_orphan';
  termination_state: TerminationState;
  exit_code: number | null;
  created_at: number;
  ended_at: number | null;
}

export interface CommandExecutionRow {
  id: string;
  terminal_session_id: string | null;
  run_id: string | null;
  command_redacted: string;
  cwd: string;
  policy_decision: string;
  pid: number | null;
  process_start_time_ms: number | null;
  termination_state: TerminationState;
  exit_code: number | null;
  timed_out: number;
  duration_ms: number | null;
  output_artifact_id: string | null;
  started_at: number;
  ended_at: number | null;
}

export interface OsProcessProbeFn {
  (
    pid: number,
    expectedStartTimeMs?: number | null,
  ): {
    alive: boolean;
    pidReused: boolean;
  };
}

export interface OsProcessKillFn {
  (pid: number, force?: boolean): boolean;
}

/**
 * Default OS process probe using standard Node.js signals.
 */
export const defaultOsProbe: OsProcessProbeFn = (pid) => {
  try {
    process.kill(pid, 0);
    return { alive: true, pidReused: false };
  } catch (err: unknown) {
    const error = err as { code?: string };
    if (error.code === 'EPERM') {
      // Process exists but no permission
      return { alive: true, pidReused: false };
    }
    return { alive: false, pidReused: false };
  }
};

/**
 * Default OS process killer.
 */
export const defaultOsKill: OsProcessKillFn = (pid, force = true) => {
  try {
    process.kill(pid, force ? 'SIGKILL' : 'SIGTERM');
    return true;
  } catch {
    return false;
  }
};

export class ProcessTracker {
  constructor(
    private readonly db: Database.Database,
    private readonly probeFn: OsProcessProbeFn = defaultOsProbe,
    private readonly killFn: OsProcessKillFn = defaultOsKill,
  ) {}

  private mapRowToSummary(row: TerminalSessionRow): TerminalSessionSummary {
    return {
      id: row.id,
      owner: row.owner,
      runId: row.run_id,
      shell: row.shell,
      cwd: row.cwd,
      status: row.status,
      terminationState: row.termination_state,
      exitCode: row.exit_code,
      createdAt: row.created_at,
      endedAt: row.ended_at,
    };
  }

  createSession(params: {
    owner: 'user' | 'agent';
    shell: string;
    cwd: string;
    runId?: string | null;
  }): TerminalSessionSummary {
    const id = randomUUID().toLowerCase();
    const now = Date.now();

    this.db
      .prepare(
        `INSERT INTO terminal_sessions (
          id, owner, run_id, shell, cwd, pid, process_start_time_ms,
          status, termination_state, exit_code, created_at, ended_at
        ) VALUES (?, ?, ?, ?, ?, NULL, NULL, 'active', 'not_applicable', NULL, ?, NULL)`,
      )
      .run(id, params.owner, params.runId ?? null, params.shell, params.cwd, now);

    return {
      id,
      owner: params.owner,
      runId: params.runId ?? null,
      shell: params.shell,
      cwd: params.cwd,
      status: 'active',
      terminationState: 'not_applicable',
      exitCode: null,
      createdAt: now,
      endedAt: null,
    };
  }

  bindProcess(sessionId: string, pid: number, processStartTimeMs: number): void {
    this.db
      .prepare(
        `UPDATE terminal_sessions
         SET pid = ?, process_start_time_ms = ?
         WHERE id = ?`,
      )
      .run(pid, processStartTimeMs, sessionId);
  }

  getSession(sessionId: string): TerminalSessionSummary | null {
    const row = this.db.prepare('SELECT * FROM terminal_sessions WHERE id = ?').get(sessionId) as
      TerminalSessionRow | undefined;
    return row ? this.mapRowToSummary(row) : null;
  }

  getPid(sessionId: string): number | null {
    const row = this.db.prepare('SELECT pid FROM terminal_sessions WHERE id = ?').get(sessionId) as
      { pid: number | null } | undefined;
    return row?.pid ?? null;
  }

  listSessions(owner?: 'user' | 'agent'): TerminalSessionSummary[] {
    const query = owner
      ? 'SELECT * FROM terminal_sessions WHERE owner = ? ORDER BY created_at DESC'
      : 'SELECT * FROM terminal_sessions ORDER BY created_at DESC';

    const rows = (
      owner ? this.db.prepare(query).all(owner) : this.db.prepare(query).all()
    ) as TerminalSessionRow[];
    return rows.map((r) => this.mapRowToSummary(r));
  }

  /**
   * Terminates a session's process with explicit 5-way provenance classification (AUD-005).
   */
  terminateSession(
    sessionId: string,
    options: { force?: boolean } = {},
  ): { status: 'exited' | 'killed' | 'unconfirmed_orphan'; terminationState: TerminationState } {
    const row = this.db.prepare('SELECT * FROM terminal_sessions WHERE id = ?').get(sessionId) as
      TerminalSessionRow | undefined;

    if (!row) {
      throw new Error(`Session not found: ${sessionId}`);
    }

    const now = Date.now();

    // If no PID associated, mark exited with not_applicable
    if (!row.pid) {
      this.db
        .prepare(
          `UPDATE terminal_sessions
           SET status = 'exited', termination_state = 'not_applicable', ended_at = ?
           WHERE id = ?`,
        )
        .run(now, sessionId);
      return { status: 'exited', terminationState: 'not_applicable' };
    }

    // 1. Probe current status
    const probe = this.probeFn(row.pid, row.process_start_time_ms);

    if (!probe.alive) {
      // Process already terminated without confirmed Forge kill
      this.db
        .prepare(
          `UPDATE terminal_sessions
           SET status = 'exited', termination_state = 'terminated_unattributed', ended_at = ?
           WHERE id = ?`,
        )
        .run(now, sessionId);
      return { status: 'exited', terminationState: 'terminated_unattributed' };
    }

    if (probe.pidReused) {
      // PID reused by another OS process
      this.db
        .prepare(
          `UPDATE terminal_sessions
           SET status = 'exited', termination_state = 'pid_reused_detected', ended_at = ?
           WHERE id = ?`,
        )
        .run(now, sessionId);
      return { status: 'exited', terminationState: 'pid_reused_detected' };
    }

    // 2. Process is alive: execute kill
    const killInitiated = this.killFn(row.pid, options.force ?? true);

    // 3. Re-probe immediately
    const postKillProbe = this.probeFn(row.pid, row.process_start_time_ms);

    if (killInitiated && !postKillProbe.alive) {
      // Forge confirmed kill
      this.db
        .prepare(
          `UPDATE terminal_sessions
           SET status = 'killed', termination_state = 'forge_kill_confirmed', ended_at = ?
           WHERE id = ?`,
        )
        .run(now, sessionId);
      return { status: 'killed', terminationState: 'forge_kill_confirmed' };
    }

    // Process is still alive or unconfirmed -> unconfirmed_orphan
    this.db
      .prepare(
        `UPDATE terminal_sessions
         SET status = 'unconfirmed_orphan', termination_state = 'unconfirmed_orphan', ended_at = ?
         WHERE id = ?`,
      )
      .run(now, sessionId);
    return { status: 'unconfirmed_orphan', terminationState: 'unconfirmed_orphan' };
  }

  /**
   * Reconciles an active or orphaned session on subsequent probe (AUD-005).
   * Absence does NOT imply kill!
   */
  reconcileSession(sessionId: string): {
    status: 'active' | 'exited' | 'killed' | 'unconfirmed_orphan';
    terminationState: TerminationState;
  } {
    const row = this.db.prepare('SELECT * FROM terminal_sessions WHERE id = ?').get(sessionId) as
      TerminalSessionRow | undefined;

    if (!row || !row.pid) {
      return {
        status: row?.status ?? 'exited',
        terminationState: row?.termination_state ?? 'not_applicable',
      };
    }

    const probe = this.probeFn(row.pid, row.process_start_time_ms);
    const now = Date.now();

    if (!probe.alive) {
      // Process absent on probe -> transitions to exited and terminated_unattributed (NEVER killed)
      this.db
        .prepare(
          `UPDATE terminal_sessions
           SET status = 'exited', termination_state = 'terminated_unattributed', ended_at = COALESCE(ended_at, ?)
           WHERE id = ?`,
        )
        .run(now, sessionId);
      return { status: 'exited', terminationState: 'terminated_unattributed' };
    }

    if (probe.pidReused) {
      this.db
        .prepare(
          `UPDATE terminal_sessions
           SET status = 'exited', termination_state = 'pid_reused_detected', ended_at = COALESCE(ended_at, ?)
           WHERE id = ?`,
        )
        .run(now, sessionId);
      return { status: 'exited', terminationState: 'pid_reused_detected' };
    }

    return { status: row.status, terminationState: row.termination_state };
  }

  /**
   * Records a command execution record.
   */
  recordCommandExecution(params: {
    terminalSessionId?: string | null;
    runId?: string | null;
    command: string;
    cwd: string;
    policyDecision: string;
    pid?: number | null;
    processStartTimeMs?: number | null;
  }): string {
    const id = randomUUID().toLowerCase();
    const now = Date.now();

    this.db
      .prepare(
        `INSERT INTO command_executions (
          id, terminal_session_id, run_id, command_redacted, cwd,
          policy_decision, pid, process_start_time_ms, termination_state,
          exit_code, timed_out, duration_ms, output_artifact_id, started_at, ended_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'not_applicable', NULL, 0, NULL, NULL, ?, NULL)`,
      )
      .run(
        id,
        params.terminalSessionId ?? null,
        params.runId ?? null,
        params.command,
        params.cwd,
        params.policyDecision,
        params.pid ?? null,
        params.processStartTimeMs ?? null,
        now,
      );

    return id;
  }

  completeCommandExecution(params: {
    executionId: string;
    exitCode: number;
    terminationState: TerminationState;
    timedOut?: boolean;
    durationMs?: number;
    outputArtifactId?: string | null;
  }): void {
    const now = Date.now();
    this.db
      .prepare(
        `UPDATE command_executions
         SET exit_code = ?, termination_state = ?, timed_out = ?, duration_ms = ?,
             output_artifact_id = ?, ended_at = ?
         WHERE id = ?`,
      )
      .run(
        params.exitCode,
        params.terminationState,
        params.timedOut ? 1 : 0,
        params.durationMs ?? null,
        params.outputArtifactId ?? null,
        now,
        params.executionId,
      );
  }
}
