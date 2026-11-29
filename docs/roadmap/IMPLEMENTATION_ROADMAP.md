# IMPLEMENTATION_ROADMAP.md — Phased Delivery Blueprint

Each phase is strictly scoped, delivers end-to-end working vertical behavior (UI + Daemon + Persistence + Automated Tests), and requires explicit verification of all exit gates before moving to the next phase.

---

## Phase 0: Monorepo Scaffold, Contracts & Quality Gates
- **Goal**: Establish clean pnpm + Turborepo TypeScript monorepo, strict module boundary linting, shared `packages/protocol` Zod contracts, and CI test runners.
- **Modules**: Root workspace config, `packages/protocol`, `tests/` harness setup.
- **Deliverables**:
  - `pnpm-workspace.yaml`, `turbo.json`, `tsconfig.base.json` (strict TS), ESLint boundary rules enforcing acyclic layer imports.
  - Core Zod schemas for NDJSON (`16 MiB` max frame) RPC envelope (`c2d:`/`d2h:` IDs, `P0-RESP`/`P0-CTRL`/`P1`/`P2` 4-lane outbound priority + reserved response delivery + `16 MiB` bounded `P2` categories, `-32006` backpressure overflow / `-32007` connection-closed errors, `$/cancelRequest`), `auth.hello` mutual challenge, `session.subscribe`, `workspaceId`-scoped notifications (including `agent.stream.resync` & `workspace.fs.changed` `overflowRescan`), canonical `AgentRunStatus` / `MessageRole` / `MessageContentBlock` / `MessageDto` / `AgentRunDto`, and foundational Phase 0/1 RPC contracts (`audit.list`, `terminal.list`, `terminal.killCommand`, `workspace.close`, `vault.secretChanged`, `host.secret.resolve`).
  - Passing `pnpm typecheck`, `pnpm lint`, and initial Vitest unit suite for `protocol`.
- **Exit Criteria**: Clean build, zero circular dependencies, green protocol validation tests.

## Phase 1: Persistence, Security Core & Headless Core Daemon
- **Goal**: Stand up `forge-daemon` (Node.js `v22.18+`, `NODE_MODULE_VERSION 127` / bundled `node.exe` target), SQLite persistence (`global.db` + `workspace.db`), and security guardrails—completely testable headlessly before building full IDE UI.
- **Modules**: `packages/protocol` (Phase 1 pre-migration sync for `AuditEntry` `runId`/`approvalId` & UUIDv4 `WorkspaceSummary`), `packages/core-persistence`, `packages/core-security`, `apps/daemon`.
- **Deliverables**:
  - `better-sqlite3` WAL connection manager + transactional `v1` migration runner (`workspaces` UUIDv4 IDs + `workspace.relocate`, `model_profiles` + `role_assignments`, `messages` `UNIQUE(thread_id, seq)` + `compaction_snapshots`, `audit_logs` `run_id`/`approval_id` correlation, content-full FTS5 `chunks_fts` + `IndexRepo` sync).
  - `PathGuard` (Windows junction/symlink/UNC/case-insensitive containment + Protected Build & Script Manifest Policy), `SecretRedactor`, `CommandPolicyEngine` (Windows `^`/alias/LoLBin normalization & `shell: false` `argv[]` enforcement), `AuditLogger`.
  - Named Pipe / UDS JSON-RPC 2.0 server with Win32 N-API helper (`CreateNamedPipeW` `FILE_FLAG_FIRST_PIPE_INSTANCE` + `PIPE_REJECT_REMOTE_CLIENTS` + User-SID DACL; POSIX `0600`), `stdin`-only startup `{ pipePath, authToken }` handshake, `auth.hello` HMAC `serverProof`, `ISecretResolver` abstraction, startup crash recovery (`'planning' | 'executing' | 'verifying'` → `'paused'`, `tool_invocations` `'running'` → `'cancelled'`, unpaired `tool_use` → synthetic error `tool_result`, stale PTY/command/browser cleanup), and ABI/native-addon startup validation.
