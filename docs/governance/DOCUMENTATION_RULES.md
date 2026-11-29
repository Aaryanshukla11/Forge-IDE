# DOCUMENTATION_RULES.md — Strict Markdown Organization Policy

## 1. Core Mandate

**Zero loose Markdown (`.md`) files are permitted in the repository root or inside application/package source directories.**  
Every project `.md` file MUST live inside `docs/` under the exact domain subfolder matching its purpose.

---

## 2. Approved Folder Taxonomy

| Folder | What Belongs Here | Current / Example Files |
| :--- | :--- | :--- |
| `docs/` | Master index hub only | `docs/README.md` |
| `docs/governance/` | Project identity, ADRs, engineering standards, documentation policies | `PROJECT_CONTEXT.md`, `ARCHITECTURE_DECISIONS.md`, `DOCUMENTATION_RULES.md` |
| `docs/product/` | Product requirements (PRDs), feature specs, UI/UX & interaction specs | `PRODUCT_REQUIREMENTS.md`, `UI_UX_SPECIFICATION.md` |
| `docs/architecture/` | System architecture, subsystem specs, tech stack evaluations, security design | `SYSTEM_ARCHITECTURE.md`, `TECH_STACK.md`, `SECURITY_ARCHITECTURE.md` |
| `docs/specs/` | Data models, SQL schemas, IPC/JSON-RPC/API contracts, MCP/tool schemas | `DATABASE_DESIGN.md`, `API_SPECIFICATION.md` |
| `docs/roadmap/` | Implementation roadmaps, phase trackers, development prompts (`docs/roadmap/prompts/`) | `IMPLEMENTATION_ROADMAP.md` |
| `docs/audits/` | Architecture audits, security reviews, QA/E2E verification reports, postmortems | `FORGE_ARCHITECTURE_AUDIT.md` |
| `docs/guides/` *(when needed)* | Developer setup, build/packaging runbooks, contributor guides | `LOCAL_DEV_SETUP.md`, `RELEASE_CHECKLIST.md` |

---

## 3. Strict Placement & Naming Rules

1. **No Root `.md` Clutter**: Do NOT place architecture docs, notes, plans, reports, or prompts in the workspace root (`./`).
2. **No Source-Tree `.md` Scattering**: Do NOT scatter `.md` design files inside `apps/*` or `packages/*`. All module specs belong in `docs/architecture/` or `docs/specs/`.
3. **Only Approved System Exemption**: Hidden AI-assistant rule configurations inside `.agents/rules/*.md` (used exclusively by the coding agent runtime to enforce workspace rules) are the sole non-`docs/` `.md` files permitted without explicit maintainer exception.
4. **Naming Convention**:
   - Canonical architectural/governance/spec/audit documents use `UPPER_SNAKE_CASE.md` (e.g., `PHASE_0_PROMPT.md`).
   - Only `docs/README.md` uses `README.md`.
5. **Mandatory Index Registration**: Whenever a new `.md` file is added, moved, or renamed under `docs/`, update `docs/README.md` in the same change.
6. **Link Integrity**: All cross-references between `.md` files must use valid relative paths (e.g., `../specs/API_SPECIFICATION.md`) verified before completing the task.

---

## 4. Automated Enforcement (Starting Phase 0)

Starting in Phase 0, the repository lint/CI pipeline must include a check failing any commit/PR that contains `.md` files outside `docs/**` (excluding `.agents/rules/**` and ignored directories like `node_modules/**`).
