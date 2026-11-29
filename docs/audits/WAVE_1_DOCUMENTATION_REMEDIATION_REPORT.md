# WAVE_1_DOCUMENTATION_REMEDIATION_REPORT.md — Wave 1 Remediation & Final Acceptance Audit

**Acceptance Audit Date**: 2026-11-30  
**Audited Wave 1 Commit SHA**: `cd8983bb093193220d74c64c6f7bc2f2411a2199` (`docs(wave-1): resolve architecture documentation audit findings`)  
**Corrective Commits After `cd8983b`**: `0` (`HEAD` and `origin/main` both stood at `cd8983bb093193220d74c64c6f7bc2f2411a2199` at audit inspection)  
**Strict Mode**: Independent documentation audit only. Zero application source code, package manifests, dependencies, or runtime implementations modified; Phase 1 NOT started.

---

## 1. Executive Summary & Final Acceptance Verdict

This independent acceptance audit re-evaluated commit `cd8983bb093193220d74c64c6f7bc2f2411a2199` against all strict Wave 1 acceptance criteria without assuming the prior `PASS` verdict.

- **Corrected Wave 1 Verdict**: **`PARTIAL`** *(Revises prior `PASS` verdict).*
- **Phase 1 Authorization Status**: **NOT AUTHORIZED** — Phase 1 implementation remains blocked pending closure of the missing specification guarantees identified below (`AUD-001`, `AUD-002`, `AUD-004`, `AUD-005`, `AUD-014`) plus explicit Phase 1 Day-1 `packages/protocol` code synchronization (`AUD-016`, `AUD-019`).
- **Wave 1 Matrix Summary (`8` Findings Audited)**: **`2` `RESOLVED`** (`AUD-018`, `AUD-019`), **`6` `PARTIALLY RESOLVED`** (`AUD-001`, `AUD-002`, `AUD-004`, `AUD-005`, `AUD-014`, `AUD-016`), **`0` `BLOCKED`**.

---

## 2. Repository & Git State Verification

Inspected directly via `git status -uall`, `git branch -vv`, `git rev-parse HEAD`, `git rev-parse origin/main`, `git ls-remote origin`, `git log -6 --oneline --decorate`, and `git cat-file blob b0cbbba:docs/architecture.zip`:

- **Branch & Remote Tracking**: `main` tracking `origin/main` (`https://github.com/Aaryanshukla11/Forge-IDE.git`).
- **Latest Audited Commit**: `cd8983bb093193220d74c64c6f7bc2f2411a2199` (`docs(wave-1): resolve architecture documentation audit findings`). Zero corrective commits existed after `cd8983b` at audit inspection (`HEAD` == `origin/main` == `cd8983b`).
- **Wave 1 Commit Diff (`git show --stat cd8983b`)**: `12` Markdown documentation files under `docs/` (`11` modified, `1` created `docs/audits/WAVE_1_DOCUMENTATION_REMEDIATION_REPORT.md`; `+411 / -118` lines). Zero changes under `apps/`, `packages/`, `scripts/`, `tests/`, or root package manifests.
- **Working Tree State (`docs/architecture.zip`)**:
  - `git status -uall` reports `deleted: docs/architecture.zip` (unstaged working-tree deletion).
  - Git history shows `docs/architecture.zip` (`112,366` bytes, `21` zip entries holding a pre-monorepo snapshot of the `16` initial architecture/spec/audit Markdown files before Phase 0/Wave 1 updates) was committed in `b0cbbba` (`01:07:32`), remained tracked in `cd8983b`, and was removed from the local working directory between `01:38:38` and `01:48:31` outside Wave 1 doc commits.
  - Per audit constraints, `docs/architecture.zip` was **not** restored, staged, or committed.

---

## 3. Corrected Status Matrix (`AUD-001` – `AUD-019`)

