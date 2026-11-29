---
trigger: always_on
description: Strict documentation organization rule requiring all project .md files to live in categorized subfolders under docs/
---

# Strict Markdown (`.md`) Organization Rule

1. **NEVER** create or leave loose `.md` files in the workspace root or inside `apps/*` / `packages/*`.
2. **EVERY** project `.md` file MUST be placed inside `docs/` under its matching subfolder:
   - `docs/governance/` — project context, ADRs, engineering/doc policies
   - `docs/product/` — product requirements, feature specs, UI/UX specs
   - `docs/architecture/` — system architecture, tech stack, security architecture
   - `docs/specs/` — database schemas, API/RPC/IPC/tool contracts
   - `docs/roadmap/` — implementation roadmap, phase trackers, development prompts (`docs/roadmap/prompts/`)
   - `docs/audits/` — architecture audits, QA/verification reports, remediation logs
   - `docs/guides/` — developer setup and release runbooks (when created)
   - `docs/README.md` — master documentation index
3. **Sole Exemption**: `.agents/rules/*.md` rule files (such as this file) used for workspace agent enforcement.
4. **Mandatory Hygiene**: Whenever adding, moving, or renaming any `.md` file, update `docs/README.md` and verify all relative `.md` links remain valid. Follow `docs/governance/DOCUMENTATION_RULES.md` strictly.
