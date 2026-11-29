# FORGE_ARCHITECTURE_REMEDIATION_PLAN.md — Audit Validation & Controlled Remediation Plan

**Document Date**: 2026-11-30  
**Audited Baseline**: 10 Architecture Specifications + [FORGE_ARCHITECTURE_AUDIT.md](./FORGE_ARCHITECTURE_AUDIT.md)  
**Location Note**: Placed under `docs/audits/` per [DOCUMENTATION_RULES.md](../governance/DOCUMENTATION_RULES.md)  
**Strict Mode**: Zero application code written; zero specification documents patched yet  

---

## 1. Prioritization & Audit Self-Consistency Corrections

Cross-checking [FORGE_ARCHITECTURE_AUDIT.md](./FORGE_ARCHITECTURE_AUDIT.md) against the actual 10 source documents revealed five internal prioritization/technical inconsistencies in the audit itself:

1. **Executive Summary vs. Priority 0 Checklist Mismatch**:
   - Audit §1 (L15, L22) stated *"all 6 CRITICAL block Phase 0 or Phase 1"* and claimed Phase 0 cannot start until `"agent_runs crash-recovery state model"` (`AUD-005`) and `"FTS5 schema correction"` (`AUD-004`) are fixed, while Audit §4 (L674–675) properly placed both in **Priority 1 (Before Phase 1)**.
   - **Correction**: `AUD-004` (`chunks_fts` SQLite DDL) blocks **Phase 1/5**, NOT Phase 0 (which contains zero SQLite DDL or `better-sqlite3`). `AUD-005` blocks **Phase 1/3** (crash-recovery SQL + `AgentRuntimeFSM`), needing only non-breaking field awareness if `AgentRun`/`MessageRole` DTOs are written in Phase 0 `packages/protocol`.
2. **Why `AUD-001` Is Not a Phase 0 Blocker (But Blocks Phase 1/2)**:
   - Phase 0 creates `pnpm-workspace.yaml`, `turbo.json`, `tsconfig.base.json`, ESLint boundaries, and Zod-only `packages/protocol`—zero native C++ addons exist in Phase 0. `AUD-001` blocks **Phase 1/2** (`better-sqlite3`, `node-pty`, `@parcel/watcher`, `apps/desktop` daemon spawning), though locking `ADR-001` before Phase 1 prevents building `better-sqlite3` twice.
   - **Audit Technical Error Corrected**: Audit §2 (`AUD-001` L47) claimed bundled `node.exe` keeps `better-sqlite3` and `node-pty` on `"N-API prebuilds"`. In reality, both `better-sqlite3` and `node-pty` use **NAN / V8 `NODE_MODULE_VERSION` ABI** (not ABI-stable N-API; only `@parcel/watcher` uses N-API). This strengthens the case for locking `ADR-001` before Phase 1.
3. **Why `AUD-017` (`MEDIUM`) Remains Priority 0**:
   - Severity reflects blast radius/complexity (`MEDIUM` = straightforward enum rename), whereas priority reflects phase dependency. Because Phase 0 writes `AgentRunStatusSchema` in `packages/protocol` ([IMPLEMENTATION_ROADMAP.md](../roadmap/IMPLEMENTATION_ROADMAP.md) L12), `'running'` must be purged before Phase 0 so the wrong status enum is never baked into shared protocol contracts.
4. **`AUD-006` and `AUD-007` Early Transport Resolution**:
   - While `PipeRpcServer` implementation occurs in Phase 1, the wire handshake contract (`auth.hello` params, optional server challenge nonce) belongs in `packages/protocol` (Phase 0), and the `stdin`-only startup payload (`{ pipePath, authToken }`) underpins Phase 1 bootstrap. Therefore, their **protocol contract** must be locked pre-Phase 0 and their **server/bootstrap design** locked pre-Phase 1.
5. **De-scoping `AUD-016` Out of Priority 0**:
   - Audit §4 (L671) forced Phase 6/7/8 RPCs (`browser.completeHandoff`, `worktree.*`, `mcp.*`) into Priority 0. Protocol additions must be staged by phase: Phase 0 locks only envelope, errors, auth, workspace/terminal/run base contracts; Phase 6/7/8 RPCs stay gated by their target phases.

---

## 2. Validated Findings Registry (`AUD-001` – `AUD-026`)