| ID | Wave / Scope | Original Audit Issue | Audited Status | Audit Determination Summary |
| :---: | :---: | :--- | :---: | :--- |
| **`AUD-001`** | **Wave 1** | Bundled Node.js `v22` runtime, NAN vs N-API ABI, Win32 build, dev/prod parity | **PARTIALLY RESOLVED** | `NODE_MODULE_VERSION 127` / N-API split, `extraResources`, `win32-x64`, and no `ELECTRON_RUN_AS_NODE=1` are defined, **but** minimum range (`v22.x`, `>=22.18.0`) is described as `"pinned"` without naming an exact `x.y.z` production binary patch version. |
| **`AUD-002`** | **Wave 1** | Indirect prompt-injection write-then-execute bypass on build/script manifests | **PARTIALLY RESOLVED** | Direct agent file tools force single-use approval, **but** misses explicit package manager lifecycle script controls (`postinstall`/`prepare`/`--ignore-scripts`), child-process disk writes, explicit non-preventive watcher framing, concrete hash-baseline reconciliation state machine, and blocking across `trusted` mode. |
| **`AUD-003`** | Wave 0 | Secret vault ownership (`vault.json` vs `global.db`) & `ISecretResolver` | **RESOLVED** | Completed in Wave 0 (`WAVE_0_REMEDIATION_REPORT.md`); verified consistent. |
| **`AUD-004`** | **Wave 1** | Invalid FTS5 `chunks_fts` `content_rowid='id'` DDL | **PARTIALLY RESOLVED** | Valid content-full FTS5 DDL, `DELETE`/`INSERT`, `'rebuild'`, and offline SQLite `3.50.4` syntax verified, **but** concrete `UPDATE` SQL on path rename and explicit transaction/checkpoint-revert rollback behavior are omitted in §5.3, and runtime `IndexRepo` sync tests remain Phase 1/5. |
| **`AUD-005`** | **Wave 1** | Crash recovery, `UNIQUE(thread_id, seq)`, compaction, orphaned `tool_use` | **PARTIALLY RESOLVED** | Adds `UNIQUE(thread_id, seq)`, `compaction_snapshots`, and synthetic error `tool_result`, **but** collapses interrupted tools into `'cancelled'`, lacks structured persisted side-effect uncertainty column, omits non-idempotent auto-retry prohibition, lumps OS process cleanup with SQLite recovery transaction, and omits crash-during-recovery reentrancy rules. |
| **`AUD-006`** | Wave 0 | Win32 `CreateNamedPipeW` DACL & `stdin` pipe discovery | **RESOLVED** | Completed in Wave 0. |
| **`AUD-007`** | Wave 0 | `stdin`-only startup auth payload vs `env` | **RESOLVED** | Completed in Wave 0. |
| **`AUD-008`** | Wave 0 | NDJSON framing, `c2d:`/`d2h:`, 4-lane backpressure, `-32006`/`-32007` | **RESOLVED** | Completed in Wave 0; `-32006`/`-32007` collision resolved in `a4057e0`. |
| **`AUD-009`** | Wave 2 | Positive `RENDERER_RPC_ALLOWLIST` & Main path grant enforcement | **NOT IN SCOPE** | Intentionally deferred to Wave 2. |
| **`AUD-010`** | Wave 4B | Multi-agent `git worktree` paths, dirty trees, `WorkspaceLockManager` | **NOT IN SCOPE** | Intentionally deferred to Wave 4B. |
| **`AUD-011`** | Wave 4A | Browser SSRF redirects, DNS rebinding, localhost ports, cookie scrubbing | **NOT IN SCOPE** | Intentionally deferred to Wave 4A. |
| **`AUD-012`** | Wave 2/3 | Two-phase checkpoints, dirty-editor sync, Windows `EBUSY` retry | **NOT IN SCOPE** | Intentionally deferred to Waves 2–3. |
| **`AUD-013`** | Wave 3 | Full `IModelProvider` streaming/reasoning/error contracts | **NOT IN SCOPE** | Intentionally deferred to Wave 3. |
| **`AUD-014`** | **Wave 1** | Windows PowerShell/CMD normalization, `shell: false`, Win32 Job Objects | **PARTIALLY RESOLVED** | Rejects regex as sufficient, specifies non-sandbox Job Objects, fails closed on unsupported syntax, **but** fails to explicitly exempt direct `argv[]` from `^`/case shell normalization, merges CMD & PowerShell into one prose classifier without distinct parsing/policy paths, and does not strictly scope aliases per shell. |
| **`AUD-015`** | Wave 2/3 | Model Settings UI placement, Phase 2 bridge plumbing, `FR-AGT-02` | **NOT IN SCOPE** | Intentionally deferred to Waves 2–3. |
| **`AUD-016`** | **Wave 1** *(+W3/4)* | `audit_logs` correlation (`run_id`, `approval_id`) & staged RPCs | **PARTIALLY RESOLVED** | DB & API docs match and `AuditEntrySchema` unsynchronized state is flagged in Phase 1 entry gate; status remains `PARTIALLY RESOLVED` until code sync and Waves 3–4 RPC freeze complete. |
| **`AUD-017`** | Wave 0 | Canonical `AgentRunStatus` (`executing` vs `running`) | **RESOLVED** | Completed in Wave 0. |
| **`AUD-018`** | **Wave 1** | `model_profiles` fallbacks, capabilities, `role_assignments`, deleted fallback | **RESOLVED** | `DATABASE_DESIGN.md` (§2, §5.5), `SYSTEM_ARCHITECTURE.md` (§3.5), `API_SPECIFICATION.md` (§3.4, §5), `PRODUCT_REQUIREMENTS.md` (`FR-MDL-02`) consistent (pre-stream-only fallback enforced). |
| **`AUD-019`** | **Wave 1** | Persistent UUIDv4 `workspace.id` surviving folder moves/renames | **RESOLVED** | Daemon-minted UUIDv4 `workspaces.id`, canonical path dedup, `workspace.relocate` docs aligned (`WorkspaceSummarySchema.id.uuid()` & RPC implementation queued at Phase 1 entry). |

