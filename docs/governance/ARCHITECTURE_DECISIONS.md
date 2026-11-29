# ARCHITECTURE_DECISIONS.md — Authoritative Architecture Decision Records (ADRs)

All architectural choices below are binding across **Forge IDE** unless superseded by a numbered ADR approved prior to implementation.

---

## ADR-001: Out-of-Process Node.js `v22` Core Daemon (`forge-daemon`) vs Embedded Electron Main Logic
- **Status**: Accepted *(Clarified in Wave 1 per `AUD-001`)*
- **Context**: Running AI agent loops, SQLite indexing, AST chunking, file watchers, and PTY sessions directly inside the Electron Main process risks blocking UI IPC events, ties native C++ addon ABIs to Electron's Node version, and prevents running headless backend tests without Electron. Packaged desktop builds must also run cleanly on clean user machines without assuming a preinstalled system `node` CLI.
- **Decision**: Isolate all core IDE backend logic inside a dedicated Node.js `v22` LTS subprocess (`apps/daemon`, targeting V8 `NODE_MODULE_VERSION 127`), leaving Electron Main strictly responsible for OS windows, `safeStorage` secret vault (`%APPDATA%/ForgeIDE/state/vault.json`, never inside daemon SQLite), `WebContentsView` browser panes, and IPC bridging. Runtime policy separates five concerns explicitly:
  1. **Minimum Supported Development Range**: `>=22.18.0 <23.0.0` (matching root `package.json` `engines.node` lower bound, bounded below Node `23` to preserve ABI `127`; never conflated with an exact patch pin).
  2. **CI Node.js Version Policy**: Node `22.x` LTS (`>=22.18.0 <23.0.0`) on `windows-latest` (`win32-x64`), with exact runner version declared in `.github/workflows/*.yml` when CI workflows are added.
  3. **Exact Production Bundled Binary Version (`apps/desktop`)**: When bundling Electron desktop artifacts (`Phase 2` `DaemonSupervisor` packaging verification and `Phase 8` installer release), `apps/desktop` bundles an **exact `22.y.z` patch release** of official `win32-x64` `node.exe` via `electron-builder` `extraResources` (`resources/bin/node.exe` on Windows `x64`; `resources/bin/node` on macOS/Linux) with `asarUnpack` rules for native `.node` addons, `@vscode/ripgrep`, and `web-tree-sitter` `.wasm` assets—never spawning `process.execPath` with `ELECTRON_RUN_AS_NODE=1`. Selecting and locking that exact `22.y.z` patch is a **mandatory Phase 2 / Phase 8 desktop-packaging gate**, NOT a blocker for Phase 1 headless daemon development.
  4. **SHA-256 Checksum & Signature Verification**: Production acquisition/packaging scripts must verify the bundled `node.exe` against the official `nodejs.org/dist/v22.y.z/SHASUMS256.txt` SHA-256 digest (plus Authenticode signature check in release builds), failing build/launch on mismatch.
  5. **Native Module ABI Compatibility**: NAN/V8 C++ addons (`better-sqlite3`, `node-pty`) target **`NODE_MODULE_VERSION 127`** (enforced at daemon startup via `process.versions.modules === '127'`), while Node-API addons (`@parcel/watcher`, Win32 N-API helper) target **`N-API v9+`** without `@electron/rebuild`.