| ID | Validation Status | Validated Severity | Earliest Blocked Phase | Audit Corrections / Deduplication Notes |
| :--- | :--- | :---: | :---: | :--- |
| `AUD-001` | **Validated (Tech Rec Fixed)** | **CRITICAL** | **Phase 1 / 2** | Confirmed contradiction (`ADR-001` vs Phase 8 zero-deps). Fix NAN vs N-API claim; move out of Phase 0 stop. |
| `AUD-002` | **Validated** | **CRITICAL** | **Phase 1** | Confirmed `standard` auto-edit + `pnpm test` RCE chain. Prefer unconditional manifest protection over session tainting. |
| `AUD-003` | **Validated** | **CRITICAL** | **Phase 0 (RPC) / 1** | Confirmed broken `VaultService`↔`global.db` loop & `host.secret.get`/`resolve` mismatch. Recommend Main-owned `vault.json` (Option 2) to eliminate DB ping-pong. |
| `AUD-004` | **Validated** | **CRITICAL** | **Phase 1 / 5** | Confirmed FTS5 `content_rowid` without `content` + missing `relative_path` defect. Confirmed NOT Phase 0 blocker. |
| `AUD-005` | **Validated** | **CRITICAL** | **Phase 1 / 3** | Confirmed orphaned `tool_use` 400 hazard, missing `previous_status`/`active_plan_step_id`/`UNIQUE(thread_id,seq)`/compaction store. |
| `AUD-006` | **Validated (Tech Rec Fixed)** | **CRITICAL** | **Phase 0 (Auth) / 1** | Confirmed missing pipe discovery & Windows ACL gap. Fix incorrect Node `exclusive: true` claim (use 128-bit CSPRNG pipe name from Main + pre-bind check / Win32 DACL + challenge). |
| `AUD-007` | **Validated** | **HIGH** | **Phase 1** | Confirmed `stdin/env` vs `stdin`-only vs `FORGE_DAEMON_TOKEN` contradiction. |
| `AUD-008` | **Validated (Tech Rec Fixed)** | **HIGH** | **Phase 0** | Confirmed NDJSON vs length-prefixed drift, missing `c2d:`/`d2h:`, missing `workspaceId` & backpressure. Fix screenshot path claim (Main must NOT write directly into daemon `artifacts/`; use size-capped base64 or Main-staged temp file). |
| `AUD-009` | **Validated** | **HIGH** | **Phase 2** | Confirmed missing `RENDERER_RPC_ALLOWLIST` and `workspace.open` path grant validation. |
| `AUD-010` | **Validated** | **HIGH** | **Phase 7** | Confirmed missing worktree path, unborn `HEAD`/dirty tree, `worktree.*` RPCs, and lock deadlock rules. |
| `AUD-011` | **Validated (Deduplicated)** | **HIGH** | **Phase 6** | Confirmed redirect/subrequest SSRF & cookie/network-log risks; add DNS-rebinding IP check. Moved `browser_evaluate` & `completeHandoff` overlap to `AUD-020`. |
| `AUD-012` | **Validated** | **HIGH** | **Phase 2 / 3** | Confirmed two-phase checkpoint gap, dirty-buffer conflict, out-of-order revert, and Windows `EBUSY` retry gap. |
| `AUD-013` | **Validated** | **HIGH** | **Phase 3** | Confirmed missing `CanonicalMessage`/`CanonicalToolSpec`/`countTokens`/`listModels`/`error`/thought signatures & OpenAI API lock. |
| `AUD-014` | **Validated (Tech Rec Fixed)** | **HIGH** | **Phase 1 / 2** | Confirmed Windows shell escape/LoLBin bypasses & Job Object need. **Reject `wmic.exe` recommendation** (removed on modern Win11 26300); use Win32 Job Objects / `Get-CimInstance` + `taskkill /T /F`. |
| `AUD-015` | **Partially Validated (Split)** | **HIGH** *(core)* | **Phase 2 / 3** | Missing Settings UI, Phase 2 reverse-RPC gap, and `FR-AGT-02` P0 conflict are genuine **HIGH** defects; Phase 2/8 sub-splitting is **Optional Improvement**. |
| `AUD-016` | **Validated (Phase-Split)** | **HIGH** | **Phase 1 / Respective** | Confirmed missing `audit_logs` columns and missing RPCs; scoped per target phase instead of blocking Phase 0 globally. |
| `AUD-017` | **Validated** | **MEDIUM** | **Phase 0** | Confirmed `'running'` vs `'executing'` drift. Must resolve pre-Phase 0 because `AgentRunStatusSchema` lives in `packages/protocol`. |
| `AUD-018` | **Validated** | **MEDIUM** | **Phase 1 / 3** | Confirmed missing `model_profiles` fallback column & role assignment table. |
| `AUD-019` | **Validated** | **MEDIUM** | **Phase 1** | Confirmed `SHA-256(root_path)` breaks `ADR-007` folder-move history preservation. |
| `AUD-020` | **Validated (Consolidated)** | **MEDIUM** | **Phase 6** | Consolidated `browser_evaluate`, `browser.openTab`, `browser.session.opened`, and `browser.completeHandoff`. |
| `AUD-021` | **Validated** | **MEDIUM** | **Phase 2 / 4** | Confirmed `host.dialog.openFolder` misplacement and missing `AppProtocolHandler` (`forge://app`, `forge-artifact://`). |
| `AUD-022` | **Validated** | **MEDIUM** | **Phase 6 / 8** | Confirmed unspecified headless Playwright fallback order on clean machines. |
| `AUD-023` | **Downgraded** | **LOW** | **Phase 2 / 3** | Partially duplicate (`API_SPECIFICATION.md` L158 already maps `start_background_process` → `PtySession`; `killCommand` → `AUD-016`). Only `owner='agent'` write-lock clarification needed. |
| `AUD-024` | **Rejected as Contradiction** | **N/A (Optional)** | **Non-blocking** | `ADR-007` restricts Forge-written `.db`/config files; reading user-authored `FORGE.md` + `.forge/rules.md` is additive, not contradictory. |
| `AUD-025` | **Validated** | **LOW** | **Phase 2** | Confirmed Electron `sandbox: true` requires bundled CJS `preload.cjs` build pipeline spec. |
| `AUD-026` | **Validated** | **LOW** | **Phase 2 / 4** | Confirmed `[Cmd+K]` wireframe drift & React `file://` artifact link click interceptor under strict CSP. |

---

## 3. Rejected or Downgraded Findings (With Justification)

1. **`AUD-024` — REJECTED as Contradiction (Optional Polish Only)**:
   - *Reason*: `ADR-007` (L66) governs preventing Forge IDE from polluting repos with internal `.db`/artifact files, mentioning `.forge/rules.md` and `.forge/config.json` as opt-in repo configs. `SYSTEM_ARCHITECTURE.md` (L149) allowing `ContextAssembler` to also read user-authored root `FORGE.md` does not contradict `ADR-007`. No patch is required to start implementation; a 1-line precedence note in Phase 3 is purely optional.
2. **`AUD-023` — DOWNGRADED (`MEDIUM` → `LOW`)**:
   - *Reason*: `API_SPECIFICATION.md` L158 already explicitly assigns `run_command` to `CommandExec` and `start_background_process` to `PtySession`, and missing `killCommand` RPC is already tracked in `AUD-016`. Only locking `terminal.write` against mutating `owner = 'agent'` sessions remains.
3. **`AUD-015` (Phase 2A/2B & Phase 8A/8B Split Portion) — DOWNGRADED to Optional Improvement**:
   - *Reason*: While missing Model Settings UI, Phase 2 `IDesktopHostBridge` readiness, and `FR-AGT-02` priority alignment are genuine defects, splitting Phase 2 and Phase 8 into sub-phases is an optional scheduling preference rather than an architectural flaw.
4. **Priority Downgrades (Removed from Pre-Phase-0 Hard Stops)**:
   - `AUD-001` (Phase 0 → Phase 1/2), `AUD-004` (Phase 0 → Phase 1/5), `AUD-005` (Phase 0 → Phase 1/3 except optional DTO awareness), and `AUD-016` Phase 6–8 RPCs (Phase 0 → Phases 6–8).

