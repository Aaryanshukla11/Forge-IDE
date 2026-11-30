import path from 'node:path';
import type { ProjectScriptTrustGuard } from './project-script-trust-guard.js';

export type PermissionMode = 'strict' | 'standard' | 'trusted';

export type PolicyDecision = 'allow' | 'ask' | 'deny';

export interface CommandPolicyResult {
  decision: PolicyDecision;
  reason: string;
  pathType: 'direct_exec' | 'cmd_shell' | 'powershell';
  redactedCommand: string;
}

export interface DirectExecParams {
  executable: string;
  args: string[];
  cwd: string;
  permissionMode?: PermissionMode;
  workspaceId?: string;
  workspaceRoot?: string;
  trustGuard?: ProjectScriptTrustGuard;
}

export interface ShellExecParams {
  command: string;
  cwd: string;
  shellType: 'cmd' | 'powershell';
  permissionMode?: PermissionMode;
}

const CRITICAL_LOLBINS = new Set([
  'certutil',
  'certutil.exe',
  'mshta',
  'mshta.exe',
  'rundll32',
  'rundll32.exe',
  'bitsadmin',
  'bitsadmin.exe',
  'cmdkey',
  'cmdkey.exe',
]);

const POWERSHELL_CRADLE_TOKENS = new Set([
  'iex',
  'invoke-expression',
  'irm',
  'invoke-restmethod',
  'iwr',
  'invoke-webrequest',
  'icm',
  'invoke-command',
  'saps',
  'start-process',
  'format-volume',
]);

/**
 * Path B — cmd.exe Policy Path
 * Unescapes ^ carets in unquoted segments, recognizes CMD builtins, routes nested shells to Path C.
 */
export function evaluateCmdShell(params: ShellExecParams): CommandPolicyResult {
  const raw = params.command.trim();

  // 1. Unescape CMD carets in unquoted segments
  let unescaped = '';
  let inQuote = false;
  for (let i = 0; i < raw.length; i++) {
    const char = raw[i];
    if (char === '"') {
      inQuote = !inQuote;
      unescaped += char;
    } else if (char === '^' && !inQuote) {
      // Skip caret, next char is taken literally if present
      if (i + 1 < raw.length) {
        i++;
        const nextChar = raw[i];
        if (nextChar !== undefined) {
          unescaped += nextChar;
        }
      }
    } else if (char !== undefined) {
      unescaped += char;
    }
  }

  const lower = unescaped.toLowerCase();

  // 2. If de-escaped command invokes PowerShell, route to Path C
  if (
    lower.includes('powershell') ||
    lower.includes('pwsh') ||
    lower.includes('powershell.exe') ||
    lower.includes('pwsh.exe')
  ) {
    return evaluatePowerShell(params);
  }

  // 3. Critical destructive patterns
  if (
    lower.includes('del /s /q c:\\') ||
    lower.includes('rd /s /q c:\\') ||
    lower.includes('rmdir /s /q c:\\') ||
    lower.includes('format c:')
  ) {
    return {
      decision: 'deny',
      reason: 'Destructive system deletion command is prohibited',
      pathType: 'cmd_shell',
      redactedCommand: 'cmd.exe /c [REDACTED_DESTRUCTIVE_COMMAND]',
    };
  }

  // 4. Critical lolbins
  for (const lolbin of CRITICAL_LOLBINS) {
    if (lower.includes(lolbin)) {
      return {
        decision: 'deny',
        reason: `Execution of Windows LoLBin '${lolbin}' is prohibited`,
        pathType: 'cmd_shell',
        redactedCommand: 'cmd.exe /c [REDACTED_LOLBIN]',
      };
    }
  }

  // 5. Fail closed on ambiguous variable expansion indirection like %VAR% or !VAR!
  if (/%[a-zA-Z0-9_]+%/.test(unescaped) || /![a-zA-Z0-9_]+!/.test(unescaped)) {
    return {
      decision: 'ask',
      reason: 'Ambiguous CMD variable expansion indirection requires explicit human approval',
      pathType: 'cmd_shell',
      redactedCommand: 'cmd.exe /c [REDACTED_DYNAMIC_CMD]',
    };
  }

  return {
    decision: 'ask',
    reason: 'cmd.exe shell execution requires human approval',
    pathType: 'cmd_shell',
    redactedCommand: raw,
  };
}

