# WAVE_1_DOCUMENTATION_REMEDIATION_REPORT.md — Wave 1 Remediation & Corrective Pass Report

**Corrective Pass Date**: 2026-11-30  
**Pre-Pass Audited Baseline Commit SHA**: `e0d6f3eac2c43a29448b168ed2734ed9976c5401` *(recording `PARTIAL` acceptance verdict over Wave 1 commit `cd8983bb093193220d74c64c6f7bc2f2411a2199`)*  
**Strict Mode**: Documentation-only Wave 1 corrective pass. Zero application code, protocol TypeScript files, manifests, or dependencies modified; Phase 1 implementation **NOT started**.

---

## 1. Shared Status Taxonomy & Executive Summary

Every section of this report (Executive Summary, Status Matrix, Finding Details, and Final Verdict) uses the exact same three-axis status definitions so documentation readiness is never conflated with unbuilt implementation:

- **Wave 1 Documentation Resolution**:
  - `RESOLVED`: Authoritative specifications, database schemas, failure/recovery semantics, and security boundaries are completely defined and synchronized across `docs/`.
  - `PARTIAL` / `BLOCKED` / `NOT_IN_SCOPE`: Incomplete documentation or deferred waves.
- **Phase 1 Protocol / Implementation Gate**:
  - `PENDING_PHASE_1`: Required code, SQLite repository/recovery implementation, or `packages/protocol` Zod synchronization is frozen out of Wave 1 and queued for Phase 1. *(Zero implementation complete in Wave 1.)*
  - `PENDING_PHASE_2_8`: Implementation/packaging requirement anchored in Phase 2 (`apps/desktop`) through Phase 8 (installers/extensions).
  - `IMPLEMENTED_PHASE_0`: Already shipped in Phase 0 (`packages/protocol` Zod envelope/enums).
- **Later Wave 2–4 Scope**:
  - `DEFERRED (Waves 2–4)` | `NONE`: Intentional later-wave RPC/architecture freezes ahead of Phases 2–8 per [PHASE_0_ARCHITECTURE_READINESS.md](./PHASE_0_ARCHITECTURE_READINESS.md) §3.

### Executive Summary

- **Wave 1 Documentation Gate Verdict**: **`PASS`** — All **`8` of `8`** Wave 1 documentation findings (`AUD-001`, `AUD-002`, `AUD-004`, `AUD-005`, `AUD-014`, `AUD-016`, `AUD-018`, `AUD-019`) are **`RESOLVED`** in documentation following remediation of all five prior acceptance gaps (`AUD-001`, `AUD-002`, `AUD-004`, `AUD-005`, `AUD-014`) and status alignment between `AUD-016` and `AUD-019`.
- **Protocol & Runtime Implementation Status**: **`NOT IMPLEMENTED IN WAVE 1`** — Both **`AUD-016`** and **`AUD-019`** share identical split status (`Wave 1 Documentation: RESOLVED`; `Phase 1 Protocol Implementation Gate: PENDING_PHASE_1` at Day-1 Phase 1 entry; `AUD-016` also carries `Later Wave 3/4 Scope: DEFERRED (Waves 3–4)`). Runtime daemon crash recovery (`AUD-005`), Windows 3-path command policy (`AUD-014`), `ProtectedManifestGuard` (`AUD-002`), and `IndexRepo` FTS5 runtime/rollback tests (`AUD-004`) are **future Phase 1–5 implementation requirements** (not implemented or executed in Wave 1). Exact `22.y.z` bundled `node.exe` selection + SHA-256 verification (`AUD-001`) is anchored as a mandatory **Phase 2 / Phase 8** desktop-packaging gate rather than an artificial Phase 1 headless-daemon blocker.

---

## 2. Repository State & `docs/architecture.zip` Preservation

Inspected directly at baseline commit `e0d6f3eac2c43a29448b168ed2734ed9976c5401` (`main == origin/main` on `https://github.com/Aaryanshukla11/Forge-IDE.git`):

