# PHASE_0_IMPLEMENTATION_REPORT.md — Phase 0 Implementation & Review Correction Report

**Date**: 2026-11-30  
**Phase**: Phase 0 (`Monorepo Scaffold, Protocol Contracts & Quality Gates`)  
**Repository State Inspected**: `main` branch (`b0cbbba` → `4523f15` → `9a0ef57` + current review-correction pass restoring Markdown tracking and separating `-32006`/`-32007`)  
**Canonical Location**: Stored at `docs/audits/PHASE_0_IMPLEMENTATION_REPORT.md` (rather than repo-root `audits/PHASE_0_IMPLEMENTATION_REPORT.md`) per binding [DOCUMENTATION_RULES.md](../governance/DOCUMENTATION_RULES.md) and `.agents/rules/documentation-structure.md`, enforced automatically by `scripts/check-docs-rules.mjs`.

---

## 1. Review Corrections Applied on Top of `main`

This correction pass resolves all findings raised during the independent Phase 0 review without rewriting Git history or starting Wave 1 / Phase 1:

1. **Git Ignore Policy (`.gitignore`)**: Removed the broad `*.md` exclusion so all architecture specifications, governance rules (`.agents/rules/documentation-structure.md`), and audit/implementation reports (`docs/audits/PHASE_0_IMPLEMENTATION_REPORT.md`) are re-tracked and maintained in Git, while keeping generated/sensitive files ignored (`node_modules/`, `dist/`, `coverage/`, `*.tsbuildinfo`, `.turbo/`, `*.log`, `.DS_Store`, `Thumbs.db`, `.env`, `.env.*`, `!.env.example`, `*.db`, `*.db-wal`, `*.db-shm`, `vault.json`).
2. **Distinct IPC Error Codes (`packages/protocol/src/errors.ts`)**: Separated `RPC_ERROR_CODES.IPC_BACKPRESSURE_OVERFLOW` (`-32006`) from `RPC_ERROR_CODES.IPC_CONNECTION_CLOSED` (`-32007`), added `-32007` to `RpcErrorCodeSchema`, enforced valid code + non-empty message checks inside `ProtocolError` and `serializeProtocolError` (including safe non-empty fallback for `new Error('')` and invalid error payloads), and synchronized [API_SPECIFICATION.md](../specs/API_SPECIFICATION.md), [IMPLEMENTATION_ROADMAP.md](../roadmap/IMPLEMENTATION_ROADMAP.md), [PHASE_0_ARCHITECTURE_READINESS.md](./PHASE_0_ARCHITECTURE_READINESS.md), and [WAVE_0_REMEDIATION_REPORT.md](./WAVE_0_REMEDIATION_REPORT.md).
3. **Test Accuracy & Negative Error-Code Tests (`packages/protocol/tests/envelope.test.ts`, `rpc-and-notifications.test.ts`)**: Added positive and negative assertions verifying `-32006` vs `-32007` uniqueness, rejection of undocumented numeric/string/null codes by `RpcErrorCodeSchema` and `JsonRpcErrorObjectSchema`, `RangeError` rejection of invalid `ProtocolError` arguments, distinct `serializeProtocolError` output for `-32006` and `-32007`, and non-empty message preservation on empty `Error` instances. Test reporting below explicitly separates schema, serialization, constant/configuration, and runtime transport coverage (`0` runtime transport tests in Phase 0).

---

## 2. Repository Structure & Package Scaffolds

### 2.1 Tracked Workspace Layout