---

## 4. Corrected Validated Severity Classification

- **CRITICAL (`6`)**: `AUD-001`, `AUD-002`, `AUD-003`, `AUD-004`, `AUD-005`, `AUD-006`
- **HIGH (`10`)**: `AUD-007`, `AUD-008`, `AUD-009`, `AUD-010`, `AUD-011`, `AUD-012`, `AUD-013`, `AUD-014`, `AUD-015` *(core roadmap defects)*, `AUD-016`
- **MEDIUM (`6`)**: `AUD-017`, `AUD-018`, `AUD-019`, `AUD-020`, `AUD-021`, `AUD-022`
- **LOW (`3`)**: `AUD-023`, `AUD-025`, `AUD-026`
- **REJECTED / OPTIONAL (`1`)**: `AUD-024` *(plus optional roadmap split sub-item in `AUD-015`)*

---

## 5. Remediation Dependency Graph

```mermaid
flowchart TD
    AUD008["AUD-008 (Framing, IDs, workspaceId, Backpressure)"] --> AUD003["AUD-003 (Vault Ownership & host.secret.decrypt)"]
    AUD008 --> AUD006["AUD-006 (Pipe Discovery & Auth Handshake)"]
    AUD008 --> AUD016["AUD-016 (Staged RPC Catalog & audit_logs)"]
    AUD007["AUD-007 (stdin-only Startup Payload)"] --> AUD006
    AUD017["AUD-017 (AgentRunStatus Enum)"] --> AUD005["AUD-005 (Crash Recovery & Compaction)"]
    AUD003 --> AUD015["AUD-015 (Phase 2 Bridge & Phase 3 Settings UI)"]
    AUD001["AUD-001 (Node v22 Packaging Lock)"] --> AUD025["AUD-025 (Electron ESM/CJS Bundler)"]
    AUD002["AUD-002 (Protected Manifest Rule)"] --> AUD014["AUD-014 (Windows Shell & Job Objects)"]
    AUD009["AUD-009 (Renderer RPC Allowlist)"] --> AUD021["AUD-021 (AppProtocolHandler & Dialog Ownership)"]
    AUD012["AUD-012 (Two-Phase Checkpoints & Dirty Buffers)"] --> AUD010["AUD-010 (Worktree Isolation & Merge Safety)"]
    AUD016 --> AUD020["AUD-020 (Browser Tool & Tab Sync)"]
    AUD011["AUD-011 (Browser SSRF & Redaction)"] --> AUD020
    AUD013["AUD-013 (IModelProvider Contracts)"] --> AUD018["AUD-018 (Role Mapping & Fallbacks)"]
```

---

## 6. Phase-Wise Remediation Order

1. **Wave 0 — Pre-Phase 0 Architecture Patch (Mandatory before `packages/protocol` & Scaffold)**:
   - `AUD-008` → `AUD-017` → `AUD-003` *(protocol & ownership)* → `AUD-006`/`AUD-007` *(wire handshake & `auth.hello`)* → `AUD-016` *(Phase 0/1 core RPC slice + `AgentRun` DTO fields from `AUD-005`)*.
2. **Wave 1 — Pre-Phase 1 Persistence & Security Patch (Mandatory before `core-persistence`, `core-security`, `apps/daemon`)**:
   - `AUD-001` *(lock bundled `node.exe` vs `ELECTRON_RUN_AS_NODE` before installing `better-sqlite3`)* → `AUD-004` → `AUD-005` → `AUD-018` → `AUD-019` → `AUD-016` (`audit_logs` DDL) → `AUD-002` → `AUD-014` (`CommandPolicyEngine`).
3. **Wave 2 — Pre-Phase 2 Desktop Shell & Workbench Patch**:
   - `AUD-009` → `AUD-021` → `AUD-025` → `AUD-015` *(Phase 2 reverse RPC + `FR-AGT-02` priority alignment)* → `AUD-012` *(dirty buffers + atomic writes)* → `AUD-023` (`owner='agent'` PTY lock) → `AUD-026` (titlebar shortcut consistency).
4. **Wave 3 — Pre-Phase 3/4 Runtime & Artifacts Patch**:
   - `AUD-013` → `AUD-015` *(Settings UI)* → `AUD-012` *(CheckpointService two-phase)* → `AUD-021`/`AUD-026` *(artifact protocol & `file://` click handler)*.
5. **Wave 4 — Pre-Phase 6/7/8 Advanced Subsystems Patch**:
   - Wave 4A (Phase 6): `AUD-011` → `AUD-020` → `AUD-022`
   - Wave 4B (Phase 7): `AUD-010`
   - Wave 4C (Phase 8): `AUD-016` (`mcp.*`/`extensions.*` schemas) + `AUD-022` installer verification.

---

## 7. Exact Document Patch Plan (Do Not Apply Yet)

### `AUD-001` — Standalone Node `v22` Runtime Packaging (`CRITICAL`)
- **Original Document & Section**: `TECH_STACK.md` (§2.1 L25, §2.7 L85); `ARCHITECTURE_DECISIONS.md` (`ADR-001` L10–13).
- **Exact Proposed Change**: Amend `ADR-001` and `TECH_STACK.md` §2.1 to explicitly select **Option A (Recommended)**: bundle a pinned official signed `node.exe` (`v22.x`) runtime in `apps/desktop/resources/bin/node.exe` via Electron Builder `extraResources` (and add `asarUnpack` rules for `*.node`, `@vscode/ripgrep`, `web-tree-sitter/*.wasm`), correcting the inaccurate `"N-API prebuilds"` note to clarify `better-sqlite3`/`node-pty` target standard Node `v22` V8 ABI (`NODE_MODULE_VERSION` 127) vs Electron ABI. *(Alternative: explicitly adopt `ELECTRON_RUN_AS_NODE=1` + `@electron/rebuild` and remove the no-rebuild claim.)*
- **Synchronized Docs**: `SYSTEM_ARCHITECTURE.md` (§3.1 L91, §3.3 L124), `IMPLEMENTATION_ROADMAP.md` (Phase 2 L29, Phase 8 L83–85).
- **Affected Artifacts**: `ADR-001`, root/packaging config (`electron-builder.yml`).
- **Dependencies**: Unlocks `AUD-025`.
- **Verification Criteria**: Packaged dry-run check verifies `forge-daemon` boots with zero system Node on `PATH` and loads `better-sqlite3.node`, `pty.node`, and `watcher.node`.

