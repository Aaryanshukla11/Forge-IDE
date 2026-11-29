# SYSTEM_ARCHITECTURE.md — Authoritative System Architecture

## 1. High-Level Topology & Monorepo Structure

**Forge IDE** follows a **decoupled 3-tier local desktop architecture**:

```text
+-------------------------------------------------------------------+
|                   ELECTRON DESKTOP SHELL (apps/desktop)           |
|  +---------------------------+   +-----------------------------+  |
|  | Main Process              |   | Renderer Process (apps/ui)  |  |
|  | - Window / Menu Lifecycle |<->| - Workbench (Monaco/xterm)  |  |
|  | - safeStorage Key Vault   |IPC| - Agent Manager             |  |
|  | - WebContentsView Browser |   | - Artifact & Diff Review    |  |
|  | - Daemon Supervisor       |   +-----------------------------+  |
|  +-------------+-------------+                                    |
+----------------|--------------------------------------------------+
                 | Named Pipe (\\.\pipe\forge-ide-*) / UDS (Win32 DACL / 0600)
                 | NDJSON (<=16 MiB) JSON-RPC 2.0 + stdin Token + HMAC Proof
+----------------v--------------------------------------------------+
|                 LOCAL CORE DAEMON (apps/daemon)                   |
|  +--------------------+  +-------------------+  +--------------+  |
|  | core-agent         |  | core-models       |  | core-tools   |  |
|  | - State Machine    |->| - ModelGateway    |  | - Registry   |  |
|  | - Planner & DAG    |  | - Provider Adptrs |  | - MCP Bridge |  |
|  | - Multi-Agent Orch |  | - Cost/Token Trk  |  +------+-------+  |
|  +---------+----------+  +-------------------+         |          |
|            |                                           v          |
|  +---------v-------------------------------------------+-------+  |
|  | core-security (PathGuard, CommandPolicy, Approval, Redactor)|  |
|  +----+------------------+------------------+-------------+----+  |
|       |                  |                  |             |       |
|  +----v-----+     +------v-----+     +------v-----+  +----v----+  |
|  |core-     |     |core-       |     |core-       |  |core-    |  |
|  |workspace |     |terminal    |     |browser     |  |persist  |  |
|  |(Git/Idx) |     |(node-pty)  |     |(CDP/PW)    |  |(SQLite) |  |
|  +----------+     +------------+     +------------+  +---------+  |
+-------------------------------------------------------------------+
        |                                     |
        v                                     v
 [Workspace FS / Git]                [Extension Host / MCP Servers]
```

### Monorepo Workspace Layout (`pnpm` + Turborepo)
```text
forge-ide/
├── apps/
│   ├── desktop/              # Electron Main, Preload, WebContentsView manager, OS vault
│   ├── ui/                   # React 19 + Vite renderer (Workbench + Agent Manager + Browser UI)
│   └── daemon/               # Headless Node.js v22 core daemon entrypoint & RPC router
├── packages/
│   ├── protocol/             # Shared Zod schemas, JSON-RPC 2.0, IPC & streaming event contracts
│   ├── core-security/        # PathGuard, CommandPolicyEngine, ApprovalGate, SecretRedactor, Audit
│   ├── core-persistence/     # better-sqlite3 repositories, migrations, FTS5, vector blob store, artifacts
│   ├── core-models/          # IModelProvider, ModelGateway, Anthropic/OpenAI/Gemini/Compat, token/cost
│   ├── core-workspace/       # WorkspaceManager, Watcher, Ripgrep, TreeSitter AST, Hybrid Retriever, Git, Checkpoints
│   ├── core-terminal/        # PtySession (node-pty ConPTY), CommandExec, ring buffer, process-tree kill
│   ├── core-browser/         # IBrowserController, PlaywrightDriver, AXTree serializer, browser policy
│   ├── core-tools/           # ToolRegistry, built-in agent tools, MCP Client Bridge
│   ├── core-agent/           # AgentRuntime FSM, Planner/DAG Engine, MultiAgentOrchestrator, ContextAssembler
│   └── extension-host/       # Isolated worker/process host for plugins (Phase 8)
└── tests/
    ├── integration/          # Headless daemon + SQLite + ConPTY + mock-HTTP provider tests
    └── e2e/                  # Playwright _electron full desktop verification tests
```

---

## 2. Module Dependency Map (Strict Acyclic DAG)

Imports strictly follow downward layering (`eslint-plugin-import` / `boundaries` enforced):

- **Layer 0 (`packages/protocol`)**: Zero internal package dependencies (Zod only).
- **Layer 1 (`packages/core-security`, `packages/core-persistence`, `packages/core-models`)**: Depend only on `protocol` (plus `core-persistence` audit/repository interfaces).
- **Layer 2 (`packages/core-workspace`, `packages/core-terminal`, `packages/core-browser`)**: Depend on `protocol`, `core-security`, `core-persistence` (`core-workspace` optionally uses `core-models` embedding interface).
- **Layer 3 (`packages/core-tools`)**: Depends on `protocol`, `core-security`, `core-workspace`, `core-terminal`, `core-browser`, `core-persistence`.
- **Layer 4 (`packages/core-agent`)**: Depends on `protocol`, `core-models`, `core-tools`, `core-workspace`, `core-persistence`, `core-security`.
- **Layer 5 (`apps/daemon`, `apps/desktop`, `apps/ui`)**:
  - `apps/daemon` wires Layers 1–4 + `extension-host`.
  - `apps/desktop` depends ONLY on `protocol` (spawns `apps/daemon`, hosts `apps/ui` and `WebContentsView`).
  - `apps/ui` depends ONLY on `protocol` (zero Node/DB/FS dependencies).

---

## 3. Authoritative Subsystem Specifications

