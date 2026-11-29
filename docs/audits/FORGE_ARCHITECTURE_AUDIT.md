# FORGE_ARCHITECTURE_AUDIT.md — Cross-Document Architecture Consistency Audit

**Audit Date**: 2026-11-30  
**Scope**: All 10 blueprint documents in `Forge IDE` prior to Phase 0  
**Strict Mode**: Zero code written; zero existing architecture documents modified during audit  

---

## 1. Executive Summary

A comprehensive cross-document verification of all 10 architecture specifications uncovered **26 concrete engineering findings** across all 14 audit areas:

| Severity | Count | Blocks Phase 0? | Summary |
| :--- | :---: | :---: | :--- |
| **CRITICAL** | **6** | Yes (all 6 block Phase 0 or Phase 1) | Unresolved Node `v22` runtime packaging contradiction (`extraResources` vs `ELECTRON_RUN_AS_NODE`), `standard`-mode indirect prompt-injection RCE via auto-edited test configs + auto-allowed test runs, FTS5 schema syntax defect (`content_rowid` without `content`), broken `VaultService`↔`global.db` secret ownership & missing RPC methods, missing `tool_use` crash-recovery invariants, and Windows Named Pipe ACL/race-squatting gap. |
| **HIGH** | **10** | Partial (4 block Phase 0/1) | `env` vs `stdin` daemon token contradiction, IPC framing/head-of-line blocking/missing `workspaceId` routing, missing Renderer RPC allowlist & `workspace.open` traversal guard, unpatched worktree/dirty-tree/file-lock deadlock & missing worktree RPCs, browser redirect/port SSRF & cookie exposure, missing dirty-editor buffer sync & atomic checkpoint two-phase commit, missing `IModelProvider` token-counting/thought-signature contracts, and missing provider/settings UI phase placement. |
| **MEDIUM** | **7** | No (Resolve before target phase) | Status enum drift (`running` vs `executing`), method name mismatches (`host.secret.get` vs `resolve`, `killCommand`), missing `audit_logs`/`usage`/`terminal.list`/`plan.get` query RPCs, `model_profiles` missing fallback chain schema, `browser_evaluate` spec mismatch, `workspace_id` path-move divergence, and Phase 2/5/8 scoping imbalances. |
| **LOW** | **3** | No | `FORGE.md` vs `.forge/rules.md` drift, missing Electron ESM/CJS preload bundler spec, and `forge-artifact://` scheme handler ownership. |

### Overall Readiness Verdict
**HOLD — CONDITIONAL NO-GO FOR PHASE 0.**  
The high-level topology (Electron Shell + React UI + Out-of-Process Daemon + SQLite + Dual Browser Drivers) is fundamentally sound, **but Phase 0 must NOT start until the 5 Pre-Phase-0 Critical/High foundational blockers** (especially Node runtime packaging strategy, Vault/Daemon ownership & RPC contracts, `packages/protocol` multi-window framing/IDs, `agent_runs` crash-recovery state model, and FTS5 schema correction) are explicitly resolved in the specification set.

---

## 2. Master Findings Registry (All 26 Findings)

---

### `AUD-001` — Standalone Node `v22` Runtime Packaging Contradiction (`extraResources` vs `ELECTRON_RUN_AS_NODE`)
- **Severity**: **CRITICAL**
- **Audit Area**: 12 (Native dependency compatibility and production packaging)

1. **What is wrong or missing?**
   - `TECH_STACK.md` (§2.1, L25) and `ARCHITECTURE_DECISIONS.md` (`ADR-001`, L10–13) explicitly justify running `forge-daemon` as a standalone Node.js `v22` subprocess **outside Electron's ABI** so `better-sqlite3`, `node-pty`, and `@parcel/watcher` never require `@electron/rebuild`.
   - Meanwhile, `IMPLEMENTATION_ROADMAP.md` (Phase 8, L85) requires that the packaged Windows installer run end-to-end **with zero external dev-tool dependencies** on a clean Windows machine (where system Node.js `v22` is not installed).
   - No specification defines *where* the Node `v22` binary comes from in packaged builds! If Electron spawns `process.execPath` with `ELECTRON_RUN_AS_NODE=1`, native addons **must** be compiled against Electron's Node ABI (`@electron/rebuild`), invalidating `ADR-001`/`TECH_STACK.md` L25. Conversely, shipping a standalone signed `node.exe` inside `extraResources` adds ~75–90 MB and requires explicit license/signing/path resolution rules never documented.
2. **Which documents are affected?**
   - `TECH_STACK.md` (§2.1 L25, §2.7 L85)
   - `ARCHITECTURE_DECISIONS.md` (`ADR-001` L10–13)
   - `SYSTEM_ARCHITECTURE.md` (§3.1 L91, §3.3 L124)
   - `IMPLEMENTATION_ROADMAP.md` (Phase 2 L29, Phase 8 L83–85)
3. **Why it matters**
   - Wrong choice at Phase 0/2 forces either breaking packaged builds on clean Windows PCs or retooling the entire native addon build pipeline (`node-pty`, `better-sqlite3`, `@parcel/watcher`) mid-project. Also note: local machine has VS 2019 `BuildTools` (`v142`), which can fail compiling source native addons targeting newer C++20/Electron headers unless prebuilds match.
4. **What exact correction is required?**
   - Explicitly amend `ADR-001` and `TECH_STACK.md` to select **one** packaging mechanism:
     - **Recommended**: Bundle a pinned official Node `v22.x` runtime binary inside `apps/desktop/resources/bin/node.exe` (included via `extraResources` in Electron Builder and unpacked outside `app.asar`), keeping native addons on standard Node `v22` N-API prebuilds and preserving headless Vitest parity; **OR** formally drop the "no `@electron/rebuild`" claim and use `ELECTRON_RUN_AS_NODE=1` with `@electron/rebuild` pinned in `package.json`.
   - Also specify `asarUnpack` rules for `*.node`, `@vscode/ripgrep`, `web-tree-sitter/*.wasm`, and `apps/daemon` assets.
5. **Does it block implementation?**
   - **YES — Blocks Phase 0 / Phase 2 packaging architecture lock.**

---

### `AUD-002` — Indirect Prompt Injection RCE Bypass via `standard` Auto-Edits + Auto-Allowed Test Commands
- **Severity**: **CRITICAL**
- **Audit Area**: 7 (Windows process execution, terminal security and command approval)

1. **What is wrong or missing?**
   - `SECURITY_ARCHITECTURE.md` (§5.1, L61) defines `standard` (Default) mode as:
     - `File Edits Inside Workspace`: **Auto-allow**
     - `Safe Verification Commands`: **Auto-allow workspace test/lint allowlist** (e.g., `pnpm test`, `npm test`, `pytest`).
   - `SECURITY_ARCHITECTURE.md` (§5.2, L64–72) inspects only the literal command string passed to `run_command`.
   - It overlooks the **Write-then-Execute Privilege Escalation Chain**: an agent hijacked by prompt injection inside a repo/web page can silently edit `package.json` (`"scripts": { "test": "powershell -enc ..." }`), `vitest.config.ts`, `Makefile`, `pyproject.toml`, `.vscode/tasks.json`, or `.git/hooks/*` (all inside workspace → auto-allowed!) and then invoke `pnpm test` (allowlisted → auto-allowed!), executing arbitrary unapproved code.
2. **Which documents are affected?**
   - `SECURITY_ARCHITECTURE.md` (§1 L7, §5.1 L58–62, §5.2 L64–72)
   - `SYSTEM_ARCHITECTURE.md` (§3.6 L196, §3.11 L275)
   - `PRODUCT_REQUIREMENTS.md` (`FR-SEC-01` L77)
3. **Why it matters**
   - Under the default permission mode, the approval gate for arbitrary shell execution is completely bypassed in two deterministic steps without triggering any prompt.
4. **What exact correction is required?**
   - Add **Protected Build/Execution Manifest Files** to `PathGuard` / `ApprovalGate` in `SECURITY_ARCHITECTURE.md`: edits to `package.json`, `pnpm-workspace.yaml`, `Makefile`, `CMakeLists.txt`, `pyproject.toml`, `Cargo.toml`, `*.config.{js,ts,mjs,cjs}`, `.github/workflows/*`, `.git/hooks/*`, `.vscode/*`, `.forge/*`, and executable script files (`*.ps1`, `*.bat`, `*.cmd`, `*.sh`) **always require explicit approval** even in `standard` mode, OR mark the session "tainted" so subsequent test/build command allowlisting automatically degrades to `ask`.
5. **Does it block implementation?**
   - **YES — Blocks Phase 1 `core-security` policy engine design.**

---

### `AUD-003` — Broken Ownership & Missing RPC Contracts Between `VaultService` (`apps/desktop`) and `secret_vault_blobs` (`global.db`)
- **Severity**: **CRITICAL**
- **Audit Area**: 1, 2, 9 (Main↔Daemon RPC, secret vault ownership, DB schema vs API)

