import type { AuditLogger } from '@forge/core-security';
import {
  createDefaultProcessOps,
  ProcessTracker,
  type ProcessOps,
  type TerminationState,
} from '@forge/core-terminal';
import type Database from 'better-sqlite3';
import { randomUUID } from 'node:crypto';

export interface RecoveryRunRow {
  id: string;
  workspace_boot_token: string;
  stage: 'os_probe_pending' | 'db_reconcile_pending' | 'thread_repair_pending' | 'completed';
  os_cleanup_summary_json: string;
  started_at: number;
  updated_at: number;
  completed_at: number | null;
}

export interface OsCleanupTargetSummary {
  targetId: string;
  targetType: 'terminal_session' | 'command_execution' | 'browser_session';
  pid: number | null;
  processStartTimeMs: number | null;
  verdict: TerminationState;
}

export type BrowserCloseDelegate = (
  sessionId: string,
  driverType: string,
) => Promise<boolean> | boolean;

export class RecoveryService {
  private readonly processOps: ProcessOps;

  constructor(
    private readonly db: Database.Database,
    private readonly auditLogger?: AuditLogger,
    processOps?: ProcessOps,
    private readonly browserCloseDelegate?: BrowserCloseDelegate,
  ) {
    this.processOps = processOps ?? createDefaultProcessOps();
  }

