import Database from 'better-sqlite3';
import fs from 'node:fs';
import path from 'node:path';

export interface DatabaseConnectionOptions {
  readonly?: boolean;
  fileMustExist?: boolean;
  timeout?: number;
  verbose?: (message?: unknown, ...additionalArgs: unknown[]) => void;
}

export const SQLITE_PRAGMAS = [
  'PRAGMA journal_mode = WAL;',
  'PRAGMA synchronous = NORMAL;',
  'PRAGMA foreign_keys = ON;',
  'PRAGMA busy_timeout = 5000;',
  'PRAGMA temp_store = MEMORY;',
] as const;

/**
 * Creates and configures a SQLite connection using better-sqlite3 with
 * Forge IDE standard concurrency, journaling, and foreign-key pragmas.
 */
export function openSqliteDatabase(
  dbPath: string,
  options: DatabaseConnectionOptions = {},
): Database.Database {
  if (dbPath !== ':memory:') {
    const dir = path.dirname(dbPath);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
  }

  const db = new Database(dbPath, {
    readonly: options.readonly ?? false,
    fileMustExist: options.fileMustExist ?? false,
    timeout: options.timeout ?? 5000,
    verbose: options.verbose,
  });

  // Apply mandatory Forge IDE pragmas
  for (const pragma of SQLITE_PRAGMAS) {
    db.pragma(pragma.replace('PRAGMA ', '').replace(';', ''));
  }

  return db;
}