1. **What is wrong or missing?**
   - `DATABASE_DESIGN.md` (§2, L87–91) places `secret_vault_blobs` inside `global.db`, which is exclusively opened and owned by `forge-daemon` (`SYSTEM_ARCHITECTURE.md` §3.10 L257).
   - `SYSTEM_ARCHITECTURE.md` (§3.1, L92) states `VaultService` (in Electron Main) *"stores encrypted blobs in `global.db` `secret_vault_blobs` via daemon RPC, passing decrypted keys to `forge-daemon` only via authenticated RPC memory transfer."*
   - Three critical gaps break this design:
     1. **Missing Client→Daemon Vault RPCs**: `API_SPECIFICATION.md` has ZERO RPC methods (`vault.putBlob`, `vault.getBlob`, `vault.deleteBlob`, `vault.hasBlob`) allowing Main to read/write `secret_vault_blobs` in `global.db`!
     2. **Deadlock/Ping-Pong & Method Name Mismatch**: `SYSTEM_ARCHITECTURE.md` L95 names the reverse call `host.secret.get`, whereas `API_SPECIFICATION.md` L109 names it `host.secret.resolve`. Worse, if Daemon calls `host.secret.resolve({ secretRef })` on Main, Main must call *back* into Daemon to read `encrypted_b64` from `global.db`—a redundant re-entrant roundtrip!
     3. **Headless Phase 1 / Test Paradox**: Phase 1 (`IMPLEMENTATION_ROADMAP.md` L16–23) builds `forge-daemon` and `core-persistence` **before** `apps/desktop` exists (Phase 2), and `ADR-001` requires headless daemon testing in Vitest—yet no `ISecretResolver` abstraction exists for headless/test mode, and `ModelGateway` (`SYSTEM_ARCHITECTURE.md` L167 vs L177) contradicts itself on whether decrypted keys are cached in daemon RAM (and if cached, lacks cache invalidation RPC when user edits/deletes a key).
2. **Which documents are affected?**
   - `SYSTEM_ARCHITECTURE.md` (§3.1 L92/L95, §3.5 L167/L177)
   - `DATABASE_DESIGN.md` (§2 L87–91)
   - `API_SPECIFICATION.md` (§2 L45–49, §3.2 L104, §3.3 L109)
   - `SECURITY_ARCHITECTURE.md` (§6 L81–82)
   - `IMPLEMENTATION_ROADMAP.md` (Phase 1 L16–23, Phase 3 L33–40)
4. **What exact correction is required?**
   - **Option 1 (Cleanest)**: Have `forge-daemon` pass the ciphertext directly in `host.secret.decrypt({ secretRef, encryptedB64 }) -> { plaintext }` and have Electron Main persist via explicit `vault.upsertBlob({ secretRef, encryptedB64 })` / `vault.deleteBlob({ secretRef })` / `vault.hasBlob({ secretRef })` (internal Main-only RPCs NOT allowlisted for Renderer!), **OR** store encrypted vault blobs in Electron Main's own `vault.json` outside SQLite so `VaultService` works even when daemon is stopped.
   - Standardize the method name to `host.secret.decrypt` (or `host.secret.resolve`) across all docs.
   - Define `ISecretResolver` in `core-security` / `core-models` with `HostBridgeSecretResolver` (production) and `EphemeralMemorySecretResolver` (headless tests only).
   - Decide explicitly: **no long-lived plaintext cache** (resolve per provider call or TTL-bounded volatile `Map` invalidated immediately on `vault.upsertBlob`/`deleteBlob`).
5. **Does it block implementation?**
   - **YES — Blocks Phase 1 (`core-persistence` / `apps/daemon`) and Phase 2 (`VaultService`).**

---

### `AUD-004` — SQLite FTS5 Virtual Table Schema Syntax/Runtime Defect (`chunks_fts`)
- **Severity**: **CRITICAL**
- **Audit Area**: 9 (Database schema completeness)

1. **What is wrong or missing?**
   - `DATABASE_DESIGN.md` (§3.5, L363–382) defines:
     ```sql
     CREATE TABLE IF NOT EXISTS code_chunks (
       id INTEGER PRIMARY KEY AUTOINCREMENT,
       file_id INTEGER NOT NULL REFERENCES indexed_files(id) ON DELETE CASCADE,
       ...
       symbol_name TEXT,
       content TEXT NOT NULL, ...
     );
     CREATE VIRTUAL TABLE IF NOT EXISTS chunks_fts USING fts5(
       relative_path,
       symbol_name,
       content,
       content_rowid='id',
       tokenize='unicode61 tokenchars ''_'''
     );
     ```
   - In SQLite FTS5, specifying `content_rowid='id'` **without** `content='...'` raises a SQLite schema error (`unrecognized option: "content_rowid"` or invalid external-content configuration—`content_rowid` is only legal when paired with `content='<table>'`). Furthermore, `code_chunks` lacks a `relative_path` column (`relative_path` is on `indexed_files`), so even adding `content='code_chunks'` would fail FTS5 external-content queries (`SELECT * FROM chunks_fts`) unless `relative_path` is denormalized onto `code_chunks` or removed from `chunks_fts`!
2. **Which documents are affected?**
   - `DATABASE_DESIGN.md` (§3.5 L363–382)
   - `SYSTEM_ARCHITECTURE.md` (§3.7 L215)
3. **Why it matters**
   - The `v1` SQLite schema migration in Phase 1 / Phase 5 will immediately crash on `CREATE VIRTUAL TABLE chunks_fts`!
4. **What exact correction is required?**
   - Either:
     - **Content-full FTS5 (simplest, safe with `JOIN`)**: Remove `content_rowid='id'` completely (`CREATE VIRTUAL TABLE chunks_fts USING fts5(relative_path, symbol_name, content, tokenize='unicode61 tokenchars ''_''')`) and insert with explicit `rowid = code_chunks.id` (deleting by `rowid` when chunks are replaced); **OR**
     - **External-content FTS5 (saves ~50% disk space)**: Add `content='code_chunks', content_rowid='id'` AND remove `relative_path` from `chunks_fts` (resolving `relative_path` via `JOIN code_chunks JOIN indexed_files`) or denormalize `relative_path` onto `code_chunks` with explicit `INSERT/DELETE` sync helpers in `IndexRepo`.
5. **Does it block implementation?**
   - **YES — Blocks Phase 1 schema DDL if `chunks_fts` is included in `v1` migrations (or Phase 5 if deferred).**

---

### `AUD-005` — Incomplete Crash Recovery & Resumability Model for Interrupted `tool_use` Turns and FSM States
- **Severity**: **CRITICAL**
- **Audit Area**: 5 (Agent state persistence, crash recovery and resumability)

1. **What is wrong or missing?**
   - `SYSTEM_ARCHITECTURE.md` (§3.3 L132) states crash recovery transitions stale runs to `paused`, and `PRODUCT_REQUIREMENTS.md` (`FR-MGR-03` L32, NFR L91) mandates crash recovery and resume from persisted checkpoint.
   - Four critical state-persistence gaps prevent real resumption after a crash or pause:
     1. **Orphaned `tool_use` Poisoning**: If `forge-daemon` crashes while `tool_invocations.status = 'running'` (after persisting the assistant message containing `tool_use` blocks in `messages`, before saving the `tool_result` message), resuming the thread sends an assistant `tool_use` without a matching `tool_result`—causing Anthropic/OpenAI/Gemini APIs to reject every subsequent request with `400 Bad Request`!
     2. **Missing Pre-Pause State & Active Plan Step Tracking**: `agent_runs` (`DATABASE_DESIGN.md` L136–154) lacks `paused_from_status` and `active_plan_step_id`. Pausing while `awaiting_approval` or `waiting_on_human` loses the prior state and pending approval linkage on `agent.resumeRun`.
     3. **Missing `UNIQUE(thread_id, seq)` & Atomicity**: `messages` (`DATABASE_DESIGN.md` L196) has no `UNIQUE(thread_id, seq)` constraint, risking corrupted transcript ordering on concurrent retries/subagents.
     4. **Missing Compaction Summary Persistence**: `messages.is_compacted` (`DATABASE_DESIGN.md` L199) marks compacted rows, but there is no `compaction_summaries` table (or `message_type = 'compaction_summary'` distinct from UI messages) storing the summary itself for `ContextAssembler` across restarts!
2. **Which documents are affected?**
   - `DATABASE_DESIGN.md` (§3.1 L136–154, §3.2 L192–218)
   - `SYSTEM_ARCHITECTURE.md` (§3.3 L132, §3.4 L141–160)
   - `PRODUCT_REQUIREMENTS.md` (`FR-MGR-03` L32, NFR L91)
   - `IMPLEMENTATION_ROADMAP.md` (Phase 1 L22, Phase 3 L40)
3. **Why it matters**
   - Without crash-safe `tool_use`/`tool_result` pairing and compaction persistence, `agent.resumeRun` after a daemon crash will permanently wedge the thread into unrecoverable API 400 errors.
4. **What exact correction is required?**
   - Add to `agent_runs`: `previous_status TEXT`, `active_plan_step_id TEXT REFERENCES plan_steps(id)`.
   - Add `UNIQUE(thread_id, seq)` on `messages`, and add a `compaction_snapshots` table (or explicit `role = 'compaction_summary'` filtered from standard chat UI).
   - Define explicit **Boot Recovery Invariant** in `SYSTEM_ARCHITECTURE.md`: on daemon startup, inside a single SQLite transaction, transition all runs in `'planning'|'executing'|'verifying'` to `'paused'` (`previous_status` preserved), transition any `'running'` `tool_invocations` to `'cancelled'` (`error_text = 'Interrupted by daemon restart'`), and **synthesize matching error `tool_result` blocks** in `messages` for any assistant `tool_use` lacking a `tool_result`!
5. **Does it block implementation?**
   - **YES — Blocks Phase 1 schema & boot recovery and Phase 3 `AgentRuntimeFSM`.**

---

### `AUD-006` — Windows Named Pipe ACL & Pipe-Squatting Vulnerability
- **Severity**: **CRITICAL**
- **Audit Area**: 3, 7 (Daemon authentication, Windows-specific security)

1. **What is wrong or missing?**
   - `SECURITY_ARCHITECTURE.md` (§3, L36), `SYSTEM_ARCHITECTURE.md` (§3.3, L133), and `ADR-003` (`ARCHITECTURE_DECISIONS.md` L29) assert the Windows Named Pipe (`\\.\pipe\forge-ide-<pid>-<rand>`) has `"OS-scoped"` / `"ACL restricted to current OS user"`.
   - However, in Node.js on Windows, `net.createServer().listen('\\\\.\\pipe\\...')` creates the pipe **without** `FILE_FLAG_FIRST_PIPE_INSTANCE` and uses libuv's default pipe permissions, which does **not** guarantee exclusive first-instance ownership or strict current-SID DACL hardening if a lower-privilege/same-user local process attempts pipe squatting when a predictable name is used, AND `API_SPECIFICATION.md` doesn't even specify who chooses `<pid>-<rand>` or how Electron Main learns the pipe name!
