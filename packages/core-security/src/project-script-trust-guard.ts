import type { ProjectScriptTrustDependency, ProjectScriptTrustEntry } from '@forge/protocol';
import type Database from 'better-sqlite3';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { hashFileOnDisk } from './protected-manifest-guard.js';

export interface ScriptTrustCheckResult {
  trusted: boolean;
  reason?:
    | 'untrusted_script'
    | 'defining_file_drift'
    | 'dependency_drift'
    | 'protected_baseline_drift'
    | 'user_revoked';
}

export interface ScriptTrustRow {
  id: string;
  workspace_id: string;
  script_scope: string;
  script_target: string;
  defining_file: string;
  defining_file_sha256: string;
  config_dependencies_json: string;
  trust_state: 'trusted' | 'revoked' | 'invalidated_drift';
  trusted_by: 'user_explicit_dialog' | 'user_approval_gate';
  approval_id: string | null;
  created_at: number;
  invalidated_at: number | null;
  invalidation_reason: string | null;
}

export class ProjectScriptTrustGuard {
  constructor(private readonly db: Database.Database) {}

  private mapRowToEntry(row: ScriptTrustRow): ProjectScriptTrustEntry {
    let configDependencies: ProjectScriptTrustDependency[] = [];
    try {
      configDependencies = JSON.parse(
        row.config_dependencies_json,
      ) as ProjectScriptTrustDependency[];
    } catch {
      // fallback empty
    }

    return {
      id: row.id,
      workspaceId: row.workspace_id,
      scriptScope: row.script_scope,
      scriptTarget: row.script_target,
      definingFile: row.defining_file,
      definingFileSha256: row.defining_file_sha256,
      configDependencies,
      trustState: row.trust_state,
      trustedBy: row.trusted_by,
      approvalId: row.approval_id,
      createdAt: row.created_at,
      invalidatedAt: row.invalidated_at,
      invalidationReason: row.invalidation_reason,
    };
  }

  /**
   * Evaluates execution trust for a script scope (AUD-002).
   * Validates defining file hash, config dependencies hashes, and protected baseline clean state.
   */
  evaluateTrust(workspaceRoot: string, scriptScope: string): ScriptTrustCheckResult {
    // 1. First, check if ANY protected baseline is in drift
    const driftedBaselines = this.db
      .prepare(
        `SELECT COUNT(*) as count FROM protected_manifest_baselines
         WHERE state IN ('drift_detected', 'pending_reconciliation')`,
      )
      .get() as { count: number };

    if (driftedBaselines.count > 0) {
      return {
        trusted: false,
        reason: 'protected_baseline_drift',
      };
    }

    // 2. Query active trusted row for this scope or workspace_all_scripts
    const row = this.db
      .prepare(
        `SELECT * FROM project_script_trust
         WHERE (script_scope = ? OR script_scope = 'workspace_all_scripts')
           AND trust_state = 'trusted'
         ORDER BY created_at DESC
         LIMIT 1`,
      )
      .get(scriptScope) as ScriptTrustRow | undefined;

    if (!row) {
      return {
        trusted: false,
        reason: 'untrusted_script',
      };
    }

    const now = Date.now();

    // 3. Verify defining file on disk
    const definingFullPath = path.resolve(workspaceRoot, row.defining_file);
    const definingHash = hashFileOnDisk(definingFullPath);

    if (definingHash !== row.defining_file_sha256) {
      this.db
        .prepare(
          `UPDATE project_script_trust
           SET trust_state = 'invalidated_drift', invalidated_at = ?, invalidation_reason = 'defining_file_drift'
           WHERE id = ?`,
        )
        .run(now, row.id);
      return {
        trusted: false,
        reason: 'defining_file_drift',
      };
    }

    // 4. Verify config dependencies on disk
    let configDeps: ProjectScriptTrustDependency[];
    try {
      configDeps = JSON.parse(row.config_dependencies_json) as ProjectScriptTrustDependency[];
    } catch {
      configDeps = [];
    }

    for (const dep of configDeps) {
      const depFullPath = path.resolve(workspaceRoot, dep.path);
      const depHash = hashFileOnDisk(depFullPath);
      if (depHash !== dep.sha256) {
        this.db
          .prepare(
            `UPDATE project_script_trust
             SET trust_state = 'invalidated_drift', invalidated_at = ?, invalidation_reason = 'dependency_drift'
             WHERE id = ?`,
          )
          .run(now, row.id);
        return {
          trusted: false,
          reason: 'dependency_drift',
        };
      }
    }

    return {
      trusted: true,
    };
  }

