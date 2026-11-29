import type { MigrationDefinition } from '../types.js';

export const globalMigrationV1: MigrationDefinition = {
  version: 1,
  name: 'global_initial_schema',
  up: (db) => {
    db.exec(`
      CREATE TABLE IF NOT EXISTS workspaces (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        root_path TEXT NOT NULL UNIQUE,
        vcs_type TEXT NOT NULL DEFAULT 'none',
        permission_mode TEXT NOT NULL DEFAULT 'standard',
        last_opened_at INTEGER NOT NULL,
        created_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS settings (
        scope TEXT NOT NULL,
        key TEXT NOT NULL,
        value_json TEXT NOT NULL,
        updated_at INTEGER NOT NULL,
        PRIMARY KEY (scope, key)
      );

      CREATE TABLE IF NOT EXISTS model_providers (
        id TEXT PRIMARY KEY,
        provider_type TEXT NOT NULL CHECK (provider_type IN ('anthropic','openai','gemini','openai_compatible')),
        display_name TEXT NOT NULL,
        base_url TEXT,
        secret_ref TEXT,
        enabled INTEGER NOT NULL DEFAULT 1,
        config_json TEXT NOT NULL DEFAULT '{}',
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS model_profiles (
        id TEXT PRIMARY KEY,
        provider_id TEXT NOT NULL REFERENCES model_providers(id) ON DELETE CASCADE,
        model_name TEXT NOT NULL,
        context_window INTEGER NOT NULL CHECK (context_window > 0),
        max_output_tokens INTEGER NOT NULL CHECK (max_output_tokens > 0 AND max_output_tokens <= context_window),
        supports_tools INTEGER NOT NULL DEFAULT 1,
        supports_vision INTEGER NOT NULL DEFAULT 0,
        supports_reasoning INTEGER NOT NULL DEFAULT 0,
        supports_embeddings INTEGER NOT NULL DEFAULT 0,
        fallback_profile_id TEXT REFERENCES model_profiles(id) ON DELETE SET NULL,
        input_cost_per_1m REAL NOT NULL DEFAULT 0 CHECK (input_cost_per_1m >= 0),
        output_cost_per_1m REAL NOT NULL DEFAULT 0 CHECK (output_cost_per_1m >= 0),
        options_json TEXT NOT NULL DEFAULT '{}',
        CHECK (fallback_profile_id IS NULL OR fallback_profile_id != id)
      );

      CREATE TABLE IF NOT EXISTS role_assignments (
        role TEXT PRIMARY KEY CHECK (role IN ('planner', 'coder', 'fast', 'embedding')),
        profile_id TEXT NOT NULL REFERENCES model_profiles(id) ON DELETE CASCADE,
        updated_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS mcp_servers (
        id TEXT PRIMARY KEY,
        scope TEXT NOT NULL,
        name TEXT NOT NULL,
        transport TEXT NOT NULL,
        command_or_url TEXT NOT NULL,
        args_json TEXT NOT NULL DEFAULT '[]',
        env_refs_json TEXT NOT NULL DEFAULT '{}',
        enabled INTEGER NOT NULL DEFAULT 1,
        created_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS installed_extensions (
        id TEXT PRIMARY KEY,
        version TEXT NOT NULL,
        manifest_json TEXT NOT NULL,
        granted_permissions_json TEXT NOT NULL,
        install_path TEXT NOT NULL,
        enabled INTEGER NOT NULL DEFAULT 1,
        installed_at INTEGER NOT NULL
      );
    `);
  },
};

export const GLOBAL_MIGRATIONS: MigrationDefinition[] = [globalMigrationV1];
