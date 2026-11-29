# API_SPECIFICATION.md — Inter-Process, RPC, Tool & Provider Contracts

All protocol schemas live in `packages/protocol` using **Zod** as the single authoritative runtime validator and TypeScript type source.

---

## 1. Communication Channels Overview

| Channel | Transport | Endpoints | Authentication |
| :--- | :--- | :--- | :--- |
| **C1: Renderer ↔ Main** | Electron `ipcRenderer.invoke` / `webContents.send` via Preload | `apps/ui` ↔ `apps/desktop` | Electron `contextIsolation` + sender frame validation |
| **C2: Main ↔ Core Daemon** | NDJSON (`\n`, `16 MiB` max frame) JSON-RPC 2.0 over Named Pipe (`\\.\pipe\forge-ide-*`) or UDS (`0600`) | `apps/desktop` ↔ `apps/daemon` | 256-bit CSPRNG token via `stdin` + `auth.hello` HMAC mutual proof + Win32 DACL / UDS `0600` |
| **C3: Daemon ↔ Tools / MCP** | Direct in-process call (built-in) / JSON-RPC over `stdio` or Streamable HTTP (MCP) | `core-tools` ↔ MCP Servers | `ApprovalGate` + isolated process env |
| **C4: Daemon ↔ Model Providers** | HTTPS + Server-Sent Events (SSE) | `core-models` ↔ Provider APIs | TLS + API key headers (resolved in-memory from `safeStorage` Vault) |

---

## 2. Channel 1: Renderer ↔ Electron Main IPC (`window.forgeApi`)

Electron Main acts as a strict bridge for OS-native features (`safeStorage`, native file dialogs, window state, `WebContentsView`) and forwards authorized RPC calls/events between Renderer and `forge-daemon`.

```ts
export interface ForgePreloadApi {
  // Generic daemon RPC proxy (strictly rejects auth.*, host.*, internal.* namespaces;
  // full Renderer allowlist & folder-grant validation enforced in Wave 2 / AUD-009)
  rpcCall<TParams, TResult>(method: DaemonMethod, params: TParams): Promise<TResult>;
  onDaemonEvent(handler: (event: DaemonEvent) => void): () => void;

  // OS & Window native operations handled in Electron Main
  window: {
    minimize(): Promise<void>;
    toggleMaximize(): Promise<void>;
    close(): Promise<void>;
    openFolderDialog(): Promise<string | null>;
  };

  // Integrated Browser View layout synchronization
  browserView: {
    attach(sessionId: string, bounds: { x: number; y: number; width: number; height: number }): Promise<void>;
    updateBounds(sessionId: string, bounds: { x: number; y: number; width: number; height: number }): Promise<void>;
    detach(sessionId: string): Promise<void>;
    toggleDevTools(sessionId: string): Promise<void>;
  };

  // Secret write-only storage owned exclusively by Electron Main (vault.json + safeStorage).
  // Plaintext secrets never return to Renderer; updates emit vault.secretChanged to Daemon.
  secrets: {
    setSecret(secretRef: string, plaintextValue: string): Promise<{ ok: true; maskedHint: string }>;
    deleteSecret(secretRef: string): Promise<void>;
    hasSecret(secretRef: string): Promise<boolean>;
  };
}
```

---

## 3. Channel 2: Main ↔ Core Daemon JSON-RPC 2.0 Protocol

### 3.1 Framing, ID Namespaces, Handshake & Backpressure
- **Framing & Frame Ceiling**: Canonical UTF-8 newline-delimited JSON (**NDJSON**, `\n` delimited). Hard maximum frame limit: **`maxFrameBytes = 16 MiB` (`16,777,216` bytes)**; frames exceeding this limit are rejected immediately (`-32600 INVALID_REQUEST` if ID is parseable, or socket closed on unparseable/oversized streams).
- **Bidirectional Request ID Namespaces**: Because both Electron Main and `forge-daemon` initiate JSON-RPC requests over the same pipe, request IDs MUST be namespaced:
  - Client/Main → Daemon requests: `c2d:<seq>` (e.g., `"c2d:42"`)
  - Daemon → Electron Main Host Bridge requests: `d2h:<seq>` (e.g., `"d2h:7"`)