- **Working Tree Before Edits**: Only `deleted: docs/architecture.zip` appeared unstaged (`git status -uall`); zero files under `apps/`, `packages/`, `scripts/`, `tests/`, or root package manifests differed from `origin/main`.
- **`docs/architecture.zip` Preserved Untouched**: Verified via `git cat-file blob e0d6f3e:docs/architecture.zip` (`112,366` bytes, `21` zip entries holding the pre-monorepo `16`-doc snapshot from `b0cbbba`). Per explicit user instruction, `deleted: docs/architecture.zip` was left unstaged and untouched (neither restored nor removed in git).
- **CI / Node Manifest Check**: Verified root [package.json](../../package.json) sets `"engines": { "node": ">=22.18.0", "pnpm": ">=9.10.0" }` and no `.github/` workflow directory exists yet in the repository.

---

## 3. Unified Wave 1 Status Matrix (`AUD-001` – `AUD-019`)

| ID | Wave / Scope | Original Audit Issue | Wave 1 Documentation Resolution | Phase 1 Protocol / Implementation Gate | Later Wave 2–4 Scope |
| :---: | :---: | :--- | :---: | :---: | :---: |
| **`AUD-001`** | **Wave 1** | Bundled Node `v22`, NAN vs N-API ABI, Dev/CI/Prod parity, SHA-256 pin | **RESOLVED** | **PENDING_PHASE_1** *(daemon ABI assert)* / **PENDING_PHASE_2_8** *(exact `22.y.z` binary + SHA-256 packaging)* | **NONE** |
| **`AUD-002`** | **Wave 1** | Indirect write-then-execute bypass, separate integrity from script trust | **RESOLVED** | **PENDING_PHASE_1 / PHASE_2_3** *(`protected_manifest_baselines`, `project_script_trust`, `ProjectScriptTrustGuard`, Accept/Revert UI)* | **NONE** |
| **`AUD-003`** | Wave 0 | Secret vault ownership (`vault.json` vs `global.db`) & `ISecretResolver` | **RESOLVED** *(Wave 0)* | **IMPLEMENTED_PHASE_0** *(protocol)* / **PENDING_PHASE_1** *(daemon)* | **NONE** |
| **`AUD-004`** | **Wave 1** | Invalid FTS5 `chunks_fts` DDL, rename/update/delete/rebuild/rollback SQL | **RESOLVED** | **PENDING_PHASE_1 / PHASE_5** *(runtime `IndexRepo` & `checkpoint.revert` FTS5 tests)* | **NONE** |
| **`AUD-005`** | **Wave 1** | Crash recovery, `interrupted` vs `cancelled`, termination provenance, reentrancy | **RESOLVED** | **PENDING_PHASE_1** *(Day-1 protocol sync for `TerminalSessionSummary` `status`/`terminationState` + `RecoveryService`)* | **NONE** |
| **`AUD-006`** | Wave 0 | Win32 `CreateNamedPipeW` DACL & `stdin` pipe discovery | **RESOLVED** *(Wave 0)* | **PENDING_PHASE_1** *(Win32 N-API pipe helper & server)* | **NONE** |
| **`AUD-007`** | Wave 0 | `stdin`-only startup auth payload vs `env` | **RESOLVED** *(Wave 0)* | **IMPLEMENTED_PHASE_0** *(contract)* / **PENDING_PHASE_1** *(spawn wiring)* | **NONE** |
| **`AUD-008`** | Wave 0 | NDJSON framing, `c2d:`/`d2h:`, 4-lane backpressure, `-32006`/`-32007` | **RESOLVED** *(Wave 0)* | **IMPLEMENTED_PHASE_0** *(schemas/constants)* / **PENDING_PHASE_1** *(transport)* | **NONE** |
| **`AUD-009`** | Wave 2 | Positive `RENDERER_RPC_ALLOWLIST` & Main path grant enforcement | **NOT_IN_SCOPE** | **PENDING_PHASE_2** | **DEFERRED (Wave 2)** |
| **`AUD-010`** | Wave 4B | Multi-agent `git worktree` paths, dirty trees, `WorkspaceLockManager` | **NOT_IN_SCOPE** | **PENDING_PHASE_7** | **DEFERRED (Wave 4B)** |
| **`AUD-011`** | Wave 4A | Browser SSRF redirects, DNS rebinding, localhost ports, cookie scrubbing | **NOT_IN_SCOPE** | **PENDING_PHASE_6** | **DEFERRED (Wave 4A)** |
| **`AUD-012`** | Wave 2/3 | Two-phase checkpoints, dirty-editor sync, Windows `EBUSY` retry | **NOT_IN_SCOPE** | **PENDING_PHASE_2 / PHASE_3** | **DEFERRED (Waves 2–3)** |
| **`AUD-013`** | Wave 3 | Full `IModelProvider` streaming/reasoning/error contracts | **NOT_IN_SCOPE** | **PENDING_PHASE_3** | **DEFERRED (Wave 3)** |
| **`AUD-014`** | **Wave 1** | Isolated Direct `argv[]` / `cmd.exe` / `powershell.exe` paths & Job Objects | **RESOLVED** | **PENDING_PHASE_1 / PHASE_2** *(3-path `CommandPolicyEngine` & Job Object reaper)* | **NONE** |
| **`AUD-015`** | Wave 2/3 | Model Settings UI placement, Phase 2 bridge plumbing, `FR-AGT-02` | **NOT_IN_SCOPE** | **PENDING_PHASE_2 / PHASE_3** | **DEFERRED (Waves 2–3)** |
| **`AUD-016`** | **Wave 1** *(+W3/4)* | `audit_logs` correlation (`run_id`, `approval_id`) & staged RPCs | **RESOLVED** *(Wave 1 Docs)* | **PENDING_PHASE_1** *(Day-1 `packages/protocol` `AuditEntry`/`AuditListParams` sync + `AuditRepo`)* | **DEFERRED (Waves 3–4)** *(Phases 3–8 RPCs)* |
| **`AUD-017`** | Wave 0 | Canonical `AgentRunStatus` (`executing` vs `running`) | **RESOLVED** *(Wave 0)* | **IMPLEMENTED_PHASE_0** *(schemas)* / **PENDING_PHASE_1** *(repos/FSM)* | **NONE** |
| **`AUD-018`** | **Wave 1** | `model_profiles` fallbacks, capabilities, `role_assignments`, deleted fallback | **RESOLVED** | **PENDING_PHASE_1 / PHASE_3** *(`ModelRepo` + `ModelGateway` pre-stream fallback)* | **DEFERRED (Wave 3)** *(`IModelProvider` details)* |
| **`AUD-019`** | **Wave 1** | Persistent UUIDv4 `workspace.id` surviving folder moves/renames | **RESOLVED** *(Wave 1 Docs)* | **PENDING_PHASE_1** *(Day-1 `packages/protocol` `WorkspaceSummary.id.uuid()` + `workspace.relocate` + `WorkspaceRepo`)* | **NONE** |

