import {
  formatC2dRequestId,
  parseNdjsonFrame,
  PROTOCOL_VERSION,
  RPC_ERROR_CODES,
  type JsonRpcErrorResponse,
  type JsonRpcRequest,
  type JsonRpcSuccessResponse,
} from '@forge/protocol';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  computeServerProof,
  DaemonIpcServer,
  handleAuthHello,
  parseStdinBootstrap,
  verifyAuthToken,
} from '../src/index.js';

describe('apps/daemon: Stdin Bootstrap & Auth Hello Handshake', () => {
  const validToken = 'a'.repeat(64);

  it('parses valid bootstrap payload from stdin JSON line', () => {
    const payload = JSON.stringify({
      pipePath: '\\\\.\\pipe\\forge-ide-test-pipe',
      authToken: validToken,
    });
    const parsed = parseStdinBootstrap(payload);
    expect(parsed.pipePath).toBe('\\\\.\\pipe\\forge-ide-test-pipe');
    expect(parsed.authToken).toBe(validToken);
  });

  it('rejects invalid or missing bootstrap tokens', () => {
    expect(() => parseStdinBootstrap('')).toThrow(/Empty/);
    expect(() => parseStdinBootstrap('not-json')).toThrow(/Malformed JSON/);
    expect(() =>
      parseStdinBootstrap(JSON.stringify({ pipePath: 'test', authToken: 'short-token' })),
    ).toThrow();
  });

  it('computes and verifies HMAC-SHA256 server proof in handleAuthHello', () => {
    const clientNonce = '1234567890abcdef1234567890abcdef';
    const pipePath = '\\\\.\\pipe\\forge-ide-test-pipe';

    const res = handleAuthHello(
      {
        token: validToken,
        clientVersion: '0.1.0',
        clientNonce,
      },
      validToken,
      pipePath,
    );

    expect(res.success).toBe(true);
    if (res.success) {
      expect(res.result.protocolVersion).toBe(PROTOCOL_VERSION);
      const expectedProof = computeServerProof(validToken, clientNonce, pipePath);
      expect(res.result.serverProof).toBe(expectedProof);
    }
  });

  it('rejects candidate tokens with mismatching value or length', () => {
    expect(verifyAuthToken('b'.repeat(64), validToken)).toBe(false);
    expect(verifyAuthToken('short', validToken)).toBe(false);
    expect(verifyAuthToken(validToken, validToken)).toBe(true);
  });
});

describe('apps/daemon: DaemonIpcServer', () => {
  const authToken = 'f'.repeat(64);
  let pipePath: string;
  let server: DaemonIpcServer;

  beforeEach(() => {
    if (process.platform === 'win32') {
      pipePath = `\\\\.\\pipe\\forge-daemon-test-${String(Date.now())}-${String(Math.floor(Math.random() * 10000))}`;
    } else {
      pipePath = path.join(os.tmpdir(), `forge-daemon-test-${String(Date.now())}.sock`);
    }
    server = new DaemonIpcServer({
      pipePath,
      authToken,
      authTimeoutMs: 500, // Short timeout for unit testing
    });
  });

  afterEach(async () => {
    await server.stop();
  });

  function connectClient(): Promise<{
    socket: net.Socket;
    readFrame: () => Promise<string>;
    sendFrame: (envelope: unknown) => void;
  }> {
    return new Promise((resolve, reject) => {
      const socket = net.createConnection(pipePath, () => {
        let buffer = '';
        const pendingResolvers: Array<(line: string) => void> = [];

        socket.on('data', (chunk) => {
          buffer += chunk.toString('utf8');
          let idx = buffer.indexOf('\n');
          while (idx !== -1) {
            const line = buffer.slice(0, idx).trim();
            buffer = buffer.slice(idx + 1);
            if (line.length > 0) {
              const resolver = pendingResolvers.shift();
              if (resolver) {
                resolver(line);
              }
            }
            idx = buffer.indexOf('\n');
          }
        });

        socket.on('close', () => {
          if (buffer.trim().length > 0) {
            const resolver = pendingResolvers.shift();
            if (resolver) {
              resolver(buffer.trim());
              buffer = '';
            }
          }
        });

        const readFrame = (): Promise<string> => {
          return new Promise((res) => {
            pendingResolvers.push(res);
          });
        };

        const sendFrame = (envelope: unknown) => {
          socket.write(`${JSON.stringify(envelope)}\n`);
        };

        resolve({ socket, readFrame, sendFrame });
      });

      socket.on('error', (err) => {
        reject(err);
      });
    });
  }

  it('authenticates client successfully on valid auth.hello and resolves RPC handlers', async () => {
    // Register test RPC handler
    server.registerHandler('workspace.ping', (params) => {
      return { pong: true, received: params };
    });

    await server.start();

    const client = await connectClient();
    try {
      // 1. Send auth.hello
      const helloRequest: JsonRpcRequest = {
        jsonrpc: '2.0',
        id: formatC2dRequestId(1),
        method: 'auth.hello',
        params: {
          token: authToken,
          clientVersion: '0.1.0',
          clientNonce: 'abcdefabcdefabcdefabcdefabcdef12',
        },
      };

      client.sendFrame(helloRequest);
      const rawHelloResp = await client.readFrame();
      const helloResp = parseNdjsonFrame(rawHelloResp) as JsonRpcSuccessResponse;

      expect(helloResp.id).toBe('c2d:1');
      const helloResult = helloResp.result as { serverProof: string; protocolVersion: string };
      expect(helloResult.protocolVersion).toBe(PROTOCOL_VERSION);
      expect(helloResult.serverProof).toHaveLength(64);

      // 2. Call authenticated RPC method
      const pingRequest: JsonRpcRequest = {
        jsonrpc: '2.0',
        id: formatC2dRequestId(2),
        method: 'workspace.ping',
        params: { message: 'hello daemon' },
      };

      client.sendFrame(pingRequest);
      const rawPingResp = await client.readFrame();
      const pingResp = parseNdjsonFrame(rawPingResp) as JsonRpcSuccessResponse;

      expect(pingResp.id).toBe('c2d:2');
      expect(pingResp.result).toEqual({ pong: true, received: { message: 'hello daemon' } });
    } finally {
      client.socket.destroy();
    }
  });

  it('rejects unauthenticated requests sent before auth.hello and closes connection', async () => {
    await server.start();

    const client = await connectClient();
    try {
      const pingRequest: JsonRpcRequest = {
        jsonrpc: '2.0',
        id: formatC2dRequestId(1),
        method: 'workspace.ping',
        params: {},
      };

      client.sendFrame(pingRequest);
      const rawResp = await client.readFrame();
      const errResp = parseNdjsonFrame(rawResp) as JsonRpcErrorResponse;

      expect(errResp.error.code).toBe(RPC_ERROR_CODES.UNAUTHORIZED);
      expect(errResp.error.message).toContain('unauthenticated');
    } finally {
      client.socket.destroy();
    }
  });

  it('destroys socket with -32001 if authentication times out', async () => {
    await server.start();

    const client = await connectClient();
    try {
      // Wait for auth timeout (500ms in test)
      const rawResp = await client.readFrame();
      const errResp = parseNdjsonFrame(rawResp) as JsonRpcErrorResponse;

      expect(errResp.error.code).toBe(RPC_ERROR_CODES.UNAUTHORIZED);
      expect(errResp.error.message).toContain('timeout');
    } finally {
      client.socket.destroy();
    }
  });
});