```text
.
├── .agents/rules/documentation-structure.md
├── .gitignore
├── .prettierignore
├── .prettierrc
├── apps/
│   ├── daemon/                (package.json, tsconfig.json, src/index.ts — PLACEHOLDER SCAFFOLD ONLY)
│   ├── desktop/               (package.json, tsconfig.json, src/index.ts — PLACEHOLDER SCAFFOLD ONLY)
│   └── ui/                    (package.json, tsconfig.json, src/index.ts — PLACEHOLDER SCAFFOLD ONLY)
├── docs/
│   ├── README.md
│   ├── architecture.zip       (pre-existing archive preserved inside docs/)
│   ├── architecture/          (SECURITY_ARCHITECTURE.md, SYSTEM_ARCHITECTURE.md, TECH_STACK.md)
│   ├── audits/                (FORGE_ARCHITECTURE_AUDIT.md, FORGE_ARCHITECTURE_REMEDIATION_PLAN.md,
│   │                           PHASE_0_ARCHITECTURE_READINESS.md, PHASE_0_IMPLEMENTATION_REPORT.md,
│   │                           WAVE_0_REMEDIATION_REPORT.md)
│   ├── governance/            (ARCHITECTURE_DECISIONS.md, DOCUMENTATION_RULES.md, PROJECT_CONTEXT.md)
│   ├── product/               (PRODUCT_REQUIREMENTS.md, UI_UX_SPECIFICATION.md)
│   ├── roadmap/               (IMPLEMENTATION_ROADMAP.md)
│   └── specs/                 (API_SPECIFICATION.md, DATABASE_DESIGN.md)
├── packages/
│   ├── protocol/              (REAL PHASE 0 IMPLEMENTATION: 8 src/*.ts files + 3 tests/*.ts files)
│   ├── core-persistence/      (package.json, tsconfig.json, src/index.ts — PLACEHOLDER SCAFFOLD ONLY)
│   ├── core-security/         (package.json, tsconfig.json, src/index.ts — PLACEHOLDER SCAFFOLD ONLY)
│   ├── core-models/           (package.json, tsconfig.json, src/index.ts — PLACEHOLDER SCAFFOLD ONLY)
│   ├── core-workspace/        (package.json, tsconfig.json, src/index.ts — PLACEHOLDER SCAFFOLD ONLY)
│   ├── core-terminal/         (package.json, tsconfig.json, src/index.ts — PLACEHOLDER SCAFFOLD ONLY)
│   ├── core-browser/          (package.json, tsconfig.json, src/index.ts — PLACEHOLDER SCAFFOLD ONLY)
│   ├── core-tools/            (package.json, tsconfig.json, src/index.ts — PLACEHOLDER SCAFFOLD ONLY)
│   ├── core-agent/            (package.json, tsconfig.json, src/index.ts — PLACEHOLDER SCAFFOLD ONLY)
│   └── extension-host/        (package.json, tsconfig.json, src/index.ts — PLACEHOLDER SCAFFOLD ONLY)
├── scripts/
│   ├── check-architecture-boundaries.mjs
│   └── check-docs-rules.mjs
├── tests/
│   └── architecture-smoke.test.ts
├── eslint.config.mjs
├── package.json
├── pnpm-lock.yaml
├── pnpm-workspace.yaml
├── tsconfig.base.json
├── tsconfig.eslint.json
├── tsconfig.json
├── turbo.json
└── vitest.config.ts
```

### 2.2 Workspace Package Inventory & Implementation Status

> **Placeholder Scaffolding Notice**: Aside from `@forge/protocol`, all `12` workspace packages/apps (`packages/core-*`, `packages/extension-host`, `apps/daemon`, `apps/desktop`, `apps/ui`) are **minimal TypeScript placeholder scaffolds only**. Each scaffold exports static metadata constants (`PACKAGE_ID` or `APP_ID`, `ARCHITECTURE_LAYER`, `TARGET_PROTOCOL_VERSION`, plus `VERIFIED_DEPENDENCY_PROTOCOL` in `@forge/core-security`) to prove project-reference builds and ESLint layer policies; **none contain functional runtime implementations**.