---

## 4. Criterion-by-Criterion Acceptance Results & Evidence

### 4.1 Criterion B — `AUD-005` (Crash Recovery & Conversation Integrity) → **PARTIALLY RESOLVED**

| Sub-Criterion | Result | Evidence & Section Reference |
| :--- | :---: | :--- |
| Interrupted tool execution distinct from confirmed cancellation | **FAIL** | `DATABASE_DESIGN.md` §3.2 (`L236`: only `'pending_approval'|'running'|'succeeded'|'failed'|'denied'|'cancelled'`) & §5.2 (`L452`), `SYSTEM_ARCHITECTURE.md` §3.3 (`L132`), and `IMPLEMENTATION_ROADMAP.md` (`L22`) transition stale `'running'` `tool_invocations` to `'cancelled'`, conflating crash interruption with explicit cancellation. |
| External side-effect uncertainty is persisted | **PARTIAL** | Synthetic `tool_result` text mentions `"state is indeterminate"` (`DATABASE_DESIGN.md` §5.2 `L453`), but `tool_invocations` lacks a persisted column/status recording external side-effect uncertainty outside free-text `error_text` / assistant chat messages. |
| Synthetic tool results cannot imply success | **PASS** | `DATABASE_DESIGN.md` §5.2 (`L452–453`) mandates `isError: true`, explicitly forbids `'succeeded'`, and states `"state is indeterminate"`. |
| Automatic retry of non-idempotent tools prohibited unless established | **FAIL** | Not specified in `DATABASE_DESIGN.md` §5.2, `SYSTEM_ARCHITECTURE.md` §3.3–3.4, or `API_SPECIFICATION.md` §4. |
| Recovery is multi-stage and idempotent | **FAIL** | `DATABASE_DESIGN.md` §5.2 (`L449–454`) describes recovery as a single SQLite transaction without defining ordered multi-stage recovery (process-tree verification → DB state transition → unpaired `tool_use` scan) or explicit idempotency invariants across repeated runs. |
| SQLite transactions and external process cleanup not atomic together | **PARTIAL / WEAK** | `DATABASE_DESIGN.md` §5.2 (`L450–454`) bundles closing `terminal_sessions`/`command_executions`/`browser_sessions` into the same boot SQLite transaction without explicitly distinguishing DB commit atomicity from external OS PID cleanup non-atomicity. |
| Recovery can resume after another daemon crash | **FAIL** | Missing recovery-reentrancy guarantee specifying behavior if the daemon crashes mid-recovery (`compaction_snapshots` & `UNIQUE(thread_id, seq)` exist `L211–227`, but mid-recovery resume semantics are absent). |

### 4.2 Criterion C — `AUD-014` (Windows PowerShell/CMD Normalization & Job Objects) → **PARTIALLY RESOLVED**

