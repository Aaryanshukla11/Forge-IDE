# SECURITY_ARCHITECTURE.md — Security, Sandboxing & Human Control

## 1. Threat Model

An AI-native IDE combining autonomous file edits, shell command execution, web browsing, and external MCP plugins faces five primary threat vectors:

1. **Indirect Prompt Injection**: Malicious instructions hidden inside cloned repository files (`README.md`, code comments), terminal logs, or inspected web pages attempting to trick an agent into exfiltrating secrets or running destructive commands.
2. **Workspace Escape & Path Traversal**: Agent tool arguments containing `../`, Windows UNC paths (`\\evil\share`), extended length paths (`\\?\C:\...`), NTFS junctions, or symlinks pointing outside the open workspace (e.g., `~/.ssh`, `%APPDATA%\ForgeIDE`, `C:\Windows\System32`).
3. **Destructive / RCE Command Execution**: Chained commands (`echo ok && rm -rf /`), encoded PowerShell (`pwsh -EncodedCommand ...`), downloading remote scripts (`curl | sh` / `irm | iex`), or leaking provider API keys via child process environment variables.
4. **Secret Exfiltration**: Provider API keys or repository `.env` credentials leaked into SQLite logs, artifact files, LLM prompt context, or third-party MCP servers.
5. **Browser Origin & Renderer Compromise**: Untrusted web pages in the IDE browser pane attempting to access Electron IPC (`window.forgeApi`), local file schemes (`file://`), or deceptive auth/payment flows.

---

## 2. Electron Shell Hardening (`apps/desktop`)

1. **Renderer Isolation**:
   - `contextIsolation: true`
   - `nodeIntegration: false`
   - `sandbox: true`
   - `webSecurity: true`
   - `allowRunningInsecureContent: false`
2. **Content Security Policy (CSP)**:
   - Production renderer served from custom read-only `forge://app/` protocol or bundled local assets with strict CSP (`default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: forge-artifact:; connect-src 'none';` — all network calls happen exclusively inside `forge-daemon`!).
3. **Navigation & Popup Lockdown**:
   - Main IDE `BrowserWindow` blocks `will-navigate` to non-app origins and denies `setWindowOpenHandler` (`window.open` opens externally via `shell.openExternal` only for `https://`/`http://` after protocol check).
4. **Embedded Browser Isolation (`WebContentsView`)**:
   - Uses separate Chromium session partition `persist:browser-<workspaceId>` (never sharing cookies/storage with IDE UI).
   - **Zero preload scripts** injected into `WebContentsView`.
   - Controlled exclusively from Main via `webContents.debugger` (CDP 1.3), with **no open `--remote-debugging-port` TCP socket**.

---

## 3. Daemon IPC Authentication & OS-Level Pipe Security (`apps/daemon`)

- **Startup Token & Endpoint Transfer (`stdin`-Only)**:
  - On daemon launch, `apps/desktop` generates both an unpredictable endpoint name (`\\.\pipe\forge-ide-<mainPid>-<128bitHex>` on Windows; `<userRuntimeDir>/forge-ide-<mainPid>-<128bitHex>.sock` on POSIX) and a **256-bit CSPRNG `authToken`** (`crypto.randomBytes(32).toString('hex')`).
  - Electron Main writes `{ "pipePath": "...", "authToken": "..." }` as a single UTF-8 JSON line to `forge-daemon`'s anonymous `stdin` pipe FD and closes `stdin` immediately. **Never** pass tokens via CLI arguments or `process.env` (`FORGE_DAEMON_TOKEN` is prohibited in `env`). `forge-daemon` parses `stdin` once into private memory and wipes/discards raw buffers.