### `AUD-002` — Indirect Prompt Injection Manifest Protection (`CRITICAL`)
- **Original Document & Section**: `SECURITY_ARCHITECTURE.md` (§5.1 L58–62, §5.2 L64–72).
- **Exact Proposed Change**: Add **Protected Build & Script Manifest Policy**: writes/edits targeting `package.json`, `pnpm-workspace.yaml`, `Makefile`, `CMakeLists.txt`, `pyproject.toml`, `Cargo.toml`, `*.config.{js,ts,mjs,cjs}`, `.github/workflows/**`, `.git/hooks/**`, `.vscode/**`, `.forge/**`, or executable scripts (`*.ps1`, `*.bat`, `*.cmd`, `*.sh`) always force `ApprovalGate` (`ask`), overriding `standard` workspace auto-write.
- **Synchronized Docs**: `SYSTEM_ARCHITECTURE.md` (§3.6 L196, §3.11 L275), `PRODUCT_REQUIREMENTS.md` (`FR-SEC-01` L77).
- **Affected Artifacts**: `IPathGuard` / `IApprovalGate` policy table.
- **Dependencies**: Coupled with `AUD-014`.
- **Verification Criteria**: Security test where simulated agent attempts `edit_file("package.json")` in `standard` mode triggers mandatory approval request instead of auto-applying.

### `AUD-003` — `VaultService` Ownership & Secret RPC Alignment (`CRITICAL`)
- **Original Document & Section**: `SYSTEM_ARCHITECTURE.md` (§3.1 L92/95, §3.5 L167/177), `DATABASE_DESIGN.md` (§2 L87–91), `API_SPECIFICATION.md` (§2 L45–49, §3.3 L109).
- **Exact Proposed Change**: Remove `secret_vault_blobs` from `global.db`; assign exclusive storage ownership to `VaultService` (`apps/desktop`) using an atomic encrypted local vault file (`%APPDATA%/ForgeIDE/state/vault.json`) encrypted with `safeStorage`. Rename `host.secret.get` (`SYSTEM_ARCHITECTURE.md` L95) to `host.secret.resolve`. Define `ISecretResolver` in `core-security`/`core-models` (`HostBridgeSecretResolver` in Electron mode; `MemorySecretResolver` in test harnesses only). Align `ModelGateway` (`L167` vs `L177`): resolve per request or use a short TTL cache immediately invalidated via new `vault.secretChanged({ secretRef })` notification from Main to Daemon.
- **Synchronized Docs**: `SECURITY_ARCHITECTURE.md` (§6 L81–82), `IMPLEMENTATION_ROADMAP.md` (Phase 1 & 2).
- **Affected Artifacts**: `global.db` DDL, `IDesktopHostBridge`, `ISecretResolver`.
- **Dependencies**: Depends on `AUD-008` (for `d2h:`/`c2d:` RPC framing); unlocks `AUD-015`.
- **Verification Criteria**: Main stores/deletes secrets while daemon is offline; Daemon resolves secrets via `host.secret.resolve` without circular DB RPCs; key update invalidates cache immediately.

### `AUD-004` — SQLite FTS5 Virtual Table Fix (`CRITICAL`)
- **Original Document & Section**: `DATABASE_DESIGN.md` (§3.5 L363–382).
- **Exact Proposed Change**: Replace invalid `chunks_fts` definition (`content_rowid='id'` without `content`) with explicit content-full FTS5:
  `CREATE VIRTUAL TABLE IF NOT EXISTS chunks_fts USING fts5(relative_path, symbol_name, content, tokenize='unicode61 tokenchars ''_''');`
  and document explicit transactional `rowid = code_chunks.id` insert/delete sync inside `IndexRepo`.
- **Synchronized Docs**: `SYSTEM_ARCHITECTURE.md` (§3.7 L215).
- **Affected Artifacts**: `workspace.db` DDL.
- **Dependencies**: None (Wave 1 pre-Phase 1).
- **Verification Criteria**: `better-sqlite3` executes full `workspace.db` `v1` DDL + sample `INSERT`/`DELETE`/`MATCH` queries + `PRAGMA integrity_check` with zero SQL errors.

### `AUD-005` — Crash Recovery & Resumability Model (`CRITICAL`)
- **Original Document & Section**: `DATABASE_DESIGN.md` (§3.1 L136–154, §3.2 L192–218), `SYSTEM_ARCHITECTURE.md` (§3.3 L132, §3.4 L141–160).
- **Exact Proposed Change**: Add `previous_status TEXT` and `active_plan_step_id TEXT REFERENCES plan_steps(id)` to `agent_runs`; add `UNIQUE(thread_id, seq)` to `messages`; add `compaction_snapshots (id, thread_id, up_to_seq, summary_text, created_at)` table; specify atomic boot-recovery SQL transaction transitioning active runs (`planning|executing|verifying`) → `paused`, orphaned `tool_invocations` (`running`) → `cancelled`, and synthesizing matching `tool_result` error messages for unpaired `tool_use` blocks.
- **Synchronized Docs**: `API_SPECIFICATION.md` (`AgentRun` DTO), `IMPLEMENTATION_ROADMAP.md` (Phase 1 L22, Phase 3 L40).
- **Affected Artifacts**: `workspace.db` DDL, `AgentRuntimeFSM`, `ContextAssembler`, `packages/protocol` `AgentRunSchema`.
- **Dependencies**: Depends on `AUD-017` (valid active-recovery status names).
- **Verification Criteria**: Integration test kills daemon mid-tool-call, restarts daemon, verifies synthetic `tool_result` created, and resumes thread against mock HTTP LLM server with zero 400 pairing errors.