| Sub-Criterion | Result | Evidence & Section Reference |
| :--- | :---: | :--- |
| Direct `argv` execution never modified by shell normalization | **FAIL** | `SECURITY_ARCHITECTURE.md` §5.2 (`L87`, `L92`) defines Direct Executable Mode (`shell: false`, `{ executable, args[] }`) and later states `"CommandPolicyEngine strips Windows ^ carets, normalizes ASCII case..."` globally without explicitly exempting direct `argv[]` arguments from normalization. |
| CMD and PowerShell have distinct parsing and policy paths | **FAIL** | `SECURITY_ARCHITECTURE.md` §5.2 (`L90–92`) discusses `cmd.exe` (`^`, `%VAR%`, `/c`) and PowerShell (`-e*`, aliases, `$()`) together in a single combined classifier description rather than distinct per-shell parsing and policy rules. |
| Aliases are shell-specific | **FAIL** | PowerShell aliases (`iex`, `irm`, `iwr`, `icm`, `saps`) are listed generically (`L92`, `L96`) without isolating PowerShell alias expansion from `cmd.exe` builtins/modifiers (`set`, `call`, `for`, `start`) or POSIX shells. |
| Unsupported syntax fails closed | **PASS** | `SECURITY_ARCHITECTURE.md` §5.2 (`L92`) and `SYSTEM_ARCHITECTURE.md` §3.11 (`L283`) explicitly mandate failing closed (`ask`/`deny`/`-32002`) on metacharacters, unparseable quoting, or unrecognized syntax. |
| Regex not represented as complete shell parser | **PASS** | `SECURITY_ARCHITECTURE.md` §5.2 (`L90–91`) explicitly explains why regex/string scanning on raw Windows command strings is insufficient. |
| Job Objects described as lifecycle controls, not a sandbox | **PASS** | `SECURITY_ARCHITECTURE.md` §5.2 (`L84`), `ARCHITECTURE_DECISIONS.md` `ADR-009` (`L85`), and `SYSTEM_ARCHITECTURE.md` §3.8 (`L228`) explicitly state Win32 Job Objects are process-tree lifecycle controls and **not** an OS security sandbox. |

### 4.3 Criterion D — `AUD-002` (Protected Script & Build Manifests) → **PARTIALLY RESOLVED**

| Sub-Criterion | Result | Evidence & Section Reference |
| :--- | :---: | :--- |
| Direct file tools and indirect command execution covered | **PARTIAL** | Direct tools (`write_file`, `edit_file`, `delete_file`) force `ApprovalGate` (`SECURITY_ARCHITECTURE.md` §4.5 `L67`), whereas indirect command execution is only referenced post-hoc (`"via an indirect command"`, `L68`) without pre-execution protections for commands mutating protected files. |
| Package manager lifecycle scripts addressed | **FAIL** | `SECURITY_ARCHITECTURE.md` §4.5 (`L61–69`) and §5.2 omit package manager lifecycle hooks (`preinstall`, `postinstall`, `prepare`, `--ignore-scripts`, `pnpm/npm install` script execution risks). |
| Child-process writes addressed | **FAIL** | Arbitrary writes performed on disk by spawned verification subprocesses or background commands (outside `PathGuard`) are not explicitly bounded or hashed pre/post command execution. |
| Watchers described as detection, not prevention | **PARTIAL** | `SECURITY_ARCHITECTURE.md` §4.5 (`L68`) uses `WatcherService` for post-edit drift detection, but lacks an explicit statement that `300 ms`-debounced FS watchers are asynchronous detection only and cannot prevent in-flight writes/execution. |
| Hash verification and reconciliation defined | **FAIL** | `L68` mentions `expectedSha256`, `CheckpointService`, and `indexed_files.sha256` without defining a persistent/session manifest baseline hash map or a concrete reconciliation state machine (approve baseline vs revert). |
| Agent verification halted after unauthorized drift without reconciliation | **PARTIAL** | `L68` only degrades `standard`-mode auto-allow until `"the user inspects the diff"`; it does not cover `trusted` mode or enforce a hard halt/reconciliation gate before verification commands resume. |

### 4.4 Criterion E — `AUD-004` (SQLite FTS5 `chunks_fts` DDL) → **PARTIALLY RESOLVED**