### 3.1 Desktop Application Shell (`apps/desktop`)
- **Responsibilities**: OS window lifecycle, native menus/shortcuts, single-instance lock, daemon process spawn/health/restart supervision, encrypted OS secret storage (`safeStorage`), IPC sanitization, and embedded `WebContentsView` hosting for the IDE browser pane.
- **Internal Components**:
  - `WindowManager`: Manages multi-window state, per-window `workspaceId` RPC subscriptions (`session.subscribe`), bounds persistence, and `BrowserWindow` security options.
  - `DaemonSupervisor`: Generates unpredictable pipe path (`\\.\pipe\forge-ide-<mainPid>-<128bitHex>` on Windows) and 256-bit `authToken`, spawns `forge-daemon` (dev: local `Node >=22.18.0 <23.0.0`; Phase 2/8 packaged builds: exact `22.y.z` SHA-256 verified `resources/bin/node.exe` via `extraResources`—never `ELECTRON_RUN_AS_NODE=1`, failing fast with an actionable UI banner if missing/unverified), passes `{ pipePath, authToken }` exclusively via anonymous `stdin` JSON line and closes `stdin` immediately (never CLI args or `env`), authenticates via `auth.hello` HMAC `serverProof`, monitors heartbeats, and drains on quit. Electron Main delegates `workspace.id` UUIDv4 minting strictly to `forge-daemon`.
  - `VaultService`: Wraps Electron `safeStorage.encryptString`/`decryptString` backed by Windows DPAPI / macOS Keychain / Linux Secret Service; owns `%APPDATA%/ForgeIDE/state/vault.json` exclusively (zero SQLite dependency, works offline from daemon), fulfills `host.secret.resolve`, and emits `vault.secretChanged` notifications when keys change or delete.
  - `BrowserViewHost`: Manages `WebContentsView` bounds synced to renderer placeholder rect, intercepts `webContents.debugger` (CDP 1.3), streams page events, and restricts window popups/navigation.
  - `PreloadBridge`: `contextBridge.exposeInMainWorld('forgeApi', ...)` exposing strictly allowlisted typed IPC channels (blocking `auth.*`/`host.*`).
- **Interfaces & Contracts**: Implements `IDesktopHostBridge` (handles `d2h:` reverse JSON-RPC requests from daemon strictly for `host.browser.*` and `host.secret.resolve`; folder dialogs are handled purely in Renderer → Main `ForgePreloadApi.window.openFolderDialog()`).
- **Dependencies**: `electron`, `packages/protocol`.
- **Data Flow**: Renderer UI Action → Preload IPC → Main Handler (validates window/sender) → `c2d:` Daemon JSON-RPC Request → `workspaceId`-filtered Daemon Event Stream → Main → Renderer `webContents.send`.
- **Failure Handling**: If `forge-daemon` crashes unexpectedly (`exitCode !== 0`), `DaemonSupervisor` notifies UI immediately ("Core service restarting..."), respawns daemon with exponential backoff (max 3 retries), and triggers run recovery (`'planning' | 'executing' | 'verifying'` → `'paused'`).
- **Security Boundaries**: `nodeIntegration: false`, `contextIsolation: true`, `sandbox: true`, `webSecurity: true`, strict CSP, zero `remote` module, zero external origins loaded in IDE workbench renderer.
- **Testing Requirements**: Playwright `_electron` tests verifying sandbox isolation, daemon respawn recovery, `WebContentsView` resize/attach, folder picker dialogs, and (in Phase 2/8 packaging) bundled exact `22.y.z` `node.exe` SHA-256 verification + launch dry run.

---

### 3.2 Frontend UI Workbench & Agent Manager (`apps/ui`)
- **Responsibilities**: Render dual-surface IDE experience (**Workbench** and **Agent Manager**), Monaco editors, split tab docks, project file tree, Git diff UI, `xterm.js` terminals, Command Palette, Artifact viewer, Approval dialogs, and Integrated Browser chrome.
- **Internal Components**:
  - `ShellRouter`: Top-level mode switch (`Workbench` | `Agent Manager` | `Settings`) + global Command Palette.
  - `DockLayoutEngine` (`dockview`): Persists split editor/panel layouts per workspace.
  - `EditorSurface`: Monaco multi-model buffer cache, dirty-file sync, side-by-side DiffEditor, go-to-line, inline diagnostics markers.
  - `AgentManagerView`: Left workspace/run sidebar, center live agent timeline (reasoning, tool cards, file diff summaries, terminal previews, plan DAG visualizer, approval banners), right contextual Inspector/Artifact drawer.
  - `TerminalPanel`: `xterm.js` instances bound by `sessionId` to daemon PTY streams (with WebGL renderer & resize debouncing).
  - `BrowserPaneChrome`: Native URL bar, back/forward/refresh, device viewport presets, DevTools toggle, "Take Control / Hand Back to Agent" banner, mounting rect synced to `BrowserViewHost`.
  - `RpcClientStore`: Batches high-frequency streaming deltas (`requestAnimationFrame` coalescing) into Zustand stores so 500+ tokens/sec never drops UI frames.
- **Interfaces & Contracts**: Consumes `window.forgeApi` (`packages/protocol` Zod types).
- **Dependencies**: `react`, `monaco-editor`, `@xterm/xterm`, `dockview`, `zustand`, `packages/protocol`.
- **Data Flow**: User inputs → React action → IPC RPC → Daemon; `workspaceId`-scoped Daemon notifications (`agent.message.delta`, `terminal.data`, `workspace.fs.changed`) → coalesced store update → virtualized UI render.
- **Failure Handling**: React ErrorBoundaries per major panel (Editor, Terminal, Agent Timeline, Browser Chrome) so a rendering bug in one artifact card never blanks the IDE; automatic RPC reconnect rehydrates active workspace & run snapshots.
- **Security Boundaries**: Untrusted markdown/HTML inside artifacts and agent responses rendered strictly via sanitized React AST (`react-markdown` without `dangerouslySetInnerHTML`, Mermaid strict securityLevel); zero direct FS/OS access.
- **Testing Requirements**: React Testing Library component tests (approval modal, timeline virtualization, diff viewer) + Playwright Electron E2E journeys.

---