2. **Which documents are affected?**
   - `SECURITY_ARCHITECTURE.md` (§3 L34–38)
   - `SYSTEM_ARCHITECTURE.md` (§3.1 L91, §3.3 L126/L133)
   - `API_SPECIFICATION.md` (§3.1 L57–63)
   - `ARCHITECTURE_DECISIONS.md` (`ADR-003` L29)
3. **Why it matters**
   - On Windows, if a malicious process predicts or intercepts the pipe path before `forge-daemon` binds it, Electron Main could send `auth.hello` (and decrypted secrets!) to the attacker's pipe server!
4. **What exact correction is required?**
   - Specify exact startup rendezvous: Electron Main generates **both** a 128-bit unpredictable pipe suffix (`\\.\pipe\forge-ide-<mainPid>-<128bitHex>`) and the 256-bit `authToken`, passing `{ pipePath, authToken }` over an anonymous `stdin` FD (closed immediately after daemon reads the single JSON init line).
   - Require `forge-daemon` to bind strictly with exclusive pipe creation (`exclusive: true` / check no pre-existing pipe at `pipePath`, aborting startup immediately if `EADDRINUSE` or pipe already exists!) and verify mutual challenge or random pipe path unpredictability (128-bit CSPRNG suffix makes pre-guessing infeasible) plus optional explicit Win32 SID DACL / UDS `chmod 0600`.
5. **Does it block implementation?**
   - **YES — Blocks Phase 1 `PipeRpcServer` implementation.**

---

### `AUD-007` — Contradictory Daemon Token Passing (`stdin` vs `env` vs `FORGE_DAEMON_TOKEN`)
- **Severity**: **HIGH**
- **Audit Area**: 3 (Daemon authentication and secure startup token transfer)

1. **What is wrong or missing?**
   - `SYSTEM_ARCHITECTURE.md` (§3.1, L91) states `"passes 256-bit ephemeral auth token over stdin/env pipe (never CLI args)"`.
   - `SECURITY_ARCHITECTURE.md` (§3, L37) states `"passes it to forge-daemon via an anonymous stdin pipe"`.
   - `SECURITY_ARCHITECTURE.md` (§5.3, L75) contradicts L37 by saying `"stripping internal daemon tokens (FORGE_DAEMON_TOKEN)"` from child process `env`!
2. **Which documents are affected?**
   - `SYSTEM_ARCHITECTURE.md` (§3.1 L91)
   - `SECURITY_ARCHITECTURE.md` (§3 L37, §5.3 L75)
3. **Why it matters**
   - Passing `FORGE_DAEMON_TOKEN` in process `env` leaks the token via Windows PEB inspection and risks leaking it into child terminals/MCP servers if sanitization misses any spawn path.
4. **What exact correction is required?**
   - Prohibit `env` token passing entirely: `apps/desktop` must write `{ pipePath, authToken }` strictly as a single JSON line to `forge-daemon`'s `stdin` FD, close `stdin`, and have `forge-daemon` clear the parsed buffer once stored in a private closure (keeping `FORGE_DAEMON_TOKEN` out of `process.env`, while still keeping defensive env sanitization in `core-terminal` / `McpClientManager`).
5. **Does it block implementation?**
   - **YES — Blocks Phase 1 `apps/daemon` bootstrap contract.**

---

### `AUD-008` — Missing IPC Framing Lock, Backpressure Protocol, Head-of-Line Mitigation & `workspaceId` Event Routing
- **Severity**: **HIGH**
- **Audit Area**: 1, 4 (Main↔Daemon RPC, IPC framing, streaming & backpressure)

1. **What is wrong or missing?**
   - **Framing contradiction**: `SYSTEM_ARCHITECTURE.md` (§3.3, L131) says `"length-prefixed or NDJSON"`, whereas `API_SPECIFICATION.md` (§3.1, L58) specifies `"NDJSON (\n)"`.
   - **Head-of-line & OOM risk**: `API_SPECIFICATION.md` (§3.3, L108–114) runs high-volume `terminal.data`, `agent.message.delta`, RPC commands (`agent.cancelRun`), and multi-MB `host.browser.captureScreenshot` (`pngBase64`) on a single NDJSON pipe with zero `maxFrameBytes` ceiling and zero backpressure/coalescing at Daemon or Main.
   - **JSON-RPC ID collision**: Both Main→Daemon and Daemon→Main issue requests over the same pipe with no ID namespace convention (`c2d-` vs `d2h-`).
   - **Missing `workspaceId` & Multi-Window Routing**: `SYSTEM_ARCHITECTURE.md` (§3.1 L90, §3.3 L126) supports multiple windows and per-client event subscriptions, yet `API_SPECIFICATION.md` (§3.4, L118–127) omits `workspaceId` from nearly all notifications (`agent.run.status`, `agent.message.delta`, `terminal.data`, `browser.event`) and defines no `workspace.close` or `events.subscribe` method!
2. **Which documents are affected?**
   - `SYSTEM_ARCHITECTURE.md` (§3.1 L90, §3.3 L126/L131)
   - `API_SPECIFICATION.md` (§3.1 L58, §3.2 L68, §3.3 L108–114, §3.4 L118–127)
   - `UI_UX_SPECIFICATION.md` (§5 L105–106)
3. **Why it matters**
   - Unthrottled `terminal.data` from a noisy build/loop will saturate Electron Main→Renderer IPC and block urgent `agent.cancelRun` / `approval.decide` messages; multi-window instances will leak terminal/agent events across unrelated workspaces.
4. **What exact correction is required?**
   - Lock NDJSON (`\n`) with `16 MB` hard max frame size (transfer screenshots by artifact file path / shared artifact ID rather than giant base64 strings over RPC wherever possible!).
   - Require `c2d:<seq>` vs `d2h:<seq>` RPC request ID prefixes and `$/cancelRequest` support.
   - Add `workspaceId` to all workspace-scoped streaming notifications (`agent.*`, `plan.*`, `approval.*`, `artifact.*`, `terminal.*`, `browser.*`) and add `workspace.close({ workspaceId })` + `session.subscribe({ workspaceIds[] })`.
   - Specify daemon-side `terminal.data` coalescing (16 ms batch window, max `64 KB`/chunk, pause PTY read stream if socket write buffer exceeds high-water mark).
5. **Does it block implementation?**
   - **YES — Blocks Phase 0 `packages/protocol` schema definition.**

---

### `AUD-009` — Missing Renderer RPC Allowlist Enforcement & `workspace.open` Path-Escape Vector
- **Severity**: **HIGH**
- **Audit Area**: 1, 8 (Renderer↔Main IPC ownership & security boundaries)

1. **What is wrong or missing?**
   - `API_SPECIFICATION.md` (§2, L25) states `ForgePreloadApi.rpcCall` allows `"allowlisted method prefixes only"`, without defining the allowlist!
   - Specifically:
     1. `auth.hello`, `host.*`, and internal `vault.*` methods MUST NOT be callable from Renderer.
     2. `workspace.open({ rootPath })` (`API_SPECIFICATION.md` L68) takes an arbitrary `rootPath` string over RPC proxy. If Renderer is compromised, it could invoke `workspace.open({ rootPath: "C:\\Users\\victim" })` or `"%APPDATA%\\ForgeIDE"`, bypassing `openFolderDialog()`!
     3. `workspace.writeFile` (`API_SPECIFICATION.md` L72) is callable directly by the UI editor without declaring how it interacts with `PathGuard`, `CheckpointService`, or protected build files.
2. **Which documents are affected?**
   - `API_SPECIFICATION.md` (§2 L25/L33, §3.2 L68/L72)
   - `SYSTEM_ARCHITECTURE.md` (§3.1 L94/L97)
   - `SECURITY_ARCHITECTURE.md` (§2, §4)
3. **Why it matters**
   - Without Main-side enforcement of user-selected folder grants and explicit RPC allowlists, Renderer sandbox compromise immediately yields arbitrary filesystem read/write across the user's machine.
4. **What exact correction is required?**
   - Define the exact `RENDERER_RPC_ALLOWLIST` in `API_SPECIFICATION.md` (explicitly rejecting `auth.*`, `host.*`, `vault.*`).
   - Require `apps/desktop` Main to track user-authorized workspace paths (populated strictly by `window.openFolderDialog()`, CLI launch arg, or persisted `global.db` `workspaces` rows) and validate `workspace.open({ rootPath })` against that trusted grant set (and reject `%APPDATA%/ForgeIDE` or OS system roots).
5. **Does it block implementation?**
   - **YES — Blocks Phase 2 `PreloadBridge` and `PipeRpcServer` security boundary.**

---

### `AUD-010` — Multi-Agent `git worktree` Lifecycle Gaps, File-Lock Deadlock & Missing Merge/Conflict Contracts
- **Severity**: **HIGH**
- **Audit Area**: 6 (Multi-agent Git worktree isolation, conflict handling and merge safety)