- **Consequences**:
  - (+) Renderer reloads or UI crashes do not kill running agent tasks or dev servers.
  - (+) NAN/V8 addons build once for ABI `127` and Node-API addons remain patch-resilient within `>=22.18.0 <23.0.0`.
  - (+) Headless Phase 1 persistence/daemon work proceeds immediately without artificial production binary bundling, while Phase 2/8 packaging enforces exact patch + SHA-256 verification.
  - (-) Packaged desktop installer includes the verified exact `22.y.z` Node.js runtime binary and must validate its integrity/version at `DaemonSupervisor` launch.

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
  - (-) Requires a minimal Win32 N-API addon (`x64` C++ MSVC / prebuilt N-API binary in the daemon's Win32 native helper) providing both `CreateNamedPipeW` (`FILE_FLAG_FIRST_PIPE_INSTANCE`, `PIPE_REJECT_REMOTE_CLIENTS`, current-User-SID DACL) and Win32 Job Object lifecycle handles (`ADR-009`); future remote/SSH dev mode requires an explicit transport adapter implementing `IRpcTransport`.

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

## ADR-007: Out-of-Repo Storage Default (`%APPDATA%/ForgeIDE`) & Persistent UUID Workspace Identity
- **Status**: Accepted *(Updated in Wave 1 per `AUD-019`)*
- **Context**: Storing SQLite databases, embeddings, or large screenshot artifacts inside the user's project directory risks accidental `git add .` commits and bloats project watchers. Additionally, deriving workspace IDs by hashing `root_path` causes moved/renamed project folders to silently orphan historical agent runs, artifacts, and checkpoints.
- **Decision**: Store all SQLite databases, vector chunks, checkpoints, logs, and artifacts under OS app-data (`%APPDATA%/ForgeIDE/workspaces/<workspaceId>/` on Windows), storing only explicit opt-in human-authored project rules/configs (`.forge/rules.md`, `.forge/config.json`) inside the repo when requested. Each registered workspace receives a persistent **UUIDv4 `workspace.id`** minted once by `forge-daemon` (`WorkspaceRepo` in `apps/daemon`) and persisted in `global.db` `workspaces`, decoupling storage from filesystem path changes.
- **Consequences**:
  - (+) Zero workspace pollution across shared/read-only Git repos, and moving/renaming a workspace folder preserves its entire `workspace.db` history, checkpoints, and artifacts cleanly via `workspace.relocate`.
  - (-) Moving/renaming a workspace folder outside the IDE requires updating `workspaces.root_path` for the preserved UUID via `workspace.relocate` when reopened.

## ADR-008: Native Provider SDKs Behind `IModelProvider` vs Heavy Third-Party Agent Frameworks
- **Status**: Accepted
- **Context**: Heavy orchestration frameworks (LangChain, CrewAI, etc.) impose rigid prompt structures, obscure streaming tool-call errors, lag behind provider features (Anthropic prompt caching, Gemini thought tokens), and bloat debugging.
- **Decision**: Build a lean, explicit TypeScript agent state machine (`packages/core-agent`) and thin typed adapters wrapping official vendor SDKs (`@anthropic-ai/sdk`, `openai`, `@google/genai`, OpenAI-compatible HTTP/SSE) behind `IModelProvider` (`packages/core-models`).
- **Consequences**:
  - (+) Total deterministic control over pause/resume persistence, token accounting, loop detection, and approval interrupts.
  - (-) Team owns adapter updates when providers ship new API fields (isolated to single-file adapters).

## ADR-009: Two-Channel Terminal Architecture (`PtySession` + `CommandExec`) & Win32 Job Object Lifecycle
- **Status**: Accepted *(Updated in Wave 1 per `AUD-014`)*
- **Context**: Interactive shells (REPLs, dev servers, color TUIs) need full ConPTY streams (`node-pty`), whereas short deterministic verification commands (`pnpm test`, `git status`) need reliable exit codes, separated stdout/stderr, `shell: false` argument safety, and clean timeouts without shell prompt parsing or orphaned grandchild processes.
- **Decision**: `packages/core-terminal` provides both:
  1. `PtySession` (`node-pty` ConPTY) for user interactive terminals and long-running background/agent terminals.
  2. `CommandExec` (`child_process.spawn` with mandatory `shell: false` direct `executable + argv[]` for allowlisted verification commands and internal Git/tool spawns, falling back to explicit shell invocation only under approval) for deterministic single-shot agent tool execution.
  On Windows (`win32-x64`), `ProcessTreeReaper` attaches daemon-spawned `CommandExec` and agent `PtySession` processes to dedicated **Win32 Job Objects** (`JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE`, without breakaway flags) via the Win32 N-API helper (with `taskkill /PID <pid> /T /F` fallback; never `wmic.exe`). Job Objects guarantee process-tree tracking/termination—they are explicitly **not** an OS security sandbox.
- **Consequences**:
  - (+) Eliminates fragile prompt-scraping bugs, prevents command-string shell injection on direct `argv[]` runs (with zero shell normalization mutating `args[]`), and prevents leaked grandchild dev servers after timeout/cancellation/daemon crash.
  - (-) Three mutually isolated policy paths inside `CommandPolicyEngine` (Direct `{ executable, args[], cwd }`, `cmd.exe`, and `powershell.exe`/`pwsh.exe`) share `AuditLogger` while avoiding cross-shell normalization leaks; OS privilege/ACL sandboxing remains governed by user OS permissions + pre-execution `ApprovalGate`.

## ADR-010: Bundled `@vscode/ripgrep` & `web-tree-sitter` WASM vs Host CLI Dependencies
- **Status**: Accepted
- **Context**: Environment inspection confirmed `rg` and `fd` are absent on the host Windows `PATH`, and compiling C++ `tree-sitter` language bindings per grammar is brittle across Node upgrades.
- **Decision**: Bundle `@vscode/ripgrep` for cross-file search and `web-tree-sitter` WASM grammars for structural AST chunking/symbol extraction.
- **Consequences**:
  - (+) Zero external binary prerequisites on user machines; deterministic search & parsing performance.
  - (-) Slightly larger packaged installer (`~15–20 MB` for `rg` + core WASM grammars).