### 3.3 Core Daemon & Process Supervisor (`apps/daemon`)
- **Responsibilities**: Standalone headless backend server hosting all core engines, exposing authenticated JSON-RPC 2.0 over Named Pipe / UDS, enforcing workspace isolation, and coordinating graceful startup/shutdown.
- **Internal Components**:
  - `PipeRpcServer`: Creates OS-scoped pipe/socket (Windows `CreateNamedPipeW` with `FILE_FLAG_FIRST_PIPE_INSTANCE`, `PIPE_REJECT_REMOTE_CLIENTS`, and current-User-SID DACL; POSIX `0600` UDS), reads startup `{ pipePath, authToken }` from `stdin` only, enforces `auth.hello` (`crypto.timingSafeEqual` + HMAC `serverProof`, `3000 ms` timeout), validates Zod params, routes `c2d:`/`d2h:` IDs with inbound concurrency admission (`128` max in-flight; `64` `c2d`/`32` `d2h`), executes `P0-RESP`/`P0-CTRL`/`P1`/`P2` 4-lane outbound queuing (reserved `128`-slot/`16 MiB` `P0-RESP` response pool with deterministic socket teardown + pending-request rejection on exhaustion/stall; weighted `P0-CTRL`/`P1` fairness; `16 MiB` global `P2` cap across `terminal.data`/`agent.message.delta`/`workspace.fs.changed`/`workspace.index.progress` with `64 KiB` max frame & resync fallback; queued `$/cancelRequest` pruning), and filters notifications by client `session.subscribe` `workspaceIds`.
  - `ServiceContainer`: Dependency injection container wiring `Persistence`, `Security`, `Models`, `Workspace`, `Terminal`, `Browser`, `Tools`, and `AgentRuntime`.
  - `HealthWatchdog`: Tracks event-loop lag, open DB handles, child processes, and memory usage; executes graceful shutdown on `SIGTERM`/`SIGINT` or parent PID exit.
- **Interfaces & Contracts**: `IRpcServer` (`packages/protocol`).
- **Dependencies**: All `packages/core-*`.
- **Data Flow**: NDJSON frame (`\n`, `<= 16 MiB`) → Zod parse → Router (`c2d:`/`d2h:`) → Domain Service → Response / `workspaceId`-scoped Streaming Notifications.
- **Failure Handling**: Unhandled promise rejections logged with trace ID and converted to structured RPC `-32603` internal error without crashing sibling runs; on boot/workspace open (before resuming runs or dispatching new turns), `RecoveryService` executes durable multi-stage recovery tracked in `daemon_recovery_runs` (`os_probe_pending` external OS PID verification/cleanup strictly outside SQLite transactions → `db_reconcile_pending` atomic `BEGIN IMMEDIATE` transition of stale `'planning' | 'executing' | 'verifying'` `agent_runs` to `'paused'`, stale `'running'` `tool_invocations` to **`'interrupted'`** [distinct from `'cancelled'`, persisting `side_effect_uncertainty` & `termination_state` including explicit `'unconfirmed_orphan'` warnings when child process kill cannot be confirmed], and open session closure [marking `terminal_sessions.status = 'killed'` ONLY when Forge kill operation is confirmed; absence without confirmed kill transitions to `status = 'exited'` and `termination_state = 'terminated_unattributed'`; PID reuse transitions to `status = 'exited'` and `termination_state = 'pid_reused_detected'`; unconfirmed processes marked `status = 'unconfirmed_orphan'`; `ended_at` records daemon control closure rather than certifying OS exit] → `thread_repair_pending` idempotent unpaired `tool_use` scan + sequential synthetic `isError: true` `tool_result` insertion that never implies success). Repeated daemon crashes mid-recovery resume idempotently from the last durable stage; non-idempotent interrupted tools are NEVER auto-retried unless idempotency is established. Startup also validates `process.versions.modules === '127'` and required native addons (`better-sqlite3`, `node-pty`, `@parcel/watcher`, Win32 native helper), failing non-zero with structured diagnostics if incompatible.
- **Security Boundaries**: Rejects unauthenticated RPC calls (`-32001`); enforces Win32 first-instance + current-User-SID DACL / POSIX `0600` ACL; never prints decrypted secrets to stdout/stderr or reads tokens from `env`.
- **Testing Requirements**: Future Phase 1 integration suite booting daemon headlessly in child process, testing handshake failure rejection, concurrent RPC calls, and durable multi-stage crash recovery (including repeated-crash idempotency and synthetic `tool_result` synthesis). *(Production bundled `node.exe` packaging verification belongs to Phase 2/8.)*

---

### 3.4 AI Agent Runtime, Planning & Multi-Agent Orchestration (`packages/core-agent`)
- **Responsibilities**: Execute autonomous reasoning/tool loops deterministically, generate & revise dependency-aware Plans, orchestrate parallel subagents without file conflicts, and enforce token/iteration/loop budgets.
- **Internal Components**:
  - `AgentRuntimeFSM`: Persisted deterministic state machine:
    ```text
    idle -> planning -> awaiting_approval -> executing -> verifying -> completed
                 ^               |              |            |
                 |               v              v            v
                 +--------- paused / waiting_on_human / failed / cancelled
    ```
    *(Canonical lowercase `AgentRunStatus` values; `AgentRunDto` carries `previousStatus` and `activePlanStepId` compatibility fields for pause/resume and Wave 1 crash recovery.)*
  - `PlannerEngine`: Generates and updates `Plan` objects (`goal`, `steps[]` with `dependsOn[]`, `status`, `verificationRule`). Detects cyclic dependencies (topological sort validation) and triggers replanning when verification fails.
  - `ContextAssembler`: Builds deterministic prompt windows respecting model token ceiling: system/workspace rules (`FORGE.md`/`.forge/rules.md`) + latest `compaction_snapshots` summary (if any) + uncompacted tail `messages` (`is_compacted = 0`) + active plan + offloaded tool outputs + retrieved code context; performs atomic SQLite compaction (`is_compacted = 1`, sequential `'compaction_summary'` message, and `compaction_snapshots` row) when usage exceeds 75% of model context window.
  - `LoopAndBudgetGuard`: Enforces `maxStepsPerRun` (default 50), `maxTokensPerRun`, wall-clock budget, and `DoomLoopDetector` (halts or forces replan if identical `(toolName, argsHash)` fails 3 consecutive times). Also preserves pre-pause run state (`previous_status`, `active_plan_step_id`), surfaces daemon-recovered `'paused'` / `'interrupted'` runs cleanly to Agent Manager on resume, and **prohibits automatic retry of interrupted non-idempotent tools** unless idempotency is explicitly established (`AUD-005`).
  - `MultiAgentOrchestrator`: Manages Coordinator → Worker hierarchies:
    - Spawns isolated worker runs with bounded budgets and scoped toolsets (`READ_ONLY`, `IMPLEMENTER`, `BROWSER_TESTER`).
    - Provisions workspace isolation via `GitWorktreeCoordinator` (Git repos) or `WorkspaceLockManager` (non-Git exclusive path leases).
    - Coordinates parent-child message passing and merges verified worker worktrees into target branch upon coordinator/user approval.
