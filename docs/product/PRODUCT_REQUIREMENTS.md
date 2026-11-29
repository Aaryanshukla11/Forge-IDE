# PRODUCT_REQUIREMENTS.md — Forge IDE

## 1. Product Vision & User Personas

Forge IDE empowers software engineers to collaborate with autonomous AI coding agents inside a cohesive desktop environment where **human control, code editing, terminal execution, planning, and live browser verification** coexist natively.

### Target Personas
- **Solo Builder / Full-Stack Developer**: Wants to delegate multi-file feature tasks, inspect live diffs/plans, run tests, and visually verify web UIs without context-switching across 5 tools.
- **Tech Lead / Senior Engineer**: Needs strict approval gates, auditable tool execution, isolated parallel agents (`git worktree`), and deterministic rollback when an agent goes off-track.
- **Local / Multi-Model Power User**: Switches dynamically between Frontier APIs (Claude, GPT, Gemini) and local inference (Ollama/LM Studio) per task role (e.g., frontier planner, fast local reviewer) while tracking exact token cost.

---

## 2. Functional Requirements (FR)

### 2.1 IDE Workbench (`FR-IDE`)
| ID | Requirement | Priority | Acceptance Criteria |
| :--- | :--- | :--- | :--- |
| `FR-IDE-01` | Workspace & Project Explorer | P0 | Open local folder; watch live FS changes (`@parcel/watcher`); create/rename/delete/duplicate files & folders; respect `.gitignore` visual dimming. |
| `FR-IDE-02` | Multi-Tab & Split Code Editor | P0 | Monaco Editor with syntax highlighting, multi-cursor, code folding, dirty indicators, horizontal/vertical split groups, drag/reorder tabs, auto-save option, LSP/TypeScript language intelligence. |
| `FR-IDE-03` | Cross-File Search & Replace | P0 | Streaming regex, case-sensitive, whole-word, include/exclude glob search powered by bundled `rg` with clickable line previews and workspace replace with undo support. |
| `FR-IDE-04` | Integrated Terminal | P0 | Multiple interactive shell tabs (`PowerShell`, `cmd`, `bash`/`zsh`) via `node-pty` + `xterm.js`; resize handling, scrollback, clear, kill, link click-to-open file:line. |
| `FR-IDE-05` | Git Source Control | P1 | Branch indicator/switcher, staged/unstaged/untracked diff viewer (Monaco diff editor), stage/unstage hunks/files, commit, discard, pull/push via real `git` CLI. |
| `FR-IDE-06` | Command Palette & Keybindings | P0 | `Ctrl+Shift+P` / `Ctrl+P` quick file open & action palette with fuzzy ranking and customizable keymap. |
| `FR-IDE-07` | Settings & Extensions Architecture | P1/P2 | Typed JSON-schema settings UI (User + Workspace scope); declarative Plugin/MCP extension host in later phase without core restarts. |

### 2.2 Agent Manager ("Mission Control") (`FR-MGR`)
| ID | Requirement | Priority | Acceptance Criteria |
| :--- | :--- | :--- | :--- |
| `FR-MGR-01` | Multi-Agent Lifecycle Management | P0 | Create named/typed agent runs, assign target workspace & model profile, view list grouped by workspace and state (`idle`, `planning`, `executing`, `awaiting_approval`, `verifying`, `paused`, `waiting_on_human`, `completed`, `failed`, `cancelled`). |
| `FR-MGR-02` | Parallel Agent Execution | P1 | Run ≥4 independent agents concurrently without UI freeze; enforce configurable concurrency cap and file-lock / `git worktree` conflict isolation. |
| `FR-MGR-03` | Interactive Run Controls | P0 | Pause (after current tool or immediate abort), Resume (from persisted checkpoint), Cancel (abort model stream + kill spawned child process tree), Retry failed step. |
| `FR-MGR-04` | Live Activity Stream & Timeline | P0 | Real-time streaming view of agent thoughts/messages, tool calls with exact arguments & outputs, file diff badges, terminal command cards, and browser screenshots. |
| `FR-MGR-05` | Agent Activity History | P0 | Persist full run history across app restarts in SQLite; allow inspecting past runs, artifacts, and token/cost totals. |

