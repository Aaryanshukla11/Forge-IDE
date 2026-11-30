import {
  AUTH_HANDSHAKE_TIMEOUT_MS,
  MAX_INBOUND_IN_FLIGHT,
  MAX_NDJSON_FRAME_BYTES,
  type ProtocolError,
} from '@forge/protocol';
import { AdmissionSemaphore } from './ipc/admission-semaphore.js';
import {
  ConnectionSession,
  type AuthVerificationOutcome,
  type AuthVerifier,
  type ConnectionAuthState,
  type RpcHandler,
  type RpcHandlerContext,
} from './ipc/connection-session.js';
import type {
  BoundedOutboundQueueOptions,
  OutboundBackpressureMetrics,
} from './ipc/outbound-queue.js';
import type {
  IpcConnection,
  IpcTransportServer,
  NamedPipeKernelSecurityInfo,
} from './transports/ipc-transport.js';
import { PosixUdsTransport } from './transports/posix-uds-transport.js';
import { WindowsNamedPipeTransport } from './transports/win32-named-pipe-transport.js';

export type {
  AuthVerificationOutcome,
  AuthVerifier,
  ConnectionAuthState,
  RpcHandler,
  RpcHandlerContext,
};

export interface DaemonIpcServerOptions {
  pipePath: string;
  authToken: string;
  authTimeoutMs?: number | undefined;
  transport?: IpcTransportServer | undefined;
  maxFrameBytes?: number | undefined;
  maxInFlightRequests?: number | undefined;
  maxPendingRequestsPerConnection?: number | undefined;
  maxInboundQueueBytes?: number | undefined;
  shutdownGraceMs?: number | undefined;
  outboundQueueOptions?: Omit<BoundedOutboundQueueOptions, 'onFatalError'> | undefined;
  authVerifier?: AuthVerifier | undefined;
}

export interface DaemonIpcSessionSnapshot {
  authState: ConnectionAuthState;
  outbound: OutboundBackpressureMetrics;
  inbound: {
    queuedRequests: number;
    queuedBytes: number;
    readPaused: boolean;
  };
  fatalError: ProtocolError | null;
}

function createPlatformTransport(pipePath: string): IpcTransportServer {
  if (process.platform === 'win32') {
    return new WindowsNamedPipeTransport(pipePath);
  }
  return new PosixUdsTransport(pipePath);
}

/**
 * Hardened Daemon Channel 2 IPC server.
 *
 * Delegates per-connection auth handshake, byte-level NDJSON framing, bounded serial dispatch,
 * `$/cancelRequest` fast-path handling, and bounded `P0-RESP` egress to isolated
 * `ConnectionSession` instances while enforcing a server-wide `MAX_INBOUND_IN_FLIGHT` permit cap.
 */
export class DaemonIpcServer {
  private readonly pipePath: string;
  private readonly authToken: string;
  private readonly authTimeoutMs: number;
  private readonly maxFrameBytes: number;
  private readonly maxPendingRequestsPerConnection: number | undefined;
  private readonly maxInboundQueueBytes: number | undefined;
  private readonly shutdownGraceMs: number | undefined;
  private readonly outboundQueueOptions:
    Omit<BoundedOutboundQueueOptions, 'onFatalError'> | undefined;
  private readonly authVerifier: AuthVerifier | undefined;
  private readonly customTransport: IpcTransportServer | undefined;
  private readonly semaphore: AdmissionSemaphore;
  private readonly handlers = new Map<string, RpcHandler>();
  private readonly sessions = new Set<ConnectionSession>();
  private transport: IpcTransportServer | null = null;
  private stopping = false;

  constructor(options: DaemonIpcServerOptions) {
    this.pipePath = options.pipePath;
    this.authToken = options.authToken;
    this.authTimeoutMs = options.authTimeoutMs ?? AUTH_HANDSHAKE_TIMEOUT_MS;
    this.maxFrameBytes = options.maxFrameBytes ?? MAX_NDJSON_FRAME_BYTES;
    this.maxPendingRequestsPerConnection = options.maxPendingRequestsPerConnection;
    this.maxInboundQueueBytes = options.maxInboundQueueBytes;
    this.shutdownGraceMs = options.shutdownGraceMs;
    this.outboundQueueOptions = options.outboundQueueOptions;
    this.authVerifier = options.authVerifier;
    this.customTransport = options.transport;
    this.semaphore = new AdmissionSemaphore(options.maxInFlightRequests ?? MAX_INBOUND_IN_FLIGHT);
  }

  registerHandler(method: string, handler: RpcHandler): void {
    this.handlers.set(method, handler);
  }

  getInFlightCount(): number {
    return this.semaphore.inFlightCount;
  }

  getConnectionCount(): number {
    return this.sessions.size;
  }

  getSessionSnapshots(): DaemonIpcSessionSnapshot[] {
    return [...this.sessions].map((session) => ({
      authState: session.authState,
      outbound: session.getOutboundMetrics(),
      inbound: session.getInboundStats(),
      fatalError: session.fatalError,
    }));
  }

  async start(): Promise<void> {
    if (this.transport) {
      throw new Error('DaemonIpcServer is already running');
    }

    this.stopping = false;
    const transport = this.customTransport ?? createPlatformTransport(this.pipePath);
    try {
      await transport.listen((conn) => {
        this.handleConnection(conn);
      });
      this.transport = transport;
    } catch (err: unknown) {
      await transport.close().catch(() => undefined);
      throw err;
    }
  }

  async stop(): Promise<void> {
    this.stopping = true;
    const activeSessions = [...this.sessions];
    await Promise.allSettled(activeSessions.map((session) => session.shutdown()));
    this.sessions.clear();

    if (this.transport) {
      const current = this.transport;
      this.transport = null;
      await current.close();
    }
    this.stopping = false;
  }

  getKernelSecurityInfo(): NamedPipeKernelSecurityInfo | null {
    if (!this.transport?.getKernelSecurityInfo) {
      return null;
    }
    return this.transport.getKernelSecurityInfo();
  }

  private handleConnection(conn: IpcConnection): void {
    if (this.stopping) {
      conn.destroy();
      return;
    }

    const session = new ConnectionSession(conn, {
      authToken: this.authToken,
      pipePath: this.pipePath,
      authTimeoutMs: this.authTimeoutMs,
      maxFrameBytes: this.maxFrameBytes,
      maxPendingRequestsPerConnection: this.maxPendingRequestsPerConnection,
      maxInboundQueueBytes: this.maxInboundQueueBytes,
      shutdownGraceMs: this.shutdownGraceMs,
      outboundQueueOptions: this.outboundQueueOptions,
      authVerifier: this.authVerifier,
      semaphore: this.semaphore,
      getHandler: (method) => this.handlers.get(method),
      onSessionClosed: (closedSession) => {
        this.sessions.delete(closedSession);
      },
    });

    if (session.authState !== 'CLOSED') {
      this.sessions.add(session);
    }
  }
}