| Layer | Package | Path | Status | `@forge/*` Dependencies (`package.json`) | Actual Exports in `src/index.ts` |
| :---: | :--- | :--- | :--- | :--- | :--- |
| **0** | `@forge/protocol` | `packages/protocol` | **Implemented (Contracts)** | *(none; `zod@^4.6.7`)* | Re-exports `constants`, `errors`, `envelope`, `models`, `auth`, `notifications`, `rpc-phase0-1` |
| **1** | `@forge/core-persistence` | `packages/core-persistence` | **Placeholder Scaffold** | `@forge/protocol` | `PACKAGE_ID`, `ARCHITECTURE_LAYER = 1`, `TARGET_PROTOCOL_VERSION` |
| **1** | `@forge/core-security` | `packages/core-security` | **Placeholder Scaffold** | `@forge/protocol`, `@forge/core-persistence` | `PACKAGE_ID`, `ARCHITECTURE_LAYER = 1`, `TARGET_PROTOCOL_VERSION`, `VERIFIED_DEPENDENCY_PROTOCOL` |
| **1** | `@forge/core-models` | `packages/core-models` | **Placeholder Scaffold** | `@forge/protocol`, `@forge/core-persistence`, `@forge/core-security` | `PACKAGE_ID`, `ARCHITECTURE_LAYER = 1`, `TARGET_PROTOCOL_VERSION` |
| **2** | `@forge/core-workspace` | `packages/core-workspace` | **Placeholder Scaffold** | `@forge/protocol`, `@forge/core-persistence`, `@forge/core-security`, `@forge/core-models` | `PACKAGE_ID`, `ARCHITECTURE_LAYER = 2`, `TARGET_PROTOCOL_VERSION` |
| **2** | `@forge/core-terminal` | `packages/core-terminal` | **Placeholder Scaffold** | `@forge/protocol`, `@forge/core-persistence`, `@forge/core-security` | `PACKAGE_ID`, `ARCHITECTURE_LAYER = 2`, `TARGET_PROTOCOL_VERSION` |
| **2** | `@forge/core-browser` | `packages/core-browser` | **Placeholder Scaffold** | `@forge/protocol`, `@forge/core-persistence`, `@forge/core-security` | `PACKAGE_ID`, `ARCHITECTURE_LAYER = 2`, `TARGET_PROTOCOL_VERSION` |
| **3** | `@forge/core-tools` | `packages/core-tools` | **Placeholder Scaffold** | `@forge/protocol`, `@forge/core-persistence`, `@forge/core-security`, `@forge/core-workspace`, `@forge/core-terminal`, `@forge/core-browser` | `PACKAGE_ID`, `ARCHITECTURE_LAYER = 3`, `TARGET_PROTOCOL_VERSION` |
| **4** | `@forge/core-agent` | `packages/core-agent` | **Placeholder Scaffold** | `@forge/protocol`, `@forge/core-persistence`, `@forge/core-security`, `@forge/core-models`, `@forge/core-workspace`, `@forge/core-tools` | `PACKAGE_ID`, `ARCHITECTURE_LAYER = 4`, `TARGET_PROTOCOL_VERSION` |
| **4** | `@forge/extension-host` | `packages/extension-host` | **Placeholder Scaffold** | `@forge/protocol`, `@forge/core-persistence`, `@forge/core-security` | `PACKAGE_ID`, `ARCHITECTURE_LAYER = 4`, `TARGET_PROTOCOL_VERSION` |
| **5** | `@forge/daemon` | `apps/daemon` | **Placeholder Scaffold** | All `10` packages under `packages/*` | `APP_ID`, `ARCHITECTURE_LAYER = 5`, `TARGET_PROTOCOL_VERSION` |
| **5** | `@forge/desktop` | `apps/desktop` | **Placeholder Scaffold** | `@forge/protocol` | `APP_ID`, `ARCHITECTURE_LAYER = 5`, `TARGET_PROTOCOL_VERSION` |
| **5** | `@forge/ui` | `apps/ui` | **Placeholder Scaffold** | `@forge/protocol` | `APP_ID`, `ARCHITECTURE_LAYER = 5`, `TARGET_PROTOCOL_VERSION` |

---

## 3. Actual Protocol Implementation (`packages/protocol`)

`packages/protocol/src/index.ts` exports `85` runtime values/schemas/helpers alongside inferred TypeScript types across `7` implementation modules:

