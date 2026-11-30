import { DatabaseManager, WorkspaceRepo } from '@forge/core-persistence';
import { AuditLogger, ProjectScriptTrustGuard, ProtectedManifestGuard } from '@forge/core-security';
import { ProcessTracker, type ProcessOps } from '@forge/core-terminal';
import {
  AuditListParamsSchema,
  AuditListResultSchema,
  OkResultSchema,
  ProtocolError,
  RPC_ERROR_CODES,
  SessionSubscribeParamsSchema,
  SessionSubscribeResultSchema,
  SettingsGetParamsSchema,
  SettingsResultSchema,
  SettingsUpdateParamsSchema,
  StdinDaemonBootstrapSchema,
  TerminalKillCommandParamsSchema,
  TerminalListParamsSchema,
  TerminalListResultSchema,
  WorkspaceCloseParamsSchema,
  WorkspaceGetScriptTrustParamsSchema,
  WorkspaceGetScriptTrustResultSchema,
  WorkspaceListRecentParamsSchema,
  WorkspaceListRecentResultSchema,
  WorkspaceOpenParamsSchema,
  WorkspaceOpenResultSchema,
  WorkspaceRelocateParamsSchema,
  WorkspaceRelocateResultSchema,
  WorkspaceRevokeScriptTrustParamsSchema,
  type StdinDaemonBootstrap,
} from '@forge/protocol';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Readable } from 'node:stream';
import { readStdinBootstrap } from './bootstrap.js';
import { DaemonIpcServer } from './ipc-server.js';
import { RecoveryService } from './recovery-service.js';
import type { NamedPipeKernelSecurityInfo } from './transports/ipc-transport.js';

export interface DaemonRuntimeOptions {
  dataDir?: string;
  authTimeoutMs?: number;
  installSignalHandlers?: boolean;
  processOps?: ProcessOps;
  onSignalShutdown?: (signal: NodeJS.Signals) => void;
}

export interface StartupRecoverySummary {
  workspaceId: string;
  recovered: boolean;
  recoveryRunId?: string;
  hasUnconfirmedOrphans: boolean;
}

export function resolveDefaultDataDir(): string {
  const envDir = process.env.FORGE_DATA_DIR?.trim();
  if (envDir) {
    return path.resolve(envDir);
  }
  if (process.platform === 'win32') {
    const appData = process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming');
    return path.join(appData, 'ForgeIDE');
  }
  const xdg = process.env.XDG_DATA_HOME || path.join(os.homedir(), '.local', 'share');
  return path.join(xdg, 'ForgeIDE');
}

function readGitStatusSummary(rootPath: string): Record<string, unknown> | null {
  const gitPath = path.join(rootPath, '.git');
  if (!fs.existsSync(gitPath)) {
    return null;
  }

  try {
    const headFile = path.join(gitPath, 'HEAD');
    if (fs.existsSync(headFile) && fs.statSync(headFile).isFile()) {
      const head = fs.readFileSync(headFile, 'utf8').trim();
      const refMatch = /^ref:\s+refs\/heads\/(.+)$/.exec(head);
      return {
        detected: true,
        branch: refMatch?.[1] ?? head,
      };
    }
  } catch {
    // ignore metadata read errors
  }

  return { detected: true };
}

export class ForgeDaemonRuntime {
  readonly dataDir: string;
  readonly bootToken: string;

  private readonly authTimeoutMs: number | undefined;
  private readonly installSignalHandlers: boolean;
  private readonly processOps: ProcessOps | undefined;
  private readonly onSignalShutdown: ((signal: NodeJS.Signals) => void) | undefined;

  private dbManager: DatabaseManager | null = null;
  private workspaceRepo: WorkspaceRepo | null = null;
  private ipcServer: DaemonIpcServer | null = null;

  private readonly recoveredWorkspaces = new Set<string>();
  private readonly openWorkspaceIds = new Set<string>();
  private subscribedWorkspaceIds: string[] = [];
  private readonly startupRecoveries = new Map<string, StartupRecoverySummary>();

  private workspaceRpcReady = false;
  private started = false;
  private shutdownPromise: Promise<void> | null = null;

  private sigintHandler: (() => void) | null = null;
  private sigtermHandler: (() => void) | null = null;

