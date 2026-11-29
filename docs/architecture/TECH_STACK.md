# TECH_STACK.md — Evaluated Technology Stack & Rationale

This document evaluates technical alternatives for each subsystem, documents concrete trade-offs against our product requirements, and establishes the single authoritative technology stack for **Forge IDE**.

---

## 1. Stack Selection Principles

1. **Ecosystem Coherence**: Maximize end-to-end TypeScript safety across UI, IPC, Agent Runtime, Tool Schemas, and Tests unless a subsystem genuinely requires native C++/Rust performance.
2. **Process Resilience**: Separate the **Desktop UI Shell** from the **Local Core Daemon (`forge-daemon`)** so UI reloads never abort running agents or terminals, and the entire core runtime is testable headlessly.
3. **Bundled Zero-Assumption Runtime**: Do not assume system `rg`, `fd`, or specific Python/Node tools exist on end-user machines.
4. **Windows-First Verified Compatibility, Cross-Platform Portable**: Must build and run cleanly on Windows 11 (`x86_64`, ConPTY, MSVC BuildTools, Edge/Chromium) while remaining portable to macOS and Linux.

---

## 2. Subsystem Technology Evaluations

### 2.1 Desktop Application Shell
| Option | Pros | Cons | Verdict |
| :--- | :--- | :--- | :--- |
| **Electron (v34+)** | Pinned Chromium across OSes (consistent Monaco/WebGL); native `WebContentsView` + internal `webContents.debugger` (CDP 1.3 without opening TCP port!); mature `safeStorage` DPAPI/Keychain; `UtilityProcess` support; proven by VS Code & Cursor. | Higher idle RAM (`~250–350 MB` base); native Node addons require Electron ABI matching (mitigated by putting native addons in the standalone Node `v22` daemon!). | **SELECTED** |
| **Tauri v2 (Rust + WebView2)** | Small installer (`~10 MB`), low shell RAM (`~60 MB`), native Rust ecosystem. | **Dealbreaker for Integrated Browser**: WebView2/WKWebView lacks cross-platform unified CDP inside embedded panes (WKWebView on macOS/Linux has zero CDP), forcing external Playwright windows or platform-specific COM hacks. Dual-language UI↔Core boundary adds friction. | Rejected |
| **Local Web App + Browser Tab** | Fastest bootstrap. | Cannot host OS `safeStorage`, reliable multi-tab native ConPTY without external server lifecycle, or embedded controllable browser view inside IDE panes (cross-origin `iframe` blocks most sites via `X-Frame-Options` / CSP!). | Rejected |

**Key Architectural Insight (`AUD-001` Wave 1 Lock)**: Running `forge-daemon` as an out-of-process **Node.js `v22` LTS (`>=22.18.0 <23.0.0`, `NODE_MODULE_VERSION 127`)** child process separates native addon ABIs from Electron's V8 build—avoiding `@electron/rebuild` and forbidding `ELECTRON_RUN_AS_NODE=1`.

### Runtime Versioning, SHA-256 Verification, ABI Split & Packaging Gate (`AUD-001`)
- **Supported Windows Architecture**: **`win32-x64` (`x86_64`)** is the supported Windows baseline (matching `PROJECT_CONTEXT.md` §2; `win32-arm64` is excluded from Phase 1/2 installer targets).
- **Minimum Supported Development Node.js Range**: **`>=22.18.0 <23.0.0`** (aligned with root `package.json` `engines.node >=22.18.0` and bounded below Node `23` to remain on `NODE_MODULE_VERSION 127`; never described as an exact patch pin).
- **CI Node.js Version Policy**: CI targets Node `22.x` LTS within `>=22.18.0 <23.0.0` on `windows-latest` (`win32-x64`); exact CI runner version is configured in `.github/workflows/*.yml` when CI automation is added.
- **Exact Production Bundled Binary & SHA-256 Gate (`Phase 2 / Phase 8`)**: Production desktop builds (`apps/desktop`) MUST lock an **exact `22.y.z` patch release** (not a semver range) of official `win32-x64` `node.exe` in a desktop packaging manifest (`resources/bin/node.exe` via `extraResources`) and verify its **SHA-256 checksum** against `nodejs.org/dist/v22.y.z/SHASUMS256.txt` (plus Windows Authenticode signature verification on release builds). Because Phase 1 builds only the headless daemon/persistence/security workspace (`apps/desktop` and `electron-builder` packaging belong to Phase 2 and Phase 8), locking the exact `22.y.z` production binary patch is a **mandatory Phase 2 / Phase 8 packaging gate**, NOT an artificial Phase 1 blocker.
- **Native Module ABI Compatibility**:
  - **NAN / V8 C++ ABI (`NODE_MODULE_VERSION 127`)**: `better-sqlite3` and `node-pty` compile against `NODE_MODULE_VERSION 127` (`Node 22.x`). `apps/daemon` checks `process.versions.modules === '127'` on startup and fails fast with actionable diagnostics rather than loading incompatible prebuilds.
  - **Node-API (`N-API v9+`)**: `@parcel/watcher` and Forge's Win32 N-API helper (providing `CreateNamedPipeW` DACLs + Win32 Job Objects) target `N-API` via MSVC / prebuilt `win32-x64` binaries for patch stability across `22.y.z` updates.