1. **`src/constants.ts`**: Defines numeric bounds (`PROTOCOL_VERSION = 1`, `MAX_NDJSON_FRAME_BYTES = 16 MiB`, `MAX_P2_FRAME_BYTES = 64 KiB`, `MAX_SCREENSHOT_PNG_BYTES = 8 MiB`, `MAX_INBOUND_IN_FLIGHT = 128`, `MAX_C2D_OUTBOUND_IN_FLIGHT = 64`, `MAX_D2H_OUTBOUND_IN_FLIGHT = 32`, `RESERVED_INBOUND_D2H_SLOTS = 32`, `AUTH_HANDSHAKE_TIMEOUT_MS = 3_000`, `IPC_WRITE_STALL_TIMEOUT_MS = 10_000`), `IpcPriorityLaneSchema`, `P2EventCategorySchema`, `P2_SHEDDING_ORDER`, and `IPC_LANE_LIMITS` constant objects. *(No queue scheduler or backpressure runtime exists yet — these are static constants/schemas only.)*
2. **`src/errors.ts`**: Defines distinct `RPC_ERROR_CODES` (`-32600`, `-32602`, `-32603`, `-32800`, `-32001`..`-32005`, `IPC_BACKPRESSURE_OVERFLOW = -32006`, `IPC_CONNECTION_CLOSED = -32007`), `RpcErrorCodeSchema`, `JsonRpcErrorObjectSchema`, `ProtocolError` (validating supported codes and non-whitespace messages on construction), and `serializeProtocolError` (handling `ProtocolError`, `z.ZodError`, `Error` including empty-message fallback, and non-`Error` values).
3. **`src/envelope.ts`**: Defines `C2dRequestIdSchema` (`c2d:<id>`), `D2hRequestIdSchema` (`d2h:<id>`), `RpcRequestIdSchema`, helper formatters/type guards, `.strict()` JSON-RPC 2.0 schemas (`JsonRpcRequestSchema`, `JsonRpcSuccessResponseSchema`, `JsonRpcErrorResponseSchema`, `JsonRpcResponseSchema`, `JsonRpcNotificationSchema`, `JsonRpcEnvelopeSchema`), `CANCEL_REQUEST_METHOD` (`'$/cancelRequest'`), `CancelRequestParamsSchema`, `CancelRequestNotificationSchema`, and synchronous NDJSON string framing helpers (`utf8ByteLength`, `validateNdjsonFrameBytes`, `parseNdjsonFrame`, `serializeNdjsonFrame`).
4. **`src/models.ts`**: Defines canonical `AgentRunStatusSchema` (`10` lowercase states), `ACTIVE_RECOVERY_RUN_STATUSES`, `AgentRunRoleSchema`, `IsolationModeSchema`, `MessageRoleSchema` (`user`, `assistant`, `system`, `tool`, `compaction_summary`), `MessageContentBlockSchema`, `MessageDtoSchema`, and `AgentRunDtoSchema` (including `previousStatus` and `activePlanStepId`).
5. **`src/auth.ts`**: Defines `StdinDaemonBootstrapSchema`, `AuthHelloParamsSchema`, `AuthHelloResultSchema`, `SessionSubscribeParamsSchema`, and `SessionSubscribeResultSchema`.
6. **`src/notifications.ts`**: Defines `ServerPushNotificationSchema` and `NOTIFICATION_PRIORITY_LANE` across all `12` workspace-scoped daemon push methods (`agent.run.status`, `agent.message.delta`, `agent.stream.resync`, `agent.tool.event`, `plan.updated`, `approval.requested`, `artifact.created`, `terminal.data`, `terminal.exit`, `workspace.fs.changed`, `workspace.index.progress`, `browser.event`), assigning `P1`/`P2` lane metadata and requiring `workspaceId`.
7. **`src/rpc-phase0-1.ts`**: Defines `PHASE_0_1_RPC_CONTRACTS` across all `13` foundational Phase 0/1 entries (`auth.hello`, `$/cancelRequest`, `session.subscribe`, `workspace.open`, `workspace.close`, `workspace.listRecent`, `audit.list`, `terminal.list`, `terminal.killCommand`, `settings.get`, `settings.update`, `vault.secretChanged`, `host.secret.resolve`), `PHASE_STAGED_RPC_CATALOG`, `RENDERER_BLOCKED_METHOD_PREFIXES`, and `isRendererRpcMethodAllowed`.

