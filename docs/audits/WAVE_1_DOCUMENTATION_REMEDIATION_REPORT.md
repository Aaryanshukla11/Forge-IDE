# WAVE_1_DOCUMENTATION_REMEDIATION_REPORT.md — Wave 1 Architecture Documentation Remediation Report

**Report Date**: 2026-11-30  
**Scope**: Wave 1 Pre-Phase-1 Architecture Documentation Remediation (`AUD-001`, `AUD-002`, `AUD-004`, `AUD-005`, `AUD-014`, `AUD-016` [`audit_logs` correlation], `AUD-018`, `AUD-019`)  
**Repository Baseline Commit**: `a4057e0a48f1f484e2067c7e5b9fd5fabb2169f9` (`main` synced with `origin/main`)  
**Strict Mode**: Documentation-only remediation. Zero application source files (`apps/*`, `packages/*`), package manifests, dependencies, or scripts modified; Phase 1 runtime NOT started.

---

## 1. Executive Summary

Wave 1 documentation remediation resolved all eight pre-Phase-1 architectural gaps across the Forge IDE specification suite (`ARCHITECTURE_DECISIONS.md`, `TECH_STACK.md`, `DATABASE_DESIGN.md`, `SECURITY_ARCHITECTURE.md`, `SYSTEM_ARCHITECTURE.md`, `API_SPECIFICATION.md`, `PRODUCT_REQUIREMENTS.md`, `UI_UX_SPECIFICATION.md`, `IMPLEMENTATION_ROADMAP.md`, and `PHASE_0_ARCHITECTURE_READINESS.md`).

