import type { TerminalSessionSummary } from '@forge/protocol';
import type Database from 'better-sqlite3';
import { randomUUID } from 'node:crypto';
import {
  createDefaultProcessOps,
  type HandleTerminateOptions,
  type ProcessOps,
} from './win32-process-ops.js';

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

export interface ProcessTerminationVerdict {
  status: 'exited' | 'killed' | 'unconfirmed_orphan';
  terminationState: TerminationState;
}

export class ProcessTracker {
  private readonly processOps: ProcessOps;

  constructor(
    private readonly db: Database.Database,
    processOps?: ProcessOps,
  ) {
    this.processOps = processOps ?? createDefaultProcessOps();
  }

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

  queryProcessStartTimeMs(pid: number): number | null {
    return this.processOps.queryStartTimeMs(pid);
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

  bindProcess(sessionId: string, pid: number, processStartTimeMs?: number): void {
    if (!Number.isInteger(pid) || pid <= 0) {
      throw new Error(`Invalid PID '${String(pid)}'`);
    }

    const resolvedStartTime = processStartTimeMs ?? this.processOps.queryStartTimeMs(pid);
    if (
      resolvedStartTime === null ||
      !Number.isFinite(resolvedStartTime) ||
      resolvedStartTime <= 0
    ) {
      throw new Error(
        `Cannot bind PID ${String(pid)} without valid process_start_time_ms identity`,
      );
    }

    this.db
      .prepare(
        `UPDATE terminal_sessions
         SET pid = ?, process_start_time_ms = ?
         WHERE id = ?`,
      )
      .run(pid, resolvedStartTime, sessionId);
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
   * Executes identity-verified, handle-bound process termination (AUD-005).
   * Preserves (pid, process_start_time_ms), refuses PID-only kill when start time is missing,
   * verifies identity immediately when acquiring a retained OS handle, and terminates strictly
   * through that handle so PID reuse cannot target an unrelated process.
   */
  terminateTrackedProcess(
    pid: number | null,
    processStartTimeMs: number | null,
    options: HandleTerminateOptions = {},
  ): ProcessTerminationVerdict {
    if (pid === null || !Number.isInteger(pid) || pid <= 0) {
      return { status: 'exited', terminationState: 'not_applicable' };
    }

    // 1. Initial probe with full (pid, process_start_time_ms) identity
    const initialProbe = this.processOps.probe(pid, processStartTimeMs);
    if (!initialProbe.alive) {
      return { status: 'exited', terminationState: 'terminated_unattributed' };
    }
    if (initialProbe.pidReused) {
      return { status: 'exited', terminationState: 'pid_reused_detected' };
    }
    if (initialProbe.accessDenied) {
      return { status: 'unconfirmed_orphan', terminationState: 'unconfirmed_orphan' };
    }

    // 2. Refuse blind PID-only termination if start-time identity was never recorded
    if (
      processStartTimeMs === null ||
      !Number.isFinite(processStartTimeMs) ||
      processStartTimeMs <= 0
    ) {
      return { status: 'unconfirmed_orphan', terminationState: 'unconfirmed_orphan' };
    }

    // 3. Re-verify identity immediately upon opening & retaining the process handle
    const handleResult = this.processOps.openVerifiedHandle(pid, processStartTimeMs);
    if (handleResult.status === 'absent') {
      return { status: 'exited', terminationState: 'terminated_unattributed' };
    }
    if (handleResult.status === 'pid_reused') {
      return { status: 'exited', terminationState: 'pid_reused_detected' };
    }
    if (handleResult.status === 'unconfirmed') {
      return { status: 'unconfirmed_orphan', terminationState: 'unconfirmed_orphan' };
    }

    // 4. Terminate strictly through the retained identity-verified handle (never PID-only)
    const { handle } = handleResult;
    try {
      const termRes = handle.terminate({
        force: options.force ?? true,
        waitTimeoutMs: options.waitTimeoutMs ?? 3000,
      });

      if (termRes.alreadyExited) {
        return { status: 'exited', terminationState: 'terminated_unattributed' };
      }

      if (termRes.killAttempted && termRes.exitedConfirmed) {
        return { status: 'killed', terminationState: 'forge_kill_confirmed' };
      }

      return { status: 'unconfirmed_orphan', terminationState: 'unconfirmed_orphan' };
    } finally {
      handle.close();
    }
  }

  /**
   * Probes tracked process identity without attempting termination.
   */
  probeTrackedProcess(
    pid: number | null,
    processStartTimeMs: number | null,
  ): {
    status: 'active' | 'exited' | 'unconfirmed_orphan';
    terminationState: TerminationState;
  } {
    if (pid === null || !Number.isInteger(pid) || pid <= 0) {
      return { status: 'exited', terminationState: 'not_applicable' };
    }

    const probe = this.processOps.probe(pid, processStartTimeMs);
    if (!probe.alive) {
      return { status: 'exited', terminationState: 'terminated_unattributed' };
    }
    if (probe.pidReused) {
      return { status: 'exited', terminationState: 'pid_reused_detected' };
    }
    if (probe.accessDenied) {
      return { status: 'unconfirmed_orphan', terminationState: 'unconfirmed_orphan' };
    }
    return { status: 'active', terminationState: 'not_applicable' };
  }

  /**
   * Terminates a session's process with explicit 5-way provenance classification (AUD-005).
   */
  terminateSession(
    sessionId: string,
    options: HandleTerminateOptions = {},
  ): ProcessTerminationVerdict {
    const row = this.db.prepare('SELECT * FROM terminal_sessions WHERE id = ?').get(sessionId) as
      TerminalSessionRow | undefined;

    if (!row) {
      throw new Error(`Session not found: ${sessionId}`);
    }

    const verdict = this.terminateTrackedProcess(row.pid, row.process_start_time_ms, options);
    const now = Date.now();

    this.db
      .prepare(
        `UPDATE terminal_sessions
         SET status = ?, termination_state = ?, ended_at = ?
         WHERE id = ?`,
      )
      .run(verdict.status, verdict.terminationState, now, sessionId);

    return verdict;
  }

  /**
   * Terminates an in-flight standalone command execution with identity-verified handle safety.
   */
  terminateCommandExecution(
    executionId: string,
    options: HandleTerminateOptions = {},
  ): ProcessTerminationVerdict {
    const row = this.db
      .prepare('SELECT * FROM command_executions WHERE id = ?')
      .get(executionId) as CommandExecutionRow | undefined;

    if (!row) {
      throw new Error(`Command execution not found: ${executionId}`);
    }

    const verdict = this.terminateTrackedProcess(row.pid, row.process_start_time_ms, options);
    const now = Date.now();

    this.db
      .prepare(
        `UPDATE command_executions
         SET termination_state = ?, ended_at = COALESCE(ended_at, ?)
         WHERE id = ?`,
      )
      .run(verdict.terminationState, now, executionId);

    return verdict;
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

    const probe = this.processOps.probe(row.pid, row.process_start_time_ms);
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
   * Records a command execution record, capturing OS process_start_time_ms when pid is supplied.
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

    let resolvedStartTime = params.processStartTimeMs ?? null;
    if (params.pid != null && params.pid > 0 && resolvedStartTime === null) {
      resolvedStartTime = this.processOps.queryStartTimeMs(params.pid);
    }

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
        resolvedStartTime,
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