- **Cancellation**: In-flight or queued cancellable requests (`workspace.searchText`, `terminal.execCommand`, etc.) are aborted via `$/cancelRequest` (`{ id: string }`) on priority lane `P0-CTRL` (with a dedicated `32`-slot cancellation reserve so cancel never gets blocked by `P0-CTRL` congestion):
  - **Queued on Sender**: If the target request ID still sits unsent in the sender's `P0-CTRL` or `P1` outbound queue, sender removes it immediately without transmitting over the pipe and rejects the local caller Promise with `-32800 REQUEST_CANCELLED`.
  - **In-Flight / Queued on Receiver**: Once transmitted, `$/cancelRequest` preempts queued `P1`/`P2` traffic on the sender, aborts the receiver's `AbortController` (skipping execution if still queued in the inbound worker queue), and delivers the `-32800 REQUEST_CANCELLED` response via `P0-RESP`.
- **Per-Direction Priority Queues, Reserved Response Delivery & Backpressure**:
  - Both Main → Daemon (`c2d`) and Daemon → Main (`d2h`) maintain independent **4-lane outbound priority schedulers** ahead of the single NDJSON `net.Socket` writer:
    - **Lane `P0-RESP` (Reserved JSON-RPC Responses & Errors — Strict Top Priority)**: Strictly reserved **exclusively** for JSON-RPC responses/errors answering already-accepted inbound requests (`c2d:*` answered by Daemon; `d2h:*` answered by Main). Normal outbound control requests, state events, or bulk streams **cannot consume any slot or byte of `P0-RESP`**.
    - **Lane `P0-CTRL` (Critical Control Requests & Notifications)**: `auth.hello`, `$/cancelRequest`, `agent.cancelRun`, `agent.pauseRun`, `approval.decide`, `host.secret.resolve`.
    - **Lane `P1` (Standard Outbound RPCs & Authoritative State Events)**: `workspace.*`, `thread.*`, `agent.startRun`, `terminal.create`/`resize`/`kill`, `host.browser.*`, `agent.run.status`, `agent.stream.resync`, `approval.requested`, `plan.updated`, `artifact.created`, `terminal.exit`, `vault.secretChanged`, `browser.event`.
    - **Lane `P2` (Bounded Bulk Streaming — Non-Lossless)**: `terminal.data`, `agent.message.delta`, `workspace.index.progress`, `workspace.fs.changed`.
  - **Inbound Admission & Deadlock-Free Priority Ordering**:
    - Each receiver caps inbound concurrent requests at **`MAX_INBOUND_IN_FLIGHT = 128`**, while Main caps outbound `c2d:` concurrency at **`64`** and Daemon caps outbound `d2h:` concurrency at **`32`** (leaving `32` reserved inbound slots for reverse calls).
    - `P0-RESP` pre-reserves **`128` slots / `16 MiB`** (matching `MAX_INBOUND_IN_FLIGHT`, `1:1` response headroom per accepted request, with an emergency `32 MiB` byte ceiling).
    - Writer drains **`P0-RESP` strictly first**, then drains `P0-CTRL` using weighted fairness (**up to `16` consecutive `P0-CTRL` frames before yielding `1` `P1` frame** if `P1` is non-empty, guaranteeing `P1` never starves indefinitely), and drains `P2` only when `P0-RESP`, `P0-CTRL`, and `P1` are empty.
    - **Head-of-Line Scope**: User-space priority lanes eliminate queue-level HoL blocking ahead of `socket.write()`. Because C2 uses a single Named Pipe / UDS stream, an *already-dispatched* single write remains OS-FIFO until accepted by the kernel pipe buffer; therefore `P2` writes are chunk-capped at `64 KiB` and `host.browser.captureScreenshot` responses are capped at `<= 8 MiB`.
  - **Deterministic Response Exhaustion & `P0-CTRL`/`P1` Overflow Policy**:
    - **Never silently discard a JSON-RPC response.**
    - Outbound `P0-CTRL` caps at **`256` messages / `8 MiB`** (plus `32`-slot emergency reserve for `$/cancelRequest`). Submissions beyond cap fail fast locally at the sender with `-32006 IPC_BACKPRESSURE_OVERFLOW` without touching `P0-RESP`.
    - Outbound `P1` caps at **`256` messages / `24 MiB`**: new outbound `P1` requests above cap fail fast locally with `-32006 IPC_BACKPRESSURE_OVERFLOW`; authoritative `P1` state notifications are never silently dropped (exceeding `P1` cap or stalling triggers fatal transport teardown + reconnect state resync).
    - If `P0-RESP` reaches its `32 MiB` emergency byte ceiling (or `128`-slot invariant breach) OR the pipe socket remains un-drainable for **`> 10,000 ms`**, the endpoint executes **deterministic connection teardown**: destroys the socket immediately, clears all outbound lanes, and rejects **every** pending outbound request Promise with `-32007 IPC_CONNECTION_CLOSED`, prompting `DaemonSupervisor` reconnect and full state rehydration.
  - **Bounded `P2` Aggregate & Per-Category Limits (`16 MiB` Aggregate Cap, Max `64 KiB` Frame)**:
    - **No `P2` category guarantees lossless live stream delivery**; authoritative truth lives in daemon SQLite/scrollback/filesystem state and recovers deterministically after drops.
    - Every `P2` sub-queue enforces both its per-category cap and a **`16 MiB` global `P2` aggregate ceiling** (if aggregate hits `16 MiB`, load sheds in order: `workspace.index.progress` → `workspace.fs.changed` → `terminal.data` → `agent.message.delta`). Every emitted `P2` NDJSON frame is chunked/capped to **`<= 64 KiB`**:
      1. **`terminal.data`** (`2 MiB` / `10,000` lines per `sessionId`; **`8 MiB` aggregate**): Coalesced per `(workspaceId, sessionId)` over `16 ms` windows up to `64 KiB`. On overflow, evicts oldest **middle** buffered lines (keeping earliest prompt and newest tail) and injects `[... <N> bytes omitted due to UI backpressure; full output in terminal log ...]`. Recovery: `terminal.getScrollback({ sessionId })` (`P1`).
      2. **`agent.message.delta`** (`512 KiB` per `runId`; **`4 MiB` aggregate**): Coalesced in-place for consecutive deltas matching `(workspaceId, runId, messageId, blockType)`, flushed in `<= 64 KiB` slices. On overflow while stalled, drops pending deltas for that `runId` and flags `resyncPending` so upon recovery daemon emits `agent.stream.resync` on `P1`. Recovery: UI calls `thread.get({ workspaceId, threadId })` (`P1`) from persisted `workspace.db` `messages`.
      3. **`workspace.fs.changed`** (`512 KiB` / `2,000` unique paths per `workspaceId`; **`2 MiB` aggregate**): Path sets deduplicated over `300 ms` watcher debounce + `P2` merge, flushed in `<= 64 KiB` batches. On overflow, collapses queued paths for that `workspaceId` into `{ workspaceId, paths: [], overflowRescan: true }`. Recovery: UI refreshes expanded Explorer nodes via `workspace.tree({ workspaceId })` (`P1`).
      4. **`workspace.index.progress`** (`1` slot per `workspaceId`; **`64 KiB` aggregate**): **Latest-wins overwrite** in-place; superseded intermediate snapshots are dropped safely. Self-heals on next progress update or final indexing completion.
  - **`node-pty` Stream Throttling (Windows ConPTY & POSIX PTY)**: `node-pty`'s `IPty` exposes `pause()` and `resume()` (plus `handleFlowControl`), which throttle Node stream reading from the ConPTY/PTY pipe (they do **not** suspend the underlying OS process execution). `PtyManager` attaches `onData` immediately on spawn, invokes `pty.pause()`/`pty.resume()` only as a secondary upstream throttle when socket `write()` returns `false` (paired with the bounded `P2` `terminal.data` cap), and verifies ConPTY flood behavior in Phase 2 integration tests.