- **Concrete & Compatible**: `DATABASE_DESIGN.md` §3.5 (`L404–414`) defines valid content-full FTS5 DDL (`relative_path`, `symbol_name`, `content`, `tokenize='unicode61 tokenchars ''_'''`), §5.3 (`L458–462`) defines explicit `DELETE` (`rowid IN (SELECT id FROM code_chunks WHERE file_id = ?)`), `INSERT(rowid, relative_path, symbol_name, content)`, and `'rebuild'` SQL inside `IndexRepo` transactions (before `ON DELETE CASCADE` deletes `code_chunks`).
- **Missing Specification Items**: No explicit SQL example for incremental in-place `UPDATE` on file rename/metadata updates (`L461` only prose-mentions delete before rename cleanup), and no explicit documentation of transaction **rollback** behavior (`db.transaction` FTS rollback on indexing errors or `checkpoint.revert` FTS resync behavior).
- **Validation Scope Distinction**: In-memory SQLite (`3.50.4`) checks verified only **SQL DDL parsing, single-row `INSERT`/`MATCH`, `'rebuild'`, and `PRAGMA integrity_check`**; **runtime `IndexRepo` TypeScript/`better-sqlite3` multi-file synchronization, failure rollback, and cascade tests have NOT been implemented or executed** (deferred to Phase 1/5).

### 4.5 Criterion F — `AUD-001` (Bundled Node.js Runtime & Win32 N-API Build) → **PARTIALLY RESOLVED**

- **Verified Architectural Coverage**: `ARCHITECTURE_DECISIONS.md` `ADR-001` (`L7–15`), `TECH_STACK.md` §2.1 (`L25–31`), `SYSTEM_ARCHITECTURE.md` §3.1 (`L91`) & §3.3 (`L132`), and `IMPLEMENTATION_ROADMAP.md` (`L17`, `L29`, `L84–85`) clearly distinguish `NODE_MODULE_VERSION 127` (NAN/V8 for `better-sqlite3`/`node-pty`) from N-API (`@parcel/watcher`/Win32 helper), target `win32-x64`, prohibit `ELECTRON_RUN_AS_NODE=1`, and specify `extraResources` + `asarUnpack` + startup ABI validation.
- **Defect Found**: `ADR-001` (`L10`: `"bundles a pinned signed official Node.js v22.x runtime"`), `TECH_STACK.md` §2.7 (`L91`: `"bundled node.exe (v22.x win32-x64)"`), and the prior Wave 1 report (`"pinned official signed Node.js v22.x LTS binary (>=22.18.0)"`) describe version ranges (`v22.x`, `>=22.18.0`) as `"pinned"` instead of cleanly separating:
  1. **Minimum Supported Host/Dev Range** (`>=22.18.0 <23.0.0`, `NODE_MODULE_VERSION 127`), from
  2. **Exact Production Binary Patch Pin** (an explicit `22.x.y` version + checksum, which remains unpinned in docs and deferred to packaging config).

### 4.6 Criterion G — `AUD-016` (Audit Log Correlation) → **PARTIALLY RESOLVED**

- **Database ↔ API Alignment (`PASS`)**: `DATABASE_DESIGN.md` §3.4 (`L352–365`) and §5.4 (`L464–468`) match `API_SPECIFICATION.md` §3.2 (`L179`) & §3.4 (`L198`) and `SECURITY_ARCHITECTURE.md` §8 (`L131–140`) cleanly (`run_id`, `approval_id` nullable FKs, `ORDER BY created_at DESC, id DESC`, sole writer `AuditLogger`, retention).
- **Unsynchronized Phase 0 Code Identified (`PASS`)**: `packages/protocol/src/rpc-phase0-1.ts` (`AuditEntrySchema` with `.strict()` lacking `runId`/`approvalId`) is explicitly flagged in `API_SPECIFICATION.md` (`L179`) as unsynchronized due to Wave 1's strict code-freeze rule.
- **Phase 1 First Gate Ordered (`PASS`)**: `IMPLEMENTATION_ROADMAP.md` Phase 1 (`L18`) lists `packages/protocol (Phase 1 pre-migration sync for AuditEntry runId/approvalId & UUIDv4 WorkspaceSummary)` prior to `packages/core-persistence`, `packages/core-security`, and `apps/daemon`.
- **Status (`PASS`)**: Remains **`PARTIALLY RESOLVED`** until `packages/protocol` code synchronization is executed at Phase 1 entry (plus Waves 3–4 RPC schema freezes).

