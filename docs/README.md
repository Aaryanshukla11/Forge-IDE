# Forge IDE — Documentation Hub

All Markdown (`.md`) project documentation lives exclusively under `docs/` in categorized subdirectories governed by [DOCUMENTATION_RULES.md](./governance/DOCUMENTATION_RULES.md).

## Directory Structure

```text
docs/
├── README.md                              # Documentation hub & master index
├── governance/                            # Project context, ADRs, engineering & doc rules
│   ├── PROJECT_CONTEXT.md
│   ├── ARCHITECTURE_DECISIONS.md
│   └── DOCUMENTATION_RULES.md
├── product/                               # Requirements, user journeys, UI/UX design
│   ├── PRODUCT_REQUIREMENTS.md
│   └── UI_UX_SPECIFICATION.md
├── architecture/                          # System design, tech stack, security architecture
│   ├── SYSTEM_ARCHITECTURE.md
│   ├── TECH_STACK.md
│   └── SECURITY_ARCHITECTURE.md
├── specs/                                 # Database schemas & API/RPC/Tool contracts
│   ├── DATABASE_DESIGN.md
│   └── API_SPECIFICATION.md
├── roadmap/                               # Phased roadmap, milestones & future phase prompts
│   └── IMPLEMENTATION_ROADMAP.md
└── audits/                                # Consistency audits, test & verification reports
    ├── FORGE_ARCHITECTURE_AUDIT.md
    ├── FORGE_ARCHITECTURE_REMEDIATION_PLAN.md
    ├── WAVE_0_REMEDIATION_REPORT.md
    ├── PHASE_0_ARCHITECTURE_READINESS.md
    ├── PHASE_0_IMPLEMENTATION_REPORT.md
    └── WAVE_1_DOCUMENTATION_REMEDIATION_REPORT.md
```

## Quick Index

| Category | Document | Purpose |
| :--- | :--- | :--- |
| **Governance** | [PROJECT_CONTEXT.md](./governance/PROJECT_CONTEXT.md) | Standalone identity, verified environment baseline, governance rules |
| **Governance** | [ARCHITECTURE_DECISIONS.md](./governance/ARCHITECTURE_DECISIONS.md) | Binding ADRs (`ADR-001`–`ADR-010`) |
| **Governance** | [DOCUMENTATION_RULES.md](./governance/DOCUMENTATION_RULES.md) | Strict `.md` file placement, naming, link, and CI rules |
| **Product** | [PRODUCT_REQUIREMENTS.md](./product/PRODUCT_REQUIREMENTS.md) | Functional/non-functional requirements and user journeys |
| **Product** | [UI_UX_SPECIFICATION.md](./product/UI_UX_SPECIFICATION.md) | Workbench, Agent Manager, Integrated Browser, and state design |
| **Architecture** | [SYSTEM_ARCHITECTURE.md](./architecture/SYSTEM_ARCHITECTURE.md) | Process topology, DAG, and 8-part specifications for all 12 subsystems |
| **Architecture** | [TECH_STACK.md](./architecture/TECH_STACK.md) | Alternatives evaluation and authoritative stack choices |
| **Architecture** | [SECURITY_ARCHITECTURE.md](./architecture/SECURITY_ARCHITECTURE.md) | Threat model, sandboxing, command/path/browser guardrails, secrets |
| **Specifications** | [DATABASE_DESIGN.md](./specs/DATABASE_DESIGN.md) | `global.db` and `workspace.db` SQLite WAL/FTS5 schemas & retention |
| **Specifications** | [API_SPECIFICATION.md](./specs/API_SPECIFICATION.md) | IPC, JSON-RPC 2.0, Tools/MCP, and `IModelProvider` contracts |
| **Roadmap** | [IMPLEMENTATION_ROADMAP.md](./roadmap/IMPLEMENTATION_ROADMAP.md) | Phased build roadmap (Phases 0–8) and exit criteria |
| **Audits** | [FORGE_ARCHITECTURE_AUDIT.md](./audits/FORGE_ARCHITECTURE_AUDIT.md) | Cross-document audit (`26` findings) and pre-Phase-0 remediation checklist |
| **Audits** | [FORGE_ARCHITECTURE_REMEDIATION_PLAN.md](./audits/FORGE_ARCHITECTURE_REMEDIATION_PLAN.md) | Validated findings, rejected/downgraded items, dependency graph & exact patch plan |
| **Audits** | [WAVE_0_REMEDIATION_REPORT.md](./audits/WAVE_0_REMEDIATION_REPORT.md) | Wave 0 pre-Phase-0 contract changes, validation results, and Phase 0 Go verdict |
| **Audits** | [PHASE_0_ARCHITECTURE_READINESS.md](./audits/PHASE_0_ARCHITECTURE_READINESS.md) | Formal Phase 0 freeze gate: resolved blockers, deferred Waves 1–4, GO verdict |
| **Audits** | [PHASE_0_IMPLEMENTATION_REPORT.md](./audits/PHASE_0_IMPLEMENTATION_REPORT.md) | Phase 0 monorepo scaffold, protocol contracts, quality gates, and verification report |
| **Audits** | [WAVE_1_DOCUMENTATION_REMEDIATION_REPORT.md](./audits/WAVE_1_DOCUMENTATION_REMEDIATION_REPORT.md) | Wave 1 architecture documentation remediation (`AUD-001`, `AUD-002`, `AUD-004`, `AUD-005`, `AUD-014`, `AUD-016`, `AUD-018`, `AUD-019`) |