- **Packaging Unpack & Supervisor Validation**: All `.node` binaries, `@vscode/ripgrep` (`rg.exe`), `web-tree-sitter/*.wasm`, and daemon assets reside outside `app.asar` (`asarUnpack`). In Phase 2/8 packaged runs, `DaemonSupervisor` verifies the bundled `node.exe` binary exists and matches expected version/hash before spawning, without falling back to ambient `PATH` `node` or `ELECTRON_RUN_AS_NODE=1`.

---

### 2.2 Frontend UI & Editor Stack
| Layer | Selected Technology | Alternatives Considered & Why Rejected |
| :--- | :--- | :--- |
| **UI Framework** | **React 19 + TypeScript + Vite** | Svelte/Solid: smaller ecosystem for docking layouts, virtualized timelines, Monaco wrappers, and complex devtools UIs. |
| **Code Editor** | **Monaco Editor (`monaco-editor`)** | CodeMirror 6: lighter bundle, but Monaco provides VS Code's native multi-model buffers, built-in Side-by-Side Diff Editor, TypeScript/JSON language workers, minimap, command palette integration, and familiar IDE ergonomics. |
| **Layout / Split Panes** | **`dockview` (or `allotment` + custom tab state)** | GoldenLayout (legacy jQuery roots); `dockview` provides native VS Code-like split groups, drag-to-split tabs, floating panels, and React portals cleanly. |
| **Terminal Renderer** | **`@xterm/xterm` + `@xterm/addon-fit` + `@xterm/addon-webgl` + `@xterm/addon-web-links`** | Custom `<pre>` stream viewer fails on ANSI cursor positioning, vim/htop/progress spinners, and interactive prompts. |
| **State & Styling** | **Zustand** (client UI/dock/editor state) + **TanStack Query / RPC Event Store** (daemon state) + **Tailwind CSS v4** + CSS Design Tokens | Redux Toolkit: excessive boilerplate for streaming event subscriptions. |
| **Markdown & Diagrams** | **`react-markdown` + `remark-gfm` + `shiki` + `mermaid`** | Plain text markdown loses code syntax highlighting and plan flow diagrams inside artifacts. |

---

### 2.3 Backend Core Daemon (`forge-daemon`)
| Layer | Selected Technology | Rationale |
| :--- | :--- | :--- |
| **Runtime** | **Node.js `>=22.18.0 <23.0.0` (TypeScript, ESM, `tsx` in dev, `tsup`/bundled JS in prod; exact `22.y.z` binary in Phase 2/8)** | First-class async streaming, official Anthropic/OpenAI/Gemini SDKs, MCP TS SDK, Playwright, and zero ABI conflict with Electron renderer. |
| **Daemon ↔ Main IPC** | **JSON-RPC 2.0 over Named Pipe (`\\.\pipe\forge-ide-*`) / Unix Domain Socket** | Avoids opening unauthenticated `localhost` TCP ports; OS user DACL enforcement; supports bidirectional notifications & streaming cancellation. |
| **Validation** | **Zod v3/v4** | Single source of truth for runtime validation, TypeScript static types, and JSON Schema generation for LLM tool declarations! |

---

### 2.4 Persistence, Search & Indexing
| Component | Selected Technology | Alternatives & Trade-offs |
| :--- | :--- | :--- |
| **Primary Database** | **SQLite via `better-sqlite3` (WAL mode + FTS5)** | **Postgres/Docker**: unacceptable desktop install friction. **Built-in `node:sqlite`**: still marked experimental in Node 22 and lacks mature ecosystem tooling/extensions. **`sql.js` (WASM)**: lacks fast concurrent disk persistence and file-backed WAL durability. |
| **Text / Regex Search** | **`@vscode/ripgrep`** (bundled `rg.exe`) | System `rg` is NOT installed on target Windows environment; JS `fs` regex walk is 20–50x slower on large repos. |
| **File Watching** | **`@parcel/watcher`** | `chokidar`: pure JS polling/stat fallback is heavy on large Windows `node_modules`; `@parcel/watcher` uses native C++ `ReadDirectoryChangesW` with C++ ignore filtering. |
| **AST Parsing** | **`web-tree-sitter` (WASM)** | Native `tree-sitter` C++ bindings per grammar frequently break on Windows MSVC + Node upgrades; WASM grammars load dynamically with zero native compiler requirement per language. |
| **Vector Storage** | **SQLite `chunk_embeddings` table (Float32 BLOB) + Hybrid in-process SIMD/typed-array cosine scorer (upgradable to `sqlite-vec`)** | External vector DBs (Qdrant/Chroma) add daemon bloat. Under 250k chunks per workspace, `Float32Array` dot product across pre-filtered FTS/workspace chunks runs in `< 15 ms` in memory with zero external native dependency risk! |

