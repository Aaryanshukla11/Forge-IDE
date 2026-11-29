import {
  parseNdjsonFrame,
  ProtocolError,
  RPC_ERROR_CODES,
  serializeNdjsonFrame,
  type JsonRpcEnvelope,
  type JsonRpcErrorResponse,
  type JsonRpcSuccessResponse,
} from '@forge/protocol';
import net from 'node:net';
import { handleAuthHello } from './auth-handler.js';

export interface DaemonIpcServerOptions {
  pipePath: string;
  authToken: string;
  authTimeoutMs?: number;
}

export type RpcHandler = (params: unknown) => unknown;

export class DaemonIpcServer {
  private readonly pipePath: string;
  private readonly authToken: string;
  private readonly authTimeoutMs: number;
  private server: net.Server | null = null;
  private readonly handlers = new Map<string, RpcHandler>();
  private readonly openSockets = new Set<net.Socket>();

  constructor(options: DaemonIpcServerOptions) {
    this.pipePath = options.pipePath;
    this.authToken = options.authToken;
    this.authTimeoutMs = options.authTimeoutMs ?? 3000;
  }

  registerHandler(method: string, handler: RpcHandler): void {
    this.handlers.set(method, handler);
  }

  start(): Promise<void> {
    return new Promise((resolve, reject) => {
      this.server = net.createServer((socket) => {
        this.handleConnection(socket);
      });

      this.server.on('error', (err) => {
        reject(err);
      });

      this.server.listen(this.pipePath, () => {
        resolve();
      });
    });
  }

  stop(): Promise<void> {
    return new Promise((resolve) => {
      for (const socket of this.openSockets) {
        socket.destroy();
      }
      this.openSockets.clear();

      if (this.server) {
        this.server.close(() => {
          this.server = null;
          resolve();
        });
      } else {
        resolve();
      }
    });
  }

  private handleConnection(socket: net.Socket): void {
    this.openSockets.add(socket);
    let isAuthenticated = false;
    let buffer = '';

    // 1. Mandatory 3000ms authentication timeout
    const authTimer = setTimeout(() => {
      if (!isAuthenticated) {
        const errorResponse: JsonRpcErrorResponse = {
          jsonrpc: '2.0',
          id: null,
          error: {
            code: RPC_ERROR_CODES.UNAUTHORIZED,
            message: 'Authentication timeout: auth.hello was not received within 3000ms',
          },
        };
        try {
          socket.write(serializeNdjsonFrame(errorResponse), () => {
            socket.destroy();
          });
        } catch {
          socket.destroy();
        }
      }
    }, this.authTimeoutMs);

    socket.on('close', () => {
      clearTimeout(authTimer);
      this.openSockets.delete(socket);
    });

    socket.on('error', () => {
      clearTimeout(authTimer);
      this.openSockets.delete(socket);
    });

    socket.on('data', (chunk) => {
      buffer += chunk.toString('utf8');

      // Process complete newline-delimited frames
      let newlineIdx = buffer.indexOf('\n');
      while (newlineIdx !== -1) {
        const line = buffer.slice(0, newlineIdx).trim();
        buffer = buffer.slice(newlineIdx + 1);

        if (line.length > 0) {
          void this.processFrame(line, socket, {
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
    socket: net.Socket,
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
      socket.write(serializeNdjsonFrame(errorResp));
      return;
    }

    // Ignore notifications / responses for now if any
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
        socket.write(serializeNdjsonFrame(successResp));
      } else {
        const errorResp: JsonRpcErrorResponse = {
          jsonrpc: '2.0',
          id: request.id,
          error: {
            code: RPC_ERROR_CODES.UNAUTHORIZED,
            message: `Authentication failed: ${authResult.reason}`,
          },
        };
        socket.write(serializeNdjsonFrame(errorResp), () => {
          socket.destroy();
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
      socket.write(serializeNdjsonFrame(errorResp), () => {
        socket.destroy();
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
      socket.write(serializeNdjsonFrame(errorResp));
      return;
    }

    try {
      const result = await handler(request.params);
      const successResp: JsonRpcSuccessResponse = {
        jsonrpc: '2.0',
        id: request.id,
        result,
      };
      socket.write(serializeNdjsonFrame(successResp));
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
      socket.write(serializeNdjsonFrame(errorResp));
    }
  }
}
