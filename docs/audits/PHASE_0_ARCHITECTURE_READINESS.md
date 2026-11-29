# PHASE_0_ARCHITECTURE_READINESS.md — Historical Pre-Implementation Phase 0 Freeze Gate

*(Historical Pre-Phase-0 Snapshot dated 2026-11-30 prior to Phase 0 execution. Subsequent implementation and Wave 1 remediation are tracked in [PHASE_0_IMPLEMENTATION_REPORT.md](./PHASE_0_IMPLEMENTATION_REPORT.md) and [WAVE_1_DOCUMENTATION_REMEDIATION_REPORT.md](./WAVE_1_DOCUMENTATION_REMEDIATION_REPORT.md).)*

**Assessment Date**: 2026-11-30  
**Scope**: Phase 0 Readiness (`pnpm` + Turborepo monorepo scaffold, strict TS/ESLint boundaries, `packages/protocol` Zod contracts)  
**Location Note**: Placed under `docs/audits/` per [DOCUMENTATION_RULES.md](../governance/DOCUMENTATION_RULES.md)  

---

## 1. Final Wave 0 Status *(Pre-Implementation Snapshot)*

**Wave 0 Status: COMPLETE.**  
All Pre-Phase-0 remediation items defined in [FORGE_ARCHITECTURE_REMEDIATION_PLAN.md](./FORGE_ARCHITECTURE_REMEDIATION_PLAN.md) §6—plus all residual consistency and IPC queue/backpressure hardening requirements—were resolved, cross-checked, and documented in [WAVE_0_REMEDIATION_REPORT.md](./WAVE_0_REMEDIATION_REPORT.md). **At the time of this pre-implementation freeze gate (before Phase 0 began)**, zero application code or monorepo files had yet been created, and Waves 1–4 items remained staged for post-Phase-0 remediation. *(Subsequent Phase 0 deliverables are documented in [PHASE_0_IMPLEMENTATION_REPORT.md](./PHASE_0_IMPLEMENTATION_REPORT.md).)*

---

## 2. All Resolved Phase 0 Blockers