  constructor(options: DaemonRuntimeOptions = {}) {
    this.dataDir = options.dataDir ? path.resolve(options.dataDir) : resolveDefaultDataDir();
    this.bootToken = randomUUID().toLowerCase();
    this.authTimeoutMs = options.authTimeoutMs;
    this.installSignalHandlers = options.installSignalHandlers ?? false;
    this.processOps = options.processOps;
    this.onSignalShutdown = options.onSignalShutdown;
  }

  isRunning(): boolean {
    return this.started;
  }

  isWorkspaceRpcReady(): boolean {
    return this.workspaceRpcReady;
  }

  getStartupRecoveries(): ReadonlyMap<string, StartupRecoverySummary> {
    return this.startupRecoveries;
  }

  getKernelPipeSecurityInfo(): NamedPipeKernelSecurityInfo | null {
    return this.ipcServer ? this.ipcServer.getKernelSecurityInfo() : null;
  }

  async startFromStdin(stdinStream?: Readable, timeoutMs?: number): Promise<void> {
    const bootstrap = await readStdinBootstrap(stdinStream, timeoutMs);
    await this.start(bootstrap);
  }

  /**
   * Executes full daemon startup lifecycle atomically:
   * 1. Validate bootstrap payload and Node ABI compatibility.
   * 2. Initialize DatabaseManager and run migrations on global.db and existing workspace DBs.
   * 3. Run multi-stage crash recovery BEFORE exposing workspace-ready RPC methods.
   * 4. Initialize and bind IPC server with real RPC handlers and auth enforcement.
   * 5. Attach SIGINT/SIGTERM cleanup handlers.
   * If any step fails, already initialized resources are cleanly torn down before rethrowing.
   */
  async start(rawBootstrap: StdinDaemonBootstrap): Promise<void> {
    if (this.started) {
      throw new Error('ForgeDaemonRuntime is already started');
    }
    this.shutdownPromise = null;

    let bootstrap: StdinDaemonBootstrap;
    try {
      bootstrap = StdinDaemonBootstrapSchema.parse(rawBootstrap);
    } catch (err: unknown) {
      throw new Error(
        `Invalid daemon bootstrap configuration: ${err instanceof Error ? err.message : String(err)}`,
        { cause: err },
      );
    }

    try {
      if (process.versions.modules !== '127') {
        throw new Error(
          `Unsupported Node.js ABI version '${process.versions.modules}' (expected NODE_MODULE_VERSION 127)`,
        );
      }

      fs.mkdirSync(this.dataDir, { recursive: true });
      this.dbManager = new DatabaseManager({
        baseDataDir: this.dataDir,
        autoMigrate: true,
      });

      const globalDb = this.dbManager.getGlobalDatabase();
      this.workspaceRepo = new WorkspaceRepo(globalDb);

      // Run crash recovery on all previously initialized workspace databases BEFORE exposing IPC
      const knownWorkspaces = this.workspaceRepo.listRecent();
      for (const ws of knownWorkspaces) {
        const wsDbPath = path.join(this.dataDir, 'workspaces', ws.id, 'workspace.db');
        if (!fs.existsSync(wsDbPath)) {
          continue;
        }
        const wsDb = this.dbManager.getWorkspaceDatabase(ws.id);
        const auditLogger = new AuditLogger(wsDb);
        const recovery = new RecoveryService(wsDb, auditLogger, this.processOps);
        const recResult = await recovery.runRecovery(this.bootToken);

        this.recoveredWorkspaces.add(ws.id);
        this.startupRecoveries.set(ws.id, {
          workspaceId: ws.id,
          recovered: recResult.recovered,
          hasUnconfirmedOrphans: recResult.hasUnconfirmedOrphans,
          ...(recResult.recoveryRunId ? { recoveryRunId: recResult.recoveryRunId } : {}),
        });
      }

      // Crash recovery completed; workspace RPC handlers may now operate safely
      this.workspaceRpcReady = true;

      const ipcOptions =
        this.authTimeoutMs !== undefined
          ? {
              pipePath: bootstrap.pipePath,
              authToken: bootstrap.authToken,
              authTimeoutMs: this.authTimeoutMs,
            }
          : {
              pipePath: bootstrap.pipePath,
              authToken: bootstrap.authToken,
            };

      const server = new DaemonIpcServer(ipcOptions);
      this.ipcServer = server;
      this.registerHandlers(server);

      if (this.installSignalHandlers) {
        this.attachSignalHandlers();
      }

      await server.start();
      this.started = true;
    } catch (err: unknown) {
      await this.shutdown();
      throw err;
    }
  }