---

## 4. Configuration & Enforcement Scripts

- **Workspace & Build**: `package.json`, `pnpm-workspace.yaml` (`apps/*`, `packages/*`), `pnpm-lock.yaml`, `turbo.json` (`build`, `typecheck`, `lint`, `test`, `clean` tasks with `^build` dependency ordering).
- **TypeScript**: `tsconfig.base.json` (`ES2023`, `NodeNext`, `strict`, `noUncheckedIndexedAccess`, `exactOptionalPropertyTypes`, `noImplicitOverride`, `noFallthroughCasesInSwitch`, `noImplicitReturns`, `verbatimModuleSyntax`, `isolatedModules`, `composite`, `declaration`), root `tsconfig.json` (project references to all `13` packages/apps), and `tsconfig.eslint.json` (type-checked lint project covering `packages/*/src`, `packages/*/tests`, `apps/*/src`, `apps/*/tests`, `tests/`).
- **ESLint & Formatting**: `eslint.config.mjs` (`strictTypeChecked`, `@typescript-eslint/consistent-type-imports`, `import-x/no-cycle`, `boundaries/dependencies` with `default: 'disallow'` and `LAYER_POLICIES`, plus `disableTypeChecked` on `**/*.mjs` and `vitest.config.ts`), `.prettierrc`, `.prettierignore`.
- **Custom Enforcement Scripts**:
  - `scripts/check-architecture-boundaries.mjs`: Validates all `13` workspace manifests against `ALLOWED_WORKSPACE_DEPS` and runs DFS cycle detection across the `@forge/*` dependency graph.
  - `scripts/check-docs-rules.mjs`: Enforces [DOCUMENTATION_RULES.md](../governance/DOCUMENTATION_RULES.md) by failing if any `.md` file exists outside `docs/` (excluding `.agents/rules/*.md` and build/vendor dirs) and checking all relative `.md` links inside `docs/`.
- **Test Runner**: `vitest.config.ts` (`environment: 'node'`, matching `packages/*/tests/**/*.test.ts`, `apps/*/tests/**/*.test.ts`, `tests/**/*.test.ts`).

---

## 5. Actual Verification & Test Coverage Breakdown

### 5.1 Command Results Executed After Final Edits

| Command | Actual Observed Result |
| :--- | :--- |
| `pnpm typecheck` | Exited `0` — Turborepo `typecheck` passed across `23` tasks + root `tsc -p tsconfig.eslint.json --noEmit` exited `0` |
| `pnpm lint` | Exited `0` — `eslint .` (`0` errors, `0` warnings); `check-architecture-boundaries.mjs` (`13 workspace packages, 0 violations, 0 cycles`); `check-docs-rules.mjs` (`17 docs checked, 0 misplaced .md files, 0 broken links`); `prettier --check .` (`All matched files use Prettier code style!`) |
| `pnpm test` (`vitest run`) | Exited `0` — `4` test files passed, `13` tests passed (`models.test.ts`: `3`, `envelope.test.ts`: `6`, `rpc-and-notifications.test.ts`: `3`, `architecture-smoke.test.ts`: `1`) |
| `pnpm build` | Exited `0` — Turborepo build passed across all `13` workspace packages |

### 5.2 Test Categorization (`4` Files / `13` Tests)

