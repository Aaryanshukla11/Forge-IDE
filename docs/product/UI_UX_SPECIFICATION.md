# UI_UX_SPECIFICATION.md — Frontend UI Architecture & Navigation

## 1. Design Philosophy & Dual-Surface Experience

Inspired by Google Antigravity's agent-first developer workflow, **Forge IDE** centers on **two primary synchronized workspaces inside one desktop shell**, plus an **Integrated Browser Pane**:

1. **Editor Workbench (`Workbench` Mode)**: High-focus coding workspace with project explorer, split Monaco editors, Git diff view, integrated `xterm.js` terminal drawer, inline agent copilot sidebar, and embedded browser tab.
2. **Agent Manager (`Mission Control` Mode)**: Dedicated command center for orchestrating multiple parallel or sequential agents across workspaces, reviewing live execution plans, inspecting artifacts/screenshots/walkthroughs, deciding approval requests, and tracking token/cost metrics.

Switching between `Workbench` and `Agent Manager` (`Ctrl+Shift+M` or top Mode Pill) is instantaneous (`< 50 ms`) and shares the exact same live daemon state—no state reload or lost stream deltas.

---

## 2. Global Navigation & Window Chrome

```text
+-----------------------------------------------------------------------------+
| [Forge]  Workspace: my-app (main) | [Workbench] [Agent Manager] | [Cmd+K]  -|
+----+-------------------+------------------------------------+---------------+
| A  | Primary Sidebar   | Main Dock Area (dockview)          | Right Agent / |
| c  |                   |                                    | Inspector     |
| t  | - Explorer        | [Tab: app.ts] [Tab: app.test.ts]   | Drawer        |
| i  | - Search (rg)     | [Tab: Browser: localhost:5173]     |               |
| v  | - Git Source Ctrl |------------------------------------| - Active Run  |
| i  | - Agent Runs      | Split / Diff / Artifact Viewer     | - Plan Steps  |
| t  | - Extensions/MCP  |                                    | - Approvals   |
| y  |                   +------------------------------------+               |
|    |                   | Bottom Panel: Terminal | Output |  |               |
| B  |                   | Problems | Agent Audit Log         |               |
+----+-------------------+------------------------------------+---------------+
| Status Bar: main* | Daemon: Connected | Index: 1,420 files | Run: 1 Active  |
+-----------------------------------------------------------------------------+
```

### Top Titlebar / Global Controls
- **Workspace Switcher**: Recent workspaces, open folder (`Ctrl+O`), active Git branch indicator.
- **Primary Surface Toggle**: `Workbench` | `Agent Manager` | `Settings` (with live badge count for pending Approvals / active runs).
- **Command Palette Trigger (`Ctrl+Shift+P` / `Ctrl+P`)**: Unified fuzzy search for files, workspace symbols, IDE actions, and agent commands.
- **Global Emergency Stop (`Stop All Agents`)**: Visible amber/red indicator whenever >=1 agent is actively executing or running commands.

---

## 3. Surface 1: IDE Workbench (`apps/ui/src/surfaces/workbench`)

### 3.1 Activity Bar (Left Edge)
1. **Explorer (`Ctrl+Shift+E`)**: Live tree backed by `workspace.tree` + `@parcel/watcher`; Git status color badges (`M`, `U`, `D`); inline create/rename/delete/copy-path.
2. **Search (`Ctrl+Shift+F`)**: Streaming `@vscode/ripgrep` results grouped by file with regex/case/word toggles, include/exclude globs, and workspace replace with diff preview.
3. **Source Control (`Ctrl+Shift+G`)**: Staged/unstaged/untracked lists, click to open Monaco Side-by-Side Diff Editor, stage/unstage, commit message box, push/pull/branch switcher.
4. **Agent Sidebar Toggle (`Ctrl+Shift+A`)**: Opens/focuses the Right Agent Drawer for quick thread chat alongside the code you are editing.
5. **Extensions & MCP (`Ctrl+Shift+X`)**: Manage connected MCP servers (health indicator, discovered tools list) and installed extensions.

### 3.2 Main Dock (`dockview`)
Supports unlimited horizontal/vertical split editor groups and draggable tabs of four native tab types:
1. **Code Editor Tab (`monaco-editor`)**: Syntax highlighting, TS diagnostics, go-to-definition, dirty indicator dot, auto-save mode, breadcrumb path bar.
2. **Diff & Checkpoint Review Tab (`monaco.editor.createDiffEditor`)**: Compares Git HEAD vs working tree OR Checkpoint `before` vs `after` with per-file **Revert File** / **Accept** actions.
3. **Artifact Tab**: Rich renderer for `.md` (`implementation_plan`, `walkthrough`, `test_report`, `execution_report`) with clickable `file:///...#L10-L20` links jumping straight to Code Editor lines, Mermaid flowcharts, and high-res PNG screenshot zoom viewer.
4. **Integrated Browser Tab**: Renders custom Chromium toolbar (Back, Forward, Reload, Address Bar, Viewport Preset `Desktop/Tablet/Mobile`, DevTools Toggle, Console/Network badge) above a transparent host viewport rect bound to `Electron Main WebContentsView`.

### 3.3 Bottom Panel (`Ctrl+~`)
- **Terminals (`@xterm/xterm` + WebGL)**: Multi-tab shells (`PowerShell`, `cmd`, `bash`) + read-only/auditable **Agent Execution Terminal** tabs showing commands run by active agents in real time!
- **Output / Logs**: Daemon diagnostics, indexer progress, MCP server stderr logs.
- **Problems**: Language/lint errors extracted from editor/build runs.
- **Audit Log**: Live filterable table of `audit_logs` (`run_id`, `approval_id`, `action`, `outcome` filters; file writes, command executions, approvals, reverts).