  async shutdown(): Promise<void> {
    if (this.shutdownPromise) {
      return this.shutdownPromise;
    }

    this.shutdownPromise = (async () => {
      this.started = false;
      this.workspaceRpcReady = false;
      this.detachSignalHandlers();

      if (this.ipcServer) {
        const server = this.ipcServer;
        this.ipcServer = null;
        await server.stop().catch(() => undefined);
      }

      if (this.dbManager) {
        const manager = this.dbManager;
        this.dbManager = null;
        this.workspaceRepo = null;
        manager.closeAll();
      }

      this.openWorkspaceIds.clear();
      this.recoveredWorkspaces.clear();
    })();

    return this.shutdownPromise;
  }

  private attachSignalHandlers(): void {
    const handleSignal = (signal: NodeJS.Signals) => {
      void this.shutdown().finally(() => {
        if (this.onSignalShutdown) {
          this.onSignalShutdown(signal);
        }
      });
    };

    this.sigintHandler = () => {
      handleSignal('SIGINT');
    };
    this.sigtermHandler = () => {
      handleSignal('SIGTERM');
    };

    process.once('SIGINT', this.sigintHandler);
    process.once('SIGTERM', this.sigtermHandler);
  }

  private detachSignalHandlers(): void {
    if (this.sigintHandler) {
      process.removeListener('SIGINT', this.sigintHandler);
      this.sigintHandler = null;
    }
    if (this.sigtermHandler) {
      process.removeListener('SIGTERM', this.sigtermHandler);
      this.sigtermHandler = null;
    }
  }

  private assertWorkspaceRpcReady(): void {
    if (!this.workspaceRpcReady || !this.dbManager || !this.workspaceRepo) {
      throw new ProtocolError(
        RPC_ERROR_CODES.INTERNAL_ERROR,
        'Daemon is not ready (startup crash recovery incomplete or shutting down)',
      );
    }
  }

  private parseWithSchema<T>(
    schema: {
      safeParse: (d: unknown) => { success: boolean; data?: T; error?: { message: string } };
    },
    raw: unknown,
  ): T {
    const parsed = schema.safeParse(raw);
    if (!parsed.success || parsed.data === undefined) {
      throw new ProtocolError(
        RPC_ERROR_CODES.INVALID_PARAMS,
        parsed.error?.message ?? 'Invalid RPC parameters',
      );
    }
    return parsed.data;
  }

  private requireWorkspaceExists(workspaceId: string): void {
    this.assertWorkspaceRpcReady();
    const repo = this.workspaceRepo;
    if (!repo?.get(workspaceId)) {
      throw new ProtocolError(
        RPC_ERROR_CODES.INVALID_PARAMS,
        `Unknown workspaceId: ${workspaceId}`,
      );
    }
  }