### `AUD-006` & `AUD-007` — Pipe Security, Discovery & `stdin`-Only Token Bootstrap (`CRITICAL` / `HIGH`)
- **Original Document & Section**: `SECURITY_ARCHITECTURE.md` (§3 L34–38, §5.3 L75), `SYSTEM_ARCHITECTURE.md` (§3.1 L91, §3.3 L126/133), `API_SPECIFICATION.md` (§3.1 L57–63), `ARCHITECTURE_DECISIONS.md` (`ADR-003` L29).
- **Exact Proposed Change**: Remove `"env"` from `SYSTEM_ARCHITECTURE.md` L91 and clarify `FORGE_DAEMON_TOKEN` is never injected into `env` by `DaemonSupervisor`. Specify exact handshake: Main generates 128-bit random pipe suffix (`\\.\pipe\forge-ide-<mainPid>-<128bitHex>`) and 256-bit `authToken`, writes single-line JSON `{ pipePath, authToken }` to daemon `stdin`, and closes `stdin`. Daemon verifies pipe path does not already accept connections pre-bind (failing closed if squatted), enforces UDS `0600` (and Windows SID ACL / reverse server challenge token in `auth.hello` response), and drops `stdin` buffers after parse. Correct audit's false `exclusive: true` recommendation.
- **Synchronized Docs**: `API_SPECIFICATION.md` (`auth.hello` request/response schema).
- **Affected Artifacts**: `ADR-003`, `AuthHelloSchema`, `DaemonSupervisor`, `PipeRpcServer`.
- **Dependencies**: `AUD-007` feeds `AUD-006`; wire schema aligns with `AUD-008`.
- **Verification Criteria**: Integration test verifies unauthenticated clients get `-32001`, pre-existing squatted pipe aborts startup, and `process.env` of daemon/child terminals contains zero tokens.

### `AUD-008` — Framing Lock, ID Prefixing, Backpressure & `workspaceId` Events (`HIGH`)
- **Original Document & Section**: `SYSTEM_ARCHITECTURE.md` (§3.1 L90, §3.3 L126/131), `API_SPECIFICATION.md` (§3.1 L58, §3.2 L68, §3.3 L108–114, §3.4 L118–127).
- **Exact Proposed Change**: Lock **NDJSON (`\n`)** in `SYSTEM_ARCHITECTURE.md` L131 with `16 MB` max frame size (`maxFrameBytes`). Mandate `c2d:<seq>` (Main→Daemon) vs `d2h:<seq>` (Daemon→Main) JSON-RPC ID prefixes and `$/cancelRequest`. Add `workspaceId` to all workspace-scoped streaming notifications; add `workspace.close({ workspaceId })` and `session.subscribe({ workspaceIds })`. Specify 16 ms / 64 KB coalescing & PTY `pause()`/`resume()` socket high-water-mark backpressure. Require `host.browser.captureScreenshot` to enforce `<= 8 MB` PNG payload (rejecting/downscaling oversized captures rather than letting Main write directly to daemon `artifacts/`).
- **Synchronized Docs**: `UI_UX_SPECIFICATION.md` (§5 L105–106).
- **Affected Artifacts**: `packages/protocol` envelope, notification & event schemas.
- **Dependencies**: Pre-Phase 0 root blocker; unblocks `AUD-003`, `AUD-006`, `AUD-016`.
- **Verification Criteria**: Protocol fuzz/limit tests reject `>16 MB` frames, route concurrent multi-workspace streams cleanly, and cancel in-flight calls via `$/cancelRequest`.

### `AUD-009` — Renderer RPC Allowlist & `workspace.open` Path Grant (`HIGH`)
- **Original Document & Section**: `API_SPECIFICATION.md` (§2 L25/33, §3.2 L68/72), `SYSTEM_ARCHITECTURE.md` (§3.1 L94/97).
- **Exact Proposed Change**: Add explicit `RENDERER_RPC_ALLOWLIST` in `API_SPECIFICATION.md` blocking `auth.*`, `host.*`, and `vault.*`. Require `apps/desktop` Main to store an in-memory `authorizedWorkspaceRoots` set populated strictly by `window.openFolderDialog()`, CLI launch path, or `workspace.listRecent()` rows (`global.db`), rejecting `workspace.open` for unapproved paths or `%APPDATA%/ForgeIDE` / OS roots.
- **Synchronized Docs**: `SECURITY_ARCHITECTURE.md` (§2, §4).
- **Affected Artifacts**: `PreloadBridge`, `packages/protocol` method metadata.
- **Dependencies**: Unlocks `AUD-021`.
- **Verification Criteria**: Electron security test invoking `rpcCall('auth.hello')` or `rpcCall('workspace.open', { rootPath: 'C:\\Windows' })` from renderer throws `-32002`.

### `AUD-010` — Multi-Agent `git worktree` Lifecycle & Conflict Contracts (`HIGH`)
- **Original Document & Section**: `ARCHITECTURE_DECISIONS.md` (`ADR-006`), `SYSTEM_ARCHITECTURE.md` (§3.4 L153–154, §3.7 L212), `DATABASE_DESIGN.md` (§3.1 L143–145), `API_SPECIFICATION.md` (§3.2).
- **Exact Proposed Change**: Place ephemeral worktrees out-of-repo at `%APPDATA%/ForgeIDE/workspaces/<wsId>/worktrees/<runId>` and bind worker `PathGuard` strictly to `effectiveWorkspaceRoot`. Add unborn-HEAD / dirty-tree preflight guards, `worktree_status` tracking, pre-merge `Checkpoint` creation, `worktree.diff`/`worktree.merge`/`worktree.discard` RPCs, dependency linkage strategy (`pnpm` store / symlink read-only or clean install), and lexicographical path-lock ordering + 30 s lease timeout in `WorkspaceLockManager`.
- **Synchronized Docs**: `UI_UX_SPECIFICATION.md` (§4 L96), `IMPLEMENTATION_ROADMAP.md` (Phase 7).
- **Affected Artifacts**: `ADR-006`, `agent_runs` table, `GitWorktreeCoordinator`, `WorkspaceLockManager`.
- **Dependencies**: Depends on `AUD-012` (pre-merge checkpoint).
- **Verification Criteria**: Parallel worktree test runs 2 concurrent writers on dirty/clean repos, merges cleanly with checkpoint backup, and surfaces structured conflict list on colliding edits.

