import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export interface ProcessProbeResult {
  alive: boolean;
  pidReused: boolean;
  actualStartTimeMs?: number | null;
  accessDenied?: boolean;
}

export interface HandleTerminateOptions {
  force?: boolean;
  waitTimeoutMs?: number;
}

export interface HandleTerminateResult {
  killAttempted: boolean;
  exitedConfirmed: boolean;
  alreadyExited?: boolean;
}

export interface VerifiedProcessHandle {
  readonly pid: number;
  readonly startTimeMs: number;
  terminate(options?: HandleTerminateOptions): HandleTerminateResult;
  close(): void;
}

export type OpenHandleResult =
  | { status: 'verified'; handle: VerifiedProcessHandle }
  | { status: 'absent' }
  | { status: 'pid_reused'; actualStartTimeMs: number | null }
  | { status: 'unconfirmed'; reason: string };

export interface ProcessOps {
  probe(pid: number, expectedStartTimeMs?: number | null): ProcessProbeResult;
  openVerifiedHandle(pid: number, expectedStartTimeMs: number): OpenHandleResult;
  queryStartTimeMs(pid: number): number | null;
}

interface NativeVerifiedHandle {
  pid: number;
  startTimeMs: number;
  terminate(waitTimeoutMs?: number): {
    killAttempted: boolean;
    exitedConfirmed: boolean;
    alreadyExited: boolean;
  };
  close(): void;
}

interface Win32ProcessAddon {
  queryStartTimeMs(pid: number): number | null;
  probeProcess(
    pid: number,
    expectedStartTimeMs?: number | null,
  ): {
    alive: boolean;
    pidReused: boolean;
    accessDenied: boolean;
    actualStartTimeMs: number | null;
  };
  openVerifiedHandle(
    pid: number,
    expectedStartTimeMs: number,
  ): {
    status: 'verified' | 'absent' | 'pid_reused' | 'unconfirmed';
    actualStartTimeMs?: number;
    reason?: string;
    handle?: NativeVerifiedHandle;
  };
}

function resolveWin32ProcessAddonPath(): string {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const candidates = [
    path.resolve(here, '..', 'dist', 'native', 'forge_win32_process.node'),
    path.resolve(here, 'native', 'forge_win32_process.node'),
    path.resolve(
      process.cwd(),
      'packages',
      'core-terminal',
      'dist',
      'native',
      'forge_win32_process.node',
    ),
  ];

  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) {
      return candidate;
    }
  }

  throw new Error(
    `Native Win32 process addon 'forge_win32_process.node' not found. Searched: ${candidates.join(', ')}`,
  );
}

let cachedAddon: Win32ProcessAddon | null = null;

export function loadWin32ProcessAddon(): Win32ProcessAddon {
  if (process.platform !== 'win32') {
    throw new Error('Win32 process addon is only supported on Windows');
  }

  if (cachedAddon) {
    return cachedAddon;
  }

  const addonPath = resolveWin32ProcessAddonPath();
  const req = createRequire(import.meta.url);
  const loaded = req(addonPath) as Partial<Win32ProcessAddon>;

  if (
    typeof loaded.queryStartTimeMs !== 'function' ||
    typeof loaded.probeProcess !== 'function' ||
    typeof loaded.openVerifiedHandle !== 'function'
  ) {
    throw new Error(`Invalid Win32 process addon exports at ${addonPath}`);
  }

  cachedAddon = loaded as Win32ProcessAddon;
  return cachedAddon;
}

export function createWin32ProcessOps(): ProcessOps {
  const addon = loadWin32ProcessAddon();

  return {
    queryStartTimeMs(pid: number): number | null {
      return addon.queryStartTimeMs(pid);
    },

    probe(pid: number, expectedStartTimeMs?: number | null): ProcessProbeResult {
      const res = addon.probeProcess(pid, expectedStartTimeMs ?? null);
      return {
        alive: res.alive,
        pidReused: res.pidReused,
        accessDenied: res.accessDenied,
        actualStartTimeMs: res.actualStartTimeMs,
      };
    },

    openVerifiedHandle(pid: number, expectedStartTimeMs: number): OpenHandleResult {
      const res = addon.openVerifiedHandle(pid, expectedStartTimeMs);
      if (res.status === 'verified' && res.handle) {
        const nativeHandle = res.handle;
        return {
          status: 'verified',
          handle: {
            pid: nativeHandle.pid,
            startTimeMs: nativeHandle.startTimeMs,
            terminate(options?: HandleTerminateOptions): HandleTerminateResult {
              return nativeHandle.terminate(options?.waitTimeoutMs ?? 3000);
            },
            close(): void {
              nativeHandle.close();
            },
          },
        };
      }
      if (res.status === 'pid_reused') {
        return {
          status: 'pid_reused',
          actualStartTimeMs: res.actualStartTimeMs ?? null,
        };
      }
      if (res.status === 'absent') {
        return { status: 'absent' };
      }
      return {
        status: 'unconfirmed',
        reason: res.reason ?? 'Could not acquire verified Win32 process handle',
      };
    },
  };
}

function createPosixFailClosedOps(): ProcessOps {
  return {
    queryStartTimeMs(): number | null {
      return null;
    },
    probe(pid: number): ProcessProbeResult {
      try {
        process.kill(pid, 0);
        return { alive: true, pidReused: false };
      } catch (err: unknown) {
        const error = err as { code?: string };
        if (error.code === 'EPERM') {
          return { alive: true, pidReused: false, accessDenied: true };
        }
        return { alive: false, pidReused: false };
      }
    },
    openVerifiedHandle(): OpenHandleResult {
      return {
        status: 'unconfirmed',
        reason: 'Refusing PID-only termination on POSIX without handle/start-time identity binding',
      };
    },
  };
}

export function createDefaultProcessOps(): ProcessOps {
  if (process.platform === 'win32') {
    return createWin32ProcessOps();
  }
  return createPosixFailClosedOps();
}