- **Interfaces & Contracts**: `IAgentOrchestrator.startRun()`, `pauseRun()`, `resumeRun()`, `cancelRun()`, `retryStep()`, `submitApproval()`.
- **Dependencies**: `core-models`, `core-tools`, `core-workspace`, `core-persistence`, `core-security`, `protocol`.
- **Data Flow**: User prompt → `AgentRuntimeFSM` loads workspace rules + history → `ContextAssembler` builds request → `ModelGateway.streamCompletion()` → parse text/tool_calls → for each tool call: `ApprovalGate` check → `ToolRegistry.execute()` → persist message/tool result + artifact → emit delta event → verify completion criteria → next step or finish.
- **Failure Handling**: Model network dropouts retried via backoff; context overflow triggers auto-compaction + retry; tool exceptions returned as structured non-fatal observations so the agent can self-correct; unrecoverable policy/budget breaches transition cleanly to `'failed'` or `'paused'` with actionable diagnostics.
- **Security Boundaries**: Worker agents inherit equal-or-stricter permission policies than parent coordinator (never privilege-escalate); prompt injection inside workspace files/web pages treated as untrusted data, never bypassing `ApprovalGate`.
- **Testing Requirements**: Deterministic FSM tests with mock `IModelProvider`, DAG cycle & topological scheduler tests, doom-loop abort tests, pause/resume across simulated restart, and parallel worktree conflict-isolation tests.

---

### 3.5 AI Model Gateway & Provider Abstraction (`packages/core-models`)
- **Responsibilities**: Provide unified streaming chat/tool-calling/embedding APIs across multiple LLM vendors, manage fallback routing, rate-limit backoff, token counting, and USD cost tracking.
- **Internal Components**:
  - `ModelGateway`: Central facade resolving explicit `ModelProfileId` or role assignments (`planner`, `coder`, `fast`, `embedding` from `global.db` `role_assignments` + `model_profiles`), validating user-defined configs (positive bounds, capability flags `supports_tools`/`supports_vision`/`supports_reasoning`/`supports_embeddings`, acyclic `fallback_profile_id` depth <= 3, valid `base_url`), resolving secrets via `ISecretResolver` (`HostBridgeSecretResolver` calling `host.secret.resolve` in Electron mode; test-only `MemorySecretResolver` in headless tests), enforcing concurrency semaphores, and executing **pre-stream fallback routing**. Any short-lived in-memory key reference is purged immediately on `vault.secretChanged`. Missing historical `model_profile_id` on run inspection/resume degrades cleanly via current `role_assignments` or surfaces `-32004`.
  - `AnthropicAdapter`: Wraps `@anthropic-ai/sdk` (Messages API, prompt caching `cache_control`, extended thinking blocks, tool_use streaming).
  - `OpenAIAdapter`: Wraps `openai` SDK (Responses/Chat Completions, reasoning effort, strict tool JSON schemas, streaming usage).
  - `GeminiAdapter`: Wraps `@google/genai` (Gemini API, thought summaries/signatures, function calling, context caching).
  - `OpenAICompatibleAdapter`: Configurable `baseURL` HTTP/SSE client for Ollama, LM Studio, vLLM, OpenRouter, custom enterprise gateways (secret optional for keyless local inference).
  - `CostAndTokenLedger`: Normalizes `inputTokens`, `outputTokens`, `cacheReadTokens`, `cacheWriteTokens`, `reasoningTokens`, and calculates real-time estimated USD cost from a versioned model pricing catalog.
- **Interfaces & Contracts**: `IModelProvider` (`streamCompletion`, `embed`, `listModels`, `healthCheck`).
- **Dependencies**: `@anthropic-ai/sdk`, `openai`, `@google/genai`, `core-persistence`, `core-security`, `protocol`.
- **Data Flow**: `CanonicalChatRequest` → Role/Profile & capability validation → Provider-specific payload mapper → HTTPS/SSE stream → `CanonicalStreamEvent` (`text_delta`, `reasoning_delta`, `tool_call_delta`, `usage`, `done`, error).
- **Failure Handling**: Classifies errors (`AUTH_INVALID`, `RATE_LIMITED`, `CONTEXT_OVERFLOW`, `TIMEOUT`, `PROVIDER_5XX`); **fallback is allowed ONLY when a provider is unavailable or fails before partial output has been streamed** (and fallback profile matches required capabilities like `supports_tools`). Once partial deltas or `tool_use` chunks have streamed, **fallback MUST NOT splice onto another model mid-turn**—`ModelGateway` aborts the partial turn cleanly and `AgentRuntimeFSM` either retries from persisted history on a clean turn or transitions to `'paused'`/`'failed'` with `-32004`. Retries `429`/`5xx` honoring `Retry-After` + exponential jitter; fails fast on `401`/`403` before stepping to an alternate provider fallback if configured.
- **Security Boundaries**: API keys resolved via `ISecretResolver` in volatile memory only at call time (invalidated immediately upon `vault.secretChanged`), passed via HTTPS headers (`Authorization`/`x-api-key`), stripped from error objects before logging/persisting, and never stored on disk by daemon.
- **Testing Requirements**: Adapter contract tests against recorded/local HTTP SSE test server validating tool-call chunk reassembly, partial JSON buffering, `AbortSignal` stream cancellation, and cost calculation accuracy.

---