| Category | What Is Actually Tested | Where Verified |
| :--- | :--- | :--- |
| **Schema Validation** | `C2dRequestIdSchema`, `D2hRequestIdSchema`, `RpcRequestIdSchema`, `JsonRpcRequestSchema`, `JsonRpcResponseSchema`, `JsonRpcNotificationSchema`, `JsonRpcEnvelopeSchema`, `CancelRequestNotificationSchema`, `IpcPriorityLaneSchema`, `RpcErrorCodeSchema` (positive & invalid codes `-32000`/`-32008`/`-32099`/`0`/`500`/strings/`null`), `JsonRpcErrorObjectSchema` (invalid codes, empty message, extra keys), `AgentRunStatusSchema`, `MessageRoleSchema`, `MessageContentBlockSchema`, `MessageDtoSchema`, `AgentRunDtoSchema`, `StdinDaemonBootstrapSchema`, `AuthHelloParamsSchema`/`ResultSchema`, `SessionSubscribeParamsSchema`, `ServerPushNotificationSchema` (`12` methods + `workspaceId` requirement), `PHASE_0_1_RPC_CONTRACTS` sample schemas (`workspace.open`, `workspace.close`, `audit.list`, `settings.get`, `vault.secretChanged`, `host.secret.resolve`). | `packages/protocol/tests/envelope.test.ts`, `models.test.ts`, `rpc-and-notifications.test.ts` |
| **Serialization Validation** | `serializeNdjsonFrame` and `parseNdjsonFrame` round-trip, newline framing, embedded `\r`/`\n` rejection, empty frame / malformed JSON rejection, UTF-8 byte ceiling enforcement (`utf8ByteLength`), `ProtocolError` invalid-code / blank-message `RangeError` guards, and `serializeProtocolError` output for `-32006` (`IPC_BACKPRESSURE_OVERFLOW`), `-32007` (`IPC_CONNECTION_CLOSED`), `ZodError` (`-32602`), empty `new Error('')` (`'Internal protocol error'`), and non-empty `Error` (`-32603`). | `packages/protocol/tests/envelope.test.ts` |
| **Constant / Configuration Validation** | Uniqueness and exact values of `RPC_ERROR_CODES` (`-32006` vs `-32007`), `MAX_NDJSON_FRAME_BYTES`, `MAX_P2_FRAME_BYTES`, `IPC_LANE_LIMITS` sum check (`<= 16 MiB` global `P2` cap, `128` reserved `P0-RESP` slots), `ACTIVE_RECOVERY_RUN_STATUSES`, `NOTIFICATION_PRIORITY_LANE`, `isRendererRpcMethodAllowed`, and `TARGET_PROTOCOL_VERSION === PROTOCOL_VERSION` across all `12` scaffold packages. | `envelope.test.ts`, `models.test.ts`, `rpc-and-notifications.test.ts`, `tests/architecture-smoke.test.ts` |
| **Runtime Transport Behavior** | **None (`0` tests).** No live Named Pipe / UDS server, queue scheduler, `P0-RESP`/`P0-CTRL`/`P1`/`P2` preemption, queue backpressure shedding/coalescing, `$/cancelRequest` in-flight cancellation, `auth.hello` HMAC handshake execution, or socket teardown runs in Phase 0. | *Deferred to Phases 1–2* |

---

## 6. Known Limitations & Intentionally Deferred Functionality

### Known Limitations

1. **No Coverage Metrics Collected**: `@vitest/coverage-v8` / `@vitest/coverage-istanbul` is not installed, so statement/branch/line coverage percentages are not measured or reported.
2. **Unexercised Protocol Exports & Negative Script Tests**:
   - Several secondary Phase 0/1 Zod schemas compile under strict TypeScript without dedicated unit assertions yet: `SessionSubscribeResultSchema`, `WorkspaceSummarySchema` (standalone), `WorkspaceOpenResultSchema`, `WorkspaceListRecentParamsSchema`, `WorkspaceListRecentResultSchema`, `AuditEntrySchema`, `AuditListResultSchema`, `TerminalSessionSummarySchema`, `TerminalListParamsSchema`, `TerminalListResultSchema`, `TerminalKillCommandParamsSchema`, `SettingsResultSchema`, `SettingsUpdateParamsSchema`, `HostSecretResolveParamsSchema`, `OkResultSchema`, `CancelRequestParamsSchema`.
   - `serializeNdjsonFrame` frame-size overflow rejection and `serializeProtocolError` non-`Error` inputs are not directly exercised in unit tests yet.
   - `eslint.config.mjs`, `check-architecture-boundaries.mjs`, and `check-docs-rules.mjs` are verified against passing repo state, not negative violation fixture tests.