  /**
   * Executes multi-stage crash recovery for a workspace (AUD-005).
   * Strictly separates external OS probing/cleanup from SQLite immediate transactions.
   * Tracks terminal_sessions, command_executions, and browser_sessions independently
   * using handle-bound (pid, process_start_time_ms) verification and never fabricates
   * safe termination without evidence.
   */
  async runRecovery(bootToken: string = randomUUID()): Promise<{
    recovered: boolean;
    recoveryRunId?: string;
    hasUnconfirmedOrphans: boolean;
  }> {
    // ---------------------------------------------------------
    // Stage 0: Discovery / Reentrant Resume
    // ---------------------------------------------------------
    let recoveryRow = this.db
      .prepare(
        `SELECT * FROM daemon_recovery_runs
         WHERE stage != 'completed'
         ORDER BY started_at DESC
         LIMIT 1`,
      )
      .get() as RecoveryRunRow | undefined;

    const now = Date.now();

    if (!recoveryRow) {
      const staleRuns = this.db
        .prepare(
          `SELECT COUNT(*) as count FROM agent_runs
           WHERE status IN ('planning', 'executing', 'verifying')`,
        )
        .get() as { count: number };

      const staleTools = this.db
        .prepare(
          `SELECT COUNT(*) as count FROM tool_invocations
           WHERE status = 'running'`,
        )
        .get() as { count: number };

      const staleSessions = this.db
        .prepare(
          `SELECT COUNT(*) as count FROM terminal_sessions
           WHERE status = 'active'`,
        )
        .get() as { count: number };

      const staleCommands = this.db
        .prepare(
          `SELECT COUNT(*) as count FROM command_executions
           WHERE ended_at IS NULL`,
        )
        .get() as { count: number };

      const staleBrowsers = this.db
        .prepare(
          `SELECT COUNT(*) as count FROM browser_sessions
           WHERE status = 'active'`,
        )
        .get() as { count: number };

      const needsRecovery =
        staleRuns.count > 0 ||
        staleTools.count > 0 ||
        staleSessions.count > 0 ||
        staleCommands.count > 0 ||
        staleBrowsers.count > 0;

      if (!needsRecovery) {
        return { recovered: false, hasUnconfirmedOrphans: false };
      }

      const newId = randomUUID().toLowerCase();
      this.db
        .prepare(
          `INSERT INTO daemon_recovery_runs (
            id, workspace_boot_token, stage, os_cleanup_summary_json,
            started_at, updated_at, completed_at
          ) VALUES (?, ?, 'os_probe_pending', '{}', ?, ?, NULL)`,
        )
        .run(newId, bootToken, now, now);

      recoveryRow = this.db
        .prepare('SELECT * FROM daemon_recovery_runs WHERE id = ?')
        .get(newId) as RecoveryRunRow;
    } else {
      this.db
        .prepare(
          `UPDATE daemon_recovery_runs
           SET workspace_boot_token = ?, updated_at = ?
           WHERE id = ?`,
        )
        .run(bootToken, now, recoveryRow.id);
    }

    const recoveryId = recoveryRow.id;

    // ---------------------------------------------------------
    // Stage 1: External OS Process Probing & Cleanup Outside SQLite Lock
    // ---------------------------------------------------------
    if (recoveryRow.stage === 'os_probe_pending') {
      const tracker = new ProcessTracker(this.db, this.processOps);
      const probedIdentities = new Map<string, TerminationState>();
      const cleanupSummaries: Record<string, OsCleanupTargetSummary> = {};

      const resolveProcessVerdict = (
        pid: number | null,
        startTimeMs: number | null,
        missingPidVerdict: TerminationState,
      ): TerminationState => {
        if (pid === null || !Number.isInteger(pid) || pid <= 0) {
          return missingPidVerdict;
        }
        const identityKey = `${String(pid)}:${startTimeMs === null ? 'null' : String(startTimeMs)}`;
        const cached = probedIdentities.get(identityKey);
        if (cached !== undefined) {
          return cached;
        }
        const verdict = tracker.terminateTrackedProcess(pid, startTimeMs).terminationState;
        probedIdentities.set(identityKey, verdict);
        return verdict;
      };

      // 1A. Active terminal sessions
      const openSessions = this.db
        .prepare(
          `SELECT id, pid, process_start_time_ms FROM terminal_sessions
           WHERE status = 'active'`,
        )
        .all() as Array<{ id: string; pid: number | null; process_start_time_ms: number | null }>;

      for (const session of openSessions) {
        const verdict = resolveProcessVerdict(
          session.pid,
          session.process_start_time_ms,
          'not_applicable',
        );
        cleanupSummaries[`terminal:${session.id}`] = {
          targetId: session.id,
          targetType: 'terminal_session',
          pid: session.pid,
          processStartTimeMs: session.process_start_time_ms,
          verdict,
        };
      }

      // 1B. Open command executions (tracked independently from terminal sessions)
      const openCommands = this.db
        .prepare(
          `SELECT id, pid, process_start_time_ms FROM command_executions
           WHERE ended_at IS NULL`,
        )
        .all() as Array<{ id: string; pid: number | null; process_start_time_ms: number | null }>;

      for (const cmd of openCommands) {
        // If PID is missing on an unfinished command_execution, we cannot establish safe termination
        const verdict = resolveProcessVerdict(
          cmd.pid,
          cmd.process_start_time_ms,
          'unconfirmed_orphan',
        );
        cleanupSummaries[`command:${cmd.id}`] = {
          targetId: cmd.id,
          targetType: 'command_execution',
          pid: cmd.pid,
          processStartTimeMs: cmd.process_start_time_ms,
          verdict,
        };
      }

      // 1C. Active browser sessions (never mark closed without delegate verification)
      const openBrowsers = this.db
        .prepare(
          `SELECT id, driver_type FROM browser_sessions
           WHERE status = 'active'`,
        )
        .all() as Array<{ id: string; driver_type: string }>;

      for (const browser of openBrowsers) {
        let verdict: TerminationState = 'unconfirmed_orphan';
        if (this.browserCloseDelegate) {
          try {
            const closedOk = await this.browserCloseDelegate(browser.id, browser.driver_type);
            verdict = closedOk ? 'forge_kill_confirmed' : 'unconfirmed_orphan';
          } catch {
            verdict = 'unconfirmed_orphan';
          }
        }
        cleanupSummaries[`browser:${browser.id}`] = {
          targetId: browser.id,
          targetType: 'browser_session',
          pid: null,
          processStartTimeMs: null,
          verdict,
        };
      }

      const summaryJson = JSON.stringify(cleanupSummaries);
      const stage1Update = Date.now();

      this.db
        .prepare(
          `UPDATE daemon_recovery_runs
           SET os_cleanup_summary_json = ?, stage = 'db_reconcile_pending', updated_at = ?
           WHERE id = ?`,
        )
        .run(summaryJson, stage1Update, recoveryId);

      recoveryRow.stage = 'db_reconcile_pending';
      recoveryRow.os_cleanup_summary_json = summaryJson;
    }

    // ---------------------------------------------------------
    // Stage 2: Immediate SQLite Reconciliation Transaction
    // ---------------------------------------------------------
    let hasUnconfirmedOrphans = false;

    if (recoveryRow.stage === 'db_reconcile_pending') {
      let cleanupSummaries: Record<string, OsCleanupTargetSummary> = {};
      try {
        cleanupSummaries = JSON.parse(recoveryRow.os_cleanup_summary_json) as Record<
          string,
          OsCleanupTargetSummary
        >;
      } catch {
        cleanupSummaries = {};
      }

      for (const item of Object.values(cleanupSummaries)) {
        if (item.verdict === 'unconfirmed_orphan') {
          hasUnconfirmedOrphans = true;
        }
      }

      const stage2Tx = this.db.transaction(() => {
        const txTime = Date.now();

        // 1. Transition stale agent_runs to paused
        this.db
          .prepare(
            `UPDATE agent_runs
             SET previous_status = status,
                 status = 'paused',
                 error_code = 'DAEMON_RESTARTED',
                 error_message = 'Interrupted by unexpected daemon restart'
             WHERE status IN ('planning', 'executing', 'verifying')`,
          )
          .run();

        // 2. Transition stale running tool_invocations to interrupted
        // Non-idempotent tools persist indeterminate uncertainty; idempotent tools persist none
        this.db
          .prepare(
            `UPDATE tool_invocations
             SET status = 'interrupted',
                 side_effect_uncertainty = CASE
                   WHEN idempotency_class = 'idempotent' THEN 'none'
                   ELSE 'indeterminate'
                 END,
                 recovered_by_recovery_id = ?,
                 completed_at = ?,
                 error_text = 'Execution interrupted by unexpected daemon restart; completion is not confirmed'
             WHERE status = 'running'`,
          )
          .run(recoveryId, txTime);

        // 3. Reconcile Stage 1 targets independently using their actual OS probe/kill verdicts
        for (const summary of Object.values(cleanupSummaries)) {
          if (summary.targetType === 'terminal_session') {
            let sessionStatus: 'killed' | 'unconfirmed_orphan' | 'exited';
            if (summary.verdict === 'forge_kill_confirmed') {
              sessionStatus = 'killed';
            } else if (summary.verdict === 'unconfirmed_orphan') {
              sessionStatus = 'unconfirmed_orphan';
            } else {
              sessionStatus = 'exited';
            }

            this.db
              .prepare(
                `UPDATE terminal_sessions
                 SET status = ?,
                     termination_state = ?,
                     ended_at = COALESCE(ended_at, ?)
                 WHERE id = ?`,
              )
              .run(sessionStatus, summary.verdict, txTime, summary.targetId);
          } else if (summary.targetType === 'command_execution') {
            this.db
              .prepare(
                `UPDATE command_executions
                 SET termination_state = ?,
                     ended_at = COALESCE(ended_at, ?)
                 WHERE id = ? AND ended_at IS NULL`,
              )
              .run(summary.verdict, txTime, summary.targetId);
          } else {
            // browser_session: never claim 'closed' without verified teardown evidence
            if (summary.verdict === 'forge_kill_confirmed') {
              this.db
                .prepare(
                  `UPDATE browser_sessions
                   SET status = 'closed', closed_at = COALESCE(closed_at, ?)
                   WHERE id = ?`,
                )
                .run(txTime, summary.targetId);
            } else {
              this.db
                .prepare(
                  `UPDATE browser_sessions
                   SET status = 'unconfirmed_orphan', closed_at = NULL
                   WHERE id = ?`,
                )
                .run(summary.targetId);
            }
          }
        }

        // 4. Record durable audit log
        if (this.auditLogger) {
          this.auditLogger.log({
            actor: 'system',
            action: 'daemon.crash_recovery',
            target: `recovery_run:${recoveryId}`,
            outcome: hasUnconfirmedOrphans ? 'failed' : 'succeeded',
            detail: {
              recoveryId,
              hasUnconfirmedOrphans,
              cleanupSummaries,
            },
          });
        }

        // 5. Advance to Stage 3
        this.db
          .prepare(
            `UPDATE daemon_recovery_runs
             SET stage = 'thread_repair_pending', updated_at = ?
             WHERE id = ?`,
          )
          .run(txTime, recoveryId);
      });

      stage2Tx.immediate();
      recoveryRow.stage = 'thread_repair_pending';
    }

    // ---------------------------------------------------------
    // Stage 3: Idempotent Synthetic tool_result Repair Transaction
    // ---------------------------------------------------------
    if (recoveryRow.stage === 'thread_repair_pending') {
      const stage3Tx = this.db.transaction(() => {
        const txTime = Date.now();

        const uncompactedMessages = this.db
          .prepare(
            `SELECT id, thread_id, seq, content_json FROM messages
             WHERE is_compacted = 0
             ORDER BY thread_id ASC, seq ASC`,
          )
          .all() as Array<{ id: string; thread_id: string; seq: number; content_json: string }>;

        const threadMessages = new Map<
          string,
          Array<{ id: string; seq: number; content_json: string }>
        >();
        for (const msg of uncompactedMessages) {
          const list = threadMessages.get(msg.thread_id) ?? [];
          list.push(msg);
          threadMessages.set(msg.thread_id, list);
        }

        for (const [threadId, msgs] of threadMessages.entries()) {
          const pairedCallIds = new Set<string>();
          const toolUseBlocks: Array<{ callId: string; toolName: string }> = [];

          for (const msg of msgs) {
            try {
              const blocks = JSON.parse(msg.content_json) as Array<{
                type: string;
                callId?: string;
                toolName?: string;
              }>;
              for (const block of blocks) {
                if (block.type === 'tool_result' && block.callId) {
                  pairedCallIds.add(block.callId);
                } else if (block.type === 'tool_use' && block.callId) {
                  toolUseBlocks.push({
                    callId: block.callId,
                    toolName: block.toolName ?? 'unknown_tool',
                  });
                }
              }
            } catch {
              // ignore malformed message JSON
            }
          }

          const unpaired = toolUseBlocks.filter((b) => !pairedCallIds.has(b.callId));

          if (unpaired.length > 0) {
            const maxSeqRow = this.db
              .prepare('SELECT COALESCE(MAX(seq), -1) as max_seq FROM messages WHERE thread_id = ?')
              .get(threadId) as { max_seq: number };

            let nextSeq = maxSeqRow.max_seq + 1;

            for (const item of unpaired) {
              const syntheticResultBlock = {
                type: 'tool_result',
                callId: item.callId,
                toolName: item.toolName,
                isError: true,
                content:
                  '[INTERRUPTED] Execution stopped by unexpected daemon restart; external side effects are indeterminate and completion/success is NOT confirmed.',
              };

              const newMsgId = randomUUID().toLowerCase();
              this.db
                .prepare(
                  `INSERT INTO messages (
                    id, thread_id, run_id, seq, role, content_json, is_compacted, created_at
                  ) VALUES (?, ?, NULL, ?, 'tool', ?, 0, ?)`,
                )
                .run(newMsgId, threadId, nextSeq++, JSON.stringify([syntheticResultBlock]), txTime);
            }
          }
        }

        this.db
          .prepare(
            `UPDATE daemon_recovery_runs
             SET stage = 'completed', updated_at = ?, completed_at = ?
             WHERE id = ?`,
          )
          .run(txTime, txTime, recoveryId);
      });

      stage3Tx.immediate();
    }

    return {
      recovered: true,
      recoveryRunId: recoveryId,
      hasUnconfirmedOrphans,
    };
  }
}