### 3.6 Tool Execution & MCP Framework (`packages/core-tools`)
- **Responsibilities**: Register, validate, authorize, execute, truncate, and audit all tools available to agents (built-in IDE tools + external MCP server tools).
- **Internal Components**:
  - `ToolRegistry`: Stores tool definitions with Zod input/output schemas, permission class (`READ_ONLY`, `WRITE`, `EXEC`, `BROWSER`, `NETWORK`, `DESTRUCTIVE`), and timeout settings.
  - `BuiltInTools`:
    - Filesystem & Search: `read_file`, `write_file`, `edit_file`, `delete_file`, `list_dir`, `grep_search`, `find_files`, `semantic_search`, `get_symbols`
    - Git: `git_status`, `git_diff`, `git_log`, `git_commit` (approval gated)
    - Terminal: `run_command`, `start_background_process`, `read_process_output`, `stop_process`
    - Browser: `browser_open`, `browser_navigate`, `browser_snapshot`, `browser_click`, `browser_type`, `browser_scroll`, `browser_wait`, `browser_screenshot`, `browser_console_logs`, `browser_network_logs`, `browser_request_human_handoff`
    - Planning & Artifacts: `create_plan`, `update_plan_step`, `revise_plan`, `create_artifact`, `ask_user`, `spawn_subagent`, `send_agent_message`
  - `McpClientManager`: Connects to configured external MCP servers (`stdio` or Streamable HTTP) using `@modelcontextprotocol/sdk`, namespaces external tools (`mcp.<server>.<tool>`), and applies approval policies to all external tool calls.
  - `OutputOffloader`: Caps inline tool outputs (e.g., `24 KB` / `400 lines` max in LLM context) and writes oversized outputs to artifact temp files with a summary + file path pointer so large build logs never blow up the context window.