### `AUD-011` — Browser SSRF, Redirect, Localhost Port & Cookie Security (`HIGH`)
- **Original Document & Section**: `SECURITY_ARCHITECTURE.md` (§7 L89–97), `SYSTEM_ARCHITECTURE.md` (§3.9 L240–249).
- **Exact Proposed Change**: Enforce `BrowserPolicyGuard` across `will-redirect`, `webRequest.onBeforeRequest`, and Playwright `page.route()`, blocking private CIDR/metadata/IPv4-mapped IPv6 addresses including DNS-resolved private IPs (`dns.lookup` check). Restrict `localhost` access to workspace-registered dev server ports or user-approved ports. Keep `PlaywrightDriver` strictly ephemeral; scrub `Cookie`/`Set-Cookie`/`Authorization` from `browser_network_logs` via `SecretRedactor`.
- **Synchronized Docs**: `API_SPECIFICATION.md` (`browser_network_logs`).
- **Affected Artifacts**: `BrowserPolicyGuard`, `ElectronWebContentsDriver`, `PlaywrightDriver`.
- **Dependencies**: Feeds `AUD-020`.
- **Verification Criteria**: Browser security test blocks HTTP `302` redirect to `169.254.169.254`, `file://`, and unapproved localhost ports, and verifies headers scrubbed from logs.

### `AUD-012` — Two-Phase Checkpoints, Dirty-Editor Sync & Windows `EBUSY` Retry (`HIGH`)
- **Original Document & Section**: `DATABASE_DESIGN.md` (§3.3 L268–285), `SYSTEM_ARCHITECTURE.md` (§3.7 L206/211/216), `API_SPECIFICATION.md` (§3.2 L72/80–82).
- **Exact Proposed Change**: Standardize checkpoint scope to **1 Checkpoint per Mutating Agent Turn** (`turn_index` / `step_index`). Add `state TEXT NOT NULL DEFAULT 'pending'` (`'pending'|'committed'|'failed'`) to `checkpoint_files` with two-phase atomic temp+rename commit (`writeFileAtomic` with bounded `EBUSY`/`EPERM` Windows retry). Require reverse-chronological rollback enforcement/cascade confirmation when reverting non-latest checkpoints. Add `workspace.setDirtyFiles` + `FILE_DIRTY_IN_EDITOR` guard so Monaco unsaved buffers are never silently clobbered.
- **Synchronized Docs**: `PRODUCT_REQUIREMENTS.md` (`FR-SEC-02`), `UI_UX_SPECIFICATION.md` (§4 L95).
- **Affected Artifacts**: `checkpoint_files` DDL, `CheckpointService`, `WorkspaceManager`.
- **Dependencies**: Unlocks `AUD-010`.
- **Verification Criteria**: Fault-injection test simulates crash before step 4 commit and verifies dirty-buffer conflict rejection + clean rollback.

### `AUD-013` — Complete `IModelProvider` & Reasoning Contracts (`HIGH`)
- **Original Document & Section**: `API_SPECIFICATION.md` (§5 L168–196), `SYSTEM_ARCHITECTURE.md` (§3.4 L149, §3.5 L168–176).
- **Exact Proposed Change**: Define `CanonicalMessage`, `CanonicalContentBlock` (with `reasoning` + `opaqueSignature`), and `CanonicalToolSpec`; add `error` variant to `CanonicalStreamEvent`; add `listModels()` and `countTokens()` (plus local estimator fallback in `ContextAssembler`); lock `OpenAIAdapter` to OpenAI **Responses API** and `OpenAICompatibleAdapter` to `/v1/chat/completions`.
- **Synchronized Docs**: `TECH_STACK.md` (§2.5 L64).
- **Affected Artifacts**: `IModelProvider`, `ContextAssembler`.
- **Dependencies**: Unlocks `AUD-018`.
- **Verification Criteria**: Multi-turn reasoning tool-call test preserves `opaqueSignature` across Anthropic/Gemini adapters and triggers compaction at 75% estimated tokens.

### `AUD-014` — Windows Shell Normalization & Process-Tree Cleanup (`HIGH`)
- **Original Document & Section**: `SECURITY_ARCHITECTURE.md` (§5.2 L64–72), `SYSTEM_ARCHITECTURE.md` (§3.8 L225–232), `ARCHITECTURE_DECISIONS.md` (`ADR-009` L84).
- **Exact Proposed Change**: Expand `CommandPolicyEngine` to normalize Windows carets (`^`), case-insensitive PowerShell short flags (`-e`, `-ec`), aliases (`iex`, `irm`, `iwr`, `icm`, `saps`), and LoLBins (`certutil`, `mshta`, `rundll32`, `bitsadmin`), preferring `shell: false` `argv[]` execution for allowlisted verification commands. Replace audit's obsolete `wmic.exe` suggestion with **Win32 Job Objects** (`JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE`) or `Get-CimInstance`/`taskkill /T /F` + deterministic ConPTY close sequencing.
- **Synchronized Docs**: `API_SPECIFICATION.md` (`run_command`).
- **Affected Artifacts**: `CommandPolicyEngine`, `CommandExecService`, `ProcessTreeReaper`.
- **Dependencies**: Coupled with `AUD-002`.
- **Verification Criteria**: Windows security tests catch `p^owershell`, `iex (irm ...)`, and `-ec`, and process-tree kill terminates spawned grandchild processes cleanly.

### `AUD-015` — Roadmap Settings UI, Reverse Bridge & Priority Alignment (`HIGH`)
- **Original Document & Section**: `IMPLEMENTATION_ROADMAP.md` (Phases 2, 3, 5, 6), `PRODUCT_REQUIREMENTS.md` (`FR-AGT-02` L40).
- **Exact Proposed Change**: Add `IDesktopHostBridge` bidirectional reverse-RPC wiring to **Phase 2** deliverables; add **Model Provider & API Key Settings UI** to **Phase 3** (or Phase 2); update `FR-AGT-02` to clarify Phase 3 `P0` uses `rg`/`find_files`/`read_file` while semantic/FTS5 indexing ships in Phase 5 (`P1`). *(Keep Phase 2/8 sub-splitting optional.)*
- **Synchronized Docs**: `UI_UX_SPECIFICATION.md`.
- **Affected Artifacts**: `IMPLEMENTATION_ROADMAP.md`, `PRODUCT_REQUIREMENTS.md`.
- **Dependencies**: Depends on `AUD-003`.
- **Verification Criteria**: Phase 3 E2E test configures provider API key and profile exclusively through UI Settings and runs an agent end-to-end.