- **Startup Handshake (`auth.hello`)**: Upon connecting to the Named Pipe / UDS (path & 256-bit `authToken` delivered solely via anonymous `stdin` JSON line), the first request within `3000 ms` **must** be `auth.hello`:
```json
// Request (Main -> Daemon)
{ "jsonrpc": "2.0", "id": "c2d:1", "method": "auth.hello", "params": { "token": "<64-hex-token>", "clientVersion": "0.1.0", "clientNonce": "<32-hex-nonce>" } }

// Response (Daemon -> Main)
{ "jsonrpc": "2.0", "id": "c2d:1", "result": { "daemonVersion": "0.1.0", "protocolVersion": 1, "serverProof": "<hmac-sha256(token, clientNonce + ':' + pipePath)>" } }
```
  Any unauthenticated frame, token mismatch (`crypto.timingSafeEqual`), or timeout (`> 3000 ms`) receives `-32001 UNAUTHORIZED` and closes the socket immediately. Electron Main verifies `serverProof` before dispatching subsequent RPCs.

### 3.2 Canonical Core DTOs & Enums (Phase 0 `packages/protocol` Freeze)

```ts
export const AgentRunStatusSchema = z.enum([
  'idle',
  'planning',
  'awaiting_approval',
  'executing',
  'verifying',
  'paused',
  'waiting_on_human',
  'completed',
  'failed',
  'cancelled',
]);

export const ACTIVE_RECOVERY_RUN_STATUSES = ['planning', 'executing', 'verifying'] as const;

export const MessageRoleSchema = z.enum([
  'user',
  'assistant',
  'system',
  'tool',
  'compaction_summary',
]);

export const MessageContentBlockSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('text'), text: z.string() }),
  z.object({ type: z.literal('reasoning_summary'), text: z.string(), opaqueSignature: z.string().optional() }),
  z.object({ type: z.literal('tool_use'), callId: z.string(), name: z.string(), input: z.record(z.unknown()) }),
  z.object({
    type: z.literal('tool_result'),
    callId: z.string(),
    isError: z.boolean(),
    outputText: z.string(),
    offloadedArtifactId: z.string().nullable().optional(),
  }),
  z.object({
    type: z.literal('compaction_summary'),
    summaryText: z.string(),
    compactedUpToSeq: z.number().int().nonnegative(),
  }),
]);

export interface MessageDto {
  id: string;
  threadId: string;
  runId: string | null;
  seq: number;
  role: z.infer<typeof MessageRoleSchema>;
  content: Array<z.infer<typeof MessageContentBlockSchema>>;
  isCompacted: boolean;
  createdAt: number;
}

export interface AgentRunDto {
  id: string;
  threadId: string;
  parentRunId: string | null;
  role: 'coordinator' | 'researcher' | 'implementer' | 'reviewer' | 'browser_tester';
  status: z.infer<typeof AgentRunStatusSchema>;
  previousStatus: z.infer<typeof AgentRunStatusSchema> | null;
  activePlanStepId: string | null;
  modelProfileId: string;
  isolationMode: 'shared_read' | 'git_worktree' | 'file_lock' | 'primary';
  worktreePath: string | null;
  worktreeBranch: string | null;
  promptSummary: string;
  maxSteps: number;
  currentStep: number;
  tokenBudget: number | null;
  errorCode: string | null;
  errorMessage: string | null;
  startedAt: number;
  endedAt: number | null;
}
```

