import {
  ProjectScriptTrustDependencySchema,
  ProjectScriptTrustEntrySchema,
  type ProjectScriptTrustDependency,
  type ProjectScriptTrustEntry,
} from '@forge/protocol';
import type Database from 'better-sqlite3';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import { PathGuard } from './path-guard.js';
import { hashFileOnDisk } from './protected-manifest-guard.js';

const SHA256_HEX_REGEX = /^[0-9a-f]{64}$/i;

export interface ScriptTrustCheckResult {
  trusted: boolean;
  reason?:
    | 'untrusted_script'
    | 'defining_file_drift'
    | 'dependency_drift'
    | 'protected_baseline_drift'
    | 'user_revoked'
    | 'invalid_dependency_manifest';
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

function validateWorkspaceId(workspaceId: string): string {
  const trimmed = workspaceId.trim();
  const parsed = ProjectScriptTrustEntrySchema.shape.workspaceId.safeParse(trimmed);
  if (!parsed.success) {
    throw new Error(`Invalid workspaceId: '${workspaceId}' (expected valid UUID)`);
  }
  return parsed.data.toLowerCase();
}

function validateScriptScope(scriptScope: string): string {
  const trimmed = scriptScope.trim();
  if (!trimmed) {
    throw new Error('scriptScope must be a non-empty string');
  }
  return trimmed;
}

function parseAndValidateDependencies(json: string): ProjectScriptTrustDependency[] {
  let raw: unknown;
  try {
    raw = JSON.parse(json);
  } catch (err) {
    throw new Error(
      `Invalid persisted config_dependencies_json: ${err instanceof Error ? err.message : String(err)}`,
      { cause: err },
    );
  }

  if (!Array.isArray(raw)) {
    throw new Error('Persisted config_dependencies_json must be a JSON array');
  }

  const result: ProjectScriptTrustDependency[] = [];
  for (const item of raw) {
    const parsed = ProjectScriptTrustDependencySchema.safeParse(item);
    if (!parsed.success || !SHA256_HEX_REGEX.test(parsed.data.sha256)) {
      throw new Error(
        `Persisted config_dependencies_json entry failed schema validation${
          parsed.success ? ' (invalid hex sha256)' : `: ${parsed.error.message}`
        }`,
      );
    }
    result.push(parsed.data);
  }

  return result;
}

function hashRegularFile(filePath: string): string | null {
  try {
    const stat = fs.statSync(filePath);
    if (!stat.isFile()) {
      return null;
    }
    return hashFileOnDisk(filePath);
  } catch {
    return null;
  }
}

export class ProjectScriptTrustGuard {
  constructor(private readonly db: Database.Database) {}

  private mapRowToEntry(row: ScriptTrustRow): ProjectScriptTrustEntry {
    const configDependencies = parseAndValidateDependencies(row.config_dependencies_json);

    return ProjectScriptTrustEntrySchema.parse({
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
    });
  }

  private invalidateRow(
    id: string,
    workspaceId: string,
    now: number,
    invalidationReason: string,
  ): void {
    this.db
      .prepare(
        `UPDATE project_script_trust
         SET trust_state = 'invalidated_drift', invalidated_at = ?, invalidation_reason = ?
         WHERE id = ? AND workspace_id = ?`,
      )
      .run(now, invalidationReason, id, workspaceId);
  }

