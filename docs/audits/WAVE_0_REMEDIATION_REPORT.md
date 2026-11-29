# WAVE_0_REMEDIATION_REPORT.md — Wave 0 Architecture Remediation & Verification Report

**Report Date**: 2026-11-30  
**Scope**: Wave 0 Pre-Phase-0 Remediation + Residual & Final IPC Hardening Pass (per [FORGE_ARCHITECTURE_REMEDIATION_PLAN.md](./FORGE_ARCHITECTURE_REMEDIATION_PLAN.md) §6)  
**Location Note**: Placed under `docs/audits/` per [DOCUMENTATION_RULES.md](../governance/DOCUMENTATION_RULES.md)  
**Strict Mode**: Zero application code created; zero monorepo scaffolded; Waves 1–4 intentionally excluded  

---

## 1. Files Modified

| File | Wave 0 & IPC Hardening Changes Applied |
| :--- | :--- |
| [API_SPECIFICATION.md](../specs/API_SPECIFICATION.md) | Locked NDJSON (`16 MiB`), `c2d:`/`d2h:` IDs, 4-lane per-direction priority schedulers (`P0-RESP` reserved `128`-slot/`16 MiB` response lane + `32 MiB` emergency cap + deterministic teardown on exhaustion/stall; `P0-CTRL` with `32`-slot cancel reserve + weighted `16:1` `P1` fairness; `P1` authoritative state events; `P2` bounded `16 MiB` global cap across `terminal.data`/`agent.message.delta`/`workspace.fs.changed`/`workspace.index.progress` with `64 KiB` max frame, safe drops & explicit recovery via `terminal.getScrollback`/`agent.stream.resync`→`thread.get`/`overflowRescan`→`workspace.tree`), `node-pty` `IPty.pause()`/`resume()` semantics, `auth.hello` HMAC `serverProof`, `AgentRunStatusSchema`, `MessageRoleSchema`, `MessageContentBlockSchema`, `MessageDto`, `AgentRunDto`, Phase-Staged RPC Catalog, Phase 0/1 RPCs, and fixed C4 header wording. |
| [SYSTEM_ARCHITECTURE.md](../architecture/SYSTEM_ARCHITECTURE.md) | Standardized `VaultService` (`vault.json` Main-only ownership), removed obsolete `host.secret.get`, `host.dialog.openFolder`, and §2 `vault metadata` phrasing, aligned `PipeRpcServer` (`P0-RESP`/`P0-CTRL`/`P1`/`P2`, admission caps `128`/`64`/`32`, Win32 `CreateNamedPipeW` DACL, `stdin` auth), aligned `PtyManager` `IPty.pause()`/`resume()` + Phase 2 flood test (`<= 16 MiB` `P2`, `< 100 ms` `P0-RESP`/`P0-CTRL` preemption), and standardized lowercase `AgentRunStatus` states. |
| [SECURITY_ARCHITECTURE.md](../architecture/SECURITY_ARCHITECTURE.md) | Specified Win32 `CreateNamedPipeW` (`FILE_FLAG_FIRST_PIPE_INSTANCE`, `PIPE_REJECT_REMOTE_CLIENTS`, current-User-SID DACL), POSIX `0700`/`0600` UDS + peer-UID check, `stdin`-only startup payload (`FORGE_DAEMON_TOKEN` prohibited in `env`), `auth.hello` HMAC mutual proof, `vault.json` Main-only storage + `ISecretResolver`, and lowercase `'waiting_on_human'`. |
| [ARCHITECTURE_DECISIONS.md](../governance/ARCHITECTURE_DECISIONS.md) | Updated `ADR-001` (`vault.json` isolation) and `ADR-003` (NDJSON `16 MiB`, `stdin` `{ pipePath, authToken }`, Win32 `CreateNamedPipeW` DACL, `auth.hello` `serverProof`). |
| [DATABASE_DESIGN.md](../specs/DATABASE_DESIGN.md) | Removed `secret_vault_blobs` (single truth = Main-owned `vault.json`), added `previous_status` + `active_plan_step_id` + SQLite `CHECK` constraints on `agent_runs.status`/`previous_status`, added `CHECK` constraint on `messages.role` (`'user'|'assistant'|'system'|'tool'|'compaction_summary'`), and aligned `messages.content_json` serialization with `MessageDto`. |
| [PRODUCT_REQUIREMENTS.md](../product/PRODUCT_REQUIREMENTS.md) | Aligned `FR-MGR-01` states to canonical `AgentRunStatus` (`executing` instead of `running`). |
| [IMPLEMENTATION_ROADMAP.md](../roadmap/IMPLEMENTATION_ROADMAP.md) | Aligned Phase 0 `packages/protocol` deliverables (`P0-RESP`/`P0-CTRL`/`P1`/`P2`, `16 MiB` `P2` cap, `-32006`/`-32007`, `agent.stream.resync`, `overflowRescan`, `MessageDto`, `MessageContentBlock`, `AgentRunDto`, `AgentRunStatus`, `MessageRole`), Phase 1 crash recovery/pipe security, Phase 2 ConPTY flood/backpressure (`P0-RESP`/`P0-CTRL` preemption) exit criterion, and Phase 6 `'waiting_on_human'`. |
| [README.md](../README.md) | Registered `WAVE_0_REMEDIATION_REPORT.md` and [PHASE_0_ARCHITECTURE_READINESS.md](./PHASE_0_ARCHITECTURE_READINESS.md) per documentation rules. |