- **Wave 1 Findings**: **`7` `RESOLVED`** (`AUD-001`, `AUD-002`, `AUD-004`, `AUD-005`, `AUD-014`, `AUD-018`, `AUD-019`) and **`1` `PARTIALLY RESOLVED`** (`AUD-016` — Wave 1 `audit_logs` correlation documentation is fully resolved, while its additive `AuditEntrySchema` sync in `packages/protocol` is deferred to Phase 1 Day 1 under Wave 1's strict no-source-edits rule and its Phase 3–8 RPC schemas remain staged in Waves 3–4). **`0` `BLOCKED`** decisions remain in Wave 1.
- **Documentation & Offline SQL Validation**: All `18` docs under `docs/` (including this report) pass [DOCUMENTATION_RULES.md](../governance/DOCUMENTATION_RULES.md) and relative link integrity; all `7` SQL DDL blocks in [DATABASE_DESIGN.md](../specs/DATABASE_DESIGN.md) executed cleanly against SQLite `3.50.4` (`:memory:` with `PRAGMA foreign_keys = ON` + `PRAGMA integrity_check = ok`).
- **Wave 1 Verdict**: **PASS** (Phase 1 implementation remains paused awaiting explicit user review and authorization).

---

## 2. Repository State Before Remediation

Verified via `git status -sb`, `git rev-parse HEAD`, `git rev-parse origin/main`, and `git log -5 --oneline`:

- **Branch / Commit**: `main` tracking `origin/main` cleanly at `a4057e0a48f1f484e2067c7e5b9fd5fabb2169f9` (`fix(phase-0): separate IPC error codes (-32006/-32007), restore markdown tracking & finalize review report`).
- **Working Tree**: Clean (`0` modified/untracked files prior to Wave 1 edits).
- **Pre-Wave-1 Code State**: Phase 0 monorepo scaffold (`13` workspace packages, strict TypeScript/ESLint/Vitest/Turborepo quality gates) implemented and verified; `12` non-protocol packages remain placeholder metadata scaffolds; Waves 1–4 documentation gaps (`AUD-001`, `AUD-002`, `AUD-004`, `AUD-005`, `AUD-014`, `AUD-016` `audit_logs`, `AUD-018`, `AUD-019`) remained unapplied prior to this pass.

---

## 3. Complete Status Matrix (`AUD-001` – `AUD-019`)

| ID | Wave / Gate | Original Audit Summary | Final Status | Notes |
| :---: | :---: | :--- | :---: | :--- |
| **`AUD-001`** | **Wave 1** | Bundled Node.js `v22` runtime vs `ELECTRON_RUN_AS_NODE=1`, NAN vs N-API ABI, Win32 build, dev/prod parity | **RESOLVED** | Bundled signed `node.exe` (`>=22.18.0`, ABI `127`) via `extraResources` + `asarUnpack` (`win32-x64`). |
| **`AUD-002`** | **Wave 1** | Prompt-injection write-then-execute bypass via `standard` auto-edits + auto-allowed test commands | **RESOLVED** | Protected Build & Script Manifest Policy (`ApprovalGate` single-use override + SHA-256/`PathGuard` drift checks). |
| **`AUD-003`** | Wave 0 | Secret vault ownership (`vault.json` vs `global.db`) & `ISecretResolver` | **RESOLVED** | Completed in Wave 0; verified intact across docs. |
| **`AUD-004`** | **Wave 1** | Invalid FTS5 `chunks_fts` `content_rowid='id'` without `content` table + missing `relative_path` | **RESOLVED** | Content-full FTS5 DDL + transactional `IndexRepo` sync (`rowid = code_chunks.id`) verified on SQLite `3.50.4`. |
| **`AUD-005`** | **Wave 1** | Missing `UNIQUE(thread_id, seq)`, `compaction_snapshots`, orphaned `tool_use` synthetic `tool_result`, boot recovery | **RESOLVED** | Atomic `BEGIN IMMEDIATE` sequencing, `compaction_snapshots`, synthetic error `tool_result`, stale PID/run cleanup. |
| **`AUD-006`** | Wave 0 | Windows Named Pipe `CreateNamedPipeW` DACL & `stdin` pipe discovery | **RESOLVED** | Completed in Wave 0; shares Win32 N-API helper clarified in `AUD-001`/`AUD-014`. |
| **`AUD-007`** | Wave 0 | `stdin`-only startup auth payload vs `env` | **RESOLVED** | Completed in Wave 0. |
| **`AUD-008`** | Wave 0 | NDJSON framing, `c2d:`/`d2h:`, 4-lane priority backpressure, `-32006`/`-32007` | **RESOLVED** | Completed in Wave 0; error code split verified in Phase 0 review (`a4057e0`). |
| **`AUD-009`** | Wave 2 | Positive `RENDERER_RPC_ALLOWLIST` & Main path grant enforcement | **NOT IN SCOPE** | Intentionally deferred to Wave 2 (pre-Phase 2). |
| **`AUD-010`** | Wave 4B | Multi-agent `git worktree` paths, dirty trees, `WorkspaceLockManager` | **NOT IN SCOPE** | Intentionally deferred to Wave 4B (pre-Phase 7). |
| **`AUD-011`** | Wave 4A | Browser SSRF redirects, DNS rebinding, localhost ports, cookie scrubbing | **NOT IN SCOPE** | Intentionally deferred to Wave 4A (pre-Phase 6). |
| **`AUD-012`** | Wave 2/3 | Two-phase checkpoints, dirty-editor sync, Windows `EBUSY` retry | **NOT IN SCOPE** | Intentionally deferred to Waves 2–3. |
| **`AUD-013`** | Wave 3 | Full `IModelProvider` streaming/reasoning/error contracts | **NOT IN SCOPE** | Intentionally deferred to Wave 3 (note: pre-stream fallback rule locked in `AUD-018`). |
| **`AUD-014`** | **Wave 1** | Windows PowerShell/CMD normalization, `shell: false`, Win32 Job Objects | **RESOLVED** | Escapes/aliases/LoLBins normalization, mandatory `shell: false`, Job Objects (`KILL_ON_JOB_CLOSE`), non-sandbox boundary. |
| **`AUD-015`** | Wave 2/3 | Model Settings UI placement, Phase 2 bridge plumbing, `FR-AGT-02` alignment | **NOT IN SCOPE** | Intentionally deferred to Waves 2–3. |
| **`AUD-016`** | **Wave 1** *(+W3/4)* | `audit_logs` correlation (`run_id`, `approval_id`) & staged RPCs | **PARTIALLY RESOLVED** | **Wave 1 `audit_logs` correlation docs RESOLVED**; Phase 1 `AuditEntrySchema` code update queued (Wave 1 rule forbids source edits); Phase 3–8 RPCs remain staged in Waves 3–4. |
| **`AUD-017`** | Wave 0 | Canonical `AgentRunStatus` (`executing` vs `running`) | **RESOLVED** | Completed in Wave 0. |
| **`AUD-018`** | **Wave 1** | `model_profiles` `fallback_profile_id`, capabilities, `role_assignments`, deleted profile fallback | **RESOLVED** | `role_assignments` + self-FK `fallback_profile_id` (`<= 3`, acyclic) + pre-stream-only fallback invariant. |
| **`AUD-019`** | **Wave 1** | Persistent UUIDv4 `workspace.id` surviving folder moves/renames (`ADR-007`) | **RESOLVED** | Daemon-minted UUIDv4 `workspaces.id`, canonical realpath dedup, `workspace.relocate` flow. |

---

## 4. Documents Affected & Detailed Remediation Summary

### `AUD-001` — Bundled Node.js Runtime & Win32 N-API Build
- **Affected Docs**: `ARCHITECTURE_DECISIONS.md` (`ADR-001`, `ADR-003`), `TECH_STACK.md` (§2.1, §2.7), `SYSTEM_ARCHITECTURE.md` (§3.1, §3.3), `IMPLEMENTATION_ROADMAP.md` (Phase 1, Phase 2, Phase 8).
- **Decisions Locked**:
  - Packaged builds bundle a pinned official signed Node.js `v22.x` LTS binary (`>=22.18.0`, matching `package.json` & `PROJECT_CONTEXT.md` `v22.18.0`, exact build pinned by packaging config) via `electron-builder` `extraResources` (`resources/bin/node.exe` on `win32-x64`), with `asarUnpack` for `*.node`, `@vscode/ripgrep`, `web-tree-sitter/*.wasm`, and daemon assets.
  - **`ELECTRON_RUN_AS_NODE=1` is explicitly prohibited**; dev runs workstation Node `>=22.18.0`, while prod validates bundled `node.exe` (`NODE_MODULE_VERSION 127`) without falling back to ambient `PATH` `node.exe`.
  - **ABI & Target Arch Precision**: Windows target is **`win32-x64` (`x86_64`)**; `better-sqlite3` and `node-pty` target NAN/V8 `NODE_MODULE_VERSION 127` (rebuilds needed on major Node bumps, patch bumps remain ABI `127`); `@parcel/watcher` and Forge's Win32 native helper (C++ MSVC `BuildTools` / prebuilt N-API binary serving both `CreateNamedPipeW` DACLs and Win32 Job Objects) target N-API v9+.
  - **Startup Validation**: `DaemonSupervisor` checks bundled `node.exe` presence prior to spawn; `apps/daemon` fails fast on `process.versions.modules !== '127'` or native `.node` load error, surfacing a fatal runtime diagnostic in Desktop UI.

### `AUD-002` — Protected Script & Build Manifests
- **Affected Docs**: `SECURITY_ARCHITECTURE.md` (§4.5), `SYSTEM_ARCHITECTURE.md` (§3.6, §3.7, §3.11), `API_SPECIFICATION.md` (§4), `PRODUCT_REQUIREMENTS.md` (`FR-SEC-01`), `IMPLEMENTATION_ROADMAP.md` (Phase 1–3).
- **Decisions Locked**:
  - **Protected Paths**: `package.json`, `pnpm-workspace.yaml`, `pnpm-lock.yaml`, `package-lock.json`, `yarn.lock`, `turbo.json`, `Makefile`, `CMakeLists.txt`, `pyproject.toml`, `Cargo.toml`, `tsconfig*.json`, `*.config.{js,ts,mjs,cjs,mts,cts}`, `.github/workflows/**`, `.git/hooks/**`, `.husky/**`, `.vscode/**`, `.forge/**`, and executable scripts (`*.ps1`, `*.psm1`, `*.psd1`, `*.bat`, `*.cmd`, `*.sh`), plus existing dotfile rules (`.env*`, `*.pem`, `*.key`, `id_rsa*`, `.git/config`).
  - **Enforcement & Integrity**: Direct human Monaco saves (`actor = 'user'`) are permitted; agent file tools (`write_file`, `edit_file`, `delete_file`) pass through `PathGuard` and unconditionally force single-use `ApprovalGate` (`approved_once` only; overrides `standard` and `trusted` auto-allow). Unauthorized mutations fail closed (`-32002 SECURITY_POLICY_DENIED` + `AuditLogger` denial). Detection relies on `PathGuard`, `expectedSha256`, `CheckpointService` SHA-256 hashes, `indexed_files.sha256`, and `WatcherService` (zero unapproved crypto added); unexpected out-of-band drift during a run downgrades verification command auto-allow to `ask`. `git_commit`, `git worktree` merges, and `checkpoint.revert` targeting protected files require explicit approval review.

### `AUD-004` — SQLite FTS5 `chunks_fts` DDL
- **Affected Docs**: `DATABASE_DESIGN.md` (§3.5, §5.3), `SYSTEM_ARCHITECTURE.md` (§3.7, §3.10), `IMPLEMENTATION_ROADMAP.md` (Phase 1).
- **Decisions Locked**:
  - Removed illegal `content_rowid='id'` (without `content='...'` and conflicting with normalized `indexed_files.relative_path`), establishing content-full FTS5: `CREATE VIRTUAL TABLE IF NOT EXISTS chunks_fts USING fts5(relative_path, symbol_name, content, tokenize='unicode61 tokenchars ''_''');`.
  - `IndexRepo` maintains `chunks_fts.rowid = code_chunks.id` inside single-writer transactions (explicit `DELETE FROM chunks_fts WHERE rowid IN (SELECT id FROM code_chunks WHERE file_id = ?)` before replacing `code_chunks` or deleting `indexed_files`), supporting `INSERT INTO chunks_fts(chunks_fts) VALUES ('rebuild')` and full incremental re-index recovery; initialized in `workspace.db` `v1` using bundled `better-sqlite3` FTS5 support.

### `AUD-005` — Crash Recovery & Conversation Integrity
- **Affected Docs**: `DATABASE_DESIGN.md` (§3.1, §3.2, §5.2), `SYSTEM_ARCHITECTURE.md` (§3.3, §3.4, §3.10), `PRODUCT_REQUIREMENTS.md` (`FR-MDL-03`), `UI_UX_SPECIFICATION.md` (§5), `IMPLEMENTATION_ROADMAP.md` (Phase 1, Phase 3).
- **Decisions Locked**:
  - `agent_runs.active_plan_step_id` references `plan_steps(id) ON DELETE SET NULL`.
  - `messages` enforces `UNIQUE(thread_id, seq)` and `CHECK (seq >= 0)`, allocated via `COALESCE(MAX(seq), -1) + 1` inside single-writer `BEGIN IMMEDIATE` transactions (`-32003 RESOURCE_CONFLICT` on conflicting `seq`).
  - Added `compaction_snapshots (id, thread_id, run_id, up_to_seq, summary_message_id, summary_text, token_count_before, token_count_after, created_at, UNIQUE(thread_id, up_to_seq))`, updated atomically alongside `is_compacted = 1` and `role = 'compaction_summary'` messages for O(1) `ContextAssembler` restoration.
  - Defined deterministic single-transaction boot crash recovery: active runs (`'planning'|'executing'|'verifying'`) → `'paused'` (preserving `previous_status` + `DAEMON_RESTARTED`), `'running'` `tool_invocations` → `'cancelled'`, unpaired assistant `tool_use` blocks → synthetic `role = 'tool'` error `tool_result` (`isError: true`, indeterminate state warning — never marked succeeded), plus cleanup of dead PID-owned `terminal_sessions` / `command_executions` / `browser_sessions`, surfaced via `workspace.open` / `thread.get` / `agent.run.status`.

### `AUD-014` — Windows PowerShell/CMD Normalization & Job Objects
- **Affected Docs**: `SECURITY_ARCHITECTURE.md` (§5.2), `ARCHITECTURE_DECISIONS.md` (`ADR-009`), `SYSTEM_ARCHITECTURE.md` (§3.8, §3.11), `API_SPECIFICATION.md` (§4), `IMPLEMENTATION_ROADMAP.md` (Phase 1, Phase 2).
- **Decisions Locked**:
  - Separated pre-execution policy validation (`CommandPolicyEngine` + `ApprovalGate`) from OS execution semantics; **explicitly documented that Win32 Job Objects are process-group/lifecycle managers, NOT a security sandbox**.
  - `shell: false` direct `{ executable, args[], cwd }` execution (`CreateProcess`) is mandatory for Git tools, bundled tools (`rg`), and auto-allowed `standard` verification commands; shell-string commands default to explicit approval review and avoid implicit `shell: true`. User interactive `owner = 'user'` terminals remain isolated from agent `run_command` / `owner = 'agent'` inputs.
  - `CommandPolicyEngine` normalizes Windows `^` carets, case, executable basenames/extensions, PowerShell `-e*` short flags & aliases (`iex`, `irm`, `iwr`, `icm`, `saps`), and LoLBins (`certutil`, `mshta`, `rundll32`, `reg`, `bitsadmin`, `cscript`, `wscript`), failing closed on metacharacters/unparseable payloads where regex alone cannot guarantee safety.
  - `ProcessTreeReaper` binds agent processes immediately on spawn to Win32 Job Objects (`JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE`, no breakaway flags) via the daemon's Win32 N-API helper (with `taskkill /PID <pid> /T /F` fallback; `wmic.exe` prohibited), terminating failed-attach spawns immediately and surfacing any cleanup errors prominently.

### `AUD-016` *(Wave 1)* — Audit Log Correlation
- **Affected Docs**: `DATABASE_DESIGN.md` (§3.4, §5.4), `SECURITY_ARCHITECTURE.md` (§8), `SYSTEM_ARCHITECTURE.md` (§3.6, §3.10, §3.11), `API_SPECIFICATION.md` (§3.2, §3.4), `PRODUCT_REQUIREMENTS.md` (`FR-SEC-03`), `UI_UX_SPECIFICATION.md` (§3.3), `IMPLEMENTATION_ROADMAP.md` (Phase 1).
- **Decisions Locked**:
  - Added nullable `run_id` (`REFERENCES agent_runs(id) ON DELETE SET NULL`) and `approval_id` (`REFERENCES approval_requests(id) ON DELETE SET NULL`) plus `idx_audit_run` and `idx_audit_approval` (and composite ordering `idx_audit_time(created_at DESC, id DESC)`) to `audit_logs`.
  - Documented exact nullable semantics (`run_id` `NULL` only on direct user/system actions; `approval_id` `NULL` on auto-allowed actions, user direct actions, or pre-approval policy denials; missing correlation never suppresses audit writes), exclusive daemon `AuditLogger` ownership, deterministic ordering, and append-only retention rules.
  - Flagged Phase 0 `packages/protocol/src/rpc-phase0-1.ts` `AuditEntrySchema` (`runId`/`approvalId`) sync for Phase 1 Day 1 (not modified during Wave 1).

### `AUD-018` — Model Profiles, Roles & Fallbacks
- **Affected Docs**: `DATABASE_DESIGN.md` (§2, §5.5), `SYSTEM_ARCHITECTURE.md` (§3.5), `API_SPECIFICATION.md` (§3.4, §5), `PRODUCT_REQUIREMENTS.md` (`FR-MDL-02`), `IMPLEMENTATION_ROADMAP.md` (Phase 1, Phase 3).
- **Decisions Locked**:
  - Added `supports_embeddings` and self-referential `fallback_profile_id REFERENCES model_profiles(id) ON DELETE SET NULL` (`CHECK != id`) to `model_profiles`, plus `role_assignments (role PRIMARY KEY CHECK ('planner','coder','fast','embedding'), profile_id REFERENCES model_profiles(id) ON DELETE CASCADE, updated_at)` in `global.db`.
  - Defined role-to-task mapping (`planner`, `coder`, `fast`, `embedding`), `ModelGateway` resolution ownership, Zod/input validation bounds (`context_window > 0`, `0 < max_output_tokens <= context_window`, acyclic fallback chain `<= 3` depth, `base_url` required on `openai_compatible`, secrets via `ISecretResolver`), deleted-profile graceful fallback, and **strict pre-stream-only fallback** (once partial deltas or `tool_use` chunks stream, fallback NEVER splices mid-response onto another model).

### `AUD-019` — Workspace UUID Identity
- **Affected Docs**: `DATABASE_DESIGN.md` (§1, §2, §5.1), `ARCHITECTURE_DECISIONS.md` (`ADR-007`), `SYSTEM_ARCHITECTURE.md` (§3.1, §3.7, §3.10), `API_SPECIFICATION.md` (§3.2, §3.4), `UI_UX_SPECIFICATION.md` (§5), `IMPLEMENTATION_ROADMAP.md` (Phase 1, Phase 2).
- **Decisions Locked**:
  - Replaced `SHA-256(canonical_root_path)[0..16]` derivation with canonical lowercase **UUIDv4** minted solely by `forge-daemon` `WorkspaceRepo` on first registration, stored under `%APPDATA%/ForgeIDE/workspaces/<workspace.id>/`.
  - Path deduplication uses `PathGuard` realpath + Windows case-insensitive matching; folder relocation updates `workspaces.root_path` via `workspace.relocate` preserving `<workspace.id>` and all `workspace.db` runs/artifacts/checkpoints (`-32003 RESOURCE_CONFLICT` on collision). Keyed identically across DB, IPC/notifications, and `useDaemonStore`.

---

## 5. Database, API & Security Cross-Document Changes

- **Database (`global.db` & `workspace.db` in [DATABASE_DESIGN.md](../specs/DATABASE_DESIGN.md))**:
  - `global.db`: `workspaces.id` switched from `SHA-256(root_path)` to daemon-minted UUIDv4 (`AUD-019`); `model_profiles` gained `supports_embeddings`, `fallback_profile_id` (`ON DELETE SET NULL`), self-check constraints; added `role_assignments` (`planner`, `coder`, `fast`, `embedding`) (`AUD-018`).
  - `workspace.db`: Added `active_plan_step_id` FK (`ON DELETE SET NULL`) on `agent_runs`, `UNIQUE(thread_id, seq)` + `CHECK (seq >= 0)` on `messages`, new `compaction_snapshots` table (`AUD-005`), nullable `run_id` / `approval_id` + indexes on `audit_logs` (`AUD-016`), and replaced broken `chunks_fts` `content_rowid='id'` with content-full FTS5 (`AUD-004`).
- **API & Protocol Contracts ([API_SPECIFICATION.md](../specs/API_SPECIFICATION.md))**:
  - Updated `workspace.open` (UUIDv4 generation & deduplication), added `workspace.relocate` (`-32003 RESOURCE_CONFLICT` on path collision), aligned `audit.list` (`approvalId?`, `(createdAt DESC, id DESC)` ordering, nullable `runId`/`approvalId`), specified `run_command` structured `{ executable, args[], cwd }` (`shell: false`) vs shell expressions, documented Protected Manifest ApprovalGate overrides on mutation tools, and locked pre-stream-only model fallback behavior.
- **Security & Runtime Architecture ([SECURITY_ARCHITECTURE.md](../architecture/SECURITY_ARCHITECTURE.md), [SYSTEM_ARCHITECTURE.md](../architecture/SYSTEM_ARCHITECTURE.md), [ARCHITECTURE_DECISIONS.md](../governance/ARCHITECTURE_DECISIONS.md), [TECH_STACK.md](../architecture/TECH_STACK.md))**:
  - Updated `ADR-001` (bundled `node.exe`, ABI `127` NAN vs N-API precision, `win32-x64`), `ADR-003`/`ADR-009` (shared Win32 N-API helper, mandatory `shell: false` direct `argv[]`, Job Objects `JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE`, explicit non-sandbox disclaimer), `ADR-007` (UUIDv4 `workspaces.id`), §4.5 Protected Manifest Policy, and §8 `AuditLogger` exclusivity.
- **Historical Gate Snapshot Alignment**: Updated [PHASE_0_ARCHITECTURE_READINESS.md](./PHASE_0_ARCHITECTURE_READINESS.md) to label it explicitly as a pre-implementation snapshot prior to Phase 0 execution so it aligns cleanly with [PHASE_0_IMPLEMENTATION_REPORT.md](./PHASE_0_IMPLEMENTATION_REPORT.md), and registered this report in [docs/README.md](../README.md).

---

## 6. Decisions Remaining Unresolved / Queued

1. **Code-Only `packages/protocol` Sync Queued for Phase 1 Entry *(Due to Wave 1 Docs-Only Rule)***:
   - `packages/protocol/src/rpc-phase0-1.ts` uses `.strict()` schemas frozen in Phase 0 prior to Wave 1 (`AuditEntrySchema` needs nullable `runId` & `approvalId`; `WorkspaceSummarySchema.id` tightens to UUIDv4 `.uuid()`, plus `workspace.relocate` RPC registration). Exact wire contracts are defined in [API_SPECIFICATION.md](../specs/API_SPECIFICATION.md) §3.2/§3.4; implementation awaits Phase 1 authorization.
2. **Packaging Patch Version & Later-Wave Features *(Intentionally Deferred)***:
   - Exact Node.js `v22.x` patch release bundled in installers is bounded (`>=22.18.0`, `NODE_MODULE_VERSION 127`) and finalized in Phase 2/8 `electron-builder` packaging config.
   - Waves 2–4 items (`AUD-009`–`013`, `AUD-015`, `AUD-016` Phase 3–8 RPCs, `AUD-020`–`026`) remain staged for their respective waves.
- **`BLOCKED` Decisions Count**: **`0`** — zero Wave 1 findings lack an established architectural resolution.

---

## 7. Deviations & Refinements from Original Architecture

1. **`ADR-001` Packaging & ABI Precision (`AUD-001`)**: Replaced original "N-API prebuilds" wording with exact split (`better-sqlite3`/`node-pty` on V8/NAN `NODE_MODULE_VERSION 127`; `@parcel/watcher` + Win32 native helper on N-API v9+) and mandated bundled `extraResources` `node.exe` (`win32-x64`) while forbidding `ELECTRON_RUN_AS_NODE=1`.
2. **`ADR-007` Workspace Identity (`AUD-019`)**: Replaced `SHA-256(canonical_root_path)[0..16]` derivation with daemon-minted UUIDv4 (`workspace.relocate` added for folder-move preservation).
3. **`ADR-009` Windows Process Cleanup (`AUD-014`)**: Upgraded Windows cleanup from `taskkill /T /F` alone to primary Win32 Job Objects (`JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE`) with `taskkill` fallback (`wmic.exe` prohibited), plus Windows `^`/alias/LoLBin normalization.
4. **FTS5 Index Mode (`AUD-004`)**: Switched from broken `content_rowid='id'` external-content FTS5 declaration to content-full FTS5 synchronized transactionally in `IndexRepo`.
5. **Protected Manifests (`AUD-002`)**: Restricted `standard`/`trusted` auto-writes so protected build/script manifests always force single-use explicit approval.

---

## 8. Validation Results *(Documentation & Offline DDL Syntax Only — No Runtime Tests Added)*

> **Validation Boundary Note**: Wave 1 modified documentation only. Neither daemon transport, Electron, ConPTY, Win32 Job Objects, nor Phase 1 SQLite repositories have runtime code yet; statements below verify **documentation consistency, Markdown link/placement rules, offline DDL syntax, and unchanged Phase 0 quality gates**.

1. **In-Memory SQLite DDL & Constraint Validation (`python` `sqlite3` `3.50.4`)**:
   - Executed all `7` extracted ```sql blocks from [DATABASE_DESIGN.md](../specs/DATABASE_DESIGN.md) into fresh `:memory:` `global.db` and `workspace.db` instances with `PRAGMA foreign_keys = ON`:
   - Verified `model_profiles` self-FK `ON DELETE SET NULL`, `role_assignments` `ON DELETE CASCADE`, `chunks_fts` `INSERT`/`MATCH` (`unicode61 tokenchars '_'`) + `'rebuild'`, `UNIQUE(thread_id, seq)` integrity rejection, `compaction_snapshots` foreign keys, nullable `audit_logs` `run_id`/`approval_id`, and `PRAGMA integrity_check = ok`.
2. **Cross-Document Consistency Scan (`Select-String`)**:
   - `0` residual `SHA-256(canonical_root_path)` references in active docs; all `ELECTRON_RUN_AS_NODE`, `wmic.exe`, and `content_rowid='id'` mentions verified strictly as explicit prohibitions/rationale notes.
3. **Repository Quality Gates (Run After Final Edits)**:
   - `pnpm typecheck`, `pnpm lint` (including `check-docs-rules.mjs` verifying `18` docs under `docs/`, `0` misplaced `.md` files, and `0` broken relative links), `pnpm test` (`4` files, `13` Phase 0 protocol/smoke tests), and `pnpm build` verified cleanly with zero source modifications.

---

## 9. Remaining Risks

1. **Phase 0→1 Protocol Sync Drift Risk**: Starting Phase 1 `AuditRepo` / `WorkspaceRepo` without first applying the flagged `AuditEntrySchema` (`runId`/`approvalId`) and `WorkspaceSummarySchema` (`.uuid()`, `workspace.relocate`) updates in `packages/protocol` would cause runtime `.strict()` validation errors. Mitigated by listing both explicitly in `IMPLEMENTATION_ROADMAP.md` Phase 1 `Modules`.
2. **VS 2019 BuildTools C++ Compatibility**: Local machine has VS 2019 `BuildTools` (`v142`); native addon updates in Phase 1/2 (`better-sqlite3`, `node-pty`, `@parcel/watcher`, Win32 helper) should prefer signed/prebuilt `win32-x64` Node `127` / N-API artifacts where available and test MSVC compilation explicitly in Phase 1 CI.
3. **Waves 2–4 Remaining Gate Debt**: `AUD-009`–`AUD-013`, `AUD-015`, `AUD-020`–`AUD-026`, and Phase 3–8 RPCs of `AUD-016` remain mandatory prior to their target phases (`PHASE_0_ARCHITECTURE_READINESS.md` §3).

---

## 10. Verdict & Phase 1 Readiness Recommendation

### **Wave 1 Verdict: PASS**

All eight Wave 1 architecture audit findings (`AUD-001`, `AUD-002`, `AUD-004`, `AUD-005`, `AUD-014`, `AUD-016` [`audit_logs` correlation], `AUD-018`, `AUD-019`) have concrete, cross-document-synchronized specifications grounded in verified architectural decisions.

### **Phase 1 Authorization Status: NOT AUTHORIZED AUTOMATICALLY (Awaiting User Approval)**

Per Wave 1 stop rules, **Wave 1 is complete and stopped prior to Phase 1**. Phase 1 implementation (`packages/protocol` additive Phase 1 schema sync, `packages/core-persistence`, `packages/core-security`, `apps/daemon`) should begin only after user review and explicit authorization of this report.
