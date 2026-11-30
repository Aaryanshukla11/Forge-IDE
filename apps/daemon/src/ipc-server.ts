import {
  AUTH_HANDSHAKE_TIMEOUT_MS,
  MAX_NDJSON_FRAME_BYTES,
  parseNdjsonFrame,
  ProtocolError,
  RPC_ERROR_CODES,
  serializeNdjsonFrame,
  type JsonRpcEnvelope,
  type JsonRpcErrorResponse,
  type JsonRpcSuccessResponse,
} from '@forge/protocol';
import { handleAuthHello } from './auth-handler.js';
import type {
  IpcConnection,
  IpcTransportServer,
  NamedPipeKernelSecurityInfo,
} from './transports/ipc-transport.js';
import { PosixUdsTransport } from './transports/posix-uds-transport.js';
import { WindowsNamedPipeTransport } from './transports/win32-named-pipe-transport.js';

export interface DaemonIpcServerOptions {
  pipePath: string;
  authToken: string;
  authTimeoutMs?: number;
  transport?: IpcTransportServer;
}

export type RpcHandler = (params: unknown) => unknown;

function createPlatformTransport(pipePath: string): IpcTransportServer {
  if (process.platform === 'win32') {
    return new WindowsNamedPipeTransport(pipePath);
  }
  return new PosixUdsTransport(pipePath);
}

export class DaemonIpcServer {
  private readonly pipePath: string;
  private readonly authToken: string;
  private readonly authTimeoutMs: number;
  private transport: IpcTransportServer | null = null;
  private readonly customTransport: IpcTransportServer | undefined;
  private readonly handlers = new Map<string, RpcHandler>();
  private readonly openConnections = new Set<IpcConnection>();

  constructor(options: DaemonIpcServerOptions) {
    this.pipePath = options.pipePath;
    this.authToken = options.authToken;
    this.authTimeoutMs = options.authTimeoutMs ?? AUTH_HANDSHAKE_TIMEOUT_MS;
    this.customTransport = options.transport;
  }

  registerHandler(method: string, handler: RpcHandler): void {
    this.handlers.set(method, handler);
  }

  async start(): Promise<void> {
    if (this.transport) {
      throw new Error('DaemonIpcServer is already running');
    }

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
    for (const conn of this.openConnections) {
      conn.destroy();
    }
    this.openConnections.clear();

    if (this.transport) {
      const current = this.transport;
      this.transport = null;
      await current.close();
    }
  }

  getKernelSecurityInfo(): NamedPipeKernelSecurityInfo | null {
    if (!this.transport?.getKernelSecurityInfo) {
      return null;
    }
    return this.transport.getKernelSecurityInfo();
  }

  private handleConnection(conn: IpcConnection): void {
    this.openConnections.add(conn);
    let isAuthenticated = false;
    let buffer = '';

    const authTimer = setTimeout(() => {
      if (!isAuthenticated) {
        const errorResponse: JsonRpcErrorResponse = {
          jsonrpc: '2.0',
          id: null,
          error: {
            code: RPC_ERROR_CODES.UNAUTHORIZED,
            message: `Authentication timeout: auth.hello was not received within ${String(this.authTimeoutMs)}ms`,
          },
        };
        try {
          conn.write(serializeNdjsonFrame(errorResponse), () => {
            conn.destroy();
          });
        } catch {
          conn.destroy();
        }
      }
    }, this.authTimeoutMs);

    conn.onClose(() => {
      clearTimeout(authTimer);
      this.openConnections.delete(conn);
    });

    conn.onError(() => {
      clearTimeout(authTimer);
      this.openConnections.delete(conn);
    });

    conn.onData((chunk) => {
      buffer += chunk.toString('utf8');

      if (Buffer.byteLength(buffer, 'utf8') > MAX_NDJSON_FRAME_BYTES) {
        clearTimeout(authTimer);
        const errorResponse: JsonRpcErrorResponse = {
          jsonrpc: '2.0',
          id: null,
          error: {
            code: RPC_ERROR_CODES.INVALID_REQUEST,
            message: `NDJSON frame exceeded maximum allowed size (${String(MAX_NDJSON_FRAME_BYTES)} bytes)`,
          },
        };
        conn.write(serializeNdjsonFrame(errorResponse), () => {
          conn.destroy();
        });
        buffer = '';
        return;
      }

      let newlineIdx = buffer.indexOf('\n');
      while (newlineIdx !== -1) {
        const line = buffer.slice(0, newlineIdx).trim();
        buffer = buffer.slice(newlineIdx + 1);

        if (line.length > 0) {
          void this.processFrame(line, conn, {
            getIsAuthenticated: () => isAuthenticated,
            setIsAuthenticated: (val: boolean) => {
              isAuthenticated = val;
              clearTimeout(authTimer);
            },
          });
        }
        newlineIdx = buffer.indexOf('\n');
      }
    });
  }