---

## 2. Finding-by-Finding Resolution Status (Wave 0 + Final IPC Hardening)

| Finding / Verification Area | Status | Resolution Summary |
| :--- | :--- | :--- |
| **`AUD-008` — IPC Framing, IDs, Priority Delivery, Backpressure & Routing** | **RESOLVED** | Locked NDJSON `\n` (`16 MiB` max), `c2d:`/`d2h:` IDs, `workspaceId` on all workspace push events, `session.subscribe`, `workspace.close`, and `$/cancelRequest` (`32`-slot cancel reserve + queued pruning). Added 4-lane per-direction queues (`P0-RESP` reserved for inbound request responses, `P0-CTRL`, `P1`, `P2`), weighted `16:1` `P0-CTRL`/`P1` drain fairness, deterministic teardown (`-32007 IPC_CONNECTION_CLOSED`) if `P0-RESP` exhausts or socket stalls `> 10,000 ms`, `16 MiB` global `P2` cap across all 4 streaming categories (`<= 64 KiB` frame cap, non-lossless with explicit resync paths), and `node-pty` `IPty.pause()`/`resume()` accuracy. |
| **`AUD-017` — Unified `AgentRunStatus` & `MessageRole`** | **RESOLVED** | Purged `'running'` and backend uppercase enum drift; aligned `AgentRunStatusSchema` (`10` states), `MessageRoleSchema` (`'user'|'assistant'|'system'|'tool'|'compaction_summary'`), `MessageContentBlockSchema`, `MessageDto`, and SQLite `CHECK` constraints across `API_SPECIFICATION.md` and `DATABASE_DESIGN.md`. |
| **`AUD-003` — Secret Vault Ownership** | **RESOLVED** | Eliminated dual storage contradiction (`secret_vault_blobs` removed from `global.db`; `vault metadata` removed from Layer 1). Single authoritative truth: Electron Main `VaultService` owns `%APPDATA%/ForgeIDE/state/vault.json` encrypted via `safeStorage`; daemon resolves keys strictly in-memory via `ISecretResolver` (`host.secret.resolve`) and purges on `vault.secretChanged`. |
| **`AUD-006` & `AUD-007` — Pipe Auth & `stdin`-Only Startup** | **RESOLVED** | Removed `stdin/env` ambiguity (`FORGE_DAEMON_TOKEN` banned from `env`). Mandated native Win32 `CreateNamedPipeW` (`FILE_FLAG_FIRST_PIPE_INSTANCE`, `PIPE_REJECT_REMOTE_CLIENTS`, current-User-SID DACL; POSIX `0700`/`0600` UDS) + `stdin`-only `{ pipePath, authToken }` JSON handoff + `auth.hello` `serverProof` HMAC mutual authentication (`3000 ms` timeout). |
| **`AUD-016` (Phase 0/1 Slice)** | **RESOLVED** | Added Phase-Staged RPC Catalog and foundational Phase 0/1 methods (`auth.hello`, `$/cancelRequest`, `session.subscribe`, `workspace.open`, `workspace.close`, `workspace.listRecent`, `audit.list`, `terminal.list`, `terminal.killCommand`, `settings.*`, `vault.secretChanged`, `host.secret.resolve`). |
| **`AUD-005` (Wave 0 DTO / Serialization Slice)** | **RESOLVED** | Added `previousStatus`/`activePlanStepId` (`previous_status`/`active_plan_step_id`) and `compaction_summary` `MessageContentBlock` serialization; full Wave 1 crash-recovery DDL (`compaction_snapshots`, `UNIQUE(thread_id, seq)`, orphaned `tool_use` SQL) remains staged for Wave 1. |
| **Residual Check — Reverse Host Bridge (`host.dialog.openFolder`)** | **RESOLVED** | Removed obsolete `host.dialog.openFolder` from `SYSTEM_ARCHITECTURE.md` §3.1 `IDesktopHostBridge` (`d2h:`); folder dialogs reside exclusively on Renderer → Main `ForgePreloadApi.window.openFolderDialog()`. |
| **Waves 1–4 (`AUD-001`, `AUD-002`, `AUD-004`, `AUD-005` DDL, `AUD-009`–`AUD-015`, `AUD-018`–`AUD-026`)** | **DEFERRED (Intentional)** | Confirmed untouched per Wave 0 boundary rules. |