  private registerHandlers(server: DaemonIpcServer): void {
    server.registerHandler('session.subscribe', (rawParams) => {
      this.assertWorkspaceRpcReady();
      const params = this.parseWithSchema(SessionSubscribeParamsSchema, rawParams);
      this.subscribedWorkspaceIds = [...new Set(params.workspaceIds)];
      return SessionSubscribeResultSchema.parse({
        subscribedWorkspaceIds: this.subscribedWorkspaceIds,
      });
    });

    server.registerHandler('workspace.open', async (rawParams) => {
      this.assertWorkspaceRpcReady();
      const params = this.parseWithSchema(WorkspaceOpenParamsSchema, rawParams);
      const resolvedPath = path.resolve(params.rootPath);

      if (!fs.existsSync(resolvedPath) || !fs.statSync(resolvedPath).isDirectory()) {
        throw new ProtocolError(
          RPC_ERROR_CODES.INVALID_PARAMS,
          `Workspace rootPath does not exist or is not a directory: ${params.rootPath}`,
        );
      }

      const repo = this.workspaceRepo;
      const manager = this.dbManager;
      if (!repo || !manager) {
        throw new ProtocolError(RPC_ERROR_CODES.INTERNAL_ERROR, 'Daemon persistence unavailable');
      }

      const vcsType = fs.existsSync(path.join(resolvedPath, '.git')) ? 'git' : 'none';
      const workspace = repo.registerOrOpen({
        rootPath: resolvedPath,
        vcsType,
      });

      const wsDb = manager.getWorkspaceDatabase(workspace.id);
      const auditLogger = new AuditLogger(wsDb);

      if (!this.recoveredWorkspaces.has(workspace.id)) {
        const recovery = new RecoveryService(wsDb, auditLogger, this.processOps);
        await recovery.runRecovery(this.bootToken);
        this.recoveredWorkspaces.add(workspace.id);
      }

      const manifestGuard = new ProtectedManifestGuard(wsDb);
      const baselineScan = manifestGuard.scanAndInitializeBaselines(workspace.rootPath);

      const indexedRow = wsDb.prepare('SELECT COUNT(*) as count FROM indexed_files').get() as {
        count: number;
      };

      auditLogger.log({
        actor: 'user',
        action: 'workspace.open',
        target: workspace.rootPath,
        outcome: 'succeeded',
        detail: {
          workspaceId: workspace.id,
          baselinesClean: baselineScan.clean,
          driftedFiles: baselineScan.driftedFiles,
        },
      });

      this.openWorkspaceIds.add(workspace.id);

      return WorkspaceOpenResultSchema.parse({
        workspace,
        gitStatus: readGitStatusSummary(workspace.rootPath),
        indexStatus: {
          indexedFileCount: indexedRow.count,
          baselinesClean: baselineScan.clean,
          driftedCount: baselineScan.driftedFiles.length,
        },
      });
    });

    server.registerHandler('workspace.close', (rawParams) => {
      this.assertWorkspaceRpcReady();
      const params = this.parseWithSchema(WorkspaceCloseParamsSchema, rawParams);
      this.openWorkspaceIds.delete(params.workspaceId);
      this.dbManager?.closeWorkspace(params.workspaceId);
      return OkResultSchema.parse({ ok: true });
    });

    server.registerHandler('workspace.relocate', (rawParams) => {
      this.assertWorkspaceRpcReady();
      const params = this.parseWithSchema(WorkspaceRelocateParamsSchema, rawParams);
      const resolvedNewRoot = path.resolve(params.newRootPath);

      if (!fs.existsSync(resolvedNewRoot) || !fs.statSync(resolvedNewRoot).isDirectory()) {
        throw new ProtocolError(
          RPC_ERROR_CODES.INVALID_PARAMS,
          `Target newRootPath does not exist or is not a directory: ${params.newRootPath}`,
        );
      }

      const repo = this.workspaceRepo;
      if (!repo) {
        throw new ProtocolError(RPC_ERROR_CODES.INTERNAL_ERROR, 'WorkspaceRepo unavailable');
      }

      try {
        const workspace = repo.relocate({
          id: params.workspaceId,
          newRootPath: resolvedNewRoot,
        });
        return WorkspaceRelocateResultSchema.parse({ workspace });
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err);
        if (msg.includes('RESOURCE_CONFLICT')) {
          throw new ProtocolError(RPC_ERROR_CODES.RESOURCE_CONFLICT, msg);
        }
        throw new ProtocolError(RPC_ERROR_CODES.INVALID_PARAMS, msg);
      }
    });

    server.registerHandler('workspace.listRecent', (rawParams) => {
      this.assertWorkspaceRpcReady();
      this.parseWithSchema(WorkspaceListRecentParamsSchema, rawParams);
      const repo = this.workspaceRepo;
      if (!repo) {
        throw new ProtocolError(RPC_ERROR_CODES.INTERNAL_ERROR, 'WorkspaceRepo unavailable');
      }
      return WorkspaceListRecentResultSchema.parse({
        workspaces: repo.listRecent(),
      });
    });

