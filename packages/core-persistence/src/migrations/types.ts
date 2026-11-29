import type Database from 'better-sqlite3';

export interface MigrationDefinition {
  version: number;
  name: string;
  up: (db: Database.Database) => void;
}

export interface AppliedMigrationRecord {
  version: number;
  name: string;
  applied_at: number;
}