### `AUD-016` — Staged Missing RPCs & `audit_logs` Correlation Columns (`HIGH`)
- **Original Document & Section**: `DATABASE_DESIGN.md` (§3.4 L327–336), `API_SPECIFICATION.md` (§3.2 L65–106).
- **Exact Proposed Change**: Add `run_id TEXT` and `approval_id TEXT` (+ index) to `audit_logs`. Add missing RPCs to `API_SPECIFICATION.md` tagged by phase: Phase 1/2 (`audit.list`, `terminal.list`, `terminal.killCommand`, `settings.*`), Phase 3/4 (`usage.summary`, `plan.get`, `models.listProfiles`, `models.upsertProfile`), Phase 5 (`workspace.indexStatus`, `workspace.reindex`), Phase 6 (`browser.listSessions`), Phase 7 (`worktree.*`), Phase 8 (`mcp.*`, `extensions.*`).
- **Synchronized Docs**: `SECURITY_ARCHITECTURE.md` (§8 L107), `UI_UX_SPECIFICATION.md`.
- **Affected Artifacts**: `workspace.db` DDL, `packages/protocol` RPC router schemas.
- **Dependencies**: Depends on `AUD-008`.
- **Verification Criteria**: Every UI view and DB table maps 1:1 to a typed Zod RPC contract in its phase.

### `AUD-017` — Unified `AgentRunStatus` Enum (`MEDIUM`)
- **Original Document & Section**: `PRODUCT_REQUIREMENTS.md` (`FR-MGR-01` L30), `SYSTEM_ARCHITECTURE.md` (§3.1 L98, §3.3 L132), `IMPLEMENTATION_ROADMAP.md` (Phase 1 L22).
- **Exact Proposed Change**: Replace all `'running'` status references with canonical `'executing'` (or active set `'planning' | 'executing' | 'verifying'`) matching `DATABASE_DESIGN.md` L141.
- **Synchronized Docs**: `API_SPECIFICATION.md` (`AgentRunStatusSchema`).
- **Affected Artifacts**: `packages/protocol` `AgentRunStatusSchema`.
- **Dependencies**: Pre-Phase 0; unblocks `AUD-005`.
- **Verification Criteria**: Zero occurrences of `'running'` as an `AgentRunStatus` member across docs and `packages/protocol`.

### `AUD-018` — Model Role Assignments & Fallback Schema (`MEDIUM`)
- **Original Document & Section**: `DATABASE_DESIGN.md` (§2 L73–85, §3.1 L142).
- **Exact Proposed Change**: Add `fallback_profile_id TEXT REFERENCES model_profiles(id) ON DELETE SET NULL` to `model_profiles`, add `role_assignments (role TEXT PRIMARY KEY, profile_id TEXT NOT NULL REFERENCES model_profiles(id))` in `global.db`, and define graceful fallback behavior when historical runs reference deleted profile IDs.
- **Synchronized Docs**: `SYSTEM_ARCHITECTURE.md` (§3.5 L167).
- **Affected Artifacts**: `global.db` DDL, `ModelGateway`.
- **Dependencies**: Complements `AUD-013`.
- **Verification Criteria**: Deleting a profile cascades safely to `role_assignments`/fallbacks without breaking historical thread inspection.

### `AUD-019` — Persistent UUID `workspace.id` for Folder Relocation (`MEDIUM`)
- **Original Document & Section**: `DATABASE_DESIGN.md` (§1 L14, §2 L43–51), `ARCHITECTURE_DECISIONS.md` (`ADR-007` L69).
- **Exact Proposed Change**: Replace `SHA-256(canonical_root_path)[0..16]` workspace directory ID derivation with a persistent UUIDv4 generated once on workspace registration (`workspaces.id`), adding a `workspace.relocate({ workspaceId, newRootPath })` RPC updating `workspaces.root_path` cleanly.
- **Synchronized Docs**: `API_SPECIFICATION.md` (§3.2).
- **Affected Artifacts**: `ADR-007`, `WorkspaceRepo`.
- **Dependencies**: None (Wave 1).
- **Verification Criteria**: Renaming a project folder and relocating it preserves all historical `workspace.db` runs, artifacts, and checkpoints.

### `AUD-020` — Consolidated Browser Tool & Tab Sync Contracts (`MEDIUM`)
- **Original Document & Section**: `API_SPECIFICATION.md` (§2 L38, §3.2, §3.4 L127, §4 L159), `PRODUCT_REQUIREMENTS.md` (`FR-BRW-02` L56), `UI_UX_SPECIFICATION.md` (§3.2 L57, §4 L94).
- **Exact Proposed Change**: Decide `browser_evaluate` (add strict read-only JSON-serializable `browser_evaluate` tool matching `FR-BRW-02`), add `browser.openTab`, `browser.completeHandoff`, and `browser.session.opened` notification so UI-created and agent-created browser tabs share one `BrowserSessionManager` registry.
- **Synchronized Docs**: `SYSTEM_ARCHITECTURE.md` (§3.9).
- **Affected Artifacts**: `packages/protocol` browser schemas, `IBrowserController`.
- **Dependencies**: Depends on `AUD-011`, `AUD-016`.
- **Verification Criteria**: Agent `browser_open` pops a synced tab in `dockview` and `browser.completeHandoff` resumes `waiting_on_human` runs cleanly.

### `AUD-021` — `AppProtocolHandler` & Dialog Ownership Cleanup (`MEDIUM`)
- **Original Document & Section**: `SYSTEM_ARCHITECTURE.md` (§3.1 L89–95), `SECURITY_ARCHITECTURE.md` (§2 L24).
- **Exact Proposed Change**: Remove `host.dialog.openFolder` from `IDesktopHostBridge` (`SYSTEM_ARCHITECTURE.md` L95), keeping it solely in `ForgePreloadApi.window.openFolderDialog()`. Add `AppProtocolHandler` to `apps/desktop` serving `forge://app/*` and `forge-artifact://<workspaceId>/<artifactId>` (authorizing artifact paths via daemon metadata before streaming).
- **Synchronized Docs**: `API_SPECIFICATION.md`.
- **Affected Artifacts**: `apps/desktop` Main modules.
- **Dependencies**: Depends on `AUD-009`.
- **Verification Criteria**: Renderer loads UI under `forge://app/` and renders PNG artifact thumbnails under `forge-artifact://` without weakening CSP.

