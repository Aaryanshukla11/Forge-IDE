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

---

## 5. Command Execution Policy Engine & Process Isolation

### 5.1 Permission Modes (Configurable Per Workspace)
| Mode | Read-Only Tools | File Edits Inside Workspace | Safe Verification Commands | Risky/Write Commands & External MCP/Browser |
| :--- | :--- | :--- | :--- | :--- |
| **`strict`** | Auto-allow | Prompt every write | Prompt every command | Prompt every time |
| **`standard` (Default)** | Auto-allow | Auto-allow (checkpointed) | Auto-allow workspace test/lint allowlist | Prompt every time |
| **`trusted`** | Auto-allow | Auto-allow (checkpointed) | Auto-allow non-high-risk commands | High-risk patterns & external MCP still prompt! |

### 5.2 Deterministic Command Risk Classifier (`CommandPolicyEngine`)
Regardless of mode, every command string is tokenized and inspected before execution:
- **Always Blocked / Critical Escalation**:
  - Recursive/root deletions (`rm -rf /`, `del /s /q C:\`, `Format-Volume`)
  - Pipe-to-shell downloads (`curl ... | sh`, `wget ... | bash`, `Invoke-WebRequest | iex`)
  - Encoded obfuscation (`powershell -enc`, `-EncodedCommand`)
  - Credential/system store access (`reg query`, `cmdkey`, `security dump-keychain`, `/etc/shadow`)
  - Destructive Git ops (`git push --force`, `git reset --hard` outside isolated agent worktree)
  - Multi-command chaining (`&&`, `;`, `|`, backticks, `$()`) containing any non-allowlisted binary triggers explicit approval review.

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

## 8. Immutable Audit Trail

All sensitive actions emit structured records into `workspace.db` `audit_logs`:
- Actor (`user` | `agent:<runId>` | `system`)
- Action (`file.write`, `file.delete`, `cmd.exec`, `browser.nav`, `approval.decide`, `checkpoint.revert`, `mcp.invoke`)
- Target path / redacted command / origin URL
- Outcome (`allowed` | `denied` | `succeeded` | `failed`)
- Timestamp & correlation `runId` / `approvalId`.