> **Wave 1 Protocol Sync Note (`AUD-002`, `AUD-005`, `AUD-016` & `AUD-019`)**: In `DATABASE_DESIGN.md` (`v1`), `workspaces.id` is a persistent lowercase **UUIDv4** minted by `forge-daemon`, `audit_logs` includes nullable `run_id` and `approval_id` correlation columns, `project_script_trust` persists execution trust records for project-controlled scripts (separated from file-integrity baselines), and `terminal_sessions` tracks both session `status` (`'active' | 'exited' | 'killed' | 'unconfirmed_orphan'`) and explicit termination provenance `termination_state` (`'not_applicable' | 'forge_kill_confirmed' | 'terminated_unattributed' | 'unconfirmed_orphan' | 'pid_reused_detected'`). While **Wave 1 documentation resolution is complete**, **Phase 1 protocol implementation remains gated (`PENDING_PHASE_1`, zero code changed in Wave 1)**: Phase 0 `packages/protocol/src/rpc-phase0-1.ts` remains frozen until Phase 1 entry, at which point the very first pre-migration task MUST add nullable `runId`/`approvalId` to `AuditEntrySchema`, optional `approvalId` to `AuditListParamsSchema`, `.uuid()` validation on `WorkspaceSummarySchema.id`, `'unconfirmed_orphan'` to `TerminalSessionSummarySchema.status`, `terminationState` enum to `TerminalSessionSummarySchema`, the `project_script_trust` schemas/methods, and the `workspace.relocate` schema + tests. Phase 3–8 RPCs (`AUD-016` later scope) remain intentionally deferred to Waves 3–4 per §3.3.

