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

**Key Architectural Insight (`AUD-001` Wave 1 Lock)**: Placing `forge-daemon` as a standalone **Node.js `v22.18+` (`v22.x` LTS, V8 `NODE_MODULE_VERSION 127`) subprocess**—and bundling a signed official `node.exe` (`win32-x64`) inside `apps/desktop/resources/bin/` via `electron-builder` `extraResources` (never `ELECTRON_RUN_AS_NODE=1`)—means NAN/V8 native addons (`better-sqlite3`, `node-pty`) and Node-API (`N-API`) addons (`@parcel/watcher`, Win32 native helper) build against standard Node `v22` ABI once without `@electron/rebuild`!

### Native Addon ABI, Target Architectures & Dev/Prod Parity (`AUD-001`)
- **Supported Windows Architecture**: **`win32-x64` (`x86_64`)** is the supported Windows baseline (matching `PROJECT_CONTEXT.md` §2; `win32-arm64` is unverified and excluded from Phase 1/2 installer targets).
- **ABI Split Accuracy**: `better-sqlite3` and `node-pty` bind against **NAN / V8 C++ ABI (`NODE_MODULE_VERSION 127` for Node `v22.x`)** and therefore require prebuilds or compilation matching `Node v22.x` major ABI (`v22.18+` baseline; patch/minor updates remain on ABI `127`, while major Node upgrades require coordinated lockfile/prebuild bumps). `@parcel/watcher` and Forge's minimal Win32 native helper (providing `CreateNamedPipeW` DACLs + Win32 Job Objects) bind against **Node-API (`N-API` v9+)** via MSVC (`Visual Studio BuildTools`) or prebuilt `win32-x64` artifacts for patch/major ABI resilience.
- **Dev vs. Prod Runtime**: Development launches `apps/daemon` via the workstation's verified `Node >=22.18.0` runtime (`tsx` / compiled `dist`). Packaged production installers resolve `path.join(process.resourcesPath, 'bin', 'node.exe')` (Windows `x64`) bundled via `extraResources`, never using ambient `PATH` `node` or `process.execPath` (`ELECTRON_RUN_AS_NODE`). All `.node` binaries, `@vscode/ripgrep` (`rg.exe`), `web-tree-sitter/*.wasm`, and daemon assets reside unpacked outside `app.asar` (`asarUnpack`).
- **Startup Validation**: `DaemonSupervisor` verifies bundled `node.exe` exists before spawn and validates `auth.hello` `daemonVersion`/`protocolVersion`, while `apps/daemon` fails fast on load if `process.versions.modules !== '127'` (or required native `.node` addons fail to load), surfacing an actionable diagnostic without silent fallback to ambient system Node.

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
| **Runtime** | **Node.js `v22.18+` (TypeScript, ESM, `tsx` in dev, `tsup`/bundled JS in prod)** | First-class async streaming, official Anthropic/OpenAI/Gemini SDKs, MCP TS SDK, Playwright, and zero ABI conflict with Electron renderer. |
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
| **Electron Builder / Electron Forge** | Cross-platform desktop packaging, code-signing hooks, `extraResources` bundled `node.exe` (`v22.x` `win32-x64`), `asarUnpack` native addons (`*.node`, `@vscode/ripgrep`, `web-tree-sitter/*.wasm`), and `forge-daemon` assets. |

---

## 3. Complete Authoritative Stack Summary

- **Desktop Shell**: Electron (`Main` + `Preload` + `WebContentsView`)
- **Frontend UI**: React 19, TypeScript, Vite, Tailwind CSS v4, Zustand, `dockview`, Monaco Editor, `@xterm/xterm`, `shiki`, `mermaid`
- **Local Core Daemon**: Node.js `v22.18+`, TypeScript, Zod, JSON-RPC 2.0 over Named Pipe / UDS
- **Storage**: SQLite (`better-sqlite3` WAL + FTS5) + Content-Addressed Disk Blobs (Checkpoints & Artifacts)
- **Code Intelligence**: `@parcel/watcher`, `@vscode/ripgrep`, `web-tree-sitter`, Hybrid FTS5 + Cosine Vector Ranker
- **Terminal**: `node-pty` (ConPTY on Windows) + isolated non-interactive `spawn` executor
- **Browser**: Electron `WebContentsView` (CDP 1.3 via `webContents.debugger`) + `playwright-core`
- **Models & Tools**: `@anthropic-ai/sdk`, `openai`, `@google/genai`, OpenAI-compatible SSE client, `@modelcontextprotocol/sdk`
- **Security**: Electron `contextIsolation`/`sandbox`, `safeStorage` OS keystore, `PathGuard`, `CommandPolicyEngine`, `SecretRedactor`
- **Testing & Build**: pnpm, Turborepo, Vitest, Playwright Electron E2E, ESLint, TypeScript strict mode
