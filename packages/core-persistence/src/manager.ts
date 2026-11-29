import type Database from 'better-sqlite3';
import path from 'node:path';
import { openSqliteDatabase } from './database.js';
import { GLOBAL_MIGRATIONS } from './migrations/global/v1.js';
import { runMigrations } from './migrations/runner.js';
import { WORKSPACE_MIGRATIONS } from './migrations/workspace/v1.js';

export interface DatabaseManagerOptions {
  baseDataDir?: string;
  autoMigrate?: boolean;
}

export class DatabaseManager {
  private readonly baseDataDir: string;
  private readonly autoMigrate: boolean;
  private globalDb: Database.Database | null = null;
  private readonly workspaceDbs = new Map<string, Database.Database>();

  constructor(options: DatabaseManagerOptions = {}) {
    this.baseDataDir = options.baseDataDir ?? '';
    this.autoMigrate = options.autoMigrate ?? true;
  }

  /**
   * Returns the global database instance, opening and migrating it if not already open.
   */
  getGlobalDatabase(customPath?: string): Database.Database {
    if (this.globalDb) {
      return this.globalDb;
    }

    const dbPath = customPath ?? path.join(this.baseDataDir, 'state', 'global.db');
    const db = openSqliteDatabase(dbPath);

    if (this.autoMigrate) {
      runMigrations(db, GLOBAL_MIGRATIONS);
    }

    this.globalDb = db;
    return db;
  }

  /**
   * Returns a per-workspace database instance, opening and migrating it if not already open.
   */
  getWorkspaceDatabase(workspaceId: string, customPath?: string): Database.Database {
    const existing = this.workspaceDbs.get(workspaceId);
    if (existing) {
      return existing;
    }

    const dbPath =
      customPath ?? path.join(this.baseDataDir, 'workspaces', workspaceId, 'workspace.db');
    const db = openSqliteDatabase(dbPath);

    if (this.autoMigrate) {
      runMigrations(db, WORKSPACE_MIGRATIONS);
    }

    this.workspaceDbs.set(workspaceId, db);
    return db;
  }

  /**
   * Closes a specific workspace database.
   */
  closeWorkspace(workspaceId: string): void {
    const db = this.workspaceDbs.get(workspaceId);
    if (db) {
      db.close();
      this.workspaceDbs.delete(workspaceId);
    }
  }

  /**
   * Closes all open databases managed by this instance.
   */
  closeAll(): void {
    for (const [, db] of this.workspaceDbs.entries()) {
      try {
        db.close();
      } catch {
        // ignore errors on shutdown
      }
    }
    this.workspaceDbs.clear();

    if (this.globalDb) {
      try {
        this.globalDb.close();
      } catch {
        // ignore errors on shutdown
      }
      this.globalDb = null;
    }
  }
}