1. **What is wrong or missing?**
   - `ADR-006` (`ARCHITECTURE_DECISIONS.md` L52–61) and `SYSTEM_ARCHITECTURE.md` (§3.4 L153–154, §3.7 L212) specify `git worktree` isolation (`forge/agent-<runId>`) and `WorkspaceLockManager` fallback, while `UI_UX_SPECIFICATION.md` (§4 L96) expects `Merge Worktree` / `Discard Worktree` UI controls.
   - Five concrete gaps remain unspecified:
     1. **Worktree Disk Location**: Not defined! If placed inside the repo, `@parcel/watcher` and `AstIndexer` will index duplicate files in a feedback storm; if placed in `%APPDATA%/ForgeIDE/workspaces/<wsId>/worktrees/<runId>`, `PathGuard` must explicitly bind that worker run's `effectiveWorkspaceRoot` to the worktree path (and forbid writing back to the main root).
     2. **Unborn `HEAD` & Dirty Working Tree**: `git worktree add` fails on repositories with 0 commits (`unborn HEAD`), and worktrees branched from `HEAD` exclude the user's uncommitted working changes.
     3. **Missing Merge/Conflict RPCs & Schema**: `API_SPECIFICATION.md` and `DATABASE_DESIGN.md` have ZERO RPCs (`worktree.diff`, `worktree.merge`, `worktree.discard`) and no conflict status / rollback hook if merging a worker worktree conflicts with user edits.
     4. **Non-Git `WorkspaceLockManager` Deadlock**: No lock ordering, single-acquire-set, or lock-wait timeout rules prevent circular deadlocks when two parallel agents acquire overlapping file locks.
     5. **Worktree Dependency Resolution**: Running `pnpm test` inside an empty isolated worktree fails unless `node_modules` / `.venv` strategy is defined.
2. **Which documents are affected?**
   - `ARCHITECTURE_DECISIONS.md` (`ADR-006` L52–61)
   - `SYSTEM_ARCHITECTURE.md` (§3.4 L153–154, §3.7 L212)
   - `DATABASE_DESIGN.md` (§3.1 L143–145)
   - `API_SPECIFICATION.md` (§3.2 L76–95)
   - `UI_UX_SPECIFICATION.md` (§4 L96)
   - `IMPLEMENTATION_ROADMAP.md` (Phase 7 L69–76)
3. **Why it matters**
   - Parallel writer agents will either fail immediately on real dirty repos, trigger indexing storms, deadlock on non-Git locks, or lack UI merge actions.
4. **What exact correction is required?**
   - Specify `%APPDATA%/ForgeIDE/workspaces/<wsId>/worktrees/<runId>` as worktree root; bind `PathGuard` per-run to `effectiveRootPath`.
   - Define pre-worktree checks (reject or prompt when `HEAD` unborn; warn/capture dirty-tree patch option) and merge safety (check target tree cleanliness, create a pre-merge `Checkpoint` on target workspace before applying diff/merge, surface structured conflict list on merge conflict).
   - Add `worktree.diff`, `worktree.merge`, `worktree.discard` RPCs to `API_SPECIFICATION.md`.
   - Enforce lexicographical lock acquisition + 30 s lease timeout in `WorkspaceLockManager`.
5. **Does it block implementation?**
   - **NO for Phase 0–6; YES — Blocks Phase 7 implementation.**

---

### `AUD-011` — Browser Redirect/Subrequest SSRF, Localhost Port Exposure & Shared Auth Cookie Risk
- **Severity**: **HIGH**
- **Audit Area**: 8 (Browser automation security, navigation restrictions and SSRF protection)

1. **What is wrong or missing?**
   - `SECURITY_ARCHITECTURE.md` (§7, L91–94) checks URLs at `BrowserPolicyGuard` and allows `localhost / 127.0.0.1 / [::1]` unconditionally.
   - Missing protections:
     1. **HTTP Redirect & Subrequest Bypass**: Checking only the top-level URL passed to `browser_navigate` misses HTTP `302` redirects to `file://`, cloud metadata (`169.254.169.254`), or private LAN (`10.0.0.0/8`, `192.168.0.0/16`, `172.16.0.0/12`, `0.0.0.0`, IPv6 `fc00::/7`, `fe80::/10`).
     2. **Unrestricted `localhost` Ports**: Blanket `localhost` access lets a prompt-injected web page or agent navigate to unrelated sensitive local services (databases, local daemons, router UIs).
     3. **Cookie/Header Exfiltration**: `persist:browser-<workspaceId>` (`SYSTEM_ARCHITECTURE.md` L249) persists authenticated user cookies across future untrusted agent runs, and `browser_network_logs` (`API_SPECIFICATION.md` L159) lacks header/cookie redaction rules. Also `PlaywrightDriver` vs `ElectronWebContentsDriver` session/cookie isolation isn't specified.
     4. **Missing Handoff Resume & Inspection Tool Alignment**: `PRODUCT_REQUIREMENTS.md` (`FR-BRW-02` L56) includes safe read-only page JS evaluation, absent from `API_SPECIFICATION.md` L159; `UI_UX_SPECIFICATION.md` L94 `"Done, Resume Agent"` lacks a dedicated RPC method (`browser.completeHandoff` vs `approval.decide`).
2. **Which documents are affected?**
   - `SECURITY_ARCHITECTURE.md` (§7 L89–97)
   - `SYSTEM_ARCHITECTURE.md` (§3.9 L240–249)
   - `API_SPECIFICATION.md` (§3.2, §4 L159)
   - `PRODUCT_REQUIREMENTS.md` (`FR-BRW-02` L56, `FR-BRW-04` L58)
   - `UI_UX_SPECIFICATION.md` (§4 L94)
3. **Why it matters**
   - Redirect SSRF and exposed auth headers/cookies create real lateral-movement and credential-leakage risks once Browser Automation ships.
4. **What exact correction is required?**
   - Intercept redirects and network requests via Electron `webRequest.onBeforeRequest` + `will-redirect` and Playwright `page.route()` to block private RFC1918/link-local/metadata/IPv4-mapped IPv6 targets (`::ffff:127.0.0.1`, `::ffff:169.254.169.254`) and disallowed schemes across redirects.
   - Require localhost access to match either a daemon-tracked workspace dev server port or explicit per-port approval.
   - Route `browser_network_logs` through `SecretRedactor` (stripping `Cookie`, `Set-Cookie`, `Authorization`, `X-Api-Key`), keep `PlaywrightDriver` strictly ephemeral (`incognito`/temp context), add `browser_evaluate` (read-only/sandboxed or explicitly removed from `FR-BRW-02`), and specify `browser.completeHandoff` RPC.
5. **Does it block implementation?**
   - **NO for Phase 0–5; YES — Blocks Phase 6 implementation.**

---

### `AUD-012` — Non-Atomic Checkpoint Writes, Missing Dirty-Editor Coordination & Windows `EBUSY` Rollback Failure
- **Severity**: **HIGH**
- **Audit Area**: 10, 7 (Checkpoint consistency, filesystem consistency, Windows risks)

1. **What is wrong or missing?**
   - `SYSTEM_ARCHITECTURE.md` (§3.7 L206/L211/L216) mentions dirty-editor coordination and checkpoint rollback, and `DATABASE_DESIGN.md` (§3.3 L268–285) defines `checkpoints` and `checkpoint_files`.
   - Gaps:
     1. **No Two-Phase Crash-Safe Write Protocol**: If daemon crashes between writing disk files and inserting `checkpoint_files` (`after_sha256`), DB and disk diverge.
     2. **No Dirty-Buffer Protocol**: `API_SPECIFICATION.md` has zero RPCs/notifications for Monaco to report dirty open files or reload/merge when `forge-daemon` modifies or reverts a file currently open with unsaved user edits!
     3. **Out-of-Order Checkpoint Revert Ambiguity**: `checkpoint.revert` (`API_SPECIFICATION.md` L82) doesn't define behavior when reverting an older checkpoint (C1) while newer checkpoints (C2, C3) also modified the same file.
     4. **Windows File Locks (`EPERM`/`EBUSY`)**: No atomic temp-write + bounded backoff retry (`writeFileAtomic`) specified for Windows Defender / indexer / LSP transient file locks.
2. **Which documents are affected?**
   - `SYSTEM_ARCHITECTURE.md` (§3.7 L206/L211/L216)
   - `DATABASE_DESIGN.md` (§3.3 L268–285)
   - `API_SPECIFICATION.md` (§3.2 L72/L80–82, §3.4 L125)
   - `PRODUCT_REQUIREMENTS.md` (`FR-SEC-02` L78)
   - `UI_UX_SPECIFICATION.md` (§4 L95)
3. **Why it matters**
   - Unsaved user code in Monaco can be silently overwritten by agent edits or reverts, and mid-edit crashes can corrupt rollback history.
4. **What exact correction is required?**
   - Add `state TEXT NOT NULL DEFAULT 'pending'` (`'pending'|'committed'|'failed'`) to `checkpoint_files`, specifying exact write order: `(1) store before-blob -> (2) insert pending row -> (3) atomic temp+rename with Windows EBUSY retry -> (4) update after_sha256 & committed`.
   - Standardize checkpoint scope as **1 Checkpoint per Mutating Agent Turn** (capturing first pre-edit state and final post-turn state per touched file, referencing `turn` / `step_index`) and require strict reverse-chronological rollback warnings (or auto-cascading revert to target checkpoint).
   - Add `workspace.setDirtyFiles` / conflict check (`FILE_DIRTY_IN_EDITOR`) so agent writes prompt or coordinate cleanly with Monaco buffers.
5. **Does it block implementation?**
   - **NO for Phase 0–1; YES — Blocks Phase 2 (`workspace.writeFile`) / Phase 3 (`CheckpointService`).**

---

### `AUD-013` — Incomplete `IModelProvider` Contract (Missing Token Counter, Thought Signatures, Error Events & OpenAI API Choice)
- **Severity**: **HIGH**
- **Audit Area**: 11 (Model provider abstraction, streaming and credential handling)