### Intentionally Deferred Functionality

- **Wave 1 Docs Gate (Required Before Phase 1)**: `AUD-001`, `AUD-002`, `AUD-004`, `AUD-005` crash-recovery DDL, `AUD-014`, `AUD-016` (`audit_logs`), `AUD-018`, `AUD-019` per [PHASE_0_ARCHITECTURE_READINESS.md](./PHASE_0_ARCHITECTURE_READINESS.md) §3.
- **Wave 2–4 & Phases 1–8 Runtime**: All functional implementations across SQLite (`core-persistence`), security & Win32 Named Pipe `CreateNamedPipeW` / `stdin` auth / queue scheduler (`core-security`, `apps/daemon`), Electron `safeStorage` / `WebContentsView` / `RENDERER_RPC_ALLOWLIST` / React UI (`apps/desktop`, `apps/ui`), workspace/watcher/search/ConPTY (`core-workspace`, `core-terminal`), LLM adapters / tools / agent FSM / plans / checkpoints (`core-models`, `core-tools`, `core-agent`), AST+vector indexing, browser automation, `git worktree` orchestration, and MCP/`extension-host`.

---

## 7. Architecture Compliance Summary

- **Blocking Deviations**: **`0` (None)** — the previous `-32006` error-code collision is resolved (`-32006` = `IPC_BACKPRESSURE_OVERFLOW`, `-32007` = `IPC_CONNECTION_CLOSED`) and synchronized across code, tests, and specs.
- **Non-blocking**:
  - Report stored at `docs/audits/PHASE_0_IMPLEMENTATION_REPORT.md` instead of repo-root `audits/` per binding [DOCUMENTATION_RULES.md](../governance/DOCUMENTATION_RULES.md).
  - `C2dRequestIdSchema` / `D2hRequestIdSchema` accept `[A-Za-z0-9_-]+` (backward-compatible superset of numeric `<seq>`).
  - Pre-existing `docs/architecture.zip` preserved inside `docs/`.
- **Intentional Deferrals**: Placeholder-only scaffolds in `apps/*`, `packages/core-*`, and `packages/extension-host`; prefix-based `isRendererRpcMethodAllowed` until Wave 2 `AUD-009` allowlist; loose `z.record(z.string(), z.unknown())` envelopes for Waves 2–4 domain payloads; `tests/integration/` and `tests/e2e/` deferred until Phases 1–2.

---

## 8. Phase 0 Exit-Gate Checklist

| Exit Criterion ([IMPLEMENTATION_ROADMAP.md](../roadmap/IMPLEMENTATION_ROADMAP.md) & [PHASE_0_ARCHITECTURE_READINESS.md](./PHASE_0_ARCHITECTURE_READINESS.md)) | Status | Evidence |
| :--- | :---: | :--- |
| Monorepo root (`pnpm-workspace.yaml`, `turbo.json`, strict `tsconfig.base.json`) & all `13` workspace packages established | **PASS** | All `13` packages build (`pnpm build`) and typecheck (`pnpm typecheck`) |
| Acyclic dependency boundaries enforced (`eslint-plugin-boundaries`, `import-x/no-cycle`, manifest DAG checker) | **PASS** | `eslint .` (`0` errors) & `check-architecture-boundaries.mjs` (`13` packages, `0` violations, `0` cycles) |
| Documentation tracking & organization rules enforced | **PASS** | `*.md` removed from `.gitignore`; `check-docs-rules.mjs` (`17` docs checked, `0` misplaced `.md`, `0` broken links) |
| `packages/protocol` Zod contracts implemented & error codes separated cleanly | **PASS** | `85` runtime exports, `-32006` & `-32007` distinct and verified |
| Vitest unit suite executing and passing with honest scope reporting | **PASS** | `pnpm test`: `4` files, `13` tests passed (`0` runtime transport tests claimed) |
| Zero unintended Phase 1–8 implementations or secrets committed | **PASS** | Verified across workspace manifests, sources, and `.gitignore` |