---

### 2.5 AI Model Layer & Protocols
| Component | Selected Technology | Rationale |
| :--- | :--- | :--- |
| **Provider SDKs** | Official SDKs wrapped in `packages/core-models`: `@anthropic-ai/sdk`, `openai`, `@google/genai`, plus OpenAI-compatible HTTP/SSE adapter | Official SDKs keep pace with prompt caching, reasoning/thinking blocks, tool-choice modes, and structured outputs, while `IModelProvider` shields the rest of the IDE from vendor lock-in. |
| **External Tool Protocol** | **`@modelcontextprotocol/sdk` (MCP Client)** | Industry-standard interoperability for external tools, databases, and plugins via stdio or Streamable HTTP. |

---

### 2.6 Terminal & Browser Automation
| Component | Selected Technology | Rationale |
| :--- | :--- | :--- |
| **PTY Engine** | **`node-pty`** (`useConpty: true` on Windows 10/11) | Real pseudo-terminal supporting interactive CLIs, ANSI colors, resize (`SIGWINCH`), and child signaling. |
| **Integrated Browser** | **Electron `WebContentsView` + `webContents.debugger` (CDP 1.3)** | Embeds live interactive browser tab directly in IDE Workbench/Browser Pane; agent interacts via CDP without exposing debug TCP port; user can take over seamlessly for OAuth/2FA. |
| **Headless Browser** | **`playwright-core`** (connecting to bundled Chromium or system Edge/Chrome) | Clean isolated context for automated E2E testing and background visual checks without interfering with user's interactive browser pane. |

---

### 2.7 Testing, Linting & Build Tooling
| Tool | Purpose |
| :--- | :--- |
| **pnpm Workspaces + Turborepo** | Monorepo task caching, clean package boundaries, deterministic lockfile (`pnpm-lock.yaml`). |
| **Vitest** | Fast TypeScript unit & daemon integration tests (real SQLite + real ConPTY + local HTTP mock model server). |
| **Playwright (`_electron`)** | End-to-end desktop application tests driving the actual Electron window, Monaco, terminals, and IPC. |
| **ESLint (flat config) + Prettier + `tsc --noEmit`** | Strict static analysis, circular-dependency rules (`eslint-plugin-import` boundaries), formatting. |
| **Electron Builder / Electron Forge** | Cross-platform desktop packaging, code-signing hooks, `extraResources` exact `22.y.z` `node.exe` (`win32-x64`, SHA-256 verified), `asarUnpack` native addons (`*.node`, `@vscode/ripgrep`, `web-tree-sitter/*.wasm`), and `forge-daemon` assets. |

---

## 3. Complete Authoritative Stack Summary

- **Desktop Shell**: Electron (`Main` + `Preload` + `WebContentsView`)
- **Frontend UI**: React 19, TypeScript, Vite, Tailwind CSS v4, Zustand, `dockview`, Monaco Editor, `@xterm/xterm`, `shiki`, `mermaid`
- **Local Core Daemon**: Node.js `>=22.18.0 <23.0.0` (ABI `127`; exact `22.y.z` SHA-256 verified binary bundled in Phase 2/8), TypeScript, Zod, JSON-RPC 2.0 over Named Pipe / UDS
- **Storage**: SQLite (`better-sqlite3` WAL + FTS5) + Content-Addressed Disk Blobs (Checkpoints & Artifacts)
- **Code Intelligence**: `@parcel/watcher`, `@vscode/ripgrep`, `web-tree-sitter`, Hybrid FTS5 + Cosine Vector Ranker
- **Terminal**: `node-pty` (ConPTY on Windows) + isolated non-interactive `spawn` executor
- **Browser**: Electron `WebContentsView` (CDP 1.3 via `webContents.debugger`) + `playwright-core`
- **Models & Tools**: `@anthropic-ai/sdk`, `openai`, `@google/genai`, OpenAI-compatible SSE client, `@modelcontextprotocol/sdk`
- **Security**: Electron `contextIsolation`/`sandbox`, `safeStorage` OS keystore, `PathGuard`, `CommandPolicyEngine`, `SecretRedactor`
- **Testing & Build**: pnpm, Turborepo, Vitest, Playwright Electron E2E, ESLint, TypeScript strict mode
