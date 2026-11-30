import type { AuditEntry } from '@forge/protocol';
import type Database from 'better-sqlite3';
import { SecretRedactor } from './secret-redactor.js';

export interface AuditLogRow {
  id: number;
  run_id: string | null;
  approval_id: string | null;
  actor: string;
  action: string;
  target: string;
  outcome: 'allowed' | 'denied' | 'succeeded' | 'failed';
  detail_json: string;
  created_at: number;
}

export class AuditLogger {
  private readonly redactor: SecretRedactor;

  constructor(
    private readonly db: Database.Database,
    redactor?: SecretRedactor,
  ) {
    this.redactor = redactor ?? new SecretRedactor();
  }

  /**
   * Writes an immutable audit entry to workspace.db audit_logs table.
   * Target and details are scrubbed of secrets before storage.
   */
  log(params: {
    actor: string;
    action: string;
    target: string;
    outcome: 'allowed' | 'denied' | 'succeeded' | 'failed';
    detail?: Record<string, unknown>;
    runId?: string | null;
    approvalId?: string | null;
  }): AuditEntry {
    const scrubbedTarget = this.redactor.redact(params.target);
    const detailString = params.detail ? JSON.stringify(params.detail) : '{}';
    const scrubbedDetailJson = this.redactor.redact(detailString);

    const now = Date.now();

    const info = this.db
      .prepare(
        `INSERT INTO audit_logs (
          run_id, approval_id, actor, action, target, outcome, detail_json, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        params.runId ?? null,
        params.approvalId ?? null,
        params.actor,
        params.action,
        scrubbedTarget,
        params.outcome,
        scrubbedDetailJson,
        now,
      );

    const id = Number(info.lastInsertRowid);

    return {
      id,
      runId: params.runId ?? null,
      approvalId: params.approvalId ?? null,
      actor: params.actor,
      action: params.action,
      target: scrubbedTarget,
      outcome: params.outcome,
      detailJson: scrubbedDetailJson,
      createdAt: now,
    };
  }

  /**
   * Lists audit logs matching optional filters, ordered by created_at DESC, id DESC.
   */
  list(params?: {
    runId?: string;
    approvalId?: string;
    action?: string;
    limit?: number;
    offset?: number;
  }): AuditEntry[] {
    const conditions: string[] = [];
    const args: unknown[] = [];

    if (params?.runId !== undefined) {
      conditions.push('run_id = ?');
      args.push(params.runId);
    }

    if (params?.approvalId !== undefined) {
      conditions.push('approval_id = ?');
      args.push(params.approvalId);
    }

    if (params?.action !== undefined) {
      conditions.push('action = ?');
      args.push(params.action);
    }

    const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
    const limit = params?.limit ?? 50;
    const offset = params?.offset ?? 0;

    args.push(limit, offset);

    const rows = this.db
      .prepare(
        `SELECT * FROM audit_logs
         ${whereClause}
         ORDER BY created_at DESC, id DESC
         LIMIT ? OFFSET ?`,
      )
      .all(...args) as AuditLogRow[];

    return rows.map((r) => {
      return {
        id: r.id,
        runId: r.run_id,
        approvalId: r.approval_id,
        actor: r.actor,
        action: r.action,
        target: r.target,
        outcome: r.outcome,
        detailJson: r.detail_json,
        createdAt: r.created_at,
      };
    });
  }
}
