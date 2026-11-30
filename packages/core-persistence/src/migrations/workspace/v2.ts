import type { MigrationDefinition } from '../types.js';

export const workspaceMigrationV2: MigrationDefinition = {
  version: 2,
  name: 'workspace_protected_manifest_backups',
  up: (db) => {
    db.exec(`
      CREATE TABLE IF NOT EXISTS protected_manifest_backups (
        relative_path TEXT NOT NULL,
        sha256 TEXT NOT NULL,
        content BLOB NOT NULL,
        created_at INTEGER NOT NULL,
        PRIMARY KEY (relative_path, sha256)
      );
    `);
  },
};