### 3.3 Phase-Staged RPC Catalog (Wave 0 Governance)
Protocol contracts freeze incrementally per phase so later-phase RPCs never block Phase 0/1 scaffolding:

| Phase Freeze | RPC Group / Methods |
| :--- | :--- |
| **Phase 0 / 1 (Foundational)** | `auth.hello`, `$/cancelRequest`, `session.subscribe`, `workspace.open`, `workspace.close`, `workspace.listRecent`, `audit.list`, `terminal.list`, `terminal.killCommand`, `settings.get`, `settings.update`, `vault.secretChanged` *(notification)*, `host.secret.resolve` *(reverse)* |
| **Phase 2 (Workbench & PTY)** | `workspace.tree`, `workspace.readFile`, `workspace.writeFile`, `workspace.searchText`, `workspace.searchFiles`, `git.*`, `terminal.create`, `terminal.write`, `terminal.resize`, `terminal.kill`, `terminal.getScrollback` |
| **Phase 3 / 4 (Runtime, Plans & Artifacts)** | `thread.*`, `agent.*`, `approval.decide`, `checkpoint.*`, `plan.*`, `artifact.*`, `models.*`, `usage.*` *(detailed schemas finalized in Wave 3)* |
| **Phase 5 (Indexing)** | `workspace.indexStatus`, `workspace.reindex` *(Wave 3/4)* |
| **Phase 6 (Browser)** | `host.browser.*`, `browser.*` *(Wave 4A)* |
| **Phase 7 (Multi-Agent Worktrees)** | `worktree.*` *(Wave 4B)* |
| **Phase 8 (MCP & Extensions)** | `mcp.*`, `extensions.*` *(Wave 4C)* |

### 3.4 Request & Notification Methods (Client → Daemon)

#### Session, Subscriptions & Audit (Phase 0/1)
- `session.subscribe({ workspaceIds: string[], includeGlobal?: boolean })` → `{ subscribedWorkspaceIds: string[] }` (filters server-push notifications per window/client connection)
- `audit.list({ workspaceId, runId?, approvalId?, action?, limit?, cursor? })` → `{ entries[], nextCursor? }` *(entries ordered deterministically by `(createdAt DESC, id DESC)` and include nullable `runId` / `approvalId` per `AUD-016`)*
- `vault.secretChanged({ secretRef, action: 'updated' | 'deleted' })` *(Client → Daemon notification emitted by Electron Main after mutating `vault.json` so daemon invalidates any transient in-memory key reference)*

#### Workspace & Filesystem
- `workspace.open({ rootPath })` → `{ workspace, gitStatus, indexStatus }` *(Daemon canonicalizes `rootPath`, deduplicates Windows case/symlink variants, returns existing UUIDv4 or mints a new UUIDv4 `workspace.id`, and runs boot crash-recovery before marking workspace ready)*
- `workspace.relocate({ workspaceId, newRootPath })` → `{ workspace }` *(Phase 1/2 addition per `AUD-019`: updates `workspaces.root_path` cleanly while preserving `workspaceId` UUIDv4 and all `workspace.db` history; rejects `-32003 RESOURCE_CONFLICT` if `newRootPath` belongs to another workspace)*
- `workspace.getScriptTrust({ workspaceId, scriptScope? })` → `{ trustEntries[] }` *(AUD-002: Returns execution trust state for project-controlled scripts)*
- `workspace.revokeScriptTrust({ workspaceId, scriptScope })` → `{ ok: true }` *(AUD-002: Revokes execution trust for a specific script or all scripts, immediately returning to untrusted gating)*
- `workspace.close({ workspaceId })` → `{ ok: true }`
- `workspace.listRecent()` → `{ workspaces[] }`
- `workspace.tree({ workspaceId, dirPath?, depth? })` → `{ entries[] }`
- `workspace.readFile({ workspaceId, relativePath, startLine?, endLine? })` → `{ content, sha256, language, lineCount }`
- `workspace.writeFile({ workspaceId, relativePath, content, expectedSha256? })` → `{ sha256 }`
- `workspace.searchText({ workspaceId, query, isRegex, caseSensitive, includeGlob?, maxResults? })` → `{ matches[], truncated }`
- `workspace.searchFiles({ workspaceId, query, limit? })` → `{ paths[] }`