  /**
   * Evaluates execution trust for a specific workspaceId and scriptScope (AUD-002).
   * Validates defining file path & hash, strict config dependency JSON & hashes,
   * and protected manifest baseline cleanliness.
   */
  evaluateTrust(
    workspaceId: string,
    workspaceRoot: string,
    scriptScope: string,
  ): ScriptTrustCheckResult {
    const canonicalWorkspaceId = validateWorkspaceId(workspaceId);
    const canonicalScope = validateScriptScope(scriptScope);

    // 1. Check if ANY protected baseline is in drift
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

    // 2. Query active trusted row strictly scoped by BOTH workspace_id and script_scope
    const row = this.db
      .prepare(
        `SELECT * FROM project_script_trust
         WHERE workspace_id = ?
           AND (script_scope = ? OR script_scope = 'workspace_all_scripts')
           AND trust_state = 'trusted'
         ORDER BY created_at DESC, rowid DESC
         LIMIT 1`,
      )
      .get(canonicalWorkspaceId, canonicalScope) as ScriptTrustRow | undefined;

    if (!row) {
      return {
        trusted: false,
        reason: 'untrusted_script',
      };
    }

    const now = Date.now();

    // 3. Verify defining file stays inside workspaceRoot and hash matches
    const definingAuth = PathGuard.resolveAndAuthorize(workspaceRoot, row.defining_file);
    if (!definingAuth.authorized || !definingAuth.relativePath) {
      this.invalidateRow(row.id, canonicalWorkspaceId, now, 'defining_file_path_invalid');
      return {
        trusted: false,
        reason: 'defining_file_drift',
      };
    }

    const definingHash = hashRegularFile(definingAuth.resolvedPath);
    if (
      !SHA256_HEX_REGEX.test(row.defining_file_sha256) ||
      definingHash === null ||
      definingHash.toLowerCase() !== row.defining_file_sha256.toLowerCase()
    ) {
      this.invalidateRow(row.id, canonicalWorkspaceId, now, 'defining_file_drift');
      return {
        trusted: false,
        reason: 'defining_file_drift',
      };
    }

    // 4. Strictly validate persisted dependency JSON (fail closed on corruption)
    let configDeps: ProjectScriptTrustDependency[];
    try {
      configDeps = parseAndValidateDependencies(row.config_dependencies_json);
    } catch {
      this.invalidateRow(row.id, canonicalWorkspaceId, now, 'invalid_dependency_json');
      return {
        trusted: false,
        reason: 'invalid_dependency_manifest',
      };
    }

    // 5. Verify every config dependency stays inside workspaceRoot, is readable, and hash matches
    for (const dep of configDeps) {
      const depAuth = PathGuard.resolveAndAuthorize(workspaceRoot, dep.path);
      if (!depAuth.authorized || !depAuth.relativePath) {
        this.invalidateRow(row.id, canonicalWorkspaceId, now, 'dependency_path_invalid');
        return {
          trusted: false,
          reason: 'dependency_drift',
        };
      }

      const depHash = hashRegularFile(depAuth.resolvedPath);
      if (depHash === null || depHash.toLowerCase() !== dep.sha256.toLowerCase()) {
        this.invalidateRow(
          row.id,
          canonicalWorkspaceId,
          now,
          depHash === null ? 'dependency_missing_or_unreadable' : 'dependency_drift',
        );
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
   * Explicitly grants persistent execution trust to a script scope within a workspace.
   * Validates workspace identity, ensures defining and config dependency paths remain
   * within workspaceRoot, and fails closed if any dependency is missing or unreadable.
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
    const canonicalWorkspaceId = validateWorkspaceId(params.workspaceId);
    const canonicalScope = validateScriptScope(params.scriptScope);
    const scriptTarget = params.scriptTarget.trim();
    if (!scriptTarget) {
      throw new Error('scriptTarget must be a non-empty string');
    }

    if (!fs.existsSync(params.workspaceRoot) || !fs.statSync(params.workspaceRoot).isDirectory()) {
      throw new Error(
        `Workspace root does not exist or is not a directory: ${params.workspaceRoot}`,
      );
    }

    const defAuth = PathGuard.resolveAndAuthorize(params.workspaceRoot, params.definingFile);
    if (!defAuth.authorized || !defAuth.relativePath) {
      throw new Error(
        `Defining file path '${params.definingFile}' is invalid or escapes workspaceRoot: ${defAuth.reason ?? 'unauthorized'}`,
      );
    }

    const definingSha256 = hashRegularFile(defAuth.resolvedPath);
    if (!definingSha256) {
      throw new Error(`Defining file not found or unreadable: ${params.definingFile}`);
    }

    const seenDepPaths = new Set<string>();
    const configDependencies: ProjectScriptTrustDependency[] = [];
    for (const depPathInput of params.configDependencyPaths ?? []) {
      const depAuth = PathGuard.resolveAndAuthorize(params.workspaceRoot, depPathInput);
      if (!depAuth.authorized || !depAuth.relativePath) {
        throw new Error(
          `Config dependency path '${depPathInput}' is invalid or escapes workspaceRoot: ${depAuth.reason ?? 'unauthorized'}`,
        );
      }

      if (seenDepPaths.has(depAuth.relativePath)) {
        continue;
      }

      const depSha = hashRegularFile(depAuth.resolvedPath);
      if (!depSha) {
        throw new Error(
          `Config dependency file missing or unreadable (failing closed): ${depPathInput}`,
        );
      }

      seenDepPaths.add(depAuth.relativePath);
      configDependencies.push({ path: depAuth.relativePath, sha256: depSha });
    }

    const configDepsJson = JSON.stringify(configDependencies);
    const id = randomUUID().toLowerCase();
    const now = Date.now();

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
        canonicalWorkspaceId,
        canonicalScope,
        scriptTarget,
        defAuth.relativePath,
        definingSha256,
        configDepsJson,
        params.trustedBy,
        params.approvalId ?? null,
        now,
      );

    return {
      id,
      workspaceId: canonicalWorkspaceId,
      scriptScope: canonicalScope,
      scriptTarget,
      definingFile: defAuth.relativePath,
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
   * Revokes execution trust strictly for a specific (workspaceId, scriptScope) pair.
   */
  revokeTrust(workspaceId: string, scriptScope: string): void {
    const canonicalWorkspaceId = validateWorkspaceId(workspaceId);
    const canonicalScope = validateScriptScope(scriptScope);
    const now = Date.now();

    this.db
      .prepare(
        `UPDATE project_script_trust
         SET trust_state = 'revoked', invalidated_at = ?, invalidation_reason = 'user_revoked'
         WHERE workspace_id = ? AND script_scope = ? AND trust_state = 'trusted'`,
      )
      .run(now, canonicalWorkspaceId, canonicalScope);
  }

  /**
   * Retrieves workspace-scoped trust entries, optionally filtered by scriptScope.
   */
  getTrustEntries(workspaceId: string, scriptScope?: string): ProjectScriptTrustEntry[] {
    const canonicalWorkspaceId = validateWorkspaceId(workspaceId);

    if (scriptScope !== undefined) {
      const canonicalScope = validateScriptScope(scriptScope);
      const rows = this.db
        .prepare(
          `SELECT * FROM project_script_trust
           WHERE workspace_id = ? AND script_scope = ?
           ORDER BY created_at DESC, rowid DESC`,
        )
        .all(canonicalWorkspaceId, canonicalScope) as ScriptTrustRow[];
      return rows.map((r) => this.mapRowToEntry(r));
    }

    const rows = this.db
      .prepare(
        `SELECT * FROM project_script_trust
         WHERE workspace_id = ?
         ORDER BY created_at DESC, rowid DESC`,
      )
      .all(canonicalWorkspaceId) as ScriptTrustRow[];
    return rows.map((r) => this.mapRowToEntry(r));
  }
}
