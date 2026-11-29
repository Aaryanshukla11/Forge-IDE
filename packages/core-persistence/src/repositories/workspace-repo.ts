import type { WorkspaceSummary } from '@forge/protocol';
import type Database from 'better-sqlite3';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export interface WorkspaceRow {
  id: string;
  name: string;
  root_path: string;
  vcs_type: 'git' | 'none';
  permission_mode: 'strict' | 'standard' | 'trusted';
  last_opened_at: number;
  created_at: number;
}

export function normalizeWorkspacePath(inputPath: string): string {
  const resolved = path.resolve(inputPath);
  try {
    if (fs.existsSync(resolved)) {
      return fs.realpathSync.native(resolved);
    }
  } catch {
    // fallback to resolved path
  }
  return resolved;
}

export function pathsAreEqual(pathA: string, pathB: string): boolean {
  const normA = normalizeWorkspacePath(pathA);
  const normB = normalizeWorkspacePath(pathB);
  if (process.platform === 'win32') {
    return normA.toLowerCase() === normB.toLowerCase();
  }
  return normA === normB;
}

export class WorkspaceRepo {
  constructor(private readonly db: Database.Database) {}

  private mapRowToSummary(row: WorkspaceRow): WorkspaceSummary {
    return {
      id: row.id,
      name: row.name,
      rootPath: row.root_path,
      vcsType: row.vcs_type,
      permissionMode: row.permission_mode,
      lastOpenedAt: row.last_opened_at,
      createdAt: row.created_at,
    };
  }

  /**
   * Registers a workspace if not already present, or updates last_opened_at if it is.
   * Path comparison is case-insensitive on Windows to prevent duplicate aliases.
   */
  registerOrOpen(params: {
    rootPath: string;
    name?: string;
    vcsType?: 'git' | 'none';
    permissionMode?: 'strict' | 'standard' | 'trusted';
  }): WorkspaceSummary {
    const canonicalPath = normalizeWorkspacePath(params.rootPath);
    const existing = this.findByRootPath(canonicalPath);

    const now = Date.now();

    if (existing) {
      this.db
        .prepare('UPDATE workspaces SET last_opened_at = ? WHERE id = ?')
        .run(now, existing.id);
      return {
        ...existing,
        lastOpenedAt: now,
      };
    }

    const id = randomUUID().toLowerCase();
    const name = (params.name ?? path.basename(canonicalPath)) || 'workspace';
    const vcsType = params.vcsType ?? 'none';
    const permissionMode = params.permissionMode ?? 'standard';

    this.db
      .prepare(
        `INSERT INTO workspaces (id, name, root_path, vcs_type, permission_mode, last_opened_at, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(id, name, canonicalPath, vcsType, permissionMode, now, now);

    return {
      id,
      name,
      rootPath: canonicalPath,
      vcsType,
      permissionMode,
      lastOpenedAt: now,
      createdAt: now,
    };
  }

  /**
   * Finds a workspace by its canonical lowercase UUIDv4.
   */
  get(id: string): WorkspaceSummary | null {
    const row = this.db.prepare('SELECT * FROM workspaces WHERE id = ?').get(id.toLowerCase()) as
      WorkspaceRow | undefined;
    return row ? this.mapRowToSummary(row) : null;
  }

  /**
   * Finds a workspace matching the given root path (using canonical and platform-casing equality).
   */
  findByRootPath(rootPath: string): WorkspaceSummary | null {
    const canonical = normalizeWorkspacePath(rootPath);
    const rows = this.db.prepare('SELECT * FROM workspaces').all() as WorkspaceRow[];

    for (const row of rows) {
      if (pathsAreEqual(row.root_path, canonical)) {
        return this.mapRowToSummary(row);
      }
    }

    return null;
  }

  /**
   * Lists all workspaces ordered by last_opened_at descending.
   */
  listRecent(): WorkspaceSummary[] {
    const rows = this.db
      .prepare('SELECT * FROM workspaces ORDER BY last_opened_at DESC')
      .all() as WorkspaceRow[];
    return rows.map((r) => this.mapRowToSummary(r));
  }

  /**
   * Relocates an existing workspace to a new root path.
   * Throws if the target newRootPath is already claimed by another workspace.
   */
  relocate(params: { id: string; newRootPath: string; newName?: string }): WorkspaceSummary {
    const current = this.get(params.id);
    if (!current) {
      throw new Error(`Workspace not found: ${params.id}`);
    }

    const canonicalNewPath = normalizeWorkspacePath(params.newRootPath);
    const existingAtNewPath = this.findByRootPath(canonicalNewPath);

    if (existingAtNewPath && existingAtNewPath.id !== current.id) {
      throw new Error(
        `RESOURCE_CONFLICT: Path '${canonicalNewPath}' is already registered to workspace '${existingAtNewPath.id}'`,
      );
    }

    const name = params.newName ?? current.name;
    const now = Date.now();

    this.db
      .prepare(
        `UPDATE workspaces
         SET root_path = ?, name = ?, last_opened_at = ?
         WHERE id = ?`,
      )
      .run(canonicalNewPath, name, now, current.id);

    return {
      ...current,
      rootPath: canonicalNewPath,
      name,
      lastOpenedAt: now,
    };
  }

  /**
   * Updates permission mode for a workspace.
   */
  setPermissionMode(id: string, mode: 'strict' | 'standard' | 'trusted'): void {
    this.db
      .prepare('UPDATE workspaces SET permission_mode = ? WHERE id = ?')
      .run(mode, id.toLowerCase());
  }

  /**
   * Deletes a workspace record.
   */
  delete(id: string): void {
    this.db.prepare('DELETE FROM workspaces WHERE id = ?').run(id.toLowerCase());
  }
}