| Blocker | Core Architectural Guarantee Locked | Authoritative Spec References |
| :--- | :--- | :--- |
| **`AUD-008` — Transport, Framing, IDs & Backpressure** | Canonical UTF-8 NDJSON (`\n`, `16 MiB` `maxFrameBytes`); `c2d:`/`d2h:` request ID namespaces; `$/cancelRequest` (`32`-slot reserve + sender-queue pruning); `session.subscribe` + `workspaceId` on all workspace notifications; `workspace.close`; bidirectional 4-lane priority queues (`P0-RESP` `128`-slot/`16 MiB` reserved response lane with deterministic `-32007 IPC_CONNECTION_CLOSED` teardown on exhaustion/stall, `-32006 IPC_BACKPRESSURE_OVERFLOW` on `P0-CTRL`/`P1` cap overflow, `P0-CTRL` `256`/`8 MiB` with `16:1` `P1` weighted fairness, `P1` `256`/`24 MiB`, and `P2` `16 MiB` aggregate / `64 KiB` max frame across bounded `terminal.data`, `agent.message.delta`, `workspace.fs.changed`, and `workspace.index.progress` with explicit resync protocols); verified `node-pty` `IPty.pause()`/`resume()` semantics. | [API_SPECIFICATION.md](../specs/API_SPECIFICATION.md) §1, §3.1, §3.6, §3.7; [SYSTEM_ARCHITECTURE.md](../architecture/SYSTEM_ARCHITECTURE.md) §3.3, §3.8 |
| **`AUD-017` — Unified Enums & Serialization** | Canonical `AgentRunStatusSchema` (`10` lowercase states), `ACTIVE_RECOVERY_RUN_STATUSES`, `MessageRoleSchema` (`'user'|'assistant'|'system'|'tool'|'compaction_summary'`), `MessageContentBlockSchema`, `MessageDto`, and matching SQLite `CHECK` constraints (`'running'` and backend uppercase drift eliminated). | [API_SPECIFICATION.md](../specs/API_SPECIFICATION.md) §3.2; [DATABASE_DESIGN.md](../specs/DATABASE_DESIGN.md) §3.1, §3.2; [PRODUCT_REQUIREMENTS.md](../product/PRODUCT_REQUIREMENTS.md) `FR-MGR-01` |
| **`AUD-003` — Single-Truth Secret Vault & Protocol** | Electron Main (`VaultService`) exclusively owns `%APPDATA%/ForgeIDE/state/vault.json` encrypted via OS `safeStorage` (`secret_vault_blobs` removed from `global.db`, `vault metadata` removed from Layer 1); daemon resolves keys strictly in-memory via `ISecretResolver` (`host.secret.resolve`, removing obsolete `host.secret.get`) and purges immediately on `vault.secretChanged`. | [API_SPECIFICATION.md](../specs/API_SPECIFICATION.md) §2, §3.4, §3.5; [SYSTEM_ARCHITECTURE.md](../architecture/SYSTEM_ARCHITECTURE.md) §2, §3.1, §3.5, §3.11; [SECURITY_ARCHITECTURE.md](../architecture/SECURITY_ARCHITECTURE.md) §6; [DATABASE_DESIGN.md](../specs/DATABASE_DESIGN.md) §1, §2 |
| **`AUD-006` & `AUD-007` — Pipe Security & `stdin` Auth** | `apps/desktop` generates `\\.\pipe\forge-ide-<mainPid>-<128bitHex>` + 256-bit `authToken` and delivers `{ pipePath, authToken }` exclusively via anonymous `stdin` JSON line (`FORGE_DAEMON_TOKEN` prohibited in `env`); Windows Named Pipe MUST bind via native Win32 `CreateNamedPipeW` (`FILE_FLAG_FIRST_PIPE_INSTANCE`, `PIPE_REJECT_REMOTE_CLIENTS`, current-User-SID DACL; POSIX `0700`/`0600` UDS); `auth.hello` enforces `crypto.timingSafeEqual` + HMAC `serverProof` (`3000 ms` timeout). | [SECURITY_ARCHITECTURE.md](../architecture/SECURITY_ARCHITECTURE.md) §3, §5.3; [ARCHITECTURE_DECISIONS.md](../governance/ARCHITECTURE_DECISIONS.md) `ADR-003`; [API_SPECIFICATION.md](../specs/API_SPECIFICATION.md) §3.1 |
| **`AUD-016` & `AUD-005` — Phase 0/1 Slice & DTO Parity** | Phase-Staged RPC Catalog separates Phase 0/1 contracts (`auth.hello`, `$/cancelRequest`, `session.subscribe`, `workspace.*`, `audit.list`, `terminal.list`, `terminal.killCommand`, `settings.*`, `vault.secretChanged`, `host.secret.resolve`) from Phases 2–8; `AgentRunDto` / `agent_runs` include `previousStatus`/`previous_status` and `activePlanStepId`/`active_plan_step_id`; obsolete `host.dialog.openFolder` removed from `IDesktopHostBridge`. | [API_SPECIFICATION.md](../specs/API_SPECIFICATION.md) §3.2–3.5; [DATABASE_DESIGN.md](../specs/DATABASE_DESIGN.md) §3.1; [SYSTEM_ARCHITECTURE.md](../architecture/SYSTEM_ARCHITECTURE.md) §3.1; [IMPLEMENTATION_ROADMAP.md](../roadmap/IMPLEMENTATION_ROADMAP.md) |

---

## 3. Remaining Deferred Wave 1–4 Items (Tracked Outside Phase 0)