#### Git & Checkpoints
- `git.status({ workspaceId })` → `{ branch, ahead, behind, staged[], unstaged[], untracked[] }`
- `git.diff({ workspaceId, relativePath?, staged? })` → `{ unifiedDiff, original, modified }`
- `git.stage({ workspaceId, paths[] })` / `git.unstage({ workspaceId, paths[] })` / `git.commit({ workspaceId, message })`
- `checkpoint.list({ workspaceId, runId? })` → `{ checkpoints[] }`
- `checkpoint.diff({ workspaceId, checkpointId })` → `{ files[] }`
- `checkpoint.revert({ workspaceId, checkpointId, paths? })` → `{ revertedPaths[], skippedConflicts[] }`

#### Agents, Threads, Plans & Approvals
- `thread.create({ workspaceId, title? })` → `{ thread }`
- `thread.list({ workspaceId })` / `thread.get({ workspaceId, threadId })`
- `agent.startRun({ workspaceId, threadId, prompt, modelProfileId?, mode?: 'plan_first'|'auto', isolationMode? })` → `{ run: AgentRunDto }`
- `agent.pauseRun({ workspaceId, runId })` → `{ status }`
- `agent.resumeRun({ workspaceId, runId, userMessage? })` → `{ status }`
- `agent.cancelRun({ workspaceId, runId })` → `{ status }`
- `agent.retryStep({ workspaceId, runId, stepId? })` → `{ status }`
- `approval.decide({ workspaceId, approvalId, decision: 'approved_once'|'approved_session'|'denied', comment? })` → `{ approval }`
- `plan.approve({ workspaceId, planId, comment? })` / `plan.revise({ workspaceId, planId, feedback })`
- `artifact.list({ workspaceId, runId })` / `artifact.read({ workspaceId, artifactId })`

#### Terminals
- `terminal.list({ workspaceId? })` → `{ sessions[] }`
- `terminal.create({ workspaceId, shell?, cwd? })` → `{ sessionId, shell, cwd }`
- `terminal.write({ sessionId, data })` → `{ ok: true }`
- `terminal.resize({ sessionId, cols, rows })` → `{ ok: true }`
- `terminal.kill({ sessionId })` → `{ ok: true }`
- `terminal.killCommand({ commandId })` → `{ ok: true }`
- `terminal.getScrollback({ sessionId })` → `{ data }`

#### Models & Settings
- `models.listProviders()` / `models.upsertProvider(...)` / `models.testProvider({ providerId })` / role & fallback profile resolution (`planner`, `coder`, `fast`, `embedding` + acyclic `fallbackProfileId` chain depth `<= 3`; detailed Wave 3 RPC schemas in `AUD-013`/`AUD-016`)
- `settings.get({ scope })` / `settings.update({ scope, patch })`

### 3.5 Reverse Host Bridge Methods (Daemon → Electron Main, `d2h:` IDs)
When `forge-daemon` requires Electron Main capabilities (`WebContentsView` or `VaultService` `safeStorage` decryption), Daemon sends a JSON-RPC request (`id: "d2h:<seq>"`) over the same bidirectional pipe:
- `host.secret.resolve({ secretRef })` → `{ plaintext: string | null }` (Daemon reads via `ISecretResolver`; kept strictly in volatile RAM per request / invalidated on `vault.secretChanged`, never written to disk or child `env`)
- `host.browser.open({ sessionId, workspaceId, url })`
- `host.browser.navigate({ sessionId, url })`
- `host.browser.cdpCommand({ sessionId, method, params })`
- `host.browser.captureScreenshot({ sessionId, fullPage? })` → `{ pngBase64, width, height }` *(hard cap `<= 8 MiB` PNG payload over RPC; Main never writes directly into daemon `artifacts/`)*
- `host.browser.close({ sessionId })`