- **Mandatory OS-Level Pipe / Socket Access Control**:
  - **Windows Named Pipes**: A random pipe name or pre-bind existence check alone is **insufficient** due to TOCTOU races and libuv's default pipe ACL. `forge-daemon` MUST create its Named Pipe via native Win32 `CreateNamedPipeW` binding with:
    1. `FILE_FLAG_FIRST_PIPE_INSTANCE` (`0x00080000`) so pipe creation atomically fails if any process already created or squatted that pipe name.
    2. `PIPE_REJECT_REMOTE_CLIENTS` (`0x00000008`) blocking all remote SMB network clients.
    3. Explicit Win32 `SECURITY_ATTRIBUTES` DACL granting `GENERIC_READ | GENERIC_WRITE` **exclusively to the current User SID** (never `Everyone`, `Users`, `Authenticated Users`, or `NETWORK`).
  - **POSIX (macOS / Linux)**: Unix Domain Socket created inside a `0700` user-owned directory with `0600` file permissions (`umask 0177`) and peer-UID check (`SO_PEERCRED` / `LOCAL_PEERCRED`) where supported.
- **Cryptographic Mutual Handshake (`auth.hello`)**:
  - First frame within `3000 ms` MUST be `auth.hello` containing `{ token, clientVersion, clientNonce }`.
  - Daemon verifies `token` with `crypto.timingSafeEqual` and responds with `serverProof = HMAC-SHA256(authToken, clientNonce + ":" + pipePath)`, allowing Electron Main to cryptographically prove daemon identity. Unauthenticated, malformed, or timed-out connections receive `-32001` and are immediately destroyed.

---

## 4. Filesystem Sandbox (`PathGuard`)

Every file read, write, edit, delete, search, and index operation passes through `PathGuard.resolveAndAuthorize(workspaceRoot, targetPath)`:

1. Reject null bytes (`\0`), Windows device names (`CON`, `NUL`, `COM1`), and UNC network shares (`\\server\share`) unless explicitly mounted as the active workspace root by the user.
2. Normalize and resolve absolute path; recursively resolve symlinks/NTFS junctions (`fs.realpathSync.native`) for the deepest existing ancestor directory + append non-existent tail segments.
3. Perform platform-aware containment check (case-insensitive normalized comparison on Windows) ensuring the resolved real path starts strictly with `realWorkspaceRoot + path.sep` (or matches `realWorkspaceRoot`).
4. **Sensitive Dotfile Protection**:
   - `.env`, `.env.*`, `*.pem`, `*.key`, `id_rsa*`, `.git/config` (which may contain PAT credentials) are **excluded from automatic indexing** and require explicit elevated approval before agent read/write.
   - Forge IDE's own `%APPDATA%/ForgeIDE/` directory is strictly forbidden to agent file tools (only structured `ArtifactFileStore` API can write scoped artifacts).
