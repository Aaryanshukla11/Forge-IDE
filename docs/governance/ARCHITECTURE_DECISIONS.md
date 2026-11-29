# ARCHITECTURE_DECISIONS.md — Authoritative Architecture Decision Records (ADRs)

All architectural choices below are binding across **Forge IDE** unless superseded by a numbered ADR approved prior to implementation.

---

## ADR-001: Out-of-Process Local Core Daemon (`forge-daemon`) vs Embedded Electron Main Logic
- **Status**: Accepted
- **Context**: Running AI agent loops, SQLite indexing, AST chunking, file watchers, and PTY sessions directly inside the Electron Main process risks blocking UI IPC events, ties native C++ addon ABIs to Electron's Node version, and prevents running headless backend tests without Electron.
- **Decision**: Isolate all core IDE backend logic inside a dedicated Node.js `v22` child process (`apps/daemon`), leaving Electron Main strictly responsible for OS windows, `safeStorage` secret vault (`%APPDATA%/ForgeIDE/state/vault.json`, never inside daemon SQLite), `WebContentsView` browser panes, and IPC bridging.
- **Consequences**:
  - (+) Renderer reloads or UI crashes do not kill running agent tasks or dev servers.
  - (+) Native addons (`better-sqlite3`, `node-pty`, `@parcel/watcher`) build against standard Node `v22` ABI.
  - (+) Full daemon & agent runtime testable headlessly in CI via Vitest.
  - (-) Requires structured Named Pipe / UDS JSON-RPC protocol (`packages/protocol`) and daemon heartbeat supervision.

## ADR-002: Electron Desktop Shell vs Tauri v2
- **Status**: Accepted
- **Context**: Antigravity-style workflows require an **integrated live browser pane inside the IDE** where both the user and agent operate on the same web session (DOM inspection, console/network capture, screenshots, interactive human handoff).
- **Decision**: Use **Electron** (`WebContentsView` + internal `webContents.debugger` CDP) for the desktop shell rather than Tauri v2 (`WebView2` / `WKWebView`).
- **Consequences**:
  - (+) Unified cross-platform CDP 1.3 inside embedded IDE tabs with zero open TCP debug ports.
  - (+) Consistent pinned Chromium rendering for Monaco and WebGL terminal addons across OSes.
  - (-) ~250 MB baseline desktop memory footprint compared to Tauri (~60 MB).

## ADR-003: OS-ACL Hardened Named Pipes / UDS with `stdin`-Only Ephemeral Auth & Mutual Proof vs Localhost TCP Port
- **Status**: Accepted (Updated in Wave 0 per `AUD-006`/`AUD-007`/`AUD-008`)
- **Context**: Communicating between Electron Main and `forge-daemon` over `http://127.0.0.1:<port>` exposes a local TCP socket probeable by arbitrary local browser tabs or malicious local scripts unless heavily hardened. Furthermore, predictable pipe paths, default Node `net` ACLs, or env-passed secrets risk pipe squatting and local credential exposure.
- **Decision**: Communicate exclusively via NDJSON (`\n`, `16 MiB` max frame, `c2d:`/`d2h:` request IDs) over an unpredictable pipe/socket (`\\.\pipe\forge-ide-<mainPid>-<128bitHex>` on Windows; `0700`-dir `0600` UDS on POSIX). Electron Main passes `{ pipePath, authToken }` strictly via anonymous `stdin` FD (closed immediately; never CLI args or `env`). On Windows, `forge-daemon` MUST bind via native Win32 `CreateNamedPipeW` with `FILE_FLAG_FIRST_PIPE_INSTANCE`, `PIPE_REJECT_REMOTE_CLIENTS`, and an explicit current-User-SID DACL, and mutually authenticate via `auth.hello` (`crypto.timingSafeEqual` + HMAC `serverProof`).
- **Consequences**:
  - (+) Eliminates localhost SSRF/port scanning, prevents Windows pipe squatting and SMB remote access, and proves daemon identity cryptographically.
  - (-) Requires a minimal Win32 Named Pipe native helper (or N-API binding) for `FILE_FLAG_FIRST_PIPE_INSTANCE` + User-SID DACL; future remote/SSH dev mode requires an explicit transport adapter implementing `IRpcTransport`.

