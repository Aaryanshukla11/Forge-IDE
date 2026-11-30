import type { MigrationDefinition } from '../types.js';
import { workspaceMigrationV2 } from './v2.js';

export const workspaceMigrationV1: MigrationDefinition = {
  version: 1,
  name: 'workspace_initial_schema',
  up: (db) => {
    db.exec(`
      CREATE TABLE IF NOT EXISTS agent_threads (
        id TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        archived INTEGER NOT NULL DEFAULT 0
      );

      CREATE TABLE IF NOT EXISTS agent_runs (
        id TEXT PRIMARY KEY,
        thread_id TEXT NOT NULL REFERENCES agent_threads(id) ON DELETE CASCADE,
        parent_run_id TEXT REFERENCES agent_runs(id) ON DELETE SET NULL,
        role TEXT NOT NULL DEFAULT 'coordinator',
        status TEXT NOT NULL CHECK (status IN ('idle','planning','awaiting_approval','executing','verifying','paused','waiting_on_human','completed','failed','cancelled')),
        previous_status TEXT CHECK (previous_status IS NULL OR previous_status IN ('idle','planning','awaiting_approval','executing','verifying','paused','waiting_on_human','completed','failed','cancelled')),
        active_plan_step_id TEXT,
        model_profile_id TEXT NOT NULL,
        isolation_mode TEXT NOT NULL DEFAULT 'shared_read',
        worktree_path TEXT,
        worktree_branch TEXT,
        prompt_summary TEXT NOT NULL,
        max_steps INTEGER NOT NULL DEFAULT 50,
        current_step INTEGER NOT NULL DEFAULT 0,
        token_budget INTEGER,
        error_code TEXT,
        error_message TEXT,
        started_at INTEGER NOT NULL,
        ended_at INTEGER
      );
      CREATE INDEX IF NOT EXISTS idx_runs_thread ON agent_runs(thread_id, started_at DESC);
      CREATE INDEX IF NOT EXISTS idx_runs_status ON agent_runs(status);

      CREATE TABLE IF NOT EXISTS plans (
        id TEXT PRIMARY KEY,
        run_id TEXT NOT NULL REFERENCES agent_runs(id) ON DELETE CASCADE,
        version INTEGER NOT NULL DEFAULT 1,
        title TEXT NOT NULL,
        goal TEXT NOT NULL,
        status TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS plan_steps (
        id TEXT PRIMARY KEY,
        plan_id TEXT NOT NULL REFERENCES plans(id) ON DELETE CASCADE,
        ordinal INTEGER NOT NULL,
        title TEXT NOT NULL,
        description TEXT NOT NULL,
        status TEXT NOT NULL,
        assigned_run_id TEXT REFERENCES agent_runs(id) ON DELETE SET NULL,
        verification_criteria TEXT,
        started_at INTEGER,
        completed_at INTEGER
      );

      CREATE TABLE IF NOT EXISTS plan_step_dependencies (
        step_id TEXT NOT NULL REFERENCES plan_steps(id) ON DELETE CASCADE,
        depends_on_step_id TEXT NOT NULL REFERENCES plan_steps(id) ON DELETE CASCADE,
        PRIMARY KEY (step_id, depends_on_step_id),
        CHECK (step_id != depends_on_step_id)
      );

      CREATE TABLE IF NOT EXISTS messages (
        id TEXT PRIMARY KEY,
        thread_id TEXT NOT NULL REFERENCES agent_threads(id) ON DELETE CASCADE,
        run_id TEXT REFERENCES agent_runs(id) ON DELETE SET NULL,
        seq INTEGER NOT NULL CHECK (seq >= 0),
        role TEXT NOT NULL CHECK (role IN ('user','assistant','system','tool','compaction_summary')),
        content_json TEXT NOT NULL,
        is_compacted INTEGER NOT NULL DEFAULT 0,
        created_at INTEGER NOT NULL,
        UNIQUE(thread_id, seq)
      );
      CREATE INDEX IF NOT EXISTS idx_messages_thread_seq ON messages(thread_id, seq ASC);

      CREATE TABLE IF NOT EXISTS compaction_snapshots (
        id TEXT PRIMARY KEY,
        thread_id TEXT NOT NULL REFERENCES agent_threads(id) ON DELETE CASCADE,
        run_id TEXT REFERENCES agent_runs(id) ON DELETE SET NULL,
        up_to_seq INTEGER NOT NULL CHECK (up_to_seq >= 0),
        summary_message_id TEXT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
        summary_text TEXT NOT NULL,
        token_count_before INTEGER CHECK (token_count_before IS NULL OR token_count_before >= 0),
        token_count_after INTEGER CHECK (token_count_after IS NULL OR token_count_after >= 0),
        created_at INTEGER NOT NULL,
        UNIQUE(thread_id, up_to_seq)
      );
      CREATE INDEX IF NOT EXISTS idx_compaction_thread_seq ON compaction_snapshots(thread_id, up_to_seq DESC);

      CREATE TABLE IF NOT EXISTS daemon_recovery_runs (
        id TEXT PRIMARY KEY,
        workspace_boot_token TEXT NOT NULL,
        stage TEXT NOT NULL CHECK (stage IN (
          'os_probe_pending',
          'db_reconcile_pending',
          'thread_repair_pending',
          'completed'
        )),
        os_cleanup_summary_json TEXT NOT NULL DEFAULT '{}',
        started_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        completed_at INTEGER
      );

      CREATE TABLE IF NOT EXISTS tool_invocations (
        id TEXT PRIMARY KEY,
        run_id TEXT NOT NULL REFERENCES agent_runs(id) ON DELETE CASCADE,
        message_id TEXT REFERENCES messages(id) ON DELETE SET NULL,
        tool_name TEXT NOT NULL,
        permission_tier TEXT NOT NULL,
        args_json TEXT NOT NULL,
        idempotency_class TEXT NOT NULL DEFAULT 'non_idempotent' CHECK (idempotency_class IN ('idempotent','non_idempotent')),
        status TEXT NOT NULL CHECK (status IN ('pending_approval','running','succeeded','failed','denied','cancelled','interrupted')),
        side_effect_uncertainty TEXT NOT NULL DEFAULT 'none' CHECK (side_effect_uncertainty IN ('none','indeterminate','confirmed_clean','confirmed_mutated')),
        termination_state TEXT NOT NULL DEFAULT 'not_applicable' CHECK (termination_state IN ('not_applicable','forge_kill_confirmed','terminated_unattributed','unconfirmed_orphan','pid_reused_detected')),
        recovered_by_recovery_id TEXT REFERENCES daemon_recovery_runs(id) ON DELETE SET NULL,
        result_summary TEXT,
        offloaded_artifact_id TEXT,
        duration_ms INTEGER,
        error_text TEXT,
        created_at INTEGER NOT NULL,
        completed_at INTEGER
      );
      CREATE INDEX IF NOT EXISTS idx_tools_run ON tool_invocations(run_id, created_at ASC);
      CREATE INDEX IF NOT EXISTS idx_tools_status ON tool_invocations(status);

      CREATE TABLE IF NOT EXISTS approval_requests (
        id TEXT PRIMARY KEY,
        run_id TEXT NOT NULL REFERENCES agent_runs(id) ON DELETE CASCADE,
        tool_invocation_id TEXT REFERENCES tool_invocations(id) ON DELETE CASCADE,
        plan_id TEXT REFERENCES plans(id) ON DELETE CASCADE,
        category TEXT NOT NULL,
        title TEXT NOT NULL,
        detail_json TEXT NOT NULL,
        decision TEXT NOT NULL DEFAULT 'pending',
        user_comment TEXT,
        created_at INTEGER NOT NULL,
        decided_at INTEGER
      );
      CREATE INDEX IF NOT EXISTS idx_approvals_pending ON approval_requests(decision, created_at);

      CREATE TABLE IF NOT EXISTS token_usage_ledger (
        id TEXT PRIMARY KEY,
        run_id TEXT NOT NULL REFERENCES agent_runs(id) ON DELETE CASCADE,
        provider_id TEXT NOT NULL,
        model_name TEXT NOT NULL,
        input_tokens INTEGER NOT NULL DEFAULT 0,
        output_tokens INTEGER NOT NULL DEFAULT 0,
        cache_read_tokens INTEGER NOT NULL DEFAULT 0,
        cache_write_tokens INTEGER NOT NULL DEFAULT 0,
        reasoning_tokens INTEGER NOT NULL DEFAULT 0,
        estimated_cost_usd REAL NOT NULL DEFAULT 0,
        created_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS artifacts (
        id TEXT PRIMARY KEY,
        thread_id TEXT NOT NULL REFERENCES agent_threads(id) ON DELETE CASCADE,
        run_id TEXT NOT NULL REFERENCES agent_runs(id) ON DELETE CASCADE,
        type TEXT NOT NULL,
        title TEXT NOT NULL,
        mime_type TEXT NOT NULL,
        file_path TEXT NOT NULL,
        sha256 TEXT NOT NULL,
        byte_size INTEGER NOT NULL,
        metadata_json TEXT NOT NULL DEFAULT '{}',
        created_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_artifacts_run ON artifacts(run_id, created_at DESC);

      CREATE TABLE IF NOT EXISTS checkpoints (
        id TEXT PRIMARY KEY,
        run_id TEXT NOT NULL REFERENCES agent_runs(id) ON DELETE CASCADE,
        step_index INTEGER NOT NULL,
        label TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'active',
        created_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS checkpoint_files (
        id TEXT PRIMARY KEY,
        checkpoint_id TEXT NOT NULL REFERENCES checkpoints(id) ON DELETE CASCADE,
        relative_path TEXT NOT NULL,
        existed_before INTEGER NOT NULL,
        before_sha256 TEXT,
        after_sha256 TEXT,
        UNIQUE(checkpoint_id, relative_path)
      );

      CREATE TABLE IF NOT EXISTS terminal_sessions (
        id TEXT PRIMARY KEY,
        owner TEXT NOT NULL,
        run_id TEXT REFERENCES agent_runs(id) ON DELETE SET NULL,
        shell TEXT NOT NULL,
        cwd TEXT NOT NULL,
        pid INTEGER,
        process_start_time_ms INTEGER,
        status TEXT NOT NULL CHECK (status IN ('active','exited','killed','unconfirmed_orphan')),
        termination_state TEXT NOT NULL DEFAULT 'not_applicable' CHECK (termination_state IN ('not_applicable','forge_kill_confirmed','terminated_unattributed','unconfirmed_orphan','pid_reused_detected')),
        exit_code INTEGER,
        created_at INTEGER NOT NULL,
        ended_at INTEGER
      );

      CREATE TABLE IF NOT EXISTS command_executions (
        id TEXT PRIMARY KEY,
        terminal_session_id TEXT REFERENCES terminal_sessions(id) ON DELETE SET NULL,
        run_id TEXT REFERENCES agent_runs(id) ON DELETE SET NULL,
        command_redacted TEXT NOT NULL,
        cwd TEXT NOT NULL,
        policy_decision TEXT NOT NULL,
        pid INTEGER,
        process_start_time_ms INTEGER,
        termination_state TEXT NOT NULL DEFAULT 'not_applicable' CHECK (termination_state IN ('not_applicable','forge_kill_confirmed','terminated_unattributed','unconfirmed_orphan','pid_reused_detected')),
        exit_code INTEGER,
        timed_out INTEGER NOT NULL DEFAULT 0,
        duration_ms INTEGER,
        output_artifact_id TEXT REFERENCES artifacts(id) ON DELETE SET NULL,
        started_at INTEGER NOT NULL,
        ended_at INTEGER
      );

      CREATE TABLE IF NOT EXISTS browser_sessions (
        id TEXT PRIMARY KEY,
        run_id TEXT REFERENCES agent_runs(id) ON DELETE SET NULL,
        driver_type TEXT NOT NULL,
        current_url TEXT,
        status TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        closed_at INTEGER
      );

      CREATE TABLE IF NOT EXISTS audit_logs (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        run_id TEXT REFERENCES agent_runs(id) ON DELETE SET NULL,
        approval_id TEXT REFERENCES approval_requests(id) ON DELETE SET NULL,
        actor TEXT NOT NULL,
        action TEXT NOT NULL,
        target TEXT NOT NULL,
        outcome TEXT NOT NULL CHECK (outcome IN ('allowed','denied','succeeded','failed')),
        detail_json TEXT NOT NULL DEFAULT '{}',
        created_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_audit_time ON audit_logs(created_at DESC, id DESC);
      CREATE INDEX IF NOT EXISTS idx_audit_run ON audit_logs(run_id, created_at DESC, id DESC);
      CREATE INDEX IF NOT EXISTS idx_audit_approval ON audit_logs(approval_id);

      CREATE TABLE IF NOT EXISTS protected_manifest_baselines (
        relative_path TEXT PRIMARY KEY,
        baseline_sha256 TEXT,
        observed_sha256 TEXT,
        state TEXT NOT NULL DEFAULT 'clean' CHECK (state IN ('clean','drift_detected','pending_reconciliation')),
        detected_by TEXT CHECK (detected_by IS NULL OR detected_by IN ('pre_exec_hash','post_exec_hash','watcher','user_save','approved_tool')),
        last_run_id TEXT REFERENCES agent_runs(id) ON DELETE SET NULL,
        updated_at INTEGER NOT NULL
      );

      -- Project script trust: repository-controlled script execution trust (separated from file-integrity baselines)
      -- NOTE: No cross-database foreign key to workspaces(id). workspace_id is stored as a scoped plain string identifier.
      -- NOTE: trust_state has NO DEFAULT 'trusted'. Trust must be explicitly granted and persisted.
      CREATE TABLE IF NOT EXISTS project_script_trust (
        id TEXT PRIMARY KEY,
        workspace_id TEXT NOT NULL,
        script_scope TEXT NOT NULL,
        script_target TEXT NOT NULL,
        defining_file TEXT NOT NULL,
        defining_file_sha256 TEXT NOT NULL,
        config_dependencies_json TEXT NOT NULL DEFAULT '[]',
        trust_state TEXT NOT NULL CHECK (trust_state IN ('trusted','revoked','invalidated_drift')),
        trusted_by TEXT NOT NULL CHECK (trusted_by IN ('user_explicit_dialog','user_approval_gate')),
        approval_id TEXT REFERENCES approval_requests(id) ON DELETE SET NULL,
        created_at INTEGER NOT NULL,
        invalidated_at INTEGER,
        invalidation_reason TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_script_trust_ws ON project_script_trust(workspace_id, script_scope, trust_state);

      CREATE TABLE IF NOT EXISTS indexed_files (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        relative_path TEXT NOT NULL UNIQUE,
        language TEXT NOT NULL,
        byte_size INTEGER NOT NULL,
        mtime_ms INTEGER NOT NULL,
        sha256 TEXT NOT NULL,
        indexed_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS code_symbols (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        file_id INTEGER NOT NULL REFERENCES indexed_files(id) ON DELETE CASCADE,
        name TEXT NOT NULL,
        kind TEXT NOT NULL,
        start_line INTEGER NOT NULL,
        end_line INTEGER NOT NULL,
        signature TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_symbols_name ON code_symbols(name);
      CREATE INDEX IF NOT EXISTS idx_symbols_file ON code_symbols(file_id);

      CREATE TABLE IF NOT EXISTS code_chunks (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        file_id INTEGER NOT NULL REFERENCES indexed_files(id) ON DELETE CASCADE,
        chunk_index INTEGER NOT NULL,
        start_line INTEGER NOT NULL,
        end_line INTEGER NOT NULL,
        symbol_name TEXT,
        content TEXT NOT NULL,
        content_sha256 TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_chunks_file ON code_chunks(file_id);

      CREATE VIRTUAL TABLE IF NOT EXISTS chunks_fts USING fts5(
        relative_path,
        symbol_name,
        content,
        tokenize='unicode61 tokenchars ''_'''
      );

      CREATE TABLE IF NOT EXISTS chunk_embeddings (
        chunk_id INTEGER PRIMARY KEY REFERENCES code_chunks(id) ON DELETE CASCADE,
        model_id TEXT NOT NULL,
        dimensions INTEGER NOT NULL,
        vector_f32 BLOB NOT NULL
      );
    `);
  },
};

export const WORKSPACE_MIGRATIONS: MigrationDefinition[] = [
  workspaceMigrationV1,
  workspaceMigrationV2,
];
