# DATABASE_DESIGN.md — Persistence & Schema Architecture

## 1. Storage Architecture Overview

Per **ADR-007**, **Forge IDE** stores all structured databases, search indexes, checkpoint blobs, and generated artifacts **out-of-repo** under OS user app data (`%APPDATA%\ForgeIDE\` on Windows, `~/Library/Application Support/ForgeIDE/` on macOS, `~/.local/share/forge-ide/` on Linux) so project repositories stay completely clean.

```text
%APPDATA%/ForgeIDE/
├── state/
│   ├── global.db                  # Cross-workspace settings, workspace registry, providers, opaque secret_refs
│   └── vault.json                 # Main-owned safeStorage encrypted ciphertext blobs (NOT opened by daemon)
├── logs/
│   └── daemon-YYYY-MM-DD.log      # Rotating structured JSON logs (redacted)
└── workspaces/
    └── <workspace_id>/            # SHA-256(canonical_root_path)[0..16] + slug
        ├── workspace.db           # Runs, plans, messages, tools, approvals, artifacts, index, checkpoints
        ├── blobs/                 # Zlib-compressed content-addressed pre-edit snapshots (<sha256[0..2]>/<sha256>)
        └── artifacts/             # <run_id>/<artifact_id>.{md,png,diff,json,txt}
```

### Engine & Concurrency Rules (`better-sqlite3`)
Every SQLite connection executes on open:
```sql
PRAGMA journal_mode = WAL;
PRAGMA synchronous = NORMAL;
PRAGMA foreign_keys = ON;
PRAGMA busy_timeout = 5000;
PRAGMA temp_store = MEMORY;
```
- Writes within `forge-daemon` execute synchronously inside explicit `db.transaction(...)` blocks via a single writer connection per DB file (preventing `SQLITE_BUSY` contention).
- Read-heavy retrieval queries may use short transactions or read snapshots cleanly under WAL without blocking writers.

---

## 2. Global Database Schema (`global.db`)

```sql
CREATE TABLE IF NOT EXISTS schema_migrations (
  version INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  applied_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS workspaces (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  root_path TEXT NOT NULL UNIQUE,
  vcs_type TEXT NOT NULL DEFAULT 'none', -- 'git' | 'none'
  permission_mode TEXT NOT NULL DEFAULT 'standard', -- 'strict' | 'standard' | 'trusted'
  last_opened_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS settings (
  scope TEXT NOT NULL,           -- 'global' | 'workspace:<id>'
  key TEXT NOT NULL,
  value_json TEXT NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (scope, key)
);

CREATE TABLE IF NOT EXISTS model_providers (
  id TEXT PRIMARY KEY,
  provider_type TEXT NOT NULL,   -- 'anthropic' | 'openai' | 'gemini' | 'openai_compatible'
  display_name TEXT NOT NULL,
  base_url TEXT,
  secret_ref TEXT,               -- Key inside encrypted OS safeStorage vault; NEVER raw API key
  enabled INTEGER NOT NULL DEFAULT 1,
  config_json TEXT NOT NULL DEFAULT '{}',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS model_profiles (
  id TEXT PRIMARY KEY,           -- e.g. 'planner', 'coder', 'fast', 'embedding'
  provider_id TEXT NOT NULL REFERENCES model_providers(id) ON DELETE CASCADE,
  model_name TEXT NOT NULL,
  context_window INTEGER NOT NULL,
  max_output_tokens INTEGER NOT NULL,
  supports_tools INTEGER NOT NULL DEFAULT 1,
  supports_vision INTEGER NOT NULL DEFAULT 0,
  supports_reasoning INTEGER NOT NULL DEFAULT 0,
  input_cost_per_1m REAL NOT NULL DEFAULT 0,
  output_cost_per_1m REAL NOT NULL DEFAULT 0,
  options_json TEXT NOT NULL DEFAULT '{}'
);

-- Encrypted secret ciphertexts are NOT stored in global.db (Wave 0 AUD-003):
-- Electron Main VaultService owns %APPDATA%/ForgeIDE/state/vault.json exclusively via OS safeStorage.
-- Daemon resolves secrets solely in-memory via ISecretResolver (host.secret.resolve).

CREATE TABLE IF NOT EXISTS mcp_servers (
  id TEXT PRIMARY KEY,
  scope TEXT NOT NULL,           -- 'global' | 'workspace:<id>'
  name TEXT NOT NULL,
  transport TEXT NOT NULL,       -- 'stdio' | 'http'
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
```

---

## 3. Per-Workspace Database Schema (`workspace.db`)

### 3.1 Conversations, Multi-Agent Runs & Plans
```sql
CREATE TABLE IF NOT EXISTS schema_migrations (
  version INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  applied_at INTEGER NOT NULL
);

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
  role TEXT NOT NULL DEFAULT 'coordinator', -- 'coordinator' | 'researcher' | 'implementer' | 'reviewer' | 'browser_tester'
  status TEXT NOT NULL CHECK (status IN ('idle','planning','awaiting_approval','executing','verifying','paused','waiting_on_human','completed','failed','cancelled')),
  previous_status TEXT CHECK (previous_status IS NULL OR previous_status IN ('idle','planning','awaiting_approval','executing','verifying','paused','waiting_on_human','completed','failed','cancelled')), -- Wave 0 DTO compatibility (AUD-005)
  active_plan_step_id TEXT,      -- Wave 0 DTO compatibility (AUD-005): active plan_steps.id at pause/interrupt
  model_profile_id TEXT NOT NULL,
  isolation_mode TEXT NOT NULL DEFAULT 'shared_read', -- 'shared_read'|'git_worktree'|'file_lock'|'primary'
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
  status TEXT NOT NULL,          -- 'draft'|'awaiting_approval'|'approved'|'executing'|'completed'|'superseded'
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS plan_steps (
  id TEXT PRIMARY KEY,
  plan_id TEXT NOT NULL REFERENCES plans(id) ON DELETE CASCADE,
  ordinal INTEGER NOT NULL,
  title TEXT NOT NULL,
  description TEXT NOT NULL,
  status TEXT NOT NULL,          -- 'pending'|'in_progress'|'completed'|'failed'|'skipped'|'blocked'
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
```

### 3.2 Messages, Tool Invocations, Approvals & Usage
```sql
CREATE TABLE IF NOT EXISTS messages (
  id TEXT PRIMARY KEY,
  thread_id TEXT NOT NULL REFERENCES agent_threads(id) ON DELETE CASCADE,
  run_id TEXT REFERENCES agent_runs(id) ON DELETE SET NULL,
  seq INTEGER NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('user','assistant','system','tool','compaction_summary')),
  content_json TEXT NOT NULL,    -- JSON array of MessageContentBlock (text, reasoning_summary, tool_use, tool_result, compaction_summary) matching MessageDto in API_SPECIFICATION.md §3.2
  is_compacted INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_messages_thread_seq ON messages(thread_id, seq ASC);

CREATE TABLE IF NOT EXISTS tool_invocations (
  id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL REFERENCES agent_runs(id) ON DELETE CASCADE,
  message_id TEXT REFERENCES messages(id) ON DELETE SET NULL,
  tool_name TEXT NOT NULL,
  permission_tier TEXT NOT NULL,
  args_json TEXT NOT NULL,
  status TEXT NOT NULL,          -- 'pending_approval'|'running'|'succeeded'|'failed'|'denied'|'cancelled'
  result_summary TEXT,
  offloaded_artifact_id TEXT,
  duration_ms INTEGER,
  error_text TEXT,
  created_at INTEGER NOT NULL,
  completed_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_tools_run ON tool_invocations(run_id, created_at ASC);

CREATE TABLE IF NOT EXISTS approval_requests (
  id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL REFERENCES agent_runs(id) ON DELETE CASCADE,
  tool_invocation_id TEXT REFERENCES tool_invocations(id) ON DELETE CASCADE,
  plan_id TEXT REFERENCES plans(id) ON DELETE CASCADE,
  category TEXT NOT NULL,        -- 'plan'|'file_write'|'command_exec'|'browser_nav'|'destructive'|'human_handoff'
  title TEXT NOT NULL,
  detail_json TEXT NOT NULL,
  decision TEXT NOT NULL DEFAULT 'pending', -- 'pending'|'approved_once'|'approved_session'|'denied'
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
```

### 3.3 Artifacts & Reversible File Checkpoints
```sql
CREATE TABLE IF NOT EXISTS artifacts (
  id TEXT PRIMARY KEY,
  thread_id TEXT NOT NULL REFERENCES agent_threads(id) ON DELETE CASCADE,
  run_id TEXT NOT NULL REFERENCES agent_runs(id) ON DELETE CASCADE,
  type TEXT NOT NULL,            -- 'implementation_plan'|'task_list'|'screenshot'|'walkthrough'|'test_report'|'diff_summary'|'execution_report'|'tool_output'
  title TEXT NOT NULL,
  mime_type TEXT NOT NULL,
  file_path TEXT NOT NULL,       -- Relative to workspace artifacts directory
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
  status TEXT NOT NULL DEFAULT 'active', -- 'active'|'reverted'
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS checkpoint_files (
  id TEXT PRIMARY KEY,
  checkpoint_id TEXT NOT NULL REFERENCES checkpoints(id) ON DELETE CASCADE,
  relative_path TEXT NOT NULL,
  existed_before INTEGER NOT NULL, -- 0 if created newly by agent
  before_sha256 TEXT,              -- NULL if did not exist before
  after_sha256 TEXT,               -- NULL if deleted by agent
  UNIQUE(checkpoint_id, relative_path)
);
```

### 3.4 Terminal, Browser & Security Audit Tables
```sql
CREATE TABLE IF NOT EXISTS terminal_sessions (
  id TEXT PRIMARY KEY,
  owner TEXT NOT NULL,           -- 'user'|'agent'
  run_id TEXT REFERENCES agent_runs(id) ON DELETE SET NULL,
  shell TEXT NOT NULL,
  cwd TEXT NOT NULL,
  status TEXT NOT NULL,          -- 'active'|'exited'|'killed'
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
  driver_type TEXT NOT NULL,     -- 'electron_view'|'playwright_headless'
  current_url TEXT,
  status TEXT NOT NULL,          -- 'active'|'waiting_on_human'|'closed'
  created_at INTEGER NOT NULL,
  closed_at INTEGER
);

CREATE TABLE IF NOT EXISTS audit_logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  actor TEXT NOT NULL,           -- 'user'|'agent:<runId>'|'system'
  action TEXT NOT NULL,          -- 'file.write'|'file.delete'|'cmd.exec'|'browser.nav'|'approval.decide'|'checkpoint.revert'
  target TEXT NOT NULL,
  outcome TEXT NOT NULL,         -- 'allowed'|'denied'|'succeeded'|'failed'
  detail_json TEXT NOT NULL DEFAULT '{}',
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_audit_time ON audit_logs(created_at DESC);
```

### 3.5 Codebase Index, Symbols, FTS5 & Vector Embeddings
```sql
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
  kind TEXT NOT NULL,            -- 'function'|'class'|'method'|'interface'|'type'|'variable'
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

-- Full-text lexical index synchronized by Persistence repository inside file index transactions
CREATE VIRTUAL TABLE IF NOT EXISTS chunks_fts USING fts5(
  relative_path,
  symbol_name,
  content,
  content_rowid='id',
  tokenize='unicode61 tokenchars ''_'''
);

CREATE TABLE IF NOT EXISTS chunk_embeddings (
  chunk_id INTEGER PRIMARY KEY REFERENCES code_chunks(id) ON DELETE CASCADE,
  model_id TEXT NOT NULL,
  dimensions INTEGER NOT NULL,
  vector_f32 BLOB NOT NULL       -- Raw IEEE-754 Float32Array little-endian bytes
);
```

---

## 4. Retention, Garbage Collection & Backup Policy

1. **Checkpoint Blob GC**: Retain last `30` active checkpoints per workspace or max `500 MB` blob cache; delete unreferenced SHA-256 blobs via reference-count sweep on startup/idle.
2. **Artifact Retention**: Keep user-facing artifacts (`implementation_plan`, `walkthrough`, `screenshot`, `test_report`) indefinitely until thread deletion; prune ephemeral `tool_output` offloaded artifacts older than 30 days.
3. **Audit Logs**: Append-only during normal runtime; optional user-initiated export or age pruning (`>180 days`) in Settings.
4. **Pre-Migration Backup**: Before applying any schema migration `v(N) -> v(N+1)`, copy `<name>.db` to `<name>.db.bak-vN` automatically and retain the latest 2 backups.