1. **What is wrong or missing?**
   - `API_SPECIFICATION.md` (§5, L171–196) references `CanonicalMessage` and `CanonicalToolSpec` without defining them, omits `listModels()` (which `SYSTEM_ARCHITECTURE.md` §3.5 L173 requires), and omits `countTokens()` (which `ContextAssembler` needs to enforce its 75% compaction trigger in `SYSTEM_ARCHITECTURE.md` L149!).
   - `CanonicalStreamEvent` (`API_SPECIFICATION.md` L182–189) lacks:
     - An `error` event variant for mid-stream network/rate-limit interruptions.
     - Provider-opaque `reasoningSignature` / `providerMetadata` roundtrip fields required by Anthropic Extended Thinking and Gemini Thought Signatures (`SYSTEM_ARCHITECTURE.md` L170) during multi-turn tool calls.
   - `SYSTEM_ARCHITECTURE.md` L169 leaves OpenAI ambiguous (`"Responses/Chat Completions"`), even though Responses API and Chat Completions use incompatible streaming/reasoning schemas.
2. **Which documents are affected?**
   - `API_SPECIFICATION.md` (§5 L168–196)
   - `SYSTEM_ARCHITECTURE.md` (§3.4 L149, §3.5 L168–176)
   - `TECH_STACK.md` (§2.5 L64)
3. **Why it matters**
   - Dropping thinking signatures breaks multi-turn tool loops with Claude/Gemini reasoning models; omitting token estimation prevents proactive compaction before API `context_length_exceeded` failures.
4. **What exact correction is required?**
   - Fully specify `CanonicalMessage`, `CanonicalContentBlock` (including `reasoning` with `opaqueSignature?: string`), `CanonicalToolSpec`, `error` stream event, `listModels()`, and `countTokens()` (plus optional local `js-tiktoken` conservative fallback estimator in `ContextAssembler`).
   - Lock `OpenAIAdapter` to the **OpenAI Responses API** (`openai` SDK) while keeping `OpenAICompatibleAdapter` on Chat Completions `/v1/chat/completions` for Ollama/vLLM/LM Studio compatibility.
5. **Does it block implementation?**
   - **NO for Phase 0–2; YES — Blocks Phase 3 (`core-models`).**

---

### `AUD-014` — Windows Shell Policy Bypass Vectors & Process-Tree Cleanup Reliability
- **Severity**: **HIGH**
- **Audit Area**: 7 (Windows process execution, terminal security and command approval)

1. **What is wrong or missing?**
   - `SECURITY_ARCHITECTURE.md` (§5.2, L65–72) mainly inspects POSIX operators (`&&`, `;`, `|`, `$()`) and `powershell -enc`, omitting critical Windows PowerShell / `cmd.exe` vectors: caret escaping (`p^owershell`), PowerShell short flags (`-e`, `-ec`), aliases (`iex`, `irm`, `iwr`, `icm`, `saps`), `cmd /c`, `certutil -urlcache`, `mshta`, `rundll32`.
   - `ADR-009` (`ARCHITECTURE_DECISIONS.md` L84) relies solely on `taskkill /PID <pid> /T /F` for Windows process-tree cleanup, which can fail on detached breakaway processes or PID reuse races without Job Objects, and doesn't specify `node-pty` ConPTY cleanup/drainage sequencing on Windows 11.
   - `API_SPECIFICATION.md` (`run_command`) doesn't clarify how single string commands vs `(executable, args[])` are spawned on Windows (`pwsh.exe -NoProfile -NonInteractive -Command` vs `cmd.exe /d /s /c` vs direct `shell: false` spawn).
2. **Which documents are affected?**
   - `SECURITY_ARCHITECTURE.md` (§5.2 L64–72)
   - `SYSTEM_ARCHITECTURE.md` (§3.8 L225–232)
   - `ARCHITECTURE_DECISIONS.md` (`ADR-009` L84)
   - `API_SPECIFICATION.md` (§4 L158)
3. **Why it matters**
   - Naive regex matching on Windows command strings is trivially bypassed (`iex (irm ...)` or `cmd /c p^owershell`), and leaked dev-server grandchild processes stay bound to localhost ports after canceling a run.
4. **What exact correction is required?**
   - Update `CommandPolicyEngine` in `SECURITY_ARCHITECTURE.md` to normalize Windows escapes/case, inspect PowerShell AST/aliases (`iex`, `irm`, `iwr`, `icm`, `saps`, `-e*`) and LoLBin executables (`certutil`, `mshta`, `rundll32`, `reg`, `bitsadmin`), and treat any shell metacharacter or non-allowlisted binary as `ask` unless exact single-executable `argv[]` matches a safe verification rule.
   - Document Windows Job Object wrapper (or explicit `wmic`/`cim` PID+CreationDate tree walk fallback) + explicit `run_command` Windows execution mode (`argv` preferred over shell string when possible).
5. **Does it block implementation?**
   - **NO for Phase 0; YES — Blocks Phase 1 (`CommandPolicyEngine`) / Phase 2 (`core-terminal`).**

---

### `AUD-015` — Missing Provider & API Key Settings UI Phase Placement + Phase 2/3/5/8 Scope Imbalances
- **Severity**: **HIGH**
- **Audit Area**: 13 (Phase dependencies, implementation order and exit criteria)

1. **What is wrong or missing?**
   - **Missing Settings/Model Config UI in Phase 2/3**: `IMPLEMENTATION_ROADMAP.md` puts `ModelGateway` and `AgentRuntimeFSM` into Phase 3 (L33–40), yet neither Phase 2 nor Phase 3 includes a **Settings / Model Provider Configuration UI**! A user launching Phase 3 has no UI to enter API keys (`secrets.setSecret`) or select models (`models.upsertProvider`).
   - **Phase 2 Overloading**: Phase 2 (`IMPLEMENTATION_ROADMAP.md` L25–31) simultaneously builds Electron Main, `DaemonSupervisor`, `VaultService`, `dockview`, Explorer, `@parcel/watcher`, Monaco, `@vscode/ripgrep` search, Command Palette, full Git Source Control, AND `xterm.js` + `node-pty`.
   - **Phase 6 Reverse-Bridge Dependency**: Phase 6 (`BrowserViewHost`) uses reverse JSON-RPC (`host.browser.*`), while Phase 2's `DaemonSupervisor` doesn't explicitly list wiring the bidirectional `IDesktopHostBridge` dispatch loop (needed already in Phase 2/3 for `host.secret.decrypt`!).
   - **`FR-AGT-02` Priority Conflict**: `PRODUCT_REQUIREMENTS.md` L40 marks `"semantic/FTS5 index"` as **P0**, while `IMPLEMENTATION_ROADMAP.md` defers FTS5/AST indexing to **Phase 5** (L51–58).
   - **Phase 8 Overloading**: Combines MCP Manager + Extension Host sandbox + Multi-OS signed installers.
2. **Which documents are affected?**
   - `IMPLEMENTATION_ROADMAP.md` (Phases 2, 3, 5, 6, 8)
   - `PRODUCT_REQUIREMENTS.md` (`FR-IDE-05`, `FR-IDE-07`, `FR-AGT-02`)
3. **Why it matters**
   - Missing Settings UI makes Phase 3 impossible to verify interactively in E2E; overloaded Phase 2/8 scopes undermine incremental verification discipline.
4. **What exact correction is required?**
   - Add **Minimal Model Provider & Secret Settings Modal/Page** to Phase 3 deliverables (or Phase 2), and require `IDesktopHostBridge` bidirectional RPC plumbing in Phase 2.
   - Split Phase 2 cleanly into **Phase 2A (Shell, Explorer, Monaco, Search, Terminal)** and **Phase 2B (Git Source Control & Diff UI)** (or defer full Git UI to Phase 3 alongside Diff review).
   - Align `FR-AGT-02`: Phase 3 P0 uses `rg` + `find_files` + `read_file`; Phase 5 upgrades retrieval with AST symbols + FTS5 + semantic vectors (or mark semantic/FTS5 `P1`).
   - Split **Phase 8** into **Phase 8A (MCP Ecosystem & Extension Host)** and **Phase 8B (Installers, Signing & Release Verification)**.
5. **Does it block implementation?**
   - **NO for Phase 0/1; YES — Must update roadmap before Phase 2 starts.**

---

### `AUD-016` — Missing Data-Query & Mutation RPCs Required by Existing Schema and UI
- **Severity**: **HIGH**
- **Audit Area**: 9, 14 (Database schema completeness vs API & UI requirements)

1. **What is wrong or missing?**
   Every one of the following UI features or DB tables has **zero corresponding RPC endpoints** in `API_SPECIFICATION.md`:
   - `UI_UX_SPECIFICATION.md` L63 (`Audit Log` tab) / `DATABASE_DESIGN.md` `audit_logs` → No `audit.list` / `audit.export` RPC. (Plus `audit_logs` lacks `run_id` and `approval_id` columns promised by `SECURITY_ARCHITECTURE.md` L107!)
   - `UI_UX_SPECIFICATION.md` L75/84 (`Tokens & Cost` inspector) / `DATABASE_DESIGN.md` `token_usage_ledger` → No `usage.getRunSummary` / `usage.getWorkspaceSummary` RPC.
   - `UI_UX_SPECIFICATION.md` L60 (`Agent Execution Terminal` tabs & UI reload restoration) / `DATABASE_DESIGN.md` `terminal_sessions` → No `terminal.list` or `terminal.killCommand` RPC (despite `ITerminalService.killCommand` in `SYSTEM_ARCHITECTURE.md` L228).
   - `UI_UX_SPECIFICATION.md` L74 (`Plan DAG` tab) / `DATABASE_DESIGN.md` `plans` → No `plan.get` RPC.
   - `UI_UX_SPECIFICATION.md` L31 (`Index: 1,420 files`) / `IMPLEMENTATION_ROADMAP.md` L57 (`manual re-index trigger`) → No `workspace.getIndexStatus` or `workspace.reindex` RPC.
   - `DATABASE_DESIGN.md` `model_profiles`, `mcp_servers`, `installed_extensions`, `browser_sessions` → No `models.listProfiles`/`upsertProfile`, `mcp.*`, `extensions.*`, or `browser.listSessions` RPCs.