| Wave | Target Phase Gate | Deferred Findings |
| :--- | :--- | :--- |
| **Wave 1** | **Mandatory Before Phase 1** (`core-persistence`, `core-security`, `apps/daemon`) | `AUD-001` (`ADR-001` bundled `node.exe` vs `ELECTRON_RUN_AS_NODE=1` + `@electron/rebuild` & Win32 N-API helper build), `AUD-002` (protected build/script manifests), `AUD-004` (`chunks_fts` FTS5 DDL fix), `AUD-005` (full crash recovery: `UNIQUE(thread_id, seq)`, `compaction_snapshots`, orphaned `tool_use` synthetic `tool_result`), `AUD-014` (Windows PowerShell/cmd normalization & Job Objects), `AUD-016` (`audit_logs` `run_id`/`approval_id`), `AUD-018` (`model_profiles` fallbacks/roles), `AUD-019` (UUID `workspace.id`). |
| **Wave 2** | **Mandatory Before Phase 2** (`apps/desktop`, `apps/ui`, `core-workspace`, `core-terminal`) | `AUD-009` (`RENDERER_RPC_ALLOWLIST` & `workspace.open` folder grants), `AUD-012` (dirty-buffer sync & atomic writes), `AUD-015` (`IDesktopHostBridge` Phase 2 plumbing & `FR-AGT-02` priority alignment), `AUD-021` (`AppProtocolHandler`), `AUD-023` (`owner='agent'` PTY write lock), `AUD-025` (Electron ESM/CJS preload bundler), `AUD-026` (titlebar shortcut consistency). |
| **Wave 3** | **Mandatory Before Phase 3 / 4** (`core-models`, `core-agent`, `AgentManager`, `Artifacts`) | `AUD-013` (`IModelProvider` `CanonicalMessage`/`countTokens`/`listModels`/thought signatures/OpenAI Responses API lock), `AUD-012` (CheckpointService two-phase commit), `AUD-015` (Settings UI), `AUD-016` (`usage.*`, `plan.get`, `models.*Profiles`), `AUD-021`/`AUD-026` (`forge-artifact://` & `file://` link handler). |
| **Wave 4** | **Mandatory Before Phase 6 / 7 / 8** (`Browser`, `Worktrees`, `MCP/Packaging`) | Phase 6: `AUD-011`, `AUD-020`, `AUD-022`; Phase 7: `AUD-010`; Phase 8: `AUD-016` (`mcp.*`/`extensions.*`) & `AUD-022` installer checks. |

---

## 4. Cross-Document Validation Summary *(Static Consistency Checks)*

- **Obsolete / Contradictory Terminology**: `0` occurrences of `host.secret.get`, `host.dialog.openFolder`, `secret_vault_blobs`, `length-prefixed`, `stdin/env`, or `vault metadata` across all non-audit documentation.
- **IPC Queue & Notification Completeness**: `100%` of server-push notifications in [API_SPECIFICATION.md](../specs/API_SPECIFICATION.md) §3.6 carry explicit `P1`/`P2` lane tags and `workspaceId`; zero unbounded outbound queues exist in either `c2d` or `d2h` direction.
- **Status & Role Enum Parity**: `0` backend/protocol mismatches (`AgentRunStatus` + `MessageRole` + SQLite `CHECK` constraints synchronized).
- **Documentation Hygiene & Link Integrity *(At Gate Date)***: `0` broken relative `.md` links across `docs/`; `0` code files created prior to Phase 0; all project `.md` files stored inside categorized `docs/` subfolders per [DOCUMENTATION_RULES.md](../governance/DOCUMENTATION_RULES.md). *(Post-Phase-0 implementation artifacts are tracked in [PHASE_0_IMPLEMENTATION_REPORT.md](./PHASE_0_IMPLEMENTATION_REPORT.md).)*
- **Executable Verification Boundary *(At Gate Date)***: Static doc checks passed cleanly prior to Phase 0; runtime protocol Zod schema tests later executed in Phase 0 ([PHASE_0_IMPLEMENTATION_REPORT.md](./PHASE_0_IMPLEMENTATION_REPORT.md)), while runtime daemon, ConPTY, Win32 DACL, and Electron tests remain executable gates for Phases 1–2.

---

## 5. Explicit Phase 0 Verdict

### **VERDICT: GO FOR PHASE 0**

The architecture contracts for **Phase 0** (`pnpm` workspace + Turborepo scaffold, strict TS/ESLint acyclic module boundaries, and `packages/protocol` Zod contracts) were frozen, internally consistent, and approved for Phase 0 at the time of this snapshot. **Do not begin Phase 1 implementation until Wave 1 documentation remediation (`AUD-001`, `AUD-002`, `AUD-004`, `AUD-005` DDL/recovery, `AUD-014`, `AUD-016` `audit_logs`, `AUD-018`, `AUD-019`) is executed and verified in [WAVE_1_DOCUMENTATION_REMEDIATION_REPORT.md](./WAVE_1_DOCUMENTATION_REMEDIATION_REPORT.md).**