### `AUD-022` — Headless Playwright Resolution Order (`MEDIUM`)
- **Original Document & Section**: `TECH_STACK.md` (§2.6 L74), `SYSTEM_ARCHITECTURE.md` (§3.9 L242/248), `IMPLEMENTATION_ROADMAP.md` (Phase 6/8).
- **Exact Proposed Change**: Specify deterministic resolution order for `PlaywrightDriver`: (1) user-configured Chromium path, (2) Playwright-downloaded Chromium (optional Settings install), (3) Windows preinstalled Microsoft Edge (`channel: 'msedge'`) / Chrome fallback, returning actionable UI prompt if none available.
- **Synchronized Docs**: None.
- **Affected Artifacts**: `PlaywrightDriver`.
- **Dependencies**: None (Wave 4A).
- **Verification Criteria**: Automated test validates `msedge` channel detection on Windows 11 without requiring a 150 MB extra installer bundle.

### `AUD-023` — Agent PTY Write-Lock Clarification (`LOW`, Downgraded)
- **Original Document & Section**: `SYSTEM_ARCHITECTURE.md` (§3.8 L225–228), `API_SPECIFICATION.md` (§3.2 L97–101).
- **Exact Proposed Change**: Document that `terminal.write` rejects raw user keystrokes on `owner = 'agent'` `PtySession`s (UI renders them read-only with a `Stop` action), keeping `PtyManager` stream ownership unambiguous. *(Missing `killCommand` RPC merged into `AUD-016`.)*
- **Synchronized Docs**: `UI_UX_SPECIFICATION.md` (§3.3 L60).
- **Affected Artifacts**: `PtyManager`.
- **Dependencies**: Feeds from `AUD-016`.
- **Verification Criteria**: `terminal.write` on an agent-owned `sessionId` returns `-32002`.

### `AUD-025` — Electron Main & Sandboxed Preload Build Pipeline (`LOW`)
- **Original Document & Section**: `TECH_STACK.md` (§2.1, §2.3, §2.7), `IMPLEMENTATION_ROADMAP.md` (Phase 2).
- **Exact Proposed Change**: Specify `electron-vite` (or `tsup`) compilation emitting bundled CJS `preload.cjs` (required for `sandbox: true`) and bundled Main entrypoint alongside Vite-built `apps/ui`.
- **Synchronized Docs**: `SYSTEM_ARCHITECTURE.md` (§3.1).
- **Affected Artifacts**: `apps/desktop` build config.
- **Dependencies**: Complements `AUD-001`.
- **Verification Criteria**: Electron window boots in `sandbox: true` with `preload.cjs` and zero module-resolution errors in dev and packaged builds.

### `AUD-026` — Artifact `file://` Link Interceptor & Shortcut Consistency (`LOW`)
- **Original Document & Section**: `UI_UX_SPECIFICATION.md` (§2 L18, §3.2 L56).
- **Exact Proposed Change**: Replace `[Cmd+K]` on titlebar wireframe with platform-aware `[Ctrl+P / Ctrl+Shift+P]`, and require React Markdown `a` component to intercept `file://` / relative artifact links into `editor.openFileAtLine()` instead of Chromium navigation.
- **Synchronized Docs**: `SECURITY_ARCHITECTURE.md` (§2 L26).
- **Affected Artifacts**: `ArtifactViewer` React component spec.
- **Dependencies**: None.
- **Verification Criteria**: Clicking a `file:///...#L10` link inside an Artifact opens the editor tab at line 10 without triggering `will-navigate`.

---

## 8. Architecture Freeze Criteria

Before advancing into each phase, the relevant specification slice is frozen only when:
1. **Zero Open Critical/High Findings** remain for that phase's wave (`Wave 0` before Phase 0, `Wave 1` before Phase 1, etc.).
2. **100% Contract Parity**: Every table in `DATABASE_DESIGN.md`, method in `API_SPECIFICATION.md`, and error code/status enum aligns verbatim across all 10 documents.
3. **Link & Rule Hygiene**: All docs pass relative `.md` link verification and `DOCUMENTATION_RULES.md` placement checks.

---

## 9. Final Phase 0 Readiness Checklist (Pre-Phase-0 Only)

Only the items below are **true Phase 0 blockers** (required before scaffolding `pnpm` monorepo and `packages/protocol`):

- [ ] **Lock `AUD-008` in `SYSTEM_ARCHITECTURE.md` & `API_SPECIFICATION.md`**: NDJSON framing (`\n`), `16 MB` frame cap, `c2d:`/`d2h:` ID prefixes, `$/cancelRequest`, `workspaceId` on notifications, `workspace.close`, `session.subscribe`, and PTY backpressure rules.
- [ ] **Lock `AUD-017` across all docs**: Replace `'running'` with canonical `AgentRunStatus` enum (`idle|planning|awaiting_approval|executing|verifying|paused|waiting_on_human|completed|failed|cancelled`).
- [ ] **Lock `AUD-003` protocol & ownership slice**: Decide Main-owned `vault.json` (recommended) vs `vault.*` RPCs, standardize `host.secret.resolve`, and update `API_SPECIFICATION.md` + `SYSTEM_ARCHITECTURE.md`.
- [ ] **Lock `AUD-006` / `AUD-007` wire auth schema (`auth.hello`)**: Remove `stdin/env` ambiguity and finalize `auth.hello` request/challenge schema in `API_SPECIFICATION.md` so `packages/protocol` locks `AuthHelloSchema` once.
- [ ] **Lock `AUD-016` & `AUD-005` Phase 0 `packages/protocol` DTO slice**: Include foundational RPC method names (`audit.list`, `terminal.list`, `terminal.killCommand`, `settings.*`) and `AgentRun` DTO awareness (`previousStatus?`, `activePlanStepId?`, `'compaction_summary'` message role) without stalling Phase 0 on Phase 6–8 RPCs or SQLite DDL.
- [ ] **Optional Early Lock (`AUD-001`)**: Strongly recommended to approve `ADR-001` (`bundled node.exe` vs `ELECTRON_RUN_AS_NODE=1`) alongside Wave 0 so Phase 1 starts cleanly without native addon rebuild churn.