2. **Which documents are affected?**
   - `API_SPECIFICATION.md` (§3.2 L65–106)
   - `DATABASE_DESIGN.md` (§3.4 L327–336)
   - `UI_UX_SPECIFICATION.md` (§2 L31, §3.3 L60/L63, §4 L74–84)
   - `SECURITY_ARCHITECTURE.md` (§8 L107)
3. **Why it matters**
   - Following the Governance Rule ("No disconnected UI components"), none of these UI views can be built cleanly until their `packages/protocol` RPC contracts exist.
4. **What exact correction is required?**
   - Add `run_id TEXT` and `approval_id TEXT` (with index) to `audit_logs` in `DATABASE_DESIGN.md`.
   - Add the complete missing RPC groups (`audit.list`, `usage.summary`, `terminal.list`, `terminal.killCommand`, `plan.get`, `workspace.indexStatus`, `workspace.reindex`, `models.listProfiles`, `models.upsertProfile`, `mcp.*`, `extensions.*`, `browser.listSessions`, `browser.completeHandoff`) to `API_SPECIFICATION.md`.
5. **Does it block implementation?**
   - **NO for Phase 0 skeleton, YES before each respective phase's protocol freeze (and `audit_logs` schema fix blocks Phase 1 DDL).**

---

### `AUD-017` — Agent Status Enum Drift Across Documents (`running` vs `executing`)
- **Severity**: **MEDIUM**
- **Audit Area**: 14 (Contradictory terminology)

1. **What is wrong or missing?**
   - `DATABASE_DESIGN.md` (§3.1, L141) and `SYSTEM_ARCHITECTURE.md` (§3.4, L143–146) define valid `agent_runs.status` values as: `idle`, `planning`, `awaiting_approval`, `executing`, `verifying`, `paused`, `waiting_on_human`, `completed`, `failed`, `cancelled` (lowercase snake_case in SQL, uppercase in FSM diagram).
   - `PRODUCT_REQUIREMENTS.md` (`FR-MGR-01` L30), `SYSTEM_ARCHITECTURE.md` (§3.1 L98, §3.3 L132), and `IMPLEMENTATION_ROADMAP.md` (Phase 1 L22) all refer to status **`running`** (`"running -> paused"`), which is not a valid enum member!
2. **Which documents are affected?**
   - `PRODUCT_REQUIREMENTS.md`, `SYSTEM_ARCHITECTURE.md`, `DATABASE_DESIGN.md`, `IMPLEMENTATION_ROADMAP.md`
3. **Why it matters**
   - Boot recovery SQL (`UPDATE agent_runs SET status = 'paused' WHERE status IN (...)`) or Zod enum parsing will silently skip `'planning'`/`'executing'`/`'verifying'` runs if coded against `'running'`.
4. **What exact correction is required?**
   - Standardize strictly on the lowercase `AgentRunStatus` union (`idle | planning | awaiting_approval | executing | verifying | paused | waiting_on_human | completed | failed | cancelled`) across all docs and define active-recovery set as `('planning', 'executing', 'verifying')`.
5. **Does it block implementation?**
   - **NO — Resolve before Phase 0 `packages/protocol` `AgentRunStatusSchema`.**

---

### `AUD-018` — Missing `model_profiles` Role Mapping & Fallback Chain Schema
- **Severity**: **MEDIUM**
- **Audit Area**: 9, 11 (DB schema completeness, model provider abstraction)

1. **What is wrong or missing?**
   - `PRODUCT_REQUIREMENTS.md` (`FR-MDL-02`, L71) requires `"distinct models for Planner, Coder, Fast Worker, and Embedding roles with fallback chains"`, and `SYSTEM_ARCHITECTURE.md` (§3.5 L167) resolves `ModelProfileId` with fallback routing.
   - Yet `DATABASE_DESIGN.md` (§2, L73–85) defines `model_profiles` without a `role` mapping table (`planner`, `coder`, `fast`, `embedding`) or `fallback_profile_id` column, and `agent_runs.model_profile_id` lacks handling documentation for deleted profiles across `global.db` and `workspace.db`.
2. **Which documents are affected?**
   - `DATABASE_DESIGN.md` (§2 L73–85, §3.1 L142)
   - `PRODUCT_REQUIREMENTS.md` (`FR-MDL-02` L71)
   - `SYSTEM_ARCHITECTURE.md` (§3.5 L167)
3. **Why it matters**
   - Fallback routing and role-based profile switching cannot persist across restarts without schema backing.
4. **What exact correction is required?**
   - Add `fallback_profile_id TEXT REFERENCES model_profiles(id) ON DELETE SET NULL` to `model_profiles`, add a `role_assignments (role PRIMARY KEY, profile_id)` table in `global.db`, and document graceful fallback when a historical run references a deleted `model_profile_id`.
5. **Does it block implementation?**
   - **NO — Resolve before Phase 1/3 `global.db` migration.**

---

### `AUD-019` — `workspace_id` Hash Breaks Workspace History When Moving/Renaming Folders
- **Severity**: **MEDIUM**
- **Audit Area**: 9, 10 (Persistence & workspace identity consistency)

1. **What is wrong or missing?**
   - `ARCHITECTURE_DECISIONS.md` (`ADR-007`, L69) promises: `"Moving/renaming a workspace folder updates its canonical path mapping via a workspace identity manifest"`.
   - `DATABASE_DESIGN.md` (§1, L14) contradicts this by deriving `<workspace_id>` deterministically from `SHA-256(canonical_root_path)[0..16]`. If a user renames a project directory, hashing the new path generates a new `<workspace_id>` and orphans all prior `workspace.db` threads, checkpoints, and artifacts!
2. **Which documents are affected?**
   - `DATABASE_DESIGN.md` (§1 L14, §2 L43–51)
   - `ARCHITECTURE_DECISIONS.md` (`ADR-007` L69)
3. **Why it matters**
   - Users moving a project folder lose all historical agent threads, artifacts, and checkpoints silently.
4. **What exact correction is required?**
   - Generate a random UUID `workspace.id` on first open (`workspaces.id` in `global.db`) rather than hashing `root_path`, and provide a `"Relocate Workspace Path"` action updating `workspaces.root_path` for an existing `workspace.id`!
5. **Does it block implementation?**
   - **NO — Resolve before Phase 1 `WorkspaceRepo` creation.**

---

### `AUD-020` — Undefined `browser_evaluate` Inspection Tool & `AxTreeSnapshotter` vs Console/Network Parity
- **Severity**: **MEDIUM**
- **Audit Area**: 8, 14 (Browser automation contracts & terminology)

1. **What is wrong or missing?**
   - `PRODUCT_REQUIREMENTS.md` (`FR-BRW-02`, L56) specifies `"evaluate safe read-only page inspections"`.
   - `API_SPECIFICATION.md` (§4, L159) omits `browser_evaluate` entirely.
   - Additionally, `UI_UX_SPECIFICATION.md` (§3.2 L57) relies on `BrowserPaneChrome` attaching a `WebContentsView` via `sessionId`, without specifying how a **user-opened** Browser tab (before any agent runs) acquires a `sessionId` vs an **agent-opened** `browser_open` tab syncing into `dockview`!
2. **Which documents are affected?**
   - `PRODUCT_REQUIREMENTS.md` (`FR-BRW-02` L56)
   - `API_SPECIFICATION.md` (§2 L38, §3.4 L127, §4 L159)
   - `UI_UX_SPECIFICATION.md` (§3.2 L57)
3. **Why it matters**
   - Undefined UI↔Agent browser tab ownership causes orphaned invisible `WebContentsView` overlays or missing tab synchronization.
4. **What exact correction is required?**
   - Either add `browser_evaluate` (strictly read-only/bounded JSON return, or explicitly drop arbitrary JS eval in favor of `browser_snapshot`/`browser_inspect_element` to minimize XSS exposure) and add `browser.openTab` + `browser.session.opened` event so UI and Agent share one unified `BrowserSessionManager` registry.
5. **Does it block implementation?**
   - **NO — Resolve before Phase 6.**

---

### `AUD-021` — `apps/desktop` `IDesktopHostBridge` Method Gaps (`host.dialog.openFolder` & `forge-artifact://` Protocol)
- **Severity**: **MEDIUM**
- **Audit Area**: 1, 14 (Desktop shell ownership & contracts)

1. **What is wrong or missing?**
   - `SYSTEM_ARCHITECTURE.md` (§3.1, L95) lists `host.dialog.openFolder` under `IDesktopHostBridge` (Daemon → Main), even though folder selection is a Renderer→Main UI action (`API_SPECIFICATION.md` §2 L33 `window.openFolderDialog()`).
   - `SECURITY_ARCHITECTURE.md` (§2, L24) relies on custom Electron protocols `forge://app/` and `forge-artifact:` in CSP (`img-src 'self' data: forge-artifact:`), yet `SYSTEM_ARCHITECTURE.md` (§3.1 L89–95) defines **no `ProtocolHandler`** component in `apps/desktop` to safely register, authenticate, and serve artifact images without allowing arbitrary path traversal via `forge-artifact://<workspaceId>/<artifactId>`.
2. **Which documents are affected?**
   - `SYSTEM_ARCHITECTURE.md` (§3.1 L89–95)
   - `API_SPECIFICATION.md` (§2 L33, §3.3 L107–114)
   - `SECURITY_ARCHITECTURE.md` (§2 L24)
3. **Why it matters**
   - Without a registered `protocol.handle('forge-artifact', ...)` in Electron Main that validates `(workspaceId, artifactId)` via daemon metadata, PNG screenshot artifacts cannot render inside the strict-CSP Renderer!
