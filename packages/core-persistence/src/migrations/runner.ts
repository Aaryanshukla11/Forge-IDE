import type Database from 'better-sqlite3';
import type { AppliedMigrationRecord, MigrationDefinition } from './types.js';

export function ensureMigrationsTable(db: Database.Database): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      version INTEGER PRIMARY KEY,
      name TEXT NOT NULL,
      applied_at INTEGER NOT NULL
    );
  `);
}

export function getAppliedMigrations(db: Database.Database): AppliedMigrationRecord[] {
  ensureMigrationsTable(db);
  const rows = db
    .prepare('SELECT version, name, applied_at FROM schema_migrations ORDER BY version ASC')
    .all() as AppliedMigrationRecord[];
  return rows;
}

export function runMigrations(
  db: Database.Database,
  migrations: MigrationDefinition[],
): { appliedCount: number; currentVersion: number } {
  ensureMigrationsTable(db);

  const appliedRows = getAppliedMigrations(db);
  const appliedVersions = new Set(appliedRows.map((r) => r.version));

  // Sort migrations in ascending order
  const sorted = [...migrations].sort((a, b) => a.version - b.version);

  let appliedCount = 0;

  for (const migration of sorted) {
    if (appliedVersions.has(migration.version)) {
      continue;
    }

    // Execute migration inside a transaction
    const executeMigrationTx = db.transaction(() => {
      migration.up(db);
      db.prepare('INSERT INTO schema_migrations (version, name, applied_at) VALUES (?, ?, ?);').run(
        migration.version,
        migration.name,
        Date.now(),
      );
    });

    executeMigrationTx();
    appliedCount++;
  }

  const latest = getAppliedMigrations(db);
  const currentVersion = latest.length > 0 ? Math.max(...latest.map((r) => r.version)) : 0;

  return {
    appliedCount,
    currentVersion,
  };
}