---

## 4. Detailed Corrective Pass Resolution & Cross-Document Evidence

### 4.1 `AUD-005` — Multi-Stage Crash Recovery, Tool Uncertainty & Process Termination Provenance (`Wave 1 Documentation: RESOLVED` | `Gate: PENDING_PHASE_1`)
- **Distinct `'interrupted'` State vs. Explicit `'cancelled'`**: [DATABASE_DESIGN.md](../specs/DATABASE_DESIGN.md) §3.2 adds an explicit SQL `CHECK` on `tool_invocations.status` separating `'interrupted'` (unexpected daemon crash) from `'cancelled'` (controlled cancellation), plus `pending_approval` preservation when `agent_runs.status = 'awaiting_approval'`. Updated consistently in [SYSTEM_ARCHITECTURE.md](../architecture/SYSTEM_ARCHITECTURE.md) §3.3 & §3.4 and [IMPLEMENTATION_ROADMAP.md](../roadmap/IMPLEMENTATION_ROADMAP.md) Phase 1.
- **Persisted External Uncertainty & No Non-Idempotent Auto-Retry**: `tool_invocations` adds `idempotency_class` (`'idempotent'|'non_idempotent'`), `side_effect_uncertainty` (`'none'|'indeterminate'|'confirmed_clean'|'confirmed_mutated'`), `termination_state` (`'not_applicable'|'forge_kill_confirmed'|'terminated_unattributed'|'unconfirmed_orphan'|'pid_reused_detected'`), and `recovered_by_recovery_id`. §5.2 enforces explicit state-transition rules and forbids automatic retry of non-idempotent tools unless idempotency is established.
- **Process Termination Provenance & Separation from Session Outcome**:
  - **Absence Does Not Imply Kill Invariant**: A process being confirmed absent upon probe or recovery does **not** prove Forge killed it. Forge **never** infers a successful kill solely from `OpenProcess` failure or process absence.
  - **`status` vs. `termination_state` Separation**:
    - `status` (`'active'|'exited'|'killed'|'unconfirmed_orphan'`): `'killed'` is recorded **strictly and exclusively** when Forge's own kill operation (`TerminateProcess` / Win32 Job Object termination) and its resulting exit were confirmed.
    - `termination_state` (`'not_applicable'|'forge_kill_confirmed'|'terminated_unattributed'|'unconfirmed_orphan'|'pid_reused_detected'`): tracks explicit OS termination provenance.
  - **Five Deterministic Recovery Transitions**:
    1. *Process still alive*: Forge attempts termination; if confirmed dead, `status = 'killed'`, `termination_state = 'forge_kill_confirmed'`; if timeout/EPERM, `status = 'unconfirmed_orphan'`, `termination_state = 'unconfirmed_orphan'`.
    2. *Process confirmed dead, provenance unknown*: Process absent upon probe without confirmed Forge kill operation → `status = 'exited'`, `termination_state = 'terminated_unattributed'`.
    3. *Forge termination confirmed*: `status = 'killed'`, `termination_state = 'forge_kill_confirmed'`.
    4. *PID reused or identity mismatch*: `GetProcessTimes` start time differs from recorded `process_start_time_ms` → original process exited unattributed (`status = 'exited'`, `termination_state = 'pid_reused_detected'`), and the new innocent process is left untouched.
    5. *Process probe unavailable*: Fail closed → `status = 'unconfirmed_orphan'`, `termination_state = 'unconfirmed_orphan'`.
  - **Daemon Control Closure vs. OS Process Exit**: `ended_at` in `terminal_sessions` and `command_executions` records the timestamp when the **daemon-side tracking control record was closed** (streams detached and session handle freed). For normal completions, it coincides with OS process exit. For crash recovery where the process is an unconfirmed orphan, `ended_at` records the recovery moment when the daemon detached from tracking; it does **NOT** certify that the OS process has exited.
  - **UI & Audit Representation**: UI surfaces an amber/red warning card on the terminal panel showing PID, command line, and: *"Warning: Process PID <pid> ('<command>') could not be confirmed terminated after daemon restart. The process may still be running in the background. Check Windows Task Manager or run taskkill /PID <pid> /T /F to inspect or terminate."* Session badge displays `Unconfirmed Orphan` (never `Killed`). `audit_logs` records termination events with structured fields (`termination_request`, `observed_result`, `timestamp`, `provenance`).
  - **Reconciliation Upon Later Probe**: Daemon's `ProcessReconciliationWatchdog` (or on subsequent boot/health-check) re-probes `(pid, process_start_time_ms)`: if verified absent, `terminal_sessions.status` transitions from `'unconfirmed_orphan'` to `'exited'` (NEVER to `'killed'`), `termination_state` transitions to `'terminated_unattributed'`, an audit record `action = 'terminal.orphan_reconciled'` (`outcome = 'succeeded'`) is logged, and the UI warning is cleared.
  - **Durable Multi-Stage Reentrant Recovery & OS/SQLite Separation**: Added `daemon_recovery_runs` (`stage`: `'os_probe_pending'` → `'db_reconcile_pending'` → `'thread_repair_pending'` → `'completed'`) separating Stage 1 OS process probing outside SQLite locks from Stage 2 atomic SQLite reconciliation and Stage 3 synthetic `tool_result` repair. Repeated daemon crashes resume deterministically from the persisted stage without corrupting DB state or duplicating repairs.