- **Exit Criteria**: Integration suite boots real `forge-daemon`, rejects unauthenticated connections, blocks path traversal/protected-manifest auto-edits/command injection vectors, passes crash-recovery synthetic `tool_result` tests, and passes DB `v1` migration (including `chunks_fts`) & `PRAGMA integrity_check`.

## Phase 2: Desktop Shell & Core IDE Workbench
- **Goal**: Deliver a real, usable standalone IDE capable of editing files, searching, running integrated ConPTY terminals, and committing with Git.
- **Modules**: `apps/desktop`, `apps/ui`, `packages/core-workspace` (FS/Watcher/Search/Git), `packages/core-terminal` (`CommandExecService`, `PtyManager`, Win32 Job Objects `JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE`).
- **Deliverables**:
  - Electron Main + `sandbox: true` Preload + `DaemonSupervisor` (resolving bundled `node.exe` via `extraResources` in packaged builds, validating startup runtime) + `safeStorage` Vault + `workspace.relocate` moved-folder UI flow.
  - React Workbench with `dockview` split tabs, Explorer (`@parcel/watcher`), Monaco Editor (multi-tab, dirty tracking, save), `@vscode/ripgrep` search panel, Command Palette, Git status/diff/commit, and multi-tab `xterm.js` + `node-pty` ConPTY terminals with Win32 Job Object process-tree cleanup.
- **Exit Criteria**: Playwright `_electron` E2E test launches app, opens folder, edits & saves file on disk, executes real PowerShell/shell command in `xterm.js`, searches text with `rg`, passes Windows ConPTY flood/backpressure (`IPty.pause()`/`resume()` + `P0-RESP`/`P0-CTRL` preemption) integration test, and kills daemon cleanly on exit.

## Phase 3: Model Gateway, Single-Agent Runtime & Reversible Checkpoints
- **Goal**: Enable real autonomous single-agent execution backed by configurable multi-provider LLM streaming, tool calling, approvals, and pre-edit checkpoints.
- **Modules**: `packages/core-models`, `packages/core-tools` (FS/search/terminal/checkpoint tools), `packages/core-agent` (`AgentRuntimeFSM`, `ContextAssembler`, `LoopAndBudgetGuard`), Agent Sidebar UI.
- **Deliverables**:
  - `ModelGateway` + Anthropic, OpenAI, Gemini, and OpenAI-compatible adapters + `role_assignments` (`planner`, `coder`, `fast`, `embedding`) + pre-stream-only `fallback_profile_id` chains + token/cost ledger.
  - `CheckpointService` (content-addressed pre-edit blobs + 1-click diff/revert, protected-manifest diff review).
  - `AgentRuntimeFSM` supporting `start`, `pause`, `resume`, `cancel`, `retry`, `ApprovalGate` modal/banners (including unconditional single-use prompts for protected build/script manifests), `compaction_snapshots`, and output offloading (`>24 KB`).
- **Exit Criteria**: Integration & E2E tests using local HTTP/SSE test-harness model server verify full tool loop (read → edit → run test → fix failure → complete), approval denial handling, pause/resume across daemon restart, and atomic file rollback.

## Phase 4: Planning Engine, Artifacts System & Agent Manager ("Mission Control")
- **Goal**: Deliver the full Antigravity-style **Agent Manager** surface, structured dependency-aware plans, and rich interactive artifacts.
- **Modules**: `PlannerEngine` (`packages/core-agent`), `ArtifactFileStore` (`packages/core-persistence`), `AgentManagerView` + `ArtifactViewer` (`apps/ui`).
- **Deliverables**:
  - Structured `Plan` + `plan_steps` DAG with dependency checks, plan approval gate, and dynamic `revise_plan`.
  - Artifact generator & rich UI viewer for `implementation_plan`, `task_list`, `walkthrough`, `test_report`, `diff_summary`, and `execution_report` with clickable `file:line` navigation.
  - Full Agent Manager mode (`Workbench` ↔ `Agent Manager` switcher) with thread inbox, attention badges, timeline virtualization, and cost inspector.
- **Exit Criteria**: Multi-step task executes in Plan-First mode, pauses for plan approval, executes DAG steps, generates verified Markdown/diff artifacts rendered cleanly in UI.