  /**
   * Explicitly grants persistent execution trust to a script scope.
   */
  grantTrust(params: {
    workspaceRoot: string;
    workspaceId: string;
    scriptScope: string;
    scriptTarget: string;
    definingFile: string;
    configDependencyPaths?: string[];
    trustedBy: 'user_explicit_dialog' | 'user_approval_gate';
    approvalId?: string | null;
  }): ProjectScriptTrustEntry {
    const id = randomUUID().toLowerCase();
    const definingFullPath = path.resolve(params.workspaceRoot, params.definingFile);
    const definingSha256 = hashFileOnDisk(definingFullPath);

    if (!definingSha256) {
      throw new Error(`Defining file not found or inaccessible: ${params.definingFile}`);
    }

    const configDependencies: ProjectScriptTrustDependency[] = [];
    for (const depRel of params.configDependencyPaths ?? []) {
      const depFullPath = path.resolve(params.workspaceRoot, depRel);
      const depSha = hashFileOnDisk(depFullPath);
      if (depSha) {
        configDependencies.push({ path: depRel, sha256: depSha });
      }
    }

    const now = Date.now();
    const configDepsJson = JSON.stringify(configDependencies);

    this.db
      .prepare(
        `INSERT INTO project_script_trust (
          id, workspace_id, script_scope, script_target, defining_file,
          defining_file_sha256, config_dependencies_json, trust_state,
          trusted_by, approval_id, created_at, invalidated_at, invalidation_reason
        ) VALUES (?, ?, ?, ?, ?, ?, ?, 'trusted', ?, ?, ?, NULL, NULL)`,
      )
      .run(
        id,
        params.workspaceId,
        params.scriptScope,
        params.scriptTarget,
        params.definingFile,
        definingSha256,
        configDepsJson,
        params.trustedBy,
        params.approvalId ?? null,
        now,
      );

    return {
      id,
      workspaceId: params.workspaceId,
      scriptScope: params.scriptScope,
      scriptTarget: params.scriptTarget,
      definingFile: params.definingFile,
      definingFileSha256: definingSha256,
      configDependencies,
      trustState: 'trusted',
      trustedBy: params.trustedBy,
      approvalId: params.approvalId ?? null,
      createdAt: now,
      invalidatedAt: null,
      invalidationReason: null,
    };
  }

  /**
   * Revokes execution trust for a script scope.
   */
  revokeTrust(scriptScope: string): void {
    const now = Date.now();
    this.db
      .prepare(
        `UPDATE project_script_trust
         SET trust_state = 'revoked', invalidated_at = ?, invalidation_reason = 'user_revoked'
         WHERE script_scope = ? AND trust_state = 'trusted'`,
      )
      .run(now, scriptScope);
  }

  /**
   * Retrieves trust entries, optionally filtered by scope.
   */
  getTrustEntries(scriptScope?: string): ProjectScriptTrustEntry[] {
    const query = scriptScope
      ? 'SELECT * FROM project_script_trust WHERE script_scope = ? ORDER BY created_at DESC'
      : 'SELECT * FROM project_script_trust ORDER BY created_at DESC';

    const rows = (
      scriptScope ? this.db.prepare(query).all(scriptScope) : this.db.prepare(query).all()
    ) as ScriptTrustRow[];
    return rows.map((r) => this.mapRowToEntry(r));
  }
}