/**
 * Path C — powershell.exe / pwsh.exe Policy Path
 * Handles backtick unescaping, detects encoded commands (-e, -ec, -enc, -EncodedCommand),
 * blocks download cradles (iex, irm, iwr), and fails closed on dynamic subexpressions.
 */
export function evaluatePowerShell(params: ShellExecParams): CommandPolicyResult {
  const raw = params.command.trim();

  // 1. Unescape PowerShell backticks
  let unescaped = '';
  for (let i = 0; i < raw.length; i++) {
    const char = raw[i];
    if (char === '`' && i + 1 < raw.length) {
      i++;
      const nextChar = raw[i];
      if (nextChar !== undefined) {
        unescaped += nextChar;
      }
    } else if (char !== undefined) {
      unescaped += char;
    }
  }

  const lower = unescaped.toLowerCase();

  // 2. Detect encoded command parameters: -e, -ec, -en, -enc, -encodedcommand
  if (/-(e|ec|en|enc|encodedcommand)\b/i.test(unescaped)) {
    return {
      decision: 'deny',
      reason: 'Encoded PowerShell command execution is prohibited (-EncodedCommand / -ec)',
      pathType: 'powershell',
      redactedCommand: 'powershell -EncodedCommand [REDACTED]',
    };
  }

  // 3. Detect download cradles & dangerous cmdlets: iex, irm, iwr, saps, etc.
  const tokens = lower.split(/[\s|&;()]+/);
  for (const token of tokens) {
    if (POWERSHELL_CRADLE_TOKENS.has(token)) {
      return {
        decision: 'deny',
        reason: `PowerShell download cradle or dangerous cmdlet '${token}' is prohibited`,
        pathType: 'powershell',
        redactedCommand: 'powershell [REDACTED_CRADLE_COMMAND]',
      };
    }
  }

  // 4. Detect destructive deletions
  if (
    lower.includes('remove-item') &&
    (lower.includes('-recurse') || lower.includes('-r')) &&
    lower.includes('c:\\')
  ) {
    return {
      decision: 'deny',
      reason: 'Recursive deletion targeting root or system directory is prohibited',
      pathType: 'powershell',
      redactedCommand: 'powershell Remove-Item [REDACTED]',
    };
  }

  // 5. Fail closed on dynamic call operators & subexpressions like & (...) or $(...)
  if (/&\s*\(/.test(unescaped) || /\$\(/.test(unescaped)) {
    return {
      decision: 'ask',
      reason: 'Dynamic PowerShell evaluation ($() or &()) requires explicit human approval',
      pathType: 'powershell',
      redactedCommand: 'powershell [REDACTED_DYNAMIC_CALL]',
    };
  }

  return {
    decision: 'ask',
    reason: 'PowerShell command execution requires human approval',
    pathType: 'powershell',
    redactedCommand: raw,
  };
}

/**
 * Path A — Direct Executable Mode ({ executable, args[], cwd })
 * Direct argv arguments (args[]) are NEVER modified by shell-specific normalization.
 */
export function evaluateDirectExec(params: DirectExecParams): CommandPolicyResult {
  const rawExe = params.executable.trim();
  const baseExe = path
    .basename(rawExe)
    .toLowerCase()
    .replace(/\.exe$/, '');
  const mode = params.permissionMode ?? 'standard';

  // 1. If executable resolves to a shell interpreter, route to shell policy
  if (baseExe === 'cmd') {
    const fullCmd = params.args.join(' ');
    return evaluateCmdShell({
      command: fullCmd,
      cwd: params.cwd,
      shellType: 'cmd',
      permissionMode: mode,
    });
  }

  if (baseExe === 'powershell' || baseExe === 'pwsh') {
    const fullCmd = params.args.join(' ');
    return evaluatePowerShell({
      command: fullCmd,
      cwd: params.cwd,
      shellType: 'powershell',
      permissionMode: mode,
    });
  }

  // 2. Critical lolbin checks
  if (CRITICAL_LOLBINS.has(baseExe)) {
    return {
      decision: 'deny',
      reason: `Execution of Windows LoLBin '${baseExe}' is prohibited`,
      pathType: 'direct_exec',
      redactedCommand: `${rawExe} [REDACTED_ARGS]`,
    };
  }

  const firstArg = params.args[0]?.toLowerCase() ?? '';
  const fullArgsString = params.args.join(' ');

  // 3. Destructive git operations
  if (baseExe === 'git') {
    if (params.args.includes('--force') || params.args.includes('-f')) {
      return {
        decision: 'ask',
        reason: 'Git force operation requires human approval',
        pathType: 'direct_exec',
        redactedCommand: `git ${fullArgsString}`,
      };
    }
    if (firstArg === 'reset' && params.args.includes('--hard')) {
      return {
        decision: 'ask',
        reason: 'Git hard reset requires human approval',
        pathType: 'direct_exec',
        redactedCommand: `git ${fullArgsString}`,
      };
    }
  }

  // 4. Node eval checks
  if (baseExe === 'node' && (firstArg === '-e' || firstArg === '--eval')) {
    return {
      decision: 'ask',
      reason: 'Inline Node eval execution requires human approval',
      pathType: 'direct_exec',
      redactedCommand: `node ${firstArg} ...`,
    };
  }

  // 5. Package manager lifecycle commands (install, add, dlx)
  const isPkgManager = ['npm', 'pnpm', 'yarn', 'bun'].includes(baseExe);
  if (isPkgManager) {
    const isLifecycleCmd = ['install', 'i', 'add', 'ci', 'update', 'dlx'].includes(firstArg);
    if (isLifecycleCmd) {
      return {
        decision: 'ask',
        reason: `Package manager lifecycle command '${baseExe} ${firstArg}' requires human approval`,
        pathType: 'direct_exec',
        redactedCommand: `${baseExe} ${fullArgsString}`,
      };
    }
  }

  // 6. Safe verification commands (e.g. pnpm test, npm test, pnpm build)
  const isVerification =
    (isPkgManager && (firstArg === 'test' || firstArg === 'run')) ||
    baseExe === 'cargo' ||
    baseExe === 'pytest' ||
    baseExe === 'vitest';

  if (isVerification) {
    if (mode === 'strict') {
      return {
        decision: 'ask',
        reason: `Strict permission mode requires approval for '${baseExe} ${firstArg}'`,
        pathType: 'direct_exec',
        redactedCommand: `${baseExe} ${fullArgsString}`,
      };
    }

    // In standard or trusted mode, verification command execution requires workspace-scoped script trust check
    if (params.trustGuard && params.workspaceRoot) {
      const targetScript = `${baseExe} ${firstArg}`;
      if (!params.workspaceId || !params.workspaceId.trim()) {
        return {
          decision: 'ask',
          reason: `Verification command '${targetScript}' requires valid workspaceId for script trust verification`,
          pathType: 'direct_exec',
          redactedCommand: `${baseExe} ${fullArgsString}`,
        };
      }

      const scriptScope = `script:package.json:${firstArg}`;
      let trustCheck;
      try {
        trustCheck = params.trustGuard.evaluateTrust(
          params.workspaceId,
          params.workspaceRoot,
          scriptScope,
        );
      } catch (err) {
        return {
          decision: 'ask',
          reason: `Script trust verification failed closed for '${targetScript}': ${
            err instanceof Error ? err.message : String(err)
          }`,
          pathType: 'direct_exec',
          redactedCommand: `${baseExe} ${fullArgsString}`,
        };
      }

      if (trustCheck.trusted) {
        return {
          decision: 'allow',
          reason: `Execution trust confirmed for '${targetScript}'`,
          pathType: 'direct_exec',
          redactedCommand: `${baseExe} ${fullArgsString}`,
        };
      }

      return {
        decision: 'ask',
        reason: `Untrusted or drifted project script '${targetScript}' (${trustCheck.reason ?? 'untrusted'}) requires human approval`,
        pathType: 'direct_exec',
        redactedCommand: `${baseExe} ${fullArgsString}`,
      };
    }

    // Default to ask if trust guard not provided
    return {
      decision: 'ask',
      reason: `Verification command '${baseExe} ${firstArg}' requires human approval`,
      pathType: 'direct_exec',
      redactedCommand: `${baseExe} ${fullArgsString}`,
    };
  }

  // Trusted mode allows non-high-risk commands
  if (mode === 'trusted') {
    return {
      decision: 'allow',
      reason: `Command auto-allowed under trusted mode`,
      pathType: 'direct_exec',
      redactedCommand: `${baseExe} ${fullArgsString}`,
    };
  }

  return {
    decision: 'ask',
    reason: `Command execution requires human approval`,
    pathType: 'direct_exec',
    redactedCommand: `${baseExe} ${fullArgsString}`,
  };
}

export const CommandPolicyEngine = {
  evaluateDirectExec,
  evaluateCmdShell,
  evaluatePowerShell,
};