## Phase 5: Codebase Indexing & Hybrid Contextual Retrieval
- **Goal**: Upgrade agent and developer codebase understanding with AST symbol extraction, FTS5 indexing, and optional vector semantic search.
- **Modules**: `AstIndexer`, `HybridRetriever` (`packages/core-workspace`), `semantic_search` / `get_symbols` tools.
- **Deliverables**:
  - `web-tree-sitter` WASM grammars for TypeScript/JS, Python, Rust, Go, JSON, Markdown, CSS/HTML.
  - Incremental SHA-256 index pipeline + SQLite FTS5 + `chunk_embeddings` Float32 cosine scorer + RRF ranker.
  - UI Index Progress indicator & manual re-index trigger.
- **Exit Criteria**: Benchmark suite indexes ≥5,000 files incrementally `< 10 s`; retrieval tests verify symbol/semantic queries surface exact target definitions within top-5 results.

## Phase 6: Integrated Browser Automation & Visual Verification
- **Goal**: Deliver live **Integrated Browser Pane** (`WebContentsView` + CDP) and headless `PlaywrightDriver` verification with screenshots and human handoff.
- **Modules**: `BrowserViewHost` (`apps/desktop`), `packages/core-browser`, Browser tools (`packages/core-tools`), `BrowserPaneChrome` (`apps/ui`).
- **Deliverables**:
  - Dual `IBrowserController` implementation (`ElectronWebContentsDriver` + `PlaywrightDriver`) with unified `AxTreeSnapshotter` (`[ref=eN]`).
  - Integrated Browser tab inside `dockview` with live URL bar, viewport presets, console/network drawer, screenshot capture directly into Artifact Store.
  - `BrowserPolicyGuard` enforcing URL scheme allowlists and `'waiting_on_human'` handoff for auth/2FA/CAPTCHA/payment.
- **Exit Criteria**: E2E test starts local fixture web app, agent navigates in integrated browser, detects console error, captures PNG screenshot artifact, fixes code, and verifies clean reload; `file://` scheme attempt blocked.

## Phase 7: Multi-Agent Parallel Orchestration & Git Worktree Isolation
- **Goal**: Enable concurrent multi-agent collaboration (Coordinator + parallel Workers) with conflict-free `git worktree` and file-lock isolation.
- **Modules**: `MultiAgentOrchestrator`, `GitWorktreeCoordinator`, `WorkspaceLockManager` (`packages/core-agent`, `packages/core-workspace`), Parallel Agent Tree UI.
- **Deliverables**:
  - `spawn_subagent` and `send_agent_message` tools with inherited security constraints and shared token budgets.
  - Automatic ephemeral `git worktree` provisioning for parallel writer agents and file-lease fallback for non-Git folders.
  - UI Worktree Diff Review & Merge/Discard workflow in Agent Manager.
- **Exit Criteria**: Integration test runs 2 parallel writer agents modifying disjoint files in separate worktrees simultaneously, runs tests in both, and merges cleanly with zero race corruption.

## Phase 8: MCP Ecosystem, Extensions Architecture & Production Packaging
- **Goal**: Complete MCP client ecosystem, sandboxed plugin extension host, telemetry/diagnostics export, and signed desktop installers.
- **Modules**: `McpClientManager` (`packages/core-tools`), `packages/extension-host`, Electron Builder packaging.
- **Deliverables**:
  - MCP `stdio` and Streamable HTTP manager UI + tool permission assignment.
  - Isolated `extension-host` worker process with manifest permission prompts.
  - Packaged Windows `win32-x64` installer (`NSIS` / `MSIX`) bundling signed Node.js `v22.x` (`extraResources` `node.exe`) and `asarUnpack` native addons (`*.node`, `@vscode/ripgrep`, `web-tree-sitter/*.wasm`), macOS/Linux CI builds, auto-update verification, full regression & performance audit.
- **Exit Criteria**: Packaged binary installs cleanly on clean Windows `x64` environment (verifying `better-sqlite3`, `node-pty`, `@parcel/watcher`, and Win32 N-API helper under bundled `node.exe`), runs complete E2E smoke journey (IDE edit → terminal → agent plan → browser verify → checkpoint revert) with zero external dev-tool dependencies.