### 2.3 AI Agent Runtime (`FR-AGT`)
| ID | Requirement | Priority | Acceptance Criteria |
| :--- | :--- | :--- | :--- |
| `FR-AGT-01` | Autonomous Tool-Use Loop | P0 | Agent executes multi-step reason → tool call → observation → verify loops using real tool backends until goal verified or budget/halt triggered. |
| `FR-AGT-02` | Codebase Understanding | P0 | Agent queries symbol definitions, semantic/FTS5 index, `rg` search, directory trees, and line-ranged reads rather than dumping entire files blindly. |
| `FR-AGT-03` | Deterministic File Edits | P0 | Support whole-file create, targeted exact-match patch/unified diff edit, and multi-hunk edits with automatic pre-edit checkpoint capture and post-edit diagnostics check. |
| `FR-AGT-04` | Command & Test Execution | P0 | Agent executes builds, linters, and test runners via `TerminalManager`, captures exit code + bounded output, and diagnoses failures autonomously. |
| `FR-AGT-05` | Loop & Error Recovery | P0 | Detect repeated identical failing tool invocations (doom-loop guard), surface structured error feedback to agent, trigger plan revision or human escalation. |

### 2.4 Planning & Task Management (`FR-PLN`)
| ID | Requirement | Priority | Acceptance Criteria |
| :--- | :--- | :--- | :--- |
| `FR-PLN-01` | Structured Plan Generation | P0 | For non-trivial tasks, agent generates a persisted Plan containing ordered steps, dependencies (`depends_on`), expected files, and verification criteria. |
| `FR-PLN-02` | Plan Approval Mode | P0 | Configurable "Plan Before Execute" mode pauses before mutating files until user clicks **Approve** or submits feedback requesting plan revision. |
| `FR-PLN-03` | Dynamic Plan Revision & Dependencies | P1 | Step scheduler enforces DAG dependencies; agent can append, split, skip, or revise remaining steps when tests fail or assumptions break. |

### 2.5 Browser Automation (`FR-BRW`)
| ID | Requirement | Priority | Acceptance Criteria |
| :--- | :--- | :--- | :--- |
| `FR-BRW-01` | Integrated IDE Browser Pane | P1 | Embedded browser tab/panel inside IDE displaying live target URL (e.g., `http://localhost:3000`) with back/forward/reload/URL bar and DevTools toggle. |
| `FR-BRW-02` | Agent-Controlled Browser Actions | P1 | Agent can navigate, extract DOM/accessibility tree element refs, click, type, select, scroll, wait for selectors/network idle, and evaluate safe read-only page inspections. |
| `FR-BRW-03` | Inspection & Captures | P1 | Capture PNG screenshots, console errors/warnings, uncaught page errors, and failed HTTP requests (`>=400`), attaching screenshots directly as artifacts. |
| `FR-BRW-04` | Human Handoff Flow | P1 | When encountering login/2FA/CAPTCHA/payment or blocked domain, agent pauses (`waiting_on_human`), highlights integrated browser pane for user action, and resumes seamlessly in same session upon user confirmation. |
| `FR-BRW-05` | Headless Isolated Verification | P1 | Support background Playwright runs for automated E2E verification without hijacking the user's active preview tab. |

### 2.6 Artifacts System (`FR-ART`)
| ID | Requirement | Priority | Acceptance Criteria |
| :--- | :--- | :--- | :--- |
| `FR-ART-01` | Typed Artifact Generation & Storage | P0 | Persist `implementation_plan`, `task_list`, `screenshot`, `walkthrough`, `test_report`, `diff_summary`, and `execution_report` artifacts with metadata in SQLite and files on disk. |
| `FR-ART-02` | Artifact Review & Inline Comments | P1 | Dedicated Artifact Viewer renders Markdown (with Mermaid/code links), PNG screenshots, and interactive diff summaries; supports linking directly to `file:line`. |