---

## 4. Surface 2: Agent Manager ("Mission Control") (`apps/ui/src/surfaces/agent-manager`)

```text
+------------------------+----------------------------------+-------------------+
| Workspaces & Threads   | Active Run Timeline & Chat       | Inspector Drawer  |
|                        |                                  |                   |
| [+ New Agent Run]      | [Status: EXECUTING | Step 3/7]   | Tabs:             |
|                        | [Pause] [Cancel] [Revert Step]   | - Plan DAG        |
| > Forge Demo App       |                                  | - Artifacts (4)   |
|   * Fix auth race  [R] | [User Prompt Card]               | - Changed Files   |
|   * Add table sort [A] | [Plan Card: Approved]            | - Tokens & Cost   |
|   o Setup vitest   [D] | [Tool Card: read_file x3]        |                   |
|                        | [Tool Card: run_command]         | [Step 1] Done     |
| > API Backend          |   $ pnpm test -> 12 passed       | [Step 2] Done     |
|   ! E2E checkout   [H] | [Approval Banner: git_commit]    | [Step 3] Active   |
|                        |   [Approve Once] [Deny]          |   |- depends: S2  |
| Legend:                |                                  |                   |
| [R] Running            | [Prompt Composer]                | Total: 14.2k tok  |
| [A] Needs Approval     | Model: [Claude / GPT / Gemini v] | Est:   $0.041     |
| [H] Human Handoff      | Mode:  [Plan First v] [Send]     |                   |
+------------------------+----------------------------------+-------------------+
```

### Key UX Workflows in Agent Manager
1. **Attention Inbox / Priority Grouping**: Threads awaiting approval (`awaiting_approval`) or needing browser human handoff (`waiting_on_human`) surface automatically at the top with action badges.
2. **Collapsible Tool & Diff Cards**: Instead of dumping 500 lines of raw JSON, each tool call renders a compact structured card (`Edited auth.ts (+14 / -3)`, `Ran pnpm test (Exit 0, 1.4s)`, `Captured Browser Screenshot`) expandable on click.
3. **Interactive Approval Queue**: Displays exact target file diff, exact shell command + risk classification, or target browser URL with **Approve Once**, **Approve for Session**, or **Deny + Instruct Agent** buttons.
4. **Human Handoff Banner (Browser)**: When an agent hits OAuth/2FA/CAPTCHA/payment in the Integrated Browser, Agent Manager displays a prominent **"Browser Action Required — Take Control"** card that jumps directly to or embeds the live `WebContentsView` pane with a **"Done, Resume Agent"** button.
5. **Checkpoint & Rollback Timeline**: Every mutating turn attaches a checkpoint badge (`Revert Turn Changes` or `Inspect Diff`), backed by `checkpoint.diff` and `checkpoint.revert`.
6. **Parallel Subagent Tree**: Parent coordinator runs show nested expandable child worker cards (`researcher`, `implementer [worktree]`, `browser_tester`) with individual live status, diff preview, and **Merge Worktree** / **Discard Worktree** controls.

---

## 5. Frontend State & Streaming Architecture (`apps/ui`)

- **State Separation**:
  - `useWorkbenchStore` (Zustand, localStorage/workspace UI prefs): open layout JSON, active tabs, sidebar widths, theme, command palette history.
  - `useDaemonStore` (Zustand fed by JSON-RPC events): workspaces keyed by persistent UUIDv4 `workspace.id` (preserving open layouts/threads across folder relocation via `workspace.relocate`), active runs (surfacing daemon-recovered `'paused'` runs, `'interrupted'` tool cards with `unconfirmed_orphan` PID warnings where OS teardown was unconfirmed, and synthetic `isError: true` `tool_result` cards — plus Protected Manifest Drift Reconciliation banners requiring explicit Accept/Revert approval before resuming), thread timelines, plans, pending approvals, artifacts, terminal metadata, and index status.
- **High-Frequency Stream Coalescing**:
  - Incoming `agent.message.delta` and `terminal.data` notifications push into mutable frame buffers and flush into React state once per `requestAnimationFrame` (~16 ms), preventing React re-render storms during fast token generation or verbose `npm install` terminal output.
- **Virtualized Lists**:
  - Long file trees, search results, audit logs, and 1,000+ event agent timelines use `@tanstack/react-virtual` so DOM node count stays bounded (`< 120` rendered rows).

---

## 6. Design System, Accessibility & Keyboard-First Ergonomics

- **Theme Tokens**: Dark-first engineering palette (`--bg-canvas`, `--bg-surface`, `--bg-elevated`, `--border-subtle`, `--accent-primary`, `--status-running`, `--status-warning`, `--status-danger`, `--status-success`) plus high-contrast and light theme variants via CSS custom properties synced to Monaco theme & xterm theme.
- **Core Global Shortcuts**:
  - `Ctrl+P`: Quick Open File
  - `Ctrl+Shift+P`: Command Palette
  - `Ctrl+Shift+M`: Toggle `Workbench` ↔ `Agent Manager`
  - `Ctrl+Shift+A`: Focus Agent Prompt Input
  - `Ctrl+~`: Toggle Terminal Panel
  - `Ctrl+Shift+B`: Toggle Integrated Browser Pane
  - `Ctrl+Enter` (when approval banner focused): Approve Pending Action
  - `Escape` (double-press or dedicated shortcut `Ctrl+.`): Pause Active Run
- **Accessibility**: Full keyboard focus ring visibility, `aria-live="polite"` status announcements for run completion and approval prompts, WCAG AA text contrast (`>= 4.5:1`).