    server.registerHandler('workspace.getScriptTrust', (rawParams) => {
      const params = this.parseWithSchema(WorkspaceGetScriptTrustParamsSchema, rawParams);
      this.requireWorkspaceExists(params.workspaceId);
      const manager = this.dbManager;
      if (!manager) {
        throw new ProtocolError(RPC_ERROR_CODES.INTERNAL_ERROR, 'DatabaseManager unavailable');
      }
      const wsDb = manager.getWorkspaceDatabase(params.workspaceId);
      const trustGuard = new ProjectScriptTrustGuard(wsDb);
      const trustEntries = trustGuard.getTrustEntries(params.workspaceId, params.scriptScope);
      return WorkspaceGetScriptTrustResultSchema.parse({ trustEntries });
    });

    server.registerHandler('workspace.revokeScriptTrust', (rawParams) => {
      const params = this.parseWithSchema(WorkspaceRevokeScriptTrustParamsSchema, rawParams);
      this.requireWorkspaceExists(params.workspaceId);
      const manager = this.dbManager;
      if (!manager) {
        throw new ProtocolError(RPC_ERROR_CODES.INTERNAL_ERROR, 'DatabaseManager unavailable');
      }
      const wsDb = manager.getWorkspaceDatabase(params.workspaceId);
      const trustGuard = new ProjectScriptTrustGuard(wsDb);
      trustGuard.revokeTrust(params.workspaceId, params.scriptScope);

      new AuditLogger(wsDb).log({
        actor: 'user',
        action: 'workspace.revokeScriptTrust',
        target: params.scriptScope,
        outcome: 'succeeded',
        detail: { workspaceId: params.workspaceId },
      });

      return OkResultSchema.parse({ ok: true });
    });

    server.registerHandler('audit.list', (rawParams) => {
      const params = this.parseWithSchema(AuditListParamsSchema, rawParams);
      this.requireWorkspaceExists(params.workspaceId);
      const manager = this.dbManager;
      if (!manager) {
        throw new ProtocolError(RPC_ERROR_CODES.INTERNAL_ERROR, 'DatabaseManager unavailable');
      }

      let offset = 0;
      if (params.cursor !== undefined) {
        const parsedOffset = Number.parseInt(params.cursor, 10);
        if (
          !Number.isInteger(parsedOffset) ||
          parsedOffset < 0 ||
          String(parsedOffset) !== params.cursor
        ) {
          throw new ProtocolError(
            RPC_ERROR_CODES.INVALID_PARAMS,
            `Invalid audit cursor: ${params.cursor}`,
          );
        }
        offset = parsedOffset;
      }

      const limit = params.limit ?? 50;
      const wsDb = manager.getWorkspaceDatabase(params.workspaceId);
      const logger = new AuditLogger(wsDb);

      const queryParams: {
        runId?: string;
        approvalId?: string;
        action?: string;
        limit?: number;
        offset?: number;
      } = {
        limit: limit + 1,
        offset,
      };
      if (params.runId !== undefined) queryParams.runId = params.runId;
      if (params.approvalId !== undefined) queryParams.approvalId = params.approvalId;
      if (params.action !== undefined) queryParams.action = params.action;

      const rows = logger.list(queryParams);
      const hasMore = rows.length > limit;
      const entries = hasMore ? rows.slice(0, limit) : rows;
      const nextCursor = hasMore ? String(offset + limit) : undefined;

      return AuditListResultSchema.parse({
        entries,
        ...(nextCursor !== undefined ? { nextCursor } : {}),
      });
    });

    server.registerHandler('terminal.list', (rawParams) => {
      this.assertWorkspaceRpcReady();
      const params = this.parseWithSchema(TerminalListParamsSchema, rawParams);
      const manager = this.dbManager;
      if (!manager) {
        throw new ProtocolError(RPC_ERROR_CODES.INTERNAL_ERROR, 'DatabaseManager unavailable');
      }

      if (params.workspaceId !== undefined) {
        this.requireWorkspaceExists(params.workspaceId);
        const wsDb = manager.getWorkspaceDatabase(params.workspaceId);
        const sessions = new ProcessTracker(wsDb, this.processOps).listSessions();
        return TerminalListResultSchema.parse({ sessions });
      }

      const sessions = [...this.openWorkspaceIds].flatMap((wsId) => {
        const wsDb = manager.getWorkspaceDatabase(wsId);
        return new ProcessTracker(wsDb, this.processOps).listSessions();
      });
      return TerminalListResultSchema.parse({ sessions });
    });