  private async processFrame(
    rawLine: string,
    conn: IpcConnection,
    authContext: {
      getIsAuthenticated: () => boolean;
      setIsAuthenticated: (val: boolean) => void;
    },
  ): Promise<void> {
    let envelope: JsonRpcEnvelope;
    try {
      envelope = parseNdjsonFrame(rawLine);
    } catch (err: unknown) {
      const protoErr = err instanceof ProtocolError ? err : null;
      const errorResp: JsonRpcErrorResponse = {
        jsonrpc: '2.0',
        id: null,
        error: {
          code: protoErr?.code ?? RPC_ERROR_CODES.INVALID_REQUEST,
          message: protoErr?.message ?? 'Malformed JSON-RPC frame',
        },
      };
      conn.write(serializeNdjsonFrame(errorResp));
      return;
    }

    if (!('id' in envelope) || !('method' in envelope)) {
      return;
    }

    const request = envelope;

    // First request must be auth.hello
    if (request.method === 'auth.hello') {
      const authResult = handleAuthHello(request.params, this.authToken, this.pipePath);
      if (authResult.success) {
        authContext.setIsAuthenticated(true);
        const successResp: JsonRpcSuccessResponse = {
          jsonrpc: '2.0',
          id: request.id,
          result: authResult.result,
        };
        conn.write(serializeNdjsonFrame(successResp));
      } else {
        const errorResp: JsonRpcErrorResponse = {
          jsonrpc: '2.0',
          id: request.id,
          error: {
            code: RPC_ERROR_CODES.UNAUTHORIZED,
            message: `Authentication failed: ${authResult.reason}`,
          },
        };
        conn.write(serializeNdjsonFrame(errorResp), () => {
          conn.destroy();
        });
      }
      return;
    }

    // All other methods require established authentication
    if (!authContext.getIsAuthenticated()) {
      const errorResp: JsonRpcErrorResponse = {
        jsonrpc: '2.0',
        id: request.id,
        error: {
          code: RPC_ERROR_CODES.UNAUTHORIZED,
          message: 'Connection is unauthenticated: auth.hello is required first',
        },
      };
      conn.write(serializeNdjsonFrame(errorResp), () => {
        conn.destroy();
      });
      return;
    }

    // Authenticated request dispatch
    const handler = this.handlers.get(request.method);
    if (!handler) {
      const errorResp: JsonRpcErrorResponse = {
        jsonrpc: '2.0',
        id: request.id,
        error: {
          code: RPC_ERROR_CODES.INVALID_REQUEST,
          message: `Method '${request.method}' not found`,
        },
      };
      conn.write(serializeNdjsonFrame(errorResp));
      return;
    }

    try {
      const result = await handler(request.params);
      const successResp: JsonRpcSuccessResponse = {
        jsonrpc: '2.0',
        id: request.id,
        result,
      };
      conn.write(serializeNdjsonFrame(successResp));
    } catch (err: unknown) {
      const protoErr = err instanceof ProtocolError ? err : null;
      const errorResp: JsonRpcErrorResponse = {
        jsonrpc: '2.0',
        id: request.id,
        error: {
          code: protoErr?.code ?? RPC_ERROR_CODES.INTERNAL_ERROR,
          message: err instanceof Error ? err.message : String(err),
        },
      };
      conn.write(serializeNdjsonFrame(errorResp));
    }
  }
}