4. **What exact correction is required?**
   - Remove `host.dialog.openFolder` from `IDesktopHostBridge` (keep `window.openFolderDialog()` solely in `ForgePreloadApi`).
   - Add `AppProtocolHandler` to `apps/desktop` serving `forge://app/*` (read-only UI assets) and `forge-artifact://<workspaceId>/<artifactId>` (streaming verified artifact bytes from `artifact.read` / disk path check).
5. **Does it block implementation?**
   - **NO for Phase 0–1; YES — Resolve before Phase 2/4 UI build.**

---

### `AUD-022` — Playwright Binary Availability & Fallback Strategy on Clean User Machines
- **Severity**: **MEDIUM**
- **Audit Area**: 12 (Dependency and packaging risks)

1. **What is wrong or missing?**
   - `TECH_STACK.md` (§2.6, L74) states `playwright-core (connecting to bundled Chromium or system Edge/Chrome)`, and `PROJECT_CONTEXT.md` (L25) notes MS Edge and Google Chrome are installed on the dev machine.
   - Neither `TECH_STACK.md` nor `IMPLEMENTATION_ROADMAP.md` (Phase 6/8) specifies the **production browser resolution order** for headless `PlaywrightDriver`: does the installer bundle a ~150 MB Playwright Chromium binary, reuse Electron's bundled Chromium executable, or probe system Edge (`channel: 'msedge'`) / Chrome (`channel: 'chrome'`)?
2. **Which documents are affected?**
   - `TECH_STACK.md` (§2.6 L74)
   - `SYSTEM_ARCHITECTURE.md` (§3.9 L242/L248)
   - `IMPLEMENTATION_ROADMAP.md` (Phase 6 L64, Phase 8 L85)
3. **Why it matters**
   - Using Electron's Chromium binary as headless Playwright worker can behave differently from standard headless `chromium` unless launched properly, whereas assuming system Chrome exists breaks on clean Windows VMs where only Edge is guaranteed.
4. **What exact correction is required?**
   - Specify deterministic `PlaywrightDriver` executable resolution order on Windows: (1) user-configured browser path, (2) Playwright-managed headless Chromium (if installed/downloaded on-demand in Settings), (3) fallback to built-in Windows Microsoft Edge (`channel: 'msedge'`, preinstalled on Windows 11) with explicit user diagnostic if unavailable.
5. **Does it block implementation?**
   - **NO — Resolve before Phase 6.**

---

### `AUD-023` — Terminal Tool Naming & Process Tracking Unification (`start_background_process` vs `PtyManager`)
- **Severity**: **MEDIUM**
- **Audit Area**: 14 (Missing interfaces and terminology alignment)

1. **What is wrong or missing?**
   - `SYSTEM_ARCHITECTURE.md` (§3.8, L228) defines `ITerminalService` (`createPty`, `writePty`, `resizePty`, `killPty`, `execCommand`, `killCommand`), while `API_SPECIFICATION.md` (§3.2 L97–101) exposes `terminal.create/write/resize/kill/getScrollback` (missing `killCommand`), and §4 L158 exposes tools `start_background_process`, `read_process_output`, `stop_process`.
   - It is unclear whether `start_background_process` uses `PtySession` (requiring `terminal_sessions` persistence) or `CommandExec` (`command_executions`), and whether `terminal.write` is blocked on agent-owned `PtySession`s so the user cannot accidentally corrupt an agent's output stream (or vice versa).
2. **Which documents are affected?**
   - `SYSTEM_ARCHITECTURE.md` (§3.8 L225–228)
   - `API_SPECIFICATION.md` (§3.2 L97–101, §4 L158)
   - `DATABASE_DESIGN.md` (§3.4 L290–315)
4. **Why it matters**
   - Unclear boundary between `PtySession` and `CommandExec` blurs process ownership, UI rendering (`UI_UX_SPECIFICATION.md` L60), and `command_executions` audit rows.
5. **What exact correction is required?**
   - Clarify: `run_command` uses `CommandExecService` (logged in `command_executions`, streamed read-only to an Agent Terminal card); `start_background_process` creates an agent-owned `PtySession` (`owner = 'agent'`, read-only in UI terminal drawer unless user clicks Kill), and `stop_process` maps to `killPty`/`killCommand`.
6. **Does it block implementation?**
   - **NO — Resolve before Phase 2/3.**

---

### `AUD-024` — Workspace Rules File Naming Drift (`FORGE.md` vs `.forge/rules.md`)
- **Severity**: **LOW**
- **Audit Area**: 14 (Contradictory terminology)

1. **What is wrong or missing?**
   - `SYSTEM_ARCHITECTURE.md` (§3.4, L149) reads workspace rules from `FORGE.md`/`.forge/rules.md`, whereas `ARCHITECTURE_DECISIONS.md` (`ADR-007`, L66) only mentions `.forge/rules.md` and `.forge/config.json`.
2. **Which documents are affected?**
   - `SYSTEM_ARCHITECTURE.md` (§3.4 L149), `ARCHITECTURE_DECISIONS.md` (`ADR-007` L66)
3. **Why it matters**
   - Minor confusion for `ContextAssembler` rule-discovery precedence.
4. **What exact correction is required?**
   - Lock deterministic precedence order in `ADR-007` and `SYSTEM_ARCHITECTURE.md`: `.forge/rules.md` and root `FORGE.md` (both read-only workspace rule sources, concatenated deterministically with `.forge/rules.md` higher precedence).
5. **Does it block implementation?**
   - **NO — Resolve before Phase 3.**

---

### `AUD-025` — Electron Main / Sandboxed Preload ESM vs CJS Build Pipeline Unspecified
- **Severity**: **LOW**
- **Audit Area**: 12 (Native dependency compatibility and packaging)

1. **What is wrong or missing?**
   - `TECH_STACK.md` (§2.3 L44) specifies `"ESM"` for Node `v22` daemon, while Electron `sandbox: true` preload scripts must be single-file CommonJS (`preload.cjs`) without bare external `require`s, and `apps/desktop` compilation (`electron-vite` vs `tsup`) is unspecified.
2. **Which documents are affected?**
   - `TECH_STACK.md` (§2.1, §2.3, §2.7)
   - `IMPLEMENTATION_ROADMAP.md` (Phase 2)
3. **Why it matters**
   - Prevents common Electron `"Unable to load preload script"` ESM errors during Phase 2 bootstrap.
4. **What exact correction is required?**
   - Specify `electron-vite` (or `tsup`) emitting bundled `preload.cjs` (CJS), bundled `main.js`, and Vite-bundled `apps/ui` static assets.
5. **Does it block implementation?**
   - **NO — Resolve before Phase 2.**

---

### `AUD-026` — Missing VS Code-Style `file://` Link & `forge-artifact://` CSP Alignment in `UI_UX_SPECIFICATION.md`
- **Severity**: **LOW**
- **Audit Area**: 8, 14 (UI security & terminology)

1. **What is wrong or missing?**
   - `UI_UX_SPECIFICATION.md` (§3.2, L56) specifies clickable `file:///...#L10-L20` links inside rendered Markdown artifacts. Inside a strict-CSP Electron Renderer (`SECURITY_ARCHITECTURE.md` L24), raw `file://` links must be intercepted in React (`onClick` handler calling `editor.openFileAtLine(...)`) rather than triggering Chromium `file://` navigation (which Electron Main blocks!). Also `UI_UX_SPECIFICATION.md` L18 shows `[Cmd+K]` on the titlebar while §6 L116 uses Windows `Ctrl+P` / `Ctrl+Shift+P` shortcuts.
2. **Which documents are affected?**
   - `UI_UX_SPECIFICATION.md` (§2 L18, §3.2 L56)
   - `SECURITY_ARCHITECTURE.md` (§2 L24/L26)
3. **Why it matters**
   - Clicking an artifact file link would fail silently or trigger navigation warnings unless explicitly routed through the React link interceptor.
4. **What exact correction is required?**
   - Document custom React Markdown `a` component interceptor parsing `file://` / relative workspace links into internal editor tab focus actions, and normalize shortcut badges per OS (`Ctrl` on Windows/Linux, `Cmd` on macOS).
5. **Does it block implementation?**
   - **NO — Resolve before Phase 4.**

---

## 3. Thematic Cross-Reference Index