    server.registerHandler('terminal.killCommand', (rawParams) => {
      this.assertWorkspaceRpcReady();
      const params = this.parseWithSchema(TerminalKillCommandParamsSchema, rawParams);
      const manager = this.dbManager;
      const repo = this.workspaceRepo;
      if (!manager || !repo) {
        throw new ProtocolError(RPC_ERROR_CODES.INTERNAL_ERROR, 'Daemon persistence unavailable');
      }

      const candidateWsIds = new Set<string>([
        ...this.openWorkspaceIds,
        ...repo.listRecent().map((w) => w.id),
      ]);

      for (const wsId of candidateWsIds) {
        const wsDbPath = path.join(this.dataDir, 'workspaces', wsId, 'workspace.db');
        if (!fs.existsSync(wsDbPath)) {
          continue;
        }
        const wsDb = manager.getWorkspaceDatabase(wsId);
        const cmdRow = wsDb
          .prepare('SELECT id FROM command_executions WHERE id = ?')
          .get(params.commandId) as { id: string } | undefined;

        if (cmdRow) {
          const tracker = new ProcessTracker(wsDb, this.processOps);
          const verdict = tracker.terminateCommandExecution(params.commandId);
          new AuditLogger(wsDb).log({
            actor: 'user',
            action: 'terminal.killCommand',
            target: params.commandId,
            outcome: verdict.terminationState === 'unconfirmed_orphan' ? 'failed' : 'succeeded',
            detail: { terminationState: verdict.terminationState, status: verdict.status },
          });
          return OkResultSchema.parse({ ok: true });
        }
      }

      throw new ProtocolError(
        RPC_ERROR_CODES.INVALID_PARAMS,
        `Command execution not found: ${params.commandId}`,
      );
    });

    server.registerHandler('settings.get', (rawParams) => {
      this.assertWorkspaceRpcReady();
      const params = this.parseWithSchema(SettingsGetParamsSchema, rawParams);
      if (params.scope.startsWith('workspace:')) {
        const wsId = params.scope.slice('workspace:'.length);
        this.requireWorkspaceExists(wsId);
      }

      const globalDb = this.dbManager?.getGlobalDatabase();
      if (!globalDb) {
        throw new ProtocolError(RPC_ERROR_CODES.INTERNAL_ERROR, 'Global database unavailable');
      }

      const rows = globalDb
        .prepare('SELECT key, value_json FROM settings WHERE scope = ?')
        .all(params.scope) as Array<{ key: string; value_json: string }>;

      const values: Record<string, unknown> = {};
      for (const row of rows) {
        values[row.key] = JSON.parse(row.value_json) as unknown;
      }

      return SettingsResultSchema.parse({
        scope: params.scope,
        values,
      });
    });

    server.registerHandler('settings.update', (rawParams) => {
      this.assertWorkspaceRpcReady();
      const params = this.parseWithSchema(SettingsUpdateParamsSchema, rawParams);
      if (params.scope.startsWith('workspace:')) {
        const wsId = params.scope.slice('workspace:'.length);
        this.requireWorkspaceExists(wsId);
      }

      const globalDb = this.dbManager?.getGlobalDatabase();
      if (!globalDb) {
        throw new ProtocolError(RPC_ERROR_CODES.INTERNAL_ERROR, 'Global database unavailable');
      }

      const now = Date.now();
      const upsertStmt = globalDb.prepare(
        `INSERT INTO settings (scope, key, value_json, updated_at)
         VALUES (?, ?, ?, ?)
         ON CONFLICT(scope, key) DO UPDATE SET
           value_json = excluded.value_json,
           updated_at = excluded.updated_at`,
      );

      const tx = globalDb.transaction(() => {
        for (const [key, value] of Object.entries(params.patch)) {
          upsertStmt.run(params.scope, key, JSON.stringify(value), now);
        }
      });
      tx.immediate();

      const rows = globalDb
        .prepare('SELECT key, value_json FROM settings WHERE scope = ?')
        .all(params.scope) as Array<{ key: string; value_json: string }>;

      const values: Record<string, unknown> = {};
      for (const row of rows) {
        values[row.key] = JSON.parse(row.value_json) as unknown;
      }

      return SettingsResultSchema.parse({
        scope: params.scope,
        values,
      });
    });
  }
}