---

## 3. Cross-Document Consistency Results

| Pair Checked | Verification Outcome | Notes |
| :--- | :--- | :--- |
| **API ↔ System Architecture** | **PASS** | `IDesktopHostBridge` (`host.browser.*`, `host.secret.resolve` only), `PipeRpcServer` (`P0-RESP`/`P0-CTRL`/`P1`/`P2`, admission limits `128`/`64`/`32`, `-32006`/`-32007`, `16 MiB` NDJSON + `16 MiB` `P2` cap, `c2d:`/`d2h:`), `VaultService` (`vault.json`), `ISecretResolver`, `PtyManager` (`IPty.pause()`/`resume()`), and lowercase `AgentRunStatus` match 100%. |
| **API ↔ Security Architecture** | **PASS** | `stdin`-only `{ pipePath, authToken }`, Win32 `CreateNamedPipeW` DACL/flags, `auth.hello` `serverProof` (`3000 ms`), `vault.json` + `safeStorage` + `vault.secretChanged`, `ForgePreloadApi.rpcCall` `auth.*`/`host.*` block, and `'waiting_on_human'` match 100%. |
| **API ↔ Database Design** | **PASS** | `secret_vault_blobs` removed; `agent_runs.status`/`previous_status` `CHECK` matches `AgentRunStatusSchema`; `messages.role` `CHECK` matches `MessageRoleSchema` (`compaction_summary`); `messages.content_json` matches `MessageContentBlock[]` / `MessageDto`. |
| **ADR ↔ System Architecture** | **PASS** | `ADR-001` (`vault.json` Main-only) and `ADR-003` (NDJSON `16 MiB`, `stdin` handoff, Win32 `CreateNamedPipeW` DACL, `serverProof`) align cleanly with §3.1 and §3.3. |
| **Roadmap ↔ Phase 0 Contracts** | **PASS** | Phase 0 deliverables list every locked `packages/protocol` schema; Phase 1 reflects Win32 DACL + `'planning'|'executing'|'verifying'`; Phase 2 adds ConPTY flood/backpressure (`P0-RESP`/`P0-CTRL` preemption) verification. |
| **Documentation Links & Conventions** | **PASS** | All relative `.md` links across `docs/` resolve (`0` broken); only `.agents/rules/documentation-structure.md` sits outside `docs/` per [DOCUMENTATION_RULES.md](../governance/DOCUMENTATION_RULES.md). |

---

## 4. Validation Evidence (Documentation Inspection vs. Runtime Tests)

> **Important Distinction**: No application code or runtime environment exists yet. All checks below are **static documentation consistency checks** and external API verification—**not** executed code tests. Runtime/executable verification occurs in Phases 0–2.