### 2.7 AI Model Infrastructure (`FR-MDL`)
| ID | Requirement | Priority | Acceptance Criteria |
| :--- | :--- | :--- | :--- |
| `FR-MDL-01` | Multi-Provider Abstraction | P0 | Unified streaming interface supporting Anthropic, OpenAI, Google Gemini, and OpenAI-compatible local/custom base URLs (Ollama, LM Studio, vLLM). |
| `FR-MDL-02` | Per-Role Model Selection | P1 | Configure distinct validated profiles for Planner (`planner`), Coder (`coder`), Fast Worker (`fast`), and Embedding (`embedding`) roles with capability checks and pre-stream-only fallback chains. |
| `FR-MDL-03` | Context & Token Accounting | P0 | Track input, output, cache-read/write, and reasoning tokens per turn/run; compute estimated USD cost; enforce atomic model context window compaction snapshots before overflow. |

### 2.8 Human Control & Security (`FR-SEC`)
| ID | Requirement | Priority | Acceptance Criteria |
| :--- | :--- | :--- | :--- |
| `FR-SEC-01` | Policy-Based Tool Approvals | P0 | Configurable permission modes (`Strict`, `Standard`, `Trusted Workspace`) with per-tool & normalized command rules, plus unconditional single-use approval for protected build/script manifests and executable scripts. |
| `FR-SEC-02` | Pre-Edit Checkpoints & Rollback | P0 | Automatic snapshot of original file bytes before first agent modification in a turn; 1-click file or turn rollback in UI. |
| `FR-SEC-03` | Visibility & Auditability | P0 | Every file edit, shell command, browser navigation, and approval decision logged by daemon `AuditLogger` to append-only `audit_logs` with timestamps, actor IDs, and nullable `run_id`/`approval_id` correlation. |

---

## 3. Non-Functional Requirements (NFR)

| Category | Target Metric | Verification Method |
| :--- | :--- | :--- |
| **UI Responsiveness** | Editor keystroke latency `< 16 ms`; cold shell paint `< 2.0 s`; 60 fps scroll during active agent streaming | Electron performance trace + DevTools frame profiler |
| **Crash Isolation** | UI renderer crash/reload must **not** terminate active daemon agent runs or running PTY processes | Kill renderer process in integration test; reconnect and assert agent run continues |
| **Concurrency** | Support ≥ 4 concurrent agent runs + ≥ 4 interactive PTYs + active FS watcher without event-loop stalls (`>100 ms`) | Load test harness with concurrent mock LLM streams |
| **Indexing Scale** | Index 20,000 source files (`~200 MB` text) incrementally `< 15 s`; lexical `rg` query `< 150 ms` | Benchmark suite on synthetic & real multi-package repos |
| **Startup & Recovery** | Daemon auto-recovers interrupted runs into `paused` state within `< 1.5 s` of launch | Kill daemon mid-run (`SIGKILL`); restart and verify state consistency |
| **Reliability & Data Integrity** | Zero partial DB writes on crash (SQLite WAL + transactions); zero leaked child processes on exit | Shutdown & fault-injection automated tests |
| **Security** | Zero workspace path escapes, zero plaintext API keys on disk, zero open unauthenticated local TCP ports | Automated security regression test suite |

---

## 4. Core User Journeys

1. **Journey 1 — Autonomous Feature Build with Plan Approval**:
   User opens project -> switches to Agent Manager (or Workbench sidebar) -> types task -> Agent indexes/searches code -> produces `implementation_plan` artifact -> pauses at approval gate -> user reviews & clicks Approve -> Agent creates checkpoint, edits files, runs `pnpm test`, fixes failing test, generates `walkthrough` + `test_report` -> user reviews unified diff & accepts or reverts.
2. **Journey 2 — Frontend Debug via Integrated Browser**:
   User asks agent to fix layout bug on local dev server -> Agent starts dev server in audited terminal -> opens `http://localhost:5173` in Integrated Browser Pane -> inspects console errors & DOM AX tree -> edits CSS/TSX -> reloads pane -> captures before/after screenshots as artifacts -> presents verified fix.
3. **Journey 3 — Parallel Multi-Agent Refactor**:
   Coordinator decomposes task into 3 independent modules -> spawns 3 worker agents in isolated `git worktree` sandboxes -> Agent Manager displays live parallel progress cards -> Coordinator verifies combined tests -> user merges or cherry-picks changes cleanly.