### 3.6 Server-Push Streaming Notifications (Daemon → Client)
JSON-RPC notifications (no `id` field); every workspace-scoped notification carries `workspaceId` for multi-window routing via `session.subscribe`:
- `agent.run.status` (`{ workspaceId, runId, status, previousStatus?, activePlanStepId?, currentStep, error? }`) *(`P1`)*
- `agent.message.delta` (`{ workspaceId, threadId, runId, messageId, blockType: 'text'|'reasoning', delta }`) *(`P2`)*
- `agent.stream.resync` (`{ workspaceId, threadId, runId, latestMessageId }`) *(`P1` — emitted when `P2` delta buffer drops under sustained backpressure so UI refreshes via `thread.get`)*
- `agent.tool.event` (`{ workspaceId, runId, invocationId, toolName, phase: 'started'|'output'|'completed'|'failed', summary? }`) *(`P1`)*
- `plan.updated` (`{ workspaceId, runId, plan }`) *(`P1`)*
- `approval.requested` (`{ workspaceId, approval }`) *(`P1`)*
- `artifact.created` (`{ workspaceId, artifact }`) *(`P1`)*
- `terminal.data` (`{ workspaceId, sessionId, data }`) *(`P2`)* / `terminal.exit` (`{ workspaceId, sessionId, exitCode }`) *(`P1`)*
- `workspace.fs.changed` (`{ workspaceId, paths[], overflowRescan?: boolean }`) *(`P2`)*
- `workspace.index.progress` (`{ workspaceId, indexedCount, totalCount, state }`) *(`P2`)*
- `browser.event` (`{ workspaceId, sessionId, type: 'navigated'|'console'|'network_error'|'human_handoff', payload }`) *(`P1`)*

### 3.7 Standard Error Codes
- `-32600`: Invalid JSON-RPC request or frame size exceeding `16 MiB`
- `-32602`: Invalid parameters (Zod validation details in `error.data`)
- `-32800`: Request cancelled via `$/cancelRequest`
- `-32001`: Unauthorized / invalid handshake token or auth timeout
- `-32002`: Security policy denied (`PATH_ESCAPE`, `COMMAND_BLOCKED`, `SCHEME_FORBIDDEN`)
- `-32003`: Resource conflict (e.g., `FILE_SHA_MISMATCH`, `WORKTREE_CONFLICT`)
- `-32004`: Provider / Model upstream failure (`RATE_LIMITED`, `AUTH_FAILED`, `CONTEXT_OVERFLOW`)
- `-32005`: Operation timed out or cancelled
- `-32006`: IPC outbound queue overflow (`IPC_BACKPRESSURE_OVERFLOW`)
- `-32007`: Deterministic IPC connection teardown / transport closed (`IPC_CONNECTION_CLOSED`)

---

## 4. Channel 3: Built-In Agent Tool Contract & Catalog

Every tool implements:
```ts
export interface ToolDefinition<TInput extends z.ZodTypeAny, TOutput extends z.ZodTypeAny> {
  name: string;
  description: string;
  permissionTier: 'read_only' | 'workspace_write' | 'terminal_exec' | 'browser_interact' | 'network_external' | 'destructive';
  inputSchema: TInput;
  outputSchema: TOutput;
  timeoutMs: number;
  execute(input: z.infer<TInput>, ctx: ToolExecutionContext): Promise<z.infer<TOutput>>;
}
```