- **Interfaces & Contracts**: `IToolDefinition<TInput, TOutput>`, `ToolExecutor.invoke(ctx, call)`.
- **Dependencies**: `core-security`, `core-workspace`, `core-terminal`, `core-browser`, `core-persistence`, `@modelcontextprotocol/sdk`.
- **Data Flow**: Agent tool call → Zod input validation → `ApprovalGate.authorize()` (unconditionally prompting on protected build/script manifests and non-idempotent package-manager installs per `SECURITY_ARCHITECTURE.md` §4.5; enforcing hard halt across `strict`/`standard`/`trusted` on un-reconciled `protected_manifest_baselines` drift) → `CheckpointService` (if mutating) → Tool execute with `AbortSignal` & timeout → `ProtectedManifestGuard` post-exec synchronous SHA-256 verification → `SecretRedactor.scrub()` → `OutputOffloader` → `AuditLogger` (`run_id` & `approval_id` correlated) → Tool result observation. Interrupted non-idempotent invocations are never auto-retried on crash recovery unless idempotency is established.
- **Failure Handling**: Validation errors return precise schema hint to model for self-correction; timeouts abort tool cleanly and kill child process trees; MCP server crashes trigger lazy reconnect with bounded backoff.
- **Security Boundaries**: Every tool declares explicit permission tier; MCP `stdio` servers inherit sanitized minimal environment variables (never automatically passing Forge IDE's AI provider API keys to third-party MCP processes!).
- **Testing Requirements**: Contract test for every built-in tool, schema validation error recovery test, oversized-output offloading test, and mock MCP stdio server integration test.

---

### 3.7 Workspace, Indexing & Retrieval Engine (`packages/core-workspace`)
- **Responsibilities**: Manage workspace roots, real-time filesystem watching, file editing + pre-edit checkpoints/rollback, Git operations, fast regex search, AST parsing, and hybrid lexical + semantic retrieval.
- **Internal Components**:
  - `WorkspaceManager`: Tracks active workspaces keyed by daemon-generated persistent UUIDv4 (`workspaces.id` in `global.db`, canonical path deduplication & `workspace.relocate` folder-move preservation), ignore rules (`.gitignore` + `.forgeignore` + binary/large-file filters `>1 MB`), open editor dirty buffers (coordination so agents see unsaved editor warnings or sync cleanly), and protected manifest SHA-256 verification.
  - `WatcherService`: `@parcel/watcher` subscription per workspace; batches burst FS events (e.g., `npm install`) over 300 ms debounce windows before emitting UI tree invalidations and incremental re-index jobs.
  - `SearchService`: Wraps bundled `@vscode/ripgrep` binary for streaming regex/glob searches with deterministic result limits.
  - `AstIndexer`: Uses `web-tree-sitter` WASM grammars (TS/JS, Python, Rust, Go, Java, C/C++, CSS, HTML, Markdown, JSON) to extract symbols (`code_symbols`) and semantic structural chunks (`code_chunks`), syncing content-full `chunks_fts` transactionally in `IndexRepo` (`rowid = code_chunks.id`, supporting rename `UPDATE`, incremental chunk update, delete, re-index, rebuild, rollback, and `checkpoint.revert` resync).
  - `HybridRetriever`: Combines FTS5 BM25 + `rg` exact match + symbol match + optional cosine vector similarity via Reciprocal Rank Fusion (RRF).
  - `CheckpointService`: Captures SHA-256 content-addressed snapshots before file creation/edit/deletion in `checkpoint_files`, enabling 1-click atomic rollback per file or per agent step.
  - `GitService` & `GitWorktreeCoordinator`: Executes real `git` CLI commands (`status`, `diff`, `worktree add/remove`, `apply`, `commit`) with clean argument arrays (`shell: false`).
- **Interfaces & Contracts**: `IWorkspaceService`, `IIndexService`, `ICheckpointService`, `IGitService`.
- **Dependencies**: `@parcel/watcher`, `@vscode/ripgrep`, `web-tree-sitter`, `core-persistence`, `core-security`, `core-models` (optional embedder).
- **Data Flow**: File change / rename / `checkpoint.revert` event → `PathGuard.assertInsideWorkspace()` → SHA-256 diff check → WASM AST chunker → single-writer SQLite immediate transaction executing `IndexRepo` rename `UPDATE`, incremental update, delete, re-index, or rebuild SQL against `indexed_files`, `code_symbols`, `code_chunks`, and content-full `chunks_fts` (rolling back atomically on error) → optional async embedding queue.
- **Failure Handling**: Unparseable syntax files fall back to overlapping line-window chunking (50 lines / 10-line overlap) without breaking indexing; failed indexing batches roll back atomically via SQLite WAL without leaving stale `chunks_fts` rows; corrupt index DB triggers `'rebuild'` / relational corpus repair from source files; checkpoint restore verifies target hash, refuses silent overwrite without confirmation, and synchronously resyncs `chunks_fts` (`AUD-004`).
- **Security Boundaries**: `PathGuard` validates every path prior to read/write/index; `node_modules`, `.git`, `.env*`, private keys (`*.pem`, `*.key`) excluded from semantic indexing and agent search by default (unless explicitly read with approval).
- **Testing Requirements**: Future Phase 1/5 runtime implementation suites covering `IndexRepo` incremental/rename/delete/rebuild/rollback SQL, synchronous `checkpoint.revert` FTS resync, AST fallback tests, RRF ranking tests, checkpoint capture & multi-file rollback tests (including create/modify/delete reversal), and `git worktree` lifecycle tests *(not implemented or executed in Wave 1)*.

---

### 3.8 Terminal & Process Execution Infrastructure (`packages/core-terminal`)
- **Responsibilities**: Manage interactive user PTY terminals (`node-pty` ConPTY) and deterministic non-interactive agent command runs, stream output to UI, track active process trees, and cleanly kill runaway jobs.
- **Internal Components**:
  - `PtyManager`: Manages persistent interactive shells (`PowerShell`, `pwsh`, `cmd`, `bash`), handles `resize(cols, rows)`, attaches `onData` immediately on spawn, keeps 10,000-line circular scrollback buffer per session, and supports `IPty.pause()`/`IPty.resume()` stream-read throttling (paired with `2 MiB`/session, `8 MiB` terminal-aggregate `P2` backpressure buffer inside the `16 MiB` `P2` ceiling; does not suspend underlying OS process).
  - `CommandExecService`: Executes single-shot commands (`run_command`) preferring structured `{ executable, args[], cwd }` with mandatory `shell: false` for allowlisted verification commands (and explicit approval for shell-string expressions), explicit timeout (default 120 s, configurable), bounded stdout/stderr ring buffer, exit code capture, and dual output streaming to both agent context and UI Terminal activity card.
  - `ProcessTreeReaper`: On Windows (`win32-x64`), binds spawned `CommandExec` and agent `PtySession` root processes immediately to dedicated **Win32 Job Objects** (`JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE`, no breakaway flags) via the daemon's Win32 N-API helper (with `taskkill /PID <pid> /T /F` fallback; never `wmic.exe`), closing the job handle on timeout/cancellation/daemon exit. **Job Objects enforce process-tree cleanup—not an OS security sandbox.**
- **Interfaces & Contracts**: `ITerminalService` (`createPty`, `writePty`, `resizePty`, `killPty`, `execCommand`, `killCommand`).
- **Dependencies**: `node-pty`, `core-security`, `core-persistence`, `protocol`.
- **Data Flow**: Request → `CommandPolicyEngine.evaluate()` (isolated Direct `argv[]` without shell normalization [Node/libuv serializes to `CreateProcessW` command-line string while child runtime parses arguments] vs `cmd.exe` vs `pwsh.exe` policy paths per `SECURITY_ARCHITECTURE.md` §5.2) → `ProjectScriptTrustGuard` & `ProtectedManifestGuard` pre-exec check (verifying file integrity baseline AND explicit execution trust in `project_script_trust`; untrusted repositories & clean baseline hashes do NOT grant execution trust; any drift invalidates trust and hard-halts `standard`/`trusted` auto-execution) → `ApprovalGate` (requiring explicit approval for untrusted project scripts and lifecycle scripts) → spawn (`shell: false` / explicit shell / PTY) & attach Win32 Job Object → stream output chunks (scrubbed via `SecretRedactor` for agent context & logs) → `ProtectedManifestGuard` post-exec synchronous SHA-256 drift check (detection only; cannot prevent in-process child writes) → emit `terminal.data` RPC notifications → record completion in `command_executions` (`ended_at` records daemon control record end) & `AuditLogger`.
- **Failure Handling**: ConPTY spawn or Job Object attachment failures surface exact OS error codes and abort untracked children cleanly; hung processes hitting timeout are tree-killed and return partial tail output + `timedOut: true` to agent (logging cleanup failures prominently in diagnostics & UI cards); orphaned processes are closed automatically via `JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE` or startup recovery.
- **Security Boundaries**: Distinguishes pre-execution policy classification (`CommandPolicyEngine` + `ApprovalGate`) from OS execution identity; environment variable allowlist/scrubbing strips daemon provider API keys/tokens from child `env`; dangerous/obfuscated commands blocked or approval-gated; agents cannot inject keystrokes into `owner = 'user'` interactive terminals.
- **Testing Requirements**: Real ConPTY spawn/write/read/resize tests on Windows, timeout + child-process-tree termination test (spawning grandchild sleep process and verifying full cleanup), ConPTY `10+ MB` stdout flood backpressure test verifying `IPty.pause()`/`resume()`, bounded `P2` memory (`<= 16 MiB` global / `2 MiB` per session), and `< 100 ms` `P0-RESP`/`P0-CTRL` preemption latency, and interactive vs exec parity tests.

---

### 3.9 Browser Automation Infrastructure (`packages/core-browser`)
- **Responsibilities**: Provide unified browser automation for both live interactive IDE preview/debugging and headless isolated test verification, with rich DOM/AXTree inspection, console/network diagnostics, screenshots, and seamless human handoff.
- **Internal Components**:
  - `BrowserSessionManager`: Routes browser operations to either `ElectronWebContentsDriver` (via `IDesktopHostBridge`) or `PlaywrightDriver` (headless `playwright-core`), tracking active sessions, URLs, and artifacts.
  - `ElectronWebContentsDriver`: RPC client calling `apps/desktop`'s `BrowserViewHost` (`webContents.debugger` CDP 1.3).
  - `PlaywrightDriver`: Manages isolated Chromium instances/contexts with viewport presets, network/console listeners, and deterministic clean teardown.
  - `AxTreeSnapshotter`: Converts CDP `Accessibility.getFullAXTree` + bounding boxes into compact, token-efficient element maps (`[ref=e12] button "Submit"`) for reliable LLM targeting without brittle CSS selectors.
  - `BrowserPolicyGuard`: Blocks dangerous URL schemes (`file:`, `javascript:`, `chrome:`, `electron:`), gates external non-localhost navigations per workspace policy, and triggers `'waiting_on_human'` pause on login/2FA/payment/CAPTCHA detection.
- **Interfaces & Contracts**: `IBrowserController` (`openSession`, `navigate`, `snapshot`, `click`, `type`, `scroll`, `screenshot`, `getDiagnostics`, `closeSession`).
- **Dependencies**: `playwright-core`, `core-persistence`, `core-security`, `protocol`.
- **Data Flow**: Agent calls `browser_navigate`/`browser_click` → `BrowserPolicyGuard` validates URL/action → `IBrowserController` executes via CDP/Playwright → captures DOM snapshot + console/network buffer + optional PNG screenshot → persists screenshot in Artifact Store → returns concise observation to agent.
- **Failure Handling**: Target server down (`ERR_CONNECTION_REFUSED`) returns clear error without crashing session; detached navigation/target closed recreates page or fails cleanly; Playwright browser binary missing prompts actionable diagnostic / system Edge fallback check.
- **Security Boundaries**: Isolated browser session partitions (`persist:browser-<workspaceId>`) completely separated from IDE UI origin; IDE internal IPC/Preload NEVER injected into browsed pages; no remote CDP TCP port exposed.
- **Testing Requirements**: Playwright integration test against local fixture HTTP app verifying navigation, AX snapshot click/type, console error capture, network 404 capture, PNG screenshot creation, and `file://` scheme blocking.

---

### 3.10 Persistence & Artifacts Store (`packages/core-persistence`)
- **Responsibilities**: Manage global and per-workspace SQLite databases, schema migrations, FTS5 indexes, vector embeddings, and on-disk storage for checkpoints and generated artifacts.
- **Internal Components**:
  - `DbConnectionManager`: Opens `global.db` and active `workspace.db` with `PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;`.
  - `MigrationRunner`: Versioned transactional SQL migrations (`schema_migrations` table) running automatically on open with pre-migration backup copy on major bumps.
  - `Repositories`: Strongly typed DAOs (`WorkspaceRepo` minting UUIDv4 `workspaces.id` and supporting relocation, `RunRepo`, `PlanRepo`, `MessageRepo` allocating atomic `seq` via immediate transaction + `UNIQUE(thread_id, seq)` + `compaction_snapshots`, `RecoveryRepo` persisting `daemon_recovery_runs` multi-stage recovery + `tool_invocations` `'interrupted'`/`side_effect_uncertainty`/`termination_state`, `ApprovalRepo`, `ArtifactRepo`, `CheckpointRepo`, `AuditRepo` enforcing `run_id`/`approval_id` correlation, `ProtectedBaselineRepo` persisting `protected_manifest_baselines`, `IndexRepo` managing transactional content-full `chunks_fts` rename/update/delete/re-index/rebuild/rollback sync, `UsageRepo`, `ModelRepo` managing `model_profiles` & `role_assignments`).
  - `ArtifactFileStore`: Writes artifact files (`.md`, `.png`, `.json`, `.diff`) under `%APPDATA%/ForgeIDE/workspaces/<wsId>/artifacts/<runId>/` and records SHA-256 + MIME metadata in SQLite.
  - `BlobStore`: Zlib-compressed content-addressed store for pre-edit file checkpoints (`blobs/<sha256_prefix>/<sha256>`).
- **Interfaces & Contracts**: Typed Repository interfaces in `packages/core-persistence`.
- **Dependencies**: `better-sqlite3`, `protocol`.
- **Data Flow**: Domain events → Repository transactional write → FTS/Index/Audit consistency → UI notifications after commit.
- **Failure Handling**: `SQLITE_BUSY` mitigated by WAL + single-writer serialization per DB + `busy_timeout`; disk full or write failure raises critical alert and pauses active agent runs to prevent state divergence; orphaned temp files swept on startup GC.
- **Security Boundaries**: Zero raw secret keys written to SQLite; parameterized SQL statements strictly enforced (zero string concatenation); artifact filenames sanitized against path traversal.
- **Testing Requirements**: Future Phase 1/5 runtime implementation tests (not implemented or executed in Wave 1): migration up/integrity tests, concurrent read/write stress test, blob deduplication & GC test, multi-stage `RecoveryRepo` repeated-crash idempotency test, `IndexRepo` incremental/rename/delete/rebuild/rollback/`checkpoint.revert` FTS5 sync test, and `PRAGMA integrity_check`.

---

### 3.11 Security, Permissions & Sandboxing (`packages/core-security`)
- **Responsibilities**: Enforce defense-in-depth authorization across filesystem paths, shell commands, network/browser access, secret handling, and immutable audit logging. *(Full threat model and policies in [SECURITY_ARCHITECTURE.md](./SECURITY_ARCHITECTURE.md).)*
- **Internal Components**:
  - `PathGuard`: Canonicalizes paths via `fs.realpathSync.native` and blocks workspace escape, Windows UNC shares, device names, junctions/symlinks pointing outside root, unapproved dotfile secret access, and silent `standard`/`trusted` agent edits to protected build/script manifests (`SECURITY_ARCHITECTURE.md` §4.5).
  - `CommandPolicyEngine`: Evaluates workspace permission tiers (`strict`, `standard`, `trusted`) via mutually isolated policy paths (`{ executable, args[], cwd }` direct `shell: false` without modifying `args[]`, CMD-specific lexer/caret unescaping/builtins, and PowerShell-specific backtick/alias/prefix inspection; failing closed on ambiguous syntax; `SECURITY_ARCHITECTURE.md` §5.2).
  - `ProtectedManifestGuard`: Persists `protected_manifest_baselines`, runs synchronous pre/post-command protected-file SHA-256 checks alongside non-preventive `WatcherService` drift detection, gates package-manager lifecycle installs (`npm`/`pnpm install`), and hard-halts both `standard` and `trusted` verification/execution until explicit user Accept/Revert reconciliation (`SECURITY_ARCHITECTURE.md` §4.5).
  - `ApprovalGate`: Suspends mutating/high-risk tool invocations (and all protected-manifest agent writes/reconciliations) into `approval_requests`, pushes `approval.requested` UI notifications, and enforces single-use vs session-scoped user decisions.
  - `SecretRedactor`: Scrubs active vault secrets, provider key patterns, and auth headers from terminal output, tool observations, logs, and LLM prompt context.
  - `AuditLogger`: Sole writer appending tamper-evident, secret-redacted action records with nullable `run_id` and `approval_id` correlation into `workspace.db` `audit_logs`.
- **Interfaces & Contracts**: `IPathGuard`, `ICommandPolicyEngine`, `IApprovalGate`, `ISecretRedactor`, `IAuditLogger`, `ISecretResolver`.
- **Dependencies**: `packages/protocol`, `packages/core-persistence` (for approval & audit repositories).
- **Data Flow**: Tool / RPC request → `PathGuard` / `CommandPolicyEngine` → `ApprovalGate` (suspend if `ask`, reject if `deny`) → Tool execution → `SecretRedactor.scrub()` → `AuditLogger.record()`.
- **Failure Handling**: Fail-closed by default—any path resolution error, malformed command parse, or approval timeout (`AbortSignal` / run cancel) denies execution (`-32002`) without falling back to permissive behavior.
- **Security Boundaries**: Enforces isolation between untrusted repository/web content (data) and OS/filesystem/network capabilities; never logs or returns decrypted secrets.
- **Testing Requirements**: Dedicated security regression suite covering Windows `../` traversal, NTFS junctions/symlinks, UNC paths, command chaining injection (`&&`, `;`, `$()`, `-EncodedCommand`), secret leakage, and approval bypass attempts.

---

### 3.12 Extensions & Plugins Host (`packages/extension-host`, Phase 8)
- **Responsibilities**: Load, isolate, and lifecycle-manage third-party/user extensions (custom tools, themes, language/MCP bundles, slash skills) safely without granting unrestricted access to core daemon memory, raw filesystem, or secrets.
- **Internal Components**:
  - `PluginManifestValidator`: Validates `forge-plugin.json` against strict Zod schema and computes declared capability set (`workspace.read`, `ui.panel`, `mcp.connect`, `tool.register`).
  - `ExtensionHostProcess`: Runs loaded extension code inside an isolated Node worker/child process decoupled from `forge-daemon` core memory.
  - `CapabilityProxy`: Brokers extension requests back to `forge-daemon` services strictly according to user-granted permissions recorded in `global.db` `installed_extensions`.
- **Interfaces & Contracts**: `IExtensionHost`, `ExtensionManifest`, `ExtensionCapabilityApi` (`packages/protocol`).
- **Dependencies**: `packages/protocol`, `packages/core-persistence`, `packages/core-security`.
- **Data Flow**: User enables extension → `PluginManifestValidator` prompts user for declared capabilities → `ExtensionHostProcess` spawns with restricted env → registers tools/UI panels via `CapabilityProxy` → runtime calls routed through `ToolRegistry` & `ApprovalGate`.
- **Failure Handling**: Extension uncaught exceptions, memory limit breaches, or ungranted capability calls terminate only the isolated extension worker (`extension.crashed` event to UI) without affecting `forge-daemon` or active agent runs.
- **Security Boundaries**: Zero access to `VaultService` / `vault.json`, zero ambient Node `fs`/`child_process` escape outside capability-checked RPC proxies, explicit user consent required on permission expansion across updates.
- **Testing Requirements**: Host isolation tests verifying undeclared capability denial, crashing extension containment, and manifest schema validation rejection.

---

## 4. Performance, Scalability & Reliability Engineering

| Area | Design Mechanism |
| :--- | :--- |
| **Streaming Throughput** | Daemon emits token deltas directly; Renderer coalesces updates on `requestAnimationFrame` (~60 Hz) and virtualizes timeline items (`@tanstack/react-virtual`) so 500-message runs stay responsive. |
| **Large Repository Handling** | Hard file-size ceiling (`1 MB`) + binary header sniffing + `.gitignore`/`.forgeignore` skip list during indexing; incremental SHA-256 delta updates rather than full re-index; `@vscode/ripgrep` handles live search across 50k+ files in milliseconds. |
| **Context Window Scaling** | Automated tool-output offloading (`>24 KB` saved to artifact file) + structured LLM conversation summarization at 75% token utilization prevents quadratic prompt bloat and API failures. |
| **Graceful Crash Recovery** | SQLite WAL durability + persisted `AgentRuntimeFSM` step checkpoints + orphaned PID registry ensure daemon crashes never corrupt data or leave hidden processes running. |
| **Memory Budgets** | Monaco models disposed when tabs close (keeping dirty models); PTY ring buffers capped at 10,000 lines; in-memory embedding cache LRU-evicted per active workspace. |

---

## 5. Testing & Verification Strategy

| Tier | Tooling | Scope & Real Dependencies |
| :--- | :--- | :--- |
| **Unit Tests** | Vitest | Pure domain logic: FSM transitions, Plan DAG scheduler, `PathGuard`, `CommandPolicyEngine`, `SecretRedactor`, RRF ranker, context compactor, Zod schemas. |
| **Subsystem Integration Tests** | Vitest (real SQLite, real FS tempdirs, real ConPTY, local HTTP test servers) | End-to-end daemon flows using real SQLite DBs, real `node-pty` shells, real `@vscode/ripgrep`, real `playwright-core` against fixture HTTP app, and a **local HTTP/SSE test-harness LLM server** (confined strictly to `tests/`). |
| **Security Regression Suite** | Vitest | Traversal (`../`, `\\?\`, symlinks, junctions), command injection (`&&`, `;`, `$(...)`, PowerShell `-EncodedCommand`), secret scrubbing, unauthenticated pipe rejections. |
| **Desktop E2E Tests** | Playwright (`_electron`) | Launches actual built Electron app, opens sample workspace, edits file in Monaco, executes terminal command, runs agent via local test-harness LLM server, approves tool call, inspects rendered diff & artifact, reverts checkpoint. |
| **Live Provider Smoke Checks** | Manual / Opt-in nightly CI | Optional live verification against Anthropic/OpenAI/Gemini/Ollama with real API keys to catch upstream SDK/protocol drift. |