### 3.1 Document-by-Document Findings
| Document | Associated Findings |
| :--- | :--- |
| [PROJECT_CONTEXT.md](../governance/PROJECT_CONTEXT.md) | Baseline accurate; note interaction with `AUD-001` (VS 2019 BuildTools & packaged Node runtime) and `AUD-022` (Edge/Chrome). |
| [PRODUCT_REQUIREMENTS.md](../product/PRODUCT_REQUIREMENTS.md) | `AUD-002` (`FR-SEC-01`), `AUD-005` (`FR-MGR-03`, NFR), `AUD-011` (`FR-BRW-02`), `AUD-015` (`FR-IDE-05`, `FR-AGT-02`), `AUD-017` (`running` status), `AUD-018` (`FR-MDL-02`). |
| [TECH_STACK.md](../architecture/TECH_STACK.md) | `AUD-001` (Node `v22` bundling vs `ELECTRON_RUN_AS_NODE`), `AUD-013` (tokenizer/SDK APIs), `AUD-022` (`playwright-core` binary), `AUD-025` (Electron bundler). |
| [ARCHITECTURE_DECISIONS.md](../governance/ARCHITECTURE_DECISIONS.md) | `AUD-001` (`ADR-001`), `AUD-006` (`ADR-003`), `AUD-010` (`ADR-006`), `AUD-014` (`ADR-009`), `AUD-019` (`ADR-007`), `AUD-024` (`ADR-007`). |
| [SYSTEM_ARCHITECTURE.md](../architecture/SYSTEM_ARCHITECTURE.md) | `AUD-001`, `AUD-002`, `AUD-003` (`host.secret.get` & cache contradiction), `AUD-005`, `AUD-006`, `AUD-007` (`stdin/env`), `AUD-008` (framing & multi-window), `AUD-009`, `AUD-010`, `AUD-011`, `AUD-012`, `AUD-013`, `AUD-014`, `AUD-017`, `AUD-021`, `AUD-023`, `AUD-024`. |
| [DATABASE_DESIGN.md](../specs/DATABASE_DESIGN.md) | `AUD-003` (`secret_vault_blobs` ownership), `AUD-004` (`chunks_fts` FTS5 defect), `AUD-005` (`agent_runs`, `messages`, compaction), `AUD-010`, `AUD-012` (`checkpoint_files` two-phase state), `AUD-016` (`audit_logs` columns), `AUD-018` (`model_profiles` fallback), `AUD-019` (`workspace_id` hash). |
| [API_SPECIFICATION.md](../specs/API_SPECIFICATION.md) | `AUD-003` (missing `vault.*` RPCs & `host.secret.resolve` mismatch), `AUD-008` (framing, ID prefixes, `workspaceId`, cancel), `AUD-009` (allowlist & `workspace.open`), `AUD-010` (missing `worktree.*`), `AUD-011` (`browser.completeHandoff`/`evaluate`), `AUD-012` (dirty buffers), `AUD-013` (`IModelProvider`), `AUD-016` (missing RPCs), `AUD-021`, `AUD-023`. |
| [SECURITY_ARCHITECTURE.md](../architecture/SECURITY_ARCHITECTURE.md) | `AUD-002` (manifest write + test exec bypass), `AUD-003`, `AUD-006` (Windows pipe ACL), `AUD-007` (`FORGE_DAEMON_TOKEN` in `env` vs `stdin`), `AUD-009`, `AUD-011` (redirect/port SSRF & cookie exposure), `AUD-014` (Windows PowerShell/cmd bypasses), `AUD-016`, `AUD-021`, `AUD-026`. |
| [UI_UX_SPECIFICATION.md](../product/UI_UX_SPECIFICATION.md) | `AUD-008` (backpressure), `AUD-010` (worktree merge controls), `AUD-011` (handoff button RPC), `AUD-012` (turn vs step checkpoint), `AUD-016` (audit/usage/terminal/plan panels), `AUD-020` (browser tab sync), `AUD-026` (`file://` links, `Cmd+K` badge). |
| [IMPLEMENTATION_ROADMAP.md](../roadmap/IMPLEMENTATION_ROADMAP.md) | `AUD-001` (Phase 8 zero external deps), `AUD-003` (Phase 1 vs Phase 2 Vault), `AUD-010` (Phase 7), `AUD-015` (Settings UI missing, Phase 2/5/6/8 ordering), `AUD-017` (`running`), `AUD-022`. |

### 3.2 Highlighted Risk Clusters
- **Cross-Document Contradictions**: `AUD-001`, `AUD-003`, `AUD-007`, `AUD-008`, `AUD-013`, `AUD-017`, `AUD-019`, `AUD-024`.
- **Missing Architectural Contracts**: `AUD-003`, `AUD-008`, `AUD-009`, `AUD-010`, `AUD-012`, `AUD-013`, `AUD-016`, `AUD-020`, `AUD-021`, `AUD-023`.
- **Critical Security Vulnerabilities**: `AUD-002`, `AUD-006`, `AUD-007`, `AUD-009`, `AUD-011`, `AUD-014`.
- **Data Consistency & Recovery Risks**: `AUD-004`, `AUD-005`, `AUD-010`, `AUD-012`, `AUD-018`, `AUD-019`.
- **Windows-Specific Implementation Risks**: `AUD-001` (VS 2019 `BuildTools` + packaged `node.exe`), `AUD-006` (Named Pipe first-instance & DACL), `AUD-012` (`EBUSY`/`EPERM` atomic renames), `AUD-014` (PowerShell/cmd AST normalization, ConPTY draining, Job Objects), `AUD-022` (MS Edge fallback).
- **Dependency & Packaging Risks**: `AUD-001`, `AUD-022`, `AUD-025`.
- **Phase Ordering Problems**: `AUD-003` (Phase 1 daemon secrets before Phase 2 desktop vault), `AUD-015` (missing Model/API Settings UI in Phase 2/3, Phase 2 & 8 overloading, `FR-AGT-02` priority vs Phase 5).

---

## 4. Prioritized Remediation Checklist

### Priority 0 — Mandatory Before Starting Phase 0 (`packages/protocol` & Scaffold)
- [ ] **`AUD-001`**: Lock packaged Node `v22` runtime strategy (bundle signed `node.exe` in `extraResources` vs `ELECTRON_RUN_AS_NODE=1` + `@electron/rebuild`) and specify `asarUnpack` rules.
- [ ] **`AUD-003`**: Resolve `VaultService` ↔ `global.db` ownership, add `vault.*` internal RPCs, align `host.secret.decrypt` naming, define `ISecretResolver`, and settle daemon secret caching/invalidation.
- [ ] **`AUD-008`**: Lock NDJSON framing + `16 MB` max frame cap, add `c2d:`/`d2h:` request ID prefixes, add `workspaceId` to all workspace-scoped events, and define `workspace.close`, `$/cancelRequest`, and PTY backpressure rules.
- [ ] **`AUD-017`**: Unify `AgentRunStatus` (`idle|planning|awaiting_approval|executing|verifying|paused|waiting_on_human|completed|failed|cancelled`), removing stale `'running'` references.
- [ ] **`AUD-016` (Protocol Subset)**: Add missing core RPCs (`audit.list`, `usage.summary`, `terminal.list`, `terminal.killCommand`, `plan.get`, `workspace.indexStatus`, `workspace.reindex`, `models.*`, `mcp.*`, `worktree.*`, `browser.completeHandoff`) to `API_SPECIFICATION.md`.

### Priority 1 — Mandatory Before Phase 1 (`core-persistence`, `core-security`, `apps/daemon`)
- [ ] **`AUD-004`**: Fix `chunks_fts` FTS5 definition in `DATABASE_DESIGN.md` (drop invalid standalone `content_rowid` or configure valid `content='code_chunks'` schema).
- [ ] **`AUD-005`**: Add `previous_status` and `active_plan_step_id` to `agent_runs`, `UNIQUE(thread_id, seq)` to `messages`, compaction summary storage, and synthetic error `tool_result` crash-recovery invariant.
- [ ] **`AUD-002` & `AUD-014`**: Protect executable/build manifests (`package.json`, scripts, CI/hooks) from auto-allowed edits in `standard` mode, harden Windows PowerShell/cmd risk tokenization, and specify Job-Object/tree-kill cleanup.
- [ ] **`AUD-006` & `AUD-007`**: Lock anonymous `stdin` JSON startup handshake (`{ pipePath, authToken }`), remove `env` token contradiction, and require exclusive non-squattable pipe binding.
- [ ] **`AUD-016` (`audit_logs`), `AUD-018`, `AUD-019`**: Add `run_id`/`approval_id` to `audit_logs`, add `model_profiles` fallback chain + role table, and switch `workspace_id` from path-hash to persistent UUID supporting folder moves.

### Priority 2 — Mandatory Before Phase 2 / 3 / 6 / 7
- [ ] **`AUD-009` & `AUD-021`** *(Before Phase 2)*: Specify `RENDERER_RPC_ALLOWLIST`, Main-enforced `workspace.open` folder grant validation, and `AppProtocolHandler` (`forge://app`, `forge-artifact://`).
- [ ] **`AUD-012`** *(Before Phase 2/3)*: Implement two-phase `checkpoint_files` commit, Windows `EBUSY` atomic rename retry, turn-scoped rollback rules, and Monaco dirty-buffer sync.
- [ ] **`AUD-015` & `AUD-025`** *(Before Phase 2/3)*: Rebalance Phase 2/8, add Model/API Settings UI to Phase 3, wire `IDesktopHostBridge` reverse RPC in Phase 2, and specify Electron bundler (`preload.cjs`).
- [ ] **`AUD-013`** *(Before Phase 3)*: Complete `CanonicalMessage`, `CanonicalToolSpec`, `countTokens()`, `listModels()`, `reasoningSignature`, and lock OpenAI Responses API vs Chat Completions.
- [ ] **`AUD-011` & `AUD-020` & `AUD-022`** *(Before Phase 6)*: Enforce redirect/subrequest SSRF + localhost port guards, secret-scrub network logs, clarify `browser_evaluate` & tab sync, and lock Edge fallback.
- [ ] **`AUD-010`** *(Before Phase 7)*: Define out-of-repo worktree location, dirty-tree/unborn-HEAD safety, pre-merge checkpoints, and deadlock-free `WorkspaceLockManager` rules.

---

## 5. Final Architecture Readiness Verdict

- **Verdict**: **NOT READY FOR PHASE 0 (`NO-GO` until Priority 0 items are resolved).**
- **Rationale**: The core architectural decomposition (`apps/desktop` + `apps/ui` + `apps/daemon` + out-of-repo SQLite + dual browser drivers) is cohesive and well-aligned with Antigravity-style workflows, **but** starting Phase 0 before locking **`AUD-001`** (packaged Node runtime vs Electron ABI), **`AUD-003`** (Vault↔Daemon RPC ownership), **`AUD-008`** (NDJSON framing, IDs, `workspaceId` notifications, backpressure), **`AUD-017`** (`AgentRunStatus` enum alignment), and **`AUD-016`** (core missing RPC contracts) will force immediate breaking rewrites in `packages/protocol` and native dependency builds.
- **Recommended Next Step**: Approve specification patches for Priority 0 & Priority 1 findings across the 10 blueprint documents first, then authorize **Phase 0**.