5. **Protected Build & Script Manifest Policy (`AUD-002`)**:
   - To close the two-step write-then-execute prompt-injection vector (editing a manifest/script under `standard` auto-write and then running an allowlisted test command), edits/deletes targeting any **protected manifest or executable script** **always require explicit single-use user approval (`ApprovalGate`, overriding both `standard` and `trusted` auto-writes)**:
     - Package/build/task manifests: `package.json`, `pnpm-workspace.yaml`, `pnpm-lock.yaml`, `package-lock.json`, `yarn.lock`, `turbo.json`, `Makefile`, `CMakeLists.txt`, `pyproject.toml`, `Cargo.toml`
     - Tooling/test/bundler configs: `tsconfig*.json`, `*.config.{js,ts,mjs,cjs,mts,cts}` (e.g., `vitest.config.*`, `vite.config.*`, `eslint.config.*`)
     - Automation, hooks & workspace overrides: `.github/workflows/**`, `.git/hooks/**`, `.husky/**`, `.vscode/**`, `.forge/**`
     - Executable scripts: `*.ps1`, `*.psm1`, `*.psd1`, `*.bat`, `*.cmd`, `*.sh`
   - **Permitted Actors & Detection**: Direct user edits saved from the UI Monaco editor (`actor = 'user'`) are permitted normally. Agent file tools (`write_file`, `edit_file`, `delete_file`) resolve the canonical path via `PathGuard` before execution and route matching paths unconditionally to `ApprovalGate` (`ask`, single-use `approved_once` — no session-wide auto-bypass).
   - **Integrity & Drift Detection (Without Unapproved Crypto)**: Integrity relies strictly on existing approved primitives: `PathGuard` pre-write classification, `workspace.writeFile` `expectedSha256`, `CheckpointService` `before_sha256`/`after_sha256`, `indexed_files.sha256`, and `WatcherService` event correlation. If an agent rejects approval or attempts unauthorized modification, the tool fails closed (`-32002 SECURITY_POLICY_DENIED`) and logs an `AuditLogger` denial. If `WatcherService`/SHA-256 verification detects unexpected out-of-band modification to a protected manifest during an active run (e.g., via an indirect command) without a matching user save or approved `approval_requests` record, `standard`-mode auto-allow for verification commands degrades to `ask` for that run until the user inspects the diff.
   - **Git & Rollback Interaction**: `git_commit` requires explicit user approval unless `trusted`; `.git/hooks/**` and `.git/config` are protected; multi-agent `git worktree` merges (`Phase 7`) and `checkpoint.revert` targeting protected files surface explicit diff previews and approval confirmation before modifying protected paths.

---

## 5. Command Execution Policy Engine & Process Isolation

### 5.1 Permission Modes (Configurable Per Workspace)
| Mode | Read-Only Tools | File Edits Inside Workspace | Safe Verification Commands | Risky/Write Commands & External MCP/Browser |
| :--- | :--- | :--- | :--- | :--- |
| **`strict`** | Auto-allow | Prompt every write | Prompt every command | Prompt every time |
| **`standard` (Default)** | Auto-allow | Auto-allow (checkpointed) | Auto-allow workspace test/lint allowlist | Prompt every time |
| **`trusted`** | Auto-allow | Auto-allow (checkpointed) | Auto-allow non-high-risk commands | High-risk patterns & external MCP still prompt! |

### 5.2 Deterministic Command Risk Classifier (`CommandPolicyEngine`) & Windows Normalization (`AUD-014`)

> **Policy Validation vs. OS Isolation Boundary**: `CommandPolicyEngine` provides **pre-execution policy classification**, and **Win32 Job Objects** (`ADR-009`) provide **process-group tracking and reliable process-tree teardown**. **Job Objects are NOT a security sandbox**—processes spawned under a basic Job Object retain the user's Windows security token, filesystem ACLs, and network reachability; OS security boundaries remain governed by pre-execution approval, `PathGuard`, environment sanitization, and user OS privileges.

1. **Supported Execution Modes & Mandatory `shell: false`**:
   - **Direct Executable Mode (`shell: false`, preferred)**: Structured `{ executable, args[], cwd }` spawned via Win32 `CreateProcess` semantics with zero intermediate shell interpolation. `shell: false` is **mandatory** for all internal Git CLI calls (`GitService`, `GitWorktreeCoordinator`), bundled tools (`@vscode/ripgrep`), and all auto-allowed `standard`-mode verification runs.
   - **Explicit Shell Invocation Mode**: Free-form shell expressions (`pwsh.exe -NoProfile -NonInteractive -Command ...` or `cmd.exe /d /s /c ...`) are **never** auto-allowed as silent `shell: true` spawns; shell-string invocations require explicit user `ApprovalGate` review unless decomposed into a single allowlisted `shell: false` binary invocation.
   - **User Interactive vs. Agent Sessions**: User-owned interactive `PtySession`s (`owner = 'user'` in `xterm.js`) run the user's chosen shell (`pwsh`, `powershell`, `cmd`, `bash`) under direct human control; agents cannot inject input into `owner = 'user'` terminals. Agent `CommandExec` and `owner = 'agent'` `PtySession`s pass through `CommandPolicyEngine` + `ApprovalGate`, receive sanitized `env`, enforce bounded buffers/timeouts, and display read-only (`Stop`-only) to the UI.