1. **Bidirectional IPC & Queue Bound Scan** (`Select-String` across non-audit `docs/**/*.md`):
   - Verified `P0-RESP`, `P0-CTRL`, `MAX_INBOUND_IN_FLIGHT = 128` (`64` `c2d` / `32` `d2h`), `IPC_BACKPRESSURE_OVERFLOW`, `IPC_CONNECTION_CLOSED`, `agent.stream.resync`, `overflowRescan`, and `64 KiB` max `P2` frame / `16 MiB` global `P2` ceiling across `API_SPECIFICATION.md`, `SYSTEM_ARCHITECTURE.md`, and `IMPLEMENTATION_ROADMAP.md`.
   - Verified every server-push notification in `API_SPECIFICATION.md` §3.6 (`L253-263`) carries an explicit priority tag (`P1` or `P2`) and `workspaceId` field, and zero unbounded queues remain.
2. **Obsolete Terms & Split-Truth Scan** (`Select-String` across non-audit `docs/**/*.md`):
   - `host.secret.get|host.dialog.openFolder|secret_vault_blobs|length-prefixed|stdin/env|vault metadata`: **`0` matches**.
3. **Outdated Agent Status Enum Scan** (`Select-String -CaseSensitive` across non-audit `docs/**/*.md`):
   - `` `running` `` or uppercase status identifiers: **`1` match total**, strictly an ASCII UI mockup label (`UI_UX_SPECIFICATION.md:73`: `[Status: EXECUTING | Step 3/7]`). **`0`** mismatches in API/DB/Security/System/Roadmap specs.
4. **Single Vault Truth Scan**: `vault.json` cited consistently (`8` matches) across `SECURITY_ARCHITECTURE.md`, `SYSTEM_ARCHITECTURE.md`, `ARCHITECTURE_DECISIONS.md`, `API_SPECIFICATION.md`, and `DATABASE_DESIGN.md`.
5. **`node-pty` API Verification (`search_web`)**: Confirmed `IPty` exposes `pause()`/`resume()` and `handleFlowControl` (throttling Node ConPTY stream reading without suspending the underlying Windows OS process), reflected accurately in `API_SPECIFICATION.md` §3.1 and `SYSTEM_ARCHITECTURE.md` §3.8.
6. **Wave 1–4 Non-Interference Scan**: Confirmed `chunks_fts` `content_rowid='id'` (`DATABASE_DESIGN.md:381`), `audit_logs` (`328`), `checkpoint_files` (`278`), `compaction_snapshots` (not yet added), `fallback_profile_id` (not yet added), and `TECH_STACK.md` (`AUD-001`) remain unmodified.
7. **Link & Hygiene Check**: `0` broken relative `.md` links across `docs/`; `0` code files created.

---

## 5. Remaining Unresolved Issues (Non-Blocking for Phase 0)

1. **Wave 1 Architecture Blockers (Mandatory Before Phase 1)**: `AUD-001` (`ADR-001` bundled `node.exe` vs `ELECTRON_RUN_AS_NODE=1` + `@electron/rebuild` — also governs compiling the native Win32 `CreateNamedPipeW` N-API helper from `ADR-003`), `AUD-002`, `AUD-004` (`chunks_fts` FTS5 fix), `AUD-005` (`UNIQUE(thread_id, seq)`, `compaction_snapshots`, boot-recovery `tool_result` synthesis), `AUD-014` (Windows shell normalization & Job Objects), `AUD-016` (`audit_logs` `run_id`/`approval_id`), `AUD-018`, `AUD-019`.
2. **Waves 2–4 Architecture Items (Mandatory Before Target Phases 2–8)**: `AUD-009`, `AUD-010`, `AUD-011`, `AUD-012`, `AUD-013`, `AUD-015`, `AUD-020`, `AUD-021` (`AppProtocolHandler`), `AUD-022`, `AUD-023`, `AUD-025`, `AUD-026`.
3. **Executable Verification Pending Implementation**: `P0-RESP` reservation & deterministic `-32007` teardown (`Phase 1`), `IPty.pause()`/`resume()` Windows 11 ConPTY flood & `< 100 ms` `P0-RESP`/`P0-CTRL` preemption (`Phase 2`), native Win32 `CreateNamedPipeW` DACL enforcement (`Phase 1`), and `packages/protocol` Zod schema tests (`Phase 0`).

---

## 6. Phase 0 Readiness Verdict

**GO FOR PHASE 0 (`READY FOR MONOREPO SCAFFOLD & packages/protocol`).**  
See [PHASE_0_ARCHITECTURE_READINESS.md](./PHASE_0_ARCHITECTURE_READINESS.md) for the formal Phase 0 readiness gate sign-off.