### 4.2 `AUD-014` — Isolated Windows Execution Policy Paths & Argument Serialization (`Wave 1 Documentation: RESOLVED` | `Gate: PENDING_PHASE_1 / PHASE_2`)
- **Three Mutually Isolated Policy Paths & Concrete Examples**: [SECURITY_ARCHITECTURE.md](../architecture/SECURITY_ARCHITECTURE.md) §5.2 separates:
  1. **Path A — Direct Executable Mode (`{ executable, args[], cwd }`, `shell: false`)**:
     - **Strict Non-Normalization Invariant**: Direct `argv` arguments (`args[]`) are **NEVER modified by shell-specific normalization** (`^`, quotes, `%VAR%`, backticks passed without shell alteration).
     - **Precise Windows Argument Serialization Semantics**: Forge passes semantic argument values without shell normalization. Node.js `child_process.spawn` / libuv serializes the executable and `args[]` into the Windows command-line representation (`lpCommandLine` string) required by process creation. Win32 `CreateProcessW` receives a **command-line string**, NOT an argv array. The child application's runtime (MSVCRT, C runtime startup, or application-specific parser) determines how that command-line string is parsed into arguments; child applications are not forced or guaranteed to follow `CommandLineToArgvW`.
     - Includes concrete allowed (`pnpm test --filter @forge/protocol` — auto-allowed only if execution trust is active), preserved literal `^` (`git diff HEAD^..HEAD`), and redirected shell binary (`pwsh.exe -e ...`) examples.
  2. **Path B — `cmd.exe` Policy Path**: CMD-specific lexer where **`^` caret escaping is CMD-specific** and **CMD builtins (`set`, `call`, `for`, `start`, `del`, `rd`, `mklink`) are never treated as PowerShell aliases**, with concrete caret-obfuscation, destructive builtin, and delayed-variable fail-closed examples.
  3. **Path C — `powershell.exe` / `pwsh.exe` Policy Path**: PowerShell-specific tokenizer (never applying CMD `^` rules; using backticks `` ` ``, parameter prefix rules `-e`/`-ec`/`-enc`, and **PowerShell-specific aliases** `iex`, `irm`, `iwr`, `icm`, `saps`), with concrete Base64 `-ec`, backtick `irm | iex`, and dynamic call `& ($env:ComSpec)` examples.
- **Explicit Boundaries**: Explicitly states regex is not a complete shell parser, unsupported/ambiguous syntax fails closed, and Win32 Job Objects are process lifecycle controls—never a security sandbox (synchronized across [SYSTEM_ARCHITECTURE.md](../architecture/SYSTEM_ARCHITECTURE.md) §3.8/§3.11, [ARCHITECTURE_DECISIONS.md](../governance/ARCHITECTURE_DECISIONS.md) `ADR-009`, and [API_SPECIFICATION.md](../specs/API_SPECIFICATION.md) §4).

### 4.3 `AUD-002` — Separation of Integrity Baselines from Execution Trust (`Wave 1 Documentation: RESOLVED` | `Gate: PENDING_PHASE_1 / PHASE_2_3`)
- Updated [SECURITY_ARCHITECTURE.md](../architecture/SECURITY_ARCHITECTURE.md) §1 (Threat Vector 6: Project-Controlled Script Execution) and §4.5 + [DATABASE_DESIGN.md](../specs/DATABASE_DESIGN.md) `protected_manifest_baselines`, `project_script_trust`, & §5.6:
  - **Clean Hash Baseline != Code Safety**: Initial workspace-open hashing establishes file-integrity baselines only (`protected_manifest_baselines.state == 'clean'`) for change and drift detection. It **MUST NOT** automatically grant execution trust to project-controlled scripts.
  - **Default Untrusted Script Execution**: All new workspaces and untrusted repositories default to untrusted script execution. First execution of project-controlled scripts unconditionally requires explicit user trust (`grant_script_trust`) or single-use approval (`approve_once`).
  - **Four Explicitly Distinguished Concepts**:
    1. *Integrity Baseline*: Cryptographic SHA-256 for change detection (`protected_manifest_baselines`).
    2. *User Approval*: Single-use interactive consent (`ApprovalGate` `approve_once`).
    3. *Execution Trust*: Durable explicit user authorization persisted in `project_script_trust`.
    4. *Package-Manager Lifecycle Approval*: Strict, non-delegable policy for install lifecycle scripts (`preinstall`, `postinstall`, `prepare`), unconditionally gated in all modes.
  - **Persistent `project_script_trust` Schema**: Table in `DATABASE_DESIGN.md` §3.4 tracking `workspace_id`, `script_scope` (granular scope preferred: `script:package.json:test`), `script_target`, `defining_file`, `defining_file_sha256`, `config_dependencies_json`, `trust_state` (`'trusted'|'revoked'|'invalidated_drift'`), `trusted_by`, and `approval_id`.
  - **Files That Invalidate Trust**:
    1. Package manifests & scripts (`package.json`, `Cargo.toml`, `pyproject.toml`, `pom.xml`, `build.gradle`, `go.mod`).
    2. Lockfiles & dependency configs (`pnpm-lock.yaml`, `package-lock.json`, `yarn.lock`, `Cargo.lock`, `poetry.lock`).
    3. Build/test configs (`tsconfig.json`, `vitest.config.*`, `jest.config.*`, `webpack.config.*`, `vite.config.*`, `Makefile`, `CMakeLists.txt`).
    4. Executable scripts and hooks (`scripts/*`, `.husky/*`, `.githooks/*`).
    5. Any other files materially affecting the execution target.
    Drift in ANY of these files immediately transitions `trust_state` to `'invalidated_drift'`.
  - **Permission Mode Invariant (`standard` & `trusted`)**: Neither `standard` nor `trusted` mode can silently bypass execution trust. `pnpm test` and verification commands can ONLY be auto-allowed IF `project_script_trust` has an active `trust_state = 'trusted'` record whose hashed defining file and config dependencies match current disk state AND all protected file baselines are clean (`state == 'clean'`). If trust is missing or invalidated, auto-allow is **strictly prohibited** in BOTH `standard` and `trusted` modes; `ApprovalGate` unconditionally prompts the user.
  - **UI Representation & Revocation**: Workspace header displays script trust banner; Settings UI provides inspection and 1-click revocation via `workspace.revokeScriptTrust`.
  - **Preserved OS Limitation**: Child processes execute under the user's OS ACLs; Forge IDE preserves the documented limitation that arbitrary child-process disk writes cannot be completely prevented without OS kernel filesystem isolation.
  - **Synchronous Hashing & Hard Halt**: Synchronous pre/post command protected-file SHA-256 checks hard-halt verification and command auto-execution across `strict`, `standard`, and `trusted` modes on unresolved drift until explicit user **Accept New Baseline** or **Revert Protected Changes** approval.

### 4.4 `AUD-004` — Complete FTS5 Synchronization SQL & Rollback (`Wave 1 Documentation: RESOLVED` | `Gate: PENDING_PHASE_1 / PHASE_5`)
- [DATABASE_DESIGN.md](../specs/DATABASE_DESIGN.md) §5.3 adds concrete SQL matching actual `indexed_files` / `code_symbols` / `code_chunks` / `chunks_fts` tables for all seven required workflows:
  1. File path rename & metadata update (`UPDATE indexed_files` + `UPDATE chunks_fts SET relative_path = ...`).
  2. Incremental chunk update (`DELETE` removed tail rows, in-place `UPDATE` modified `code_chunks` & `chunks_fts`, `INSERT` new chunks).
  3. File delete (`DELETE FROM chunks_fts` before `DELETE FROM indexed_files`).
  4. Full file re-index (`ON CONFLICT(relative_path) DO UPDATE`, old cleanup, symbol/chunk/FTS inserts).
  5. FTS5 `'rebuild'`, `'integrity-check'`, and full relational repair `INSERT INTO chunks_fts SELECT ...`.
  6. SQLite WAL `BEGIN IMMEDIATE` transaction rollback when indexing fails (reverting relational & `chunks_fts_*` shadow tables atomically).
  7. Synchronous FTS5 delete or full re-index after `checkpoint.revert`.
- Runtime TypeScript / `better-sqlite3` `IndexRepo` multi-file, rollback, and `checkpoint.revert` FTS tests are explicitly labeled as **future Phase 1 / Phase 5 implementation requirements** (not implemented or executed in Wave 1).

### 4.5 `AUD-001` — Separated Node.js Runtime Policy & Packaging Gate (`Wave 1 Documentation: RESOLVED` | `Gate: PENDING_PHASE_1 / PENDING_PHASE_2_8`)
- Audited [IMPLEMENTATION_ROADMAP.md](../roadmap/IMPLEMENTATION_ROADMAP.md), [SYSTEM_ARCHITECTURE.md](../architecture/SYSTEM_ARCHITECTURE.md), and root [package.json](../../package.json): **Phase 1 builds only headless daemon/persistence/security (`packages/protocol`, `packages/core-persistence`, `packages/core-security`, `apps/daemon`) and does NOT bundle `apps/desktop` or `electron-builder` installers.**
- Therefore, [ARCHITECTURE_DECISIONS.md](../governance/ARCHITECTURE_DECISIONS.md) `ADR-001`, [TECH_STACK.md](../architecture/TECH_STACK.md) §2.1/§2.7/§3, [SYSTEM_ARCHITECTURE.md](../architecture/SYSTEM_ARCHITECTURE.md) §3.1/§3.3, and [IMPLEMENTATION_ROADMAP.md](../roadmap/IMPLEMENTATION_ROADMAP.md) Phases 1/2/8 eliminate range-as-pin conflation and explicitly separate:
  1. **Minimum Supported Development Range**: `>=22.18.0 <23.0.0` (matching `package.json` `engines.node >=22.18.0`).
  2. **CI Node.js Version Policy**: Node `22.x` LTS (`>=22.18.0 <23.0.0`) on `windows-latest` (`win32-x64`) when CI workflows are added.
  3. **Exact Production Bundled Binary Version (`apps/desktop` `resources/bin/node.exe`)**: Explicit `22.y.z` patch lock anchored as a **mandatory Phase 2 / Phase 8 desktop-packaging gate** (removing the artificial Phase 1 bundler gate while enforcing exact patch selection prior to packaged `DaemonSupervisor` & installer delivery).
  4. **SHA-256 Checksum & Authenticode Verification**: Mandatory verification against official `SHASUMS256.txt` during Phase 2/8 packaging and `DaemonSupervisor` launch.
  5. **Native Module ABI Compatibility**: `NODE_MODULE_VERSION 127` for `better-sqlite3`/`node-pty` (`process.versions.modules === '127'` startup assert in Phase 1 `apps/daemon`) and `N-API v9+` for `@parcel/watcher` + Forge Win32 N-API helper.

### 4.6 `AUD-016` & `AUD-019` — Symmetrical Status Treatment (`Wave 1 Documentation: RESOLVED` | `Gate: PENDING_PHASE_1`)
- Resolved prior asymmetry where `AUD-019` appeared `RESOLVED` while `AUD-016` appeared `PARTIALLY RESOLVED` despite both having deferred Phase 1 `packages/protocol` code synchronization:
  - **`AUD-016` (`audit_logs` correlation)**: **Wave 1 Documentation: `RESOLVED`** ([DATABASE_DESIGN.md](../specs/DATABASE_DESIGN.md) §3.4/§5.4, [SECURITY_ARCHITECTURE.md](../architecture/SECURITY_ARCHITECTURE.md) §8, [API_SPECIFICATION.md](../specs/API_SPECIFICATION.md) §3.2/§3.4) | **Phase 1 Protocol Implementation Gate: `PENDING_PHASE_1`** (`AuditEntrySchema` nullable `runId`/`approvalId`, `AuditListParamsSchema` optional `approvalId` + `AuditRepo` — zero code edited in Wave 1) | **Later Wave 3/4 RPC Work: `DEFERRED (Waves 3–4)`** (Phases 3–8 RPC contracts).
  - **`AUD-019` (UUIDv4 `workspaces.id` & `workspace.relocate`)**: **Wave 1 Documentation: `RESOLVED`** ([DATABASE_DESIGN.md](../specs/DATABASE_DESIGN.md) §2/§5.1, [ARCHITECTURE_DECISIONS.md](../governance/ARCHITECTURE_DECISIONS.md) `ADR-007`, [API_SPECIFICATION.md](../specs/API_SPECIFICATION.md) §3.2/§3.4) | **Phase 1 Protocol Implementation Gate: `PENDING_PHASE_1`** (`WorkspaceSummarySchema.id.uuid()`, `workspace.relocate` schema + `WorkspaceRepo` — zero code edited in Wave 1) | **Later Wave 3/4 RPC Work: `NONE`**.

---

## 5. Post-Edit Verification Scope & Observed Results

> **Scope Boundary**: Zero runtime daemon, SQLite repository, Win32 Job Object, `CommandPolicyEngine`, `IndexRepo`, or Electron runtime tests were written or executed during this documentation-only corrective pass. Validation confirms documentation structure/links, SQL DDL + concrete FTS5 SQL execution in offline Python `sqlite3`, and unchanged Phase 0 static/unit gates.

- **Offline SQLite Schema & FTS5 SQL Check (`python sqlite3 3.50.4`, `:memory:`, `PRAGMA foreign_keys = ON`)**: Verified after all final spec edits in this corrective pass (`12` SQL blocks parsed, `7` DDL blocks executed cleanly, plus end-to-end execution of `daemon_recovery_runs`, `tool_invocations` `'interrupted'`/`side_effect_uncertainty`/`termination_state`, `protected_manifest_baselines`, `project_script_trust`, `terminal_sessions` 5-way termination provenance, and all `AUD-004` FTS5 operations: re-index, path rename `UPDATE`, incremental update, delete, `'rebuild'`, `'integrity-check'`, transaction failure `ROLLBACK`, and `PRAGMA integrity_check`).
- **Repository Gates (`pnpm typecheck`, `pnpm lint`, `pnpm test`, `pnpm build`)**: Verified clean after all final documentation edits (`18` docs checked by `scripts/check-docs-rules.mjs`, `0` misplaced `.md`, `0` broken links, `13` workspace packages clean build/typecheck/lint/boundaries, and `4` Phase 0 Vitest files / `13` tests passing; `0` runtime Wave 1 or Phase 1 tests exist).

---

## 6. Final Verdict & Phase 1 Gate Status

- **Wave 1 Documentation Gate Verdict**: **`PASS`** — `8/8` Wave 1 documentation findings (`AUD-001`, `AUD-002`, `AUD-004`, `AUD-005`, `AUD-014`, `AUD-016`, `AUD-018`, `AUD-019`) are **`RESOLVED`** across synchronized specifications.
- **Protocol & Runtime Implementation Status**: **`NOT IMPLEMENTED IN WAVE 1`** — **`AUD-002`** (`project_script_trust` DTOs and `workspace.getScriptTrust`/`revokeScriptTrust` RPCs), **`AUD-005`** (`TerminalSessionSummarySchema.status` adding `'unconfirmed_orphan'` and `terminationState` enum), **`AUD-016`** (`AuditEntrySchema` nullable `runId`/`approvalId`), and **`AUD-019`** (`WorkspaceSummarySchema.id.uuid()`) remain **`PENDING_PHASE_1`** at Day-1 Phase 1 entry (`packages/protocol` code synchronization), **`AUD-001`** exact `22.y.z` binary/SHA-256 selection remains **`PENDING_PHASE_2_8`**, **`AUD-004`** `IndexRepo` runtime tests remain **`PENDING_PHASE_1 / PHASE_5`**, and **`AUD-016`** Phases 3–8 RPCs remain **`DEFERRED (Waves 3–4)`**.
- **Phase 1 Implementation Status**: **`NOT STARTED`** — Wave 1 corrective documentation pass complete; stopping here without starting Phase 1 implementation awaiting explicit authorization.