### Core Built-in Tools Exposed to Agents
1. **Workspace & Search**: `list_dir`, `find_files`, `grep_search`, `read_file` (line-bounded), `get_symbols`, `semantic_search`.
2. **File Mutation (Checkpoint-backed)**: `write_file`, `edit_file` (exact search/replace or line-patch), `delete_file` *(writes/deletes targeting protected build/script manifests force single-use `ApprovalGate` approval even in `standard` / `trusted` workspace modes per `SECURITY_ARCHITECTURE.md` §4.5)*.
3. **Git**: `git_status`, `git_diff`, `git_log`, `git_commit` (always approval-gated unless explicitly trusted; `.git/hooks/**` and `.git/config` remain protected).
4. **Terminal**: `run_command` (bounded `CommandExec` via isolated Direct `shell: false` `{ executable, args[], cwd }` without shell normalization on `args[]`, `cmd.exe`, or `powershell.exe`/`pwsh.exe` policy paths per `SECURITY_ARCHITECTURE.md` §5.2; explicit approval for shell-string expressions & `npm`/`pnpm` package-manager lifecycle installs; pre/post command protected-manifest SHA-256 verification hard-halting `standard`/`trusted` on unresolved drift; Win32 Job Object attachment `JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE`; interrupted non-idempotent invocations NEVER auto-retried after crash recovery), `start_background_process` (`PtySession` tracked by `sessionId`), `read_process_output`, `stop_process`.
5. **Browser (`IBrowserController`)**: `browser_open`, `browser_navigate`, `browser_snapshot` (returns indexed AXTree refs `[ref=e1]` + viewport URL/title), `browser_click`, `browser_type`, `browser_scroll`, `browser_wait`, `browser_screenshot`, `browser_console_logs`, `browser_network_logs`, `browser_request_human_handoff`.
6. **Planning, Artifacts & Multi-Agent**: `create_plan`, `update_plan_step`, `revise_plan`, `create_artifact`, `ask_user`, `spawn_subagent`, `send_agent_message`.

### MCP Client Bridge (`@modelcontextprotocol/sdk`)
- Supports both `stdio` child-process servers and `Streamable HTTP` remote servers.
- Discovered tools registered dynamically under `mcp.<serverId>.<toolName>` with default permission tier `network_external` (approval required by default).

---

## 5. Channel 4: `IModelProvider` Canonical Abstraction

```ts
export interface CanonicalChatRequest {
  model: string;
  systemPrompt: string;
  messages: CanonicalMessage[];
  tools: CanonicalToolSpec[];
  maxOutputTokens: number;
  temperature?: number;
  reasoningEffort?: 'low' | 'medium' | 'high';
  enablePromptCaching?: boolean;
}

export type CanonicalStreamEvent =
  | { type: 'text_delta'; text: string }
  | { type: 'reasoning_delta'; text: string }
  | { type: 'tool_call_start'; callId: string; name: string }
  | { type: 'tool_call_args_delta'; callId: string; argsJsonDelta: string }
  | { type: 'tool_call_complete'; callId: string; name: string; args: Record<string, unknown> }
  | { type: 'usage'; usage: TokenUsage }
  | { type: 'done'; stopReason: 'end_turn' | 'tool_use' | 'max_tokens' | 'cancelled' };

export interface IModelProvider {
  readonly providerType: 'anthropic' | 'openai' | 'gemini' | 'openai_compatible';
  streamCompletion(req: CanonicalChatRequest, signal: AbortSignal): AsyncIterable<CanonicalStreamEvent>;
  embed?(texts: string[], model: string, signal: AbortSignal): Promise<number[][]>;
  healthCheck(signal: AbortSignal): Promise<{ ok: boolean; latencyMs: number; error?: string }>;
}
```

### Model Role Selection & Fallback Invariants (`AUD-018`)
- `ModelGateway` validates user-defined provider/profile definitions (`context_window > 0`, `0 < max_output_tokens <= context_window`, acyclic `fallback_profile_id` depth `<= 3`, required HTTP(S) `base_url` on `openai_compatible`, capability matching for `supports_tools` / `supports_vision` / `supports_reasoning` / `supports_embeddings`), resolving secrets solely at call time via `ISecretResolver`.
- **Pre-Stream-Only Fallback Rule**: Automatic fallback along `fallback_profile_id` is permitted **only before any partial output delta (`text_delta`, `reasoning_delta`, `tool_call_*`) has been emitted** (e.g., disabled provider, missing secret, pre-stream `401`/`403`, rate limit `429`, or `5xx`/connect timeout). Once partial stream output has started, `ModelGateway` **must not** splice a second model mid-response; instead, it aborts the turn cleanly and lets `AgentRuntimeFSM` retry on a fresh turn from persisted history or transition to `'paused'`/`'failed'` (`-32004`).