2. **Why Regex/String Matching Alone Is Insufficient & Normalization Boundaries**:
   - Naive regex scanning on raw command strings fails on Windows because `cmd.exe` interprets `^` caret escapes (`p^owershell`), `%VAR%` expansion, quoting permutations, and `/c` chaining (`&`, `&&`, `||`, `|`, `>`), while PowerShell accepts arbitrary flag prefixes (`-e`, `-ec`, `-en`, `-encodedcommand`), built-in aliases (`iex`, `irm`, `iwr`, `icm`, `saps`), subexpressions (`$()`), and LoLBins (`certutil`, `mshta`, `rundll32`, `reg`, `bitsadmin`, `cscript`, `wscript`).
   - Therefore `CommandPolicyEngine` strips Windows `^` carets, normalizes ASCII case and executable basenames (stripping directory prefixes and `.exe`/`.cmd`/`.bat`/`.ps1` extensions), detects PowerShell aliases/encoded flags and LoLBins, and **fails closed** (`ask` approval — or `deny` for critical signatures below) whenever ANY shell metacharacter, variable expansion, unparseable quoting, or non-allowlisted binary appears.
3. **Always Blocked / Critical Escalation**:
   - Recursive/root deletions (`rm -rf /`, `del /s /q C:\`, `Format-Volume`)
   - Pipe-to-shell downloads (`curl ... | sh`, `wget ... | bash`, `Invoke-WebRequest | iex`, `irm ... | iex`)
   - Encoded PowerShell obfuscation (`powershell`/`pwsh` with `-e`, `-ec`, `-enc`, `-EncodedCommand`, or aliases `iex`, `irm`, `iwr`, `icm`, `saps`)
   - Windows LoLBins & credential/system store tools (`certutil`, `mshta`, `rundll32`, `bitsadmin`, `reg query`, `cmdkey`, `security dump-keychain`, `/etc/shadow`)
   - Destructive Git ops (`git push --force`, `git reset --hard` outside isolated agent worktree)
   - Multi-command chaining (`&`, `&&`, `;`, `|`, backticks, `$()`, redirections `>`/`>>`) triggers explicit approval review (`ask`).
4. **Win32 Job Object Lifecycle & Teardown Failures**:
   - `ProcessTreeReaper` (`packages/core-terminal`) creates a dedicated Win32 Job Object with `JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE` (never setting breakaway allow flags) via the daemon's Win32 N-API helper and binds every agent `CommandExec` / `owner = 'agent'` `PtySession` root process immediately on spawn (`taskkill /PID <pid> /T /F` acts as secondary fallback; legacy `wmic.exe` is prohibited).
   - Cancellation (`$/cancelRequest`, `terminal.killCommand`, `agent.cancelRun`), timeout expiry, or daemon exit/crash closes the Job Object handle cleanly, terminating the entire descendant process tree.
   - If Job Object attachment fails at spawn, the process is terminated immediately (`-32603` / `-32005`) rather than running untracked; if tree termination fails, the failure is logged to `AuditLogger` / daemon diagnostics (`command_executions` marked timed out/error) and surfaced in the UI terminal card with leftover PID warnings.

### 5.3 Process Environment Sanitization
- Before spawning user terminals or agent commands, `forge-daemon` constructs a clean child `env` object stripping any inherited daemon tokens (`FORGE_DAEMON_TOKEN`—which production launches never place in `env`) and any cached provider API keys (`ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, `GEMINI_API_KEY` if injected internally by Forge IDE).

---

## 6. Secret Management & Redaction (`SecretRedactor`)

