import {
  DatabaseManager,
  openSqliteDatabase,
  runMigrations,
  WORKSPACE_MIGRATIONS,
  WorkspaceRepo,
} from '@forge/core-persistence';
import {
  formatC2dRequestId,
  parseNdjsonFrame,
  PROTOCOL_VERSION,
  RPC_ERROR_CODES,
  type JsonRpcErrorResponse,
  type JsonRpcSuccessResponse,
} from '@forge/protocol';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ForgeDaemonRuntime, readStdinBootstrap } from '../src/index.js';

function createTempDir(prefix: string): string {
  const dir = path.join(
    os.tmpdir(),
    `${prefix}-${String(Date.now())}-${String(Math.random()).slice(2, 8)}`,
  );
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function makePipePath(tag: string): string {
  if (process.platform === 'win32') {
    return `\\\\.\\pipe\\forge-rt-${tag}-${String(process.pid)}-${String(Math.floor(Math.random() * 100000))}`;
  }
  return path.join(
    os.tmpdir(),
    `forge-rt-${tag}-${String(process.pid)}-${String(Date.now())}.sock`,
  );
}

function connectRpcClient(pipePath: string): Promise<{
  socket: net.Socket;
  call: (
    method: string,
    params: unknown,
    idNum: number,
  ) => Promise<JsonRpcSuccessResponse | JsonRpcErrorResponse>;
  close: () => void;
}> {
  return new Promise((resolve, reject) => {
    const socket = net.createConnection(pipePath, () => {
      let buffer = '';
      const waiters: Array<(line: string) => void> = [];

      socket.on('data', (chunk) => {
        buffer += chunk.toString('utf8');
        let idx = buffer.indexOf('\n');
        while (idx !== -1) {
          const line = buffer.slice(0, idx).trim();
          buffer = buffer.slice(idx + 1);
          if (line.length > 0) {
            const waiter = waiters.shift();
            if (waiter) waiter(line);
          }
          idx = buffer.indexOf('\n');
        }
      });

      const readNext = (): Promise<string> =>
        new Promise((res) => {
          waiters.push(res);
        });

      const call = async (
        method: string,
        params: unknown,
        idNum: number,
      ): Promise<JsonRpcSuccessResponse | JsonRpcErrorResponse> => {
        const frame = JSON.stringify({
          jsonrpc: '2.0',
          id: formatC2dRequestId(idNum),
          method,
          params,
        });
        socket.write(`${frame}\n`);
        const raw = await readNext();
        return parseNdjsonFrame(raw) as JsonRpcSuccessResponse | JsonRpcErrorResponse;
      };

      resolve({
        socket,
        call,
        close: () => {
          socket.destroy();
        },
      });
    });
    socket.on('error', reject);
  });
}

describe('apps/daemon: Daemon Startup Lifecycle & Orchestration', () => {
  const validToken = 'e'.repeat(64);
  const dirsToClean: string[] = [];

  beforeEach(() => {
    dirsToClean.length = 0;
  });

  afterEach(() => {
    for (const dir of dirsToClean) {
      try {
        fs.rmSync(dir, { recursive: true, force: true });
      } catch {
        // ignore best-effort cleanup
      }
    }
  });

  it('reads and validates bootstrap JSON payload from stdin stream and rejects malformed input', async () => {
    const validStream = new PassThrough();
    const pipePath = makePipePath('stdin-ok');
    const readPromise = readStdinBootstrap(validStream, 2000);
    validStream.end(`${JSON.stringify({ pipePath, authToken: validToken })}\n`);
    const parsed = await readPromise;
    expect(parsed).toEqual({ pipePath, authToken: validToken });

    const invalidStream = new PassThrough();
    const badPromise = readStdinBootstrap(invalidStream, 2000);
    invalidStream.end('{"pipePath": "", "authToken": "short"}\n');
    await expect(badPromise).rejects.toThrow();
  });

  it('runs migrations and crash recovery BEFORE exposing workspace RPCs and handles real requests', async () => {
    const dataDir = createTempDir('forge-daemon-rec');
    const wsRoot = createTempDir('forge-ws-root');
    dirsToClean.push(dataDir, wsRoot);
    fs.writeFileSync(path.join(wsRoot, 'package.json'), JSON.stringify({ name: 'sample-ws' }));

    // Seed global.db and a crashed workspace DB on disk BEFORE daemon starts
    const preMgr = new DatabaseManager({ baseDataDir: dataDir, autoMigrate: true });
    const gDb = preMgr.getGlobalDatabase();
    const repo = new WorkspaceRepo(gDb);
    const seededWs = repo.registerOrOpen({ rootPath: wsRoot, name: 'Seeded' });
    const wsDb = preMgr.getWorkspaceDatabase(seededWs.id);
    const now = Date.now();
    wsDb
      .prepare('INSERT INTO agent_threads (id, title, created_at, updated_at) VALUES (?, ?, ?, ?)')
      .run('th-boot-1', 'Boot Thread', now, now);
    wsDb
      .prepare(
        `INSERT INTO agent_runs (id, thread_id, role, status, model_profile_id, prompt_summary, started_at)
         VALUES ('run-boot-1', 'th-boot-1', 'coordinator', 'executing', 'claude-sonnet', 'Crashed run', ?)`,
      )
      .run(now);
    wsDb
      .prepare(
        `INSERT INTO command_executions (
          id, terminal_session_id, run_id, command_redacted, cwd, policy_decision,
          pid, process_start_time_ms, termination_state, started_at, ended_at
        ) VALUES ('cmd-boot-1', NULL, 'run-boot-1', 'pnpm build', ?, 'allow', NULL, NULL, 'not_applicable', ?, NULL)`,
      )
      .run(wsRoot, now);
    preMgr.closeAll();

    const pipePath = makePipePath('rec-order');
    const runtime = new ForgeDaemonRuntime({ dataDir, authTimeoutMs: 2000 });
    await runtime.start({ pipePath, authToken: validToken });

    try {
      expect(runtime.isRunning()).toBe(true);
      expect(runtime.isWorkspaceRpcReady()).toBe(true);

      // Verify crash recovery executed BEFORE IPC opened
      const recSummary = runtime.getStartupRecoveries().get(seededWs.id);
      expect(recSummary?.recovered).toBe(true);
      expect(recSummary?.hasUnconfirmedOrphans).toBe(true);

      const client = await connectRpcClient(pipePath);
      try {
        // 1. Unauthenticated request is rejected with -32001
        const unauth = (await client.call('workspace.listRecent', {}, 1)) as JsonRpcErrorResponse;
        expect(unauth.error.code).toBe(RPC_ERROR_CODES.UNAUTHORIZED);
      } finally {
        client.close();
      }

      // 2. Authenticate and invoke real handlers
      const authClient = await connectRpcClient(pipePath);
      try {
        const hello = (await authClient.call(
          'auth.hello',
          {
            token: validToken,
            clientVersion: '0.1.0',
            clientNonce: '1234567890abcdef1234567890abcdef',
          },
          1,
        )) as JsonRpcSuccessResponse;
        expect((hello.result as { protocolVersion: number }).protocolVersion).toBe(
          PROTOCOL_VERSION,
        );

        const auditResp = (await authClient.call(
          'audit.list',
          { workspaceId: seededWs.id, action: 'daemon.crash_recovery' },
          2,
        )) as JsonRpcSuccessResponse;
        const entries = (
          auditResp.result as { entries: Array<{ action: string; outcome: string }> }
        ).entries;
        expect(entries).toHaveLength(1);
        expect(entries[0]?.action).toBe('daemon.crash_recovery');

        // Real error on unknown commandId (no fake hardcoded success!)
        const killUnknown = (await authClient.call(
          'terminal.killCommand',
          { commandId: 'nonexistent-cmd' },
          3,
        )) as JsonRpcErrorResponse;
        expect(killUnknown.error.code).toBe(RPC_ERROR_CODES.INVALID_PARAMS);

        // Real settings update & read
        const upd = (await authClient.call(
          'settings.update',
          { scope: 'global', patch: { theme: 'dark', tabSize: 2 } },
          4,
        )) as JsonRpcSuccessResponse;
        expect((upd.result as { values: Record<string, unknown> }).values).toEqual({
          theme: 'dark',
          tabSize: 2,
        });

        const got = (await authClient.call(
          'settings.get',
          { scope: 'global' },
          5,
        )) as JsonRpcSuccessResponse;
        expect((got.result as { values: Record<string, unknown> }).values).toEqual({
          theme: 'dark',
          tabSize: 2,
        });
      } finally {
        authClient.close();
      }
    } finally {
      await runtime.shutdown();
    }

    // Confirm startup recovery persisted crashed run state cleanly on disk
    const verifyDb = openSqliteDatabase(
      path.join(dataDir, 'workspaces', seededWs.id, 'workspace.db'),
    );
    try {
      runMigrations(verifyDb, WORKSPACE_MIGRATIONS);
      const runRow = verifyDb
        .prepare('SELECT status, error_code FROM agent_runs WHERE id = ?')
        .get('run-boot-1') as { status: string; error_code: string };
      expect(runRow.status).toBe('paused');
      expect(runRow.error_code).toBe('DAEMON_RESTARTED');
    } finally {
      verifyDb.close();
    }
  });

  it('shuts down already initialized database resources if IPC startup fails (e.g. pipe squatted)', async () => {
    const dataDir = createTempDir('forge-daemon-fail');
    const wsRoot = createTempDir('forge-ws-fail');
    dirsToClean.push(dataDir, wsRoot);

    const mgr = new DatabaseManager({ baseDataDir: dataDir, autoMigrate: true });
    mgr.getGlobalDatabase();
    mgr.closeAll();

    const pipePath = makePipePath('fail-squat');
    const squatter = net.createServer();
    await new Promise<void>((resolve, reject) => {
      squatter.once('error', reject);
      squatter.listen(pipePath, () => {
        resolve();
      });
    });

    const runtime = new ForgeDaemonRuntime({ dataDir });
    try {
      await expect(runtime.start({ pipePath, authToken: validToken })).rejects.toThrow();
      expect(runtime.isRunning()).toBe(false);
      expect(runtime.isWorkspaceRpcReady()).toBe(false);

      // SQLite DB must be cleanly closed so removing dataDir succeeds without EBUSY lock errors
      fs.rmSync(dataDir, { recursive: true, force: true });
      expect(fs.existsSync(dataDir)).toBe(false);
    } finally {
      await runtime.shutdown();
      await new Promise<void>((resolve) => {
        squatter.close(() => {
          resolve();
        });
      });
    }
  });

  it('handles SIGTERM/SIGINT signal handlers cleanly by shutting down IPC and databases', async () => {
    const dataDir = createTempDir('forge-daemon-sig');
    dirsToClean.push(dataDir);

    let signalHandled: NodeJS.Signals | null = null;
    const shutdownDone = new Promise<void>((resolve) => {
      const pipePath = makePipePath('sigterm');
      const runtime = new ForgeDaemonRuntime({
        dataDir,
        installSignalHandlers: true,
        onSignalShutdown: (sig) => {
          signalHandled = sig;
          resolve();
        },
      });

      void runtime.start({ pipePath, authToken: validToken }).then(() => {
        expect(runtime.isRunning()).toBe(true);
        process.emit('SIGTERM');
      });
    });

    await shutdownDone;
    expect(signalHandled).toBe('SIGTERM');
    fs.rmSync(dataDir, { recursive: true, force: true });
    expect(fs.existsSync(dataDir)).toBe(false);
  });

  it('real subprocess integration: spawns compiled daemon main.js, bootstraps via stdin, authenticates, executes RPCs, and rejects bad stdin', async () => {
    const mainJsPath = path.resolve(import.meta.dirname, '..', 'dist', 'main.js');
    if (!fs.existsSync(mainJsPath)) {
      throw new Error(`Expected built daemon entrypoint at ${mainJsPath}`);
    }

    const dataDir = createTempDir('forge-daemon-e2e');
    const wsRoot = createTempDir('forge-ws-e2e');
    const wsRelocRoot = createTempDir('forge-ws-reloc');
    dirsToClean.push(dataDir, wsRoot, wsRelocRoot);
    fs.writeFileSync(path.join(wsRoot, 'package.json'), JSON.stringify({ name: 'e2e-repo' }));

    // 1. Bad stdin bootstrap exits non-zero cleanly
    const badProc = spawn(process.execPath, [mainJsPath], {
      stdio: ['pipe', 'pipe', 'pipe'],
      env: { ...process.env, FORGE_DATA_DIR: dataDir },
    });
    const badExitCode = new Promise<number | null>((resolve) => {
      badProc.once('exit', (code) => {
        resolve(code);
      });
    });
    badProc.stdin.end('{"invalid": true}\n');
    expect(await badExitCode).toBe(1);

    // 2. Real valid subprocess daemon launch
    const pipePath = makePipePath('e2e');
    const child = spawn(process.execPath, [mainJsPath], {
      stdio: ['pipe', 'pipe', 'pipe'],
      env: { ...process.env, FORGE_DATA_DIR: dataDir },
    });

    try {
      const readyPromise = new Promise<void>((resolve, reject) => {
        let out = '';
        let errOut = '';
        child.stderr.on('data', (d: Buffer) => {
          errOut += d.toString('utf8');
        });
        child.stdout.on('data', (d: Buffer) => {
          out += d.toString('utf8');
          if (out.includes('"ready":true')) {
            resolve();
          }
        });
        child.once('exit', (code) => {
          reject(new Error(`Daemon exited early with code ${String(code)}: ${errOut}`));
        });
      });

      child.stdin.end(`${JSON.stringify({ pipePath, authToken: validToken })}\n`);
      await readyPromise;

      const client = await connectRpcClient(pipePath);
      try {
        await client.call(
          'auth.hello',
          {
            token: validToken,
            clientVersion: '0.1.0',
            clientNonce: 'abcdef0123456789abcdef0123456789',
          },
          1,
        );

        const openRes = (await client.call(
          'workspace.open',
          { rootPath: wsRoot },
          2,
        )) as JsonRpcSuccessResponse;
        const openedWs = (openRes.result as { workspace: { id: string; rootPath: string } })
          .workspace;
        expect(openedWs.id).toMatch(/^[0-9a-f-]{36}$/);

        const recentRes = (await client.call(
          'workspace.listRecent',
          {},
          3,
        )) as JsonRpcSuccessResponse;
        expect((recentRes.result as { workspaces: Array<{ id: string }> }).workspaces).toHaveLength(
          1,
        );

        const relocRes = (await client.call(
          'workspace.relocate',
          { workspaceId: openedWs.id, newRootPath: wsRelocRoot },
          4,
        )) as JsonRpcSuccessResponse;
        expect((relocRes.result as { workspace: { id: string } }).workspace.id).toBe(openedWs.id);

        const closeRes = (await client.call(
          'workspace.close',
          { workspaceId: openedWs.id },
          5,
        )) as JsonRpcSuccessResponse;
        expect(closeRes.result).toEqual({ ok: true });
      } finally {
        client.close();
      }
    } finally {
      const exited = new Promise<void>((resolve) => {
        child.once('exit', () => {
          resolve();
        });
      });
      child.kill();
      await exited;
    }
  });
});