## ADR-004: Dual-Driver Browser Automation (`ElectronWebContentsDriver` + `PlaywrightDriver`)
- **Status**: Accepted
- **Context**: Interactive frontend debugging benefits from a shared visual IDE pane (allowing instant user login/inspection), whereas autonomous background E2E test suites should not steal focus or pollute the user's open browser tab.
- **Decision**: Abstract browser control behind `IBrowserController` (`packages/core-browser`) implemented by two drivers:
  1. `ElectronWebContentsDriver` (bridges JSON-RPC calls to Electron Main's `WebContentsView` via `webContents.debugger`).
  2. `PlaywrightDriver` (launches headless isolated `playwright-core` contexts inside `forge-daemon`).
- **Consequences**:
  - (+) Agent tools call one unified interface regardless of visible vs headless mode.
  - (-) Must keep element-ref accessibility snapshot formatting identical between both drivers (shared `axTreeSerializer` utility).

## ADR-005: Pre-Edit Content-Addressed Checkpoints vs Mutating User `.git` State
- **Status**: Accepted
- **Context**: Users must be able to review and revert agent edits reliably, even in folders without Git or when they have uncommitted WIP changes in their `.git` working tree and staging index.
- **Decision**: Capture pre-modification file snapshots into an isolated per-workspace content-addressed blob store (`checkpoints` + `checkpoint_files` in SQLite), never executing `git stash` or creating hidden commits in the user's repo.
- **Consequences**:
  - (+) 100% non-destructive to user's Git branches, index, and reflog; works in non-Git projects.
  - (-) Requires periodic garbage collection / size pruning policy on old checkpoint blobs.

## ADR-006: Multi-Agent Workspace Isolation via `git worktree` + Path Lock Fallback
- **Status**: Accepted
- **Context**: Parallel writer agents editing the same workspace concurrently cause race conditions, half-written files, and interleaved build failures.
- **Decision**:
  - Read-only agents (`researcher`, `reviewer`) run concurrently in the primary workspace with read-only tools.
  - Concurrent writer agents inside Git repositories automatically operate inside isolated ephemeral `git worktree` directories (`forge/agent-<runId>`) and integrate back via reviewed patch/merge.
  - In non-Git workspaces, `WorkspaceLockManager` enforces exclusive path-prefix write leases, queuing conflicting writers cleanly.
- **Consequences**:
  - (+) True conflict-free parallel implementation & testing in Git repositories.
  - (-) `git worktree` runs need dependency awareness (e.g., symlinked or cached `node_modules` where safe, or clean build verification).

## ADR-007: Out-of-Repo Storage Default (`%APPDATA%/ForgeIDE`) vs Writing `.db` Inside Project Repos
- **Status**: Accepted
- **Context**: Storing SQLite databases, embeddings, or large screenshot artifacts inside the user's project directory risks accidental `git add .` commits and bloats project watchers.
- **Decision**: Store all SQLite databases, vector chunks, checkpoints, logs, and artifacts under OS app-data (`%APPDATA%/ForgeIDE/workspaces/<workspaceId>/` on Windows), storing only explicit opt-in human-authored project rules/configs (`.forge/rules.md`, `.forge/config.json`) inside the repo when requested.
- **Consequences**:
  - (+) Zero workspace pollution and safe across read-only or shared Git repos.
  - (-) Moving/renaming a workspace folder updates its canonical path mapping via a workspace identity manifest.

## ADR-008: Native Provider SDKs Behind `IModelProvider` vs Heavy Third-Party Agent Frameworks
- **Status**: Accepted
- **Context**: Heavy orchestration frameworks (LangChain, CrewAI, etc.) impose rigid prompt structures, obscure streaming tool-call errors, lag behind provider features (Anthropic prompt caching, Gemini thought tokens), and bloat debugging.
- **Decision**: Build a lean, explicit TypeScript agent state machine (`packages/core-agent`) and thin typed adapters wrapping official vendor SDKs (`@anthropic-ai/sdk`, `openai`, `@google/genai`, OpenAI-compatible HTTP/SSE) behind `IModelProvider` (`packages/core-models`).
- **Consequences**:
  - (+) Total deterministic control over pause/resume persistence, token accounting, loop detection, and approval interrupts.
  - (-) Team owns adapter updates when providers ship new API fields (isolated to single-file adapters).

## ADR-009: Two-Channel Terminal Architecture (`PtySession` + `CommandExec`)
- **Status**: Accepted
- **Context**: Interactive shells (REPLs, dev servers, color TUIs) need full ConPTY streams (`node-pty`), whereas short deterministic verification commands (`pnpm test`, `git status`) need reliable exit codes, separated stdout/stderr, and clean timeouts without shell prompt parsing races.
- **Decision**: `packages/core-terminal` provides both:
  1. `PtySession` (`node-pty` ConPTY) for user interactive terminals and long-running background dev servers.
  2. `CommandExec` (`child_process.spawn` with `shell: false` / explicit shell invocation + process tree termination via `taskkill /T /F` on Windows) for deterministic single-shot agent tool execution, optionally streaming live output into an audited terminal view card.
- **Consequences**:
  - (+) Eliminates fragile prompt-scraping bugs for test exit codes while preserving rich interactive terminals.
  - (-) Two execution paths share one `CommandPolicyEngine` and `AuditLogger` to avoid policy drift.

## ADR-010: Bundled `@vscode/ripgrep` & `web-tree-sitter` WASM vs Host CLI Dependencies
- **Status**: Accepted
- **Context**: Environment inspection confirmed `rg` and `fd` are absent on the host Windows `PATH`, and compiling C++ `tree-sitter` language bindings per grammar is brittle across Node upgrades.
- **Decision**: Bundle `@vscode/ripgrep` for cross-file search and `web-tree-sitter` WASM grammars for structural AST chunking/symbol extraction.
- **Consequences**:
  - (+) Zero external binary prerequisites on user machines; deterministic search & parsing performance.
  - (-) Slightly larger packaged installer (`~15–20 MB` for `rg` + core WASM grammars).