---

## 5. Remaining Deferred & Corrective Gates

1. **Wave 1 Corrective Documentation Pass Required Before Phase 1 Authorization**:
   - **`AUD-001`**: Pin an explicit `22.y.z` production `node.exe` patch version separately from the `>=22.18.0 <23.0.0` minimum supported range.
   - **`AUD-002`**: Specify package manager lifecycle hooks (`preinstall`/`postinstall`/`prepare`, `--ignore-scripts`), pre/post-command child-process manifest hashing + reconciliation workflow, explicit non-preventive watcher notice, and uniform halt/reconciliation gating in both `standard` and `trusted` modes.
   - **`AUD-004`**: Add concrete `UPDATE` SQL / path-rename handling and transaction/checkpoint-revert rollback behavior to `DATABASE_DESIGN.md` §5.3.
   - **`AUD-005`**: Distinguish `'interrupted'` tool status from `'cancelled'`, persist external side-effect uncertainty column/field, prohibit automatic retry of non-idempotent tools unless idempotency is established, separate OS process cleanup from DB commit atomicity explicitly, and define idempotent multi-stage recovery safe across repeated crashes.
   - **`AUD-014`**: Exempt `shell: false` direct `argv[]` from shell normalization explicitly, define separate parsing/policy paths for `cmd.exe` vs `powershell.exe`/`pwsh.exe`, and scope aliases strictly per shell.
2. **Phase 1 Entry Code Synchronization Gate (`AUD-016`, `AUD-019`)**:
   - First step of Phase 1 (before SQLite repositories): update `packages/protocol/src/rpc-phase0-1.ts` (`AuditEntrySchema` `runId`/`approvalId`, `WorkspaceSummarySchema.id.uuid()`, `workspace.relocate`).
3. **Waves 2–4 Deferred Remediation (`AUD-009`–`AUD-013`, `AUD-015`, `AUD-016` Phase 3–8 RPCs, `AUD-020`–`AUD-026`)**:
   - Remain gated ahead of Phases 2–8 per `PHASE_0_ARCHITECTURE_READINESS.md` §3.

---

## 6. Observed Validation Results *(Executed After Final Report Edit)*

> **Scope Reminder**: Wave 1 is documentation-only; runtime daemon, SQLite repositories, ConPTY, Win32 Job Objects, Electron, and UI integration suites are **not** implemented or tested.

- **Offline SQLite DDL Check (`python` `sqlite3` `3.50.4` in `:memory:` with `PRAGMA foreign_keys = ON`)**: Verifies SQL syntax, `UNIQUE(thread_id, seq)` constraint, `compaction_snapshots` FKs, nullable `audit_logs` columns, `model_profiles` / `role_assignments` cascades, and content-full `chunks_fts` creation/`INSERT`/`MATCH`/`'rebuild'` + `PRAGMA integrity_check` *(not a runtime TypeScript `IndexRepo` test)*.
- **Repository Gates (`pnpm typecheck`, `pnpm lint`, `pnpm test`, `pnpm build`)**: Executed cleanly after final documentation edits (preserving Phase 0 schema/serialization/constant tests only; `0` runtime Wave 1/Phase 1 tests exist).

---

## 7. Final Acceptance Verdict & Phase 1 Gate

### **Final Wave 1 Verdict: `PARTIAL`**

Six of eight Wave 1 findings (`AUD-001`, `AUD-002`, `AUD-004`, `AUD-005`, `AUD-014`, `AUD-016`) are **`PARTIALLY RESOLVED`** due to concrete missing acceptance specifications (`AUD-001`, `AUD-002`, `AUD-004`, `AUD-005`, `AUD-014`) and pending Phase 1 code synchronization (`AUD-016`), while `AUD-018` and `AUD-019` are **`RESOLVED`**.

### **Phase 1 Authorization: `NOT AUTHORIZED` (Waiting for Explicit User Approval)**

Do **not** begin Phase 1 implementation until the missing Wave 1 specification criteria listed in Section 5 are resolved or explicitly waived by the user. Stopping here awaiting instruction.