1. **At-Rest Storage**: All model provider keys, MCP API tokens, and sensitive user credentials are encrypted via Electron `safeStorage` (backed by Windows DPAPI tied to current Windows user login, macOS Keychain, or Linux Secret Service) and persisted exclusively by Electron Main (`VaultService`) inside `%APPDATA%/ForgeIDE/state/vault.json` as base64 ciphertext. `global.db` stores only opaque `secret_ref` identifiers—zero secret blobs.
2. **In-Memory Handling**: Daemon resolves secrets via `ISecretResolver` (`host.secret.resolve` over authenticated pipe in Electron mode; test-only `MemorySecretResolver` in headless tests). Decrypted keys reside strictly in `forge-daemon` volatile memory per call (invalidated immediately upon `vault.secretChanged`), never persisted to disk, and never returned to Renderer UI (UI receives only `hasSecret: true` + `maskedHint: "sk-...a9f1"`).
3. **Output Redaction (`SecretRedactor`)**:
   - Scans terminal output, tool results, exception stack traces, and audit logs before sending to LLM providers or saving to disk.
   - Masks known active secret values (exact match), common key prefixes (`sk-ant-`, `sk-proj-`, `AIza`, `ghp_`, `xoxb-`), and `Authorization: Bearer ...` / `Basic ...` headers with `[REDACTED:<type>]`.

---

## 7. Browser Automation Security Guardrails

1. **Scheme Restriction**: `BrowserPolicyGuard` permits only `http:`, `https:`, and `about:blank` for agent navigation. `file://`, `javascript:`, `data:`, `chrome://`, `edge://`, `electron://` are **hard-blocked** (`-32002`).
2. **Origin Policy**:
   - `localhost` / `127.0.0.1` / `[::1]` allowed for active dev server verification.
   - External internet domains require workspace policy allowlist or single-origin user approval.
3. **Human-Control Boundaries**:
   - When an agent encounters authentication/OAuth login screens, 2FA prompts, payment/checkout pages, or CAPTCHA / anti-bot challenges, the browser driver **must never attempt bypass or credential injection**; it pauses the run into `'waiting_on_human'` and highlights the integrated browser pane for the user to complete manually.

---

## 8. Immutable Audit Trail (`AUD-016`)

All security-relevant and mutating actions emit structured records written exclusively inside `forge-daemon` by **`AuditLogger`** (`packages/core-security` → `AuditRepo` in `packages/core-persistence`) into `workspace.db` `audit_logs`:

- **Row Identity & Ordering**: Monotonic `id INTEGER PRIMARY KEY AUTOINCREMENT` paired with `created_at` (Unix epoch ms); queries order deterministically via `ORDER BY created_at DESC, id DESC`.
- **Correlation Columns (`run_id`, `approval_id`)**:
  - `run_id` (`TEXT NULL` FK → `agent_runs(id)`): Populated on every agent-initiated action (`file.write`, `file.delete`, `cmd.exec`, `browser.nav`, `approval.decide`, `checkpoint.revert`, `mcp.invoke`); **`NULL`** only for direct user workbench actions (`actor = 'user'`) or daemon system events (`actor = 'system'`).
  - `approval_id` (`TEXT NULL` FK → `approval_requests(id)`): Populated on every `approval.decide` decision and approval-authorized execution; **`NULL`** for auto-allowed read/verification tools, direct user actions, or denials blocked before creating an `approval_requests` row. Missing optional correlation never prevents writing the audit entry.
- **Fields**: `actor` (`user` | `agent:<runId>` | `system`), `action`, `SecretRedactor`-scrubbed `target` path / redacted command / origin URL, `outcome` (`allowed` | `denied` | `succeeded` | `failed`), `detail_json`, `run_id`, `approval_id`, `created_at`.
- **Retention & Integrity**: Append-only during normal runtime (`UPDATE`/`DELETE` not exposed over RPC); optional user-initiated export or age-based pruning (`>180 days`) in Settings (`DATABASE_DESIGN.md` §4).
