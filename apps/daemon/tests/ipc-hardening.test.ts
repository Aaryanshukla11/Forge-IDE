import {
  CANCEL_REQUEST_METHOD,
  formatC2dRequestId,
  MAX_INBOUND_IN_FLIGHT,
  parseNdjsonFrame,
  RPC_ERROR_CODES,
  type JsonRpcErrorResponse,
  type JsonRpcSuccessResponse,
  type ProtocolError,
} from '@forge/protocol';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, describe, expect, it } from 'vitest';
import {
  BoundedOutboundQueue,
  DaemonIpcServer,
  NdjsonByteFramer,
  type IpcBackpressureTelemetry,
  type IpcConnection,
  type IpcTransportServer,
  type NdjsonFrameError,
} from '../src/index.js';

const AUTH_TOKEN = 'c'.repeat(64);
const TEST_NONCE = '1234567890abcdef1234567890abcdef';
const runWin32Test = process.platform === 'win32' ? it : it.skip;

function uniquePipePath(suffix: string): string {
  const unique = `${String(Date.now())}-${String(Math.floor(Math.random() * 100000))}-${suffix}`;
  if (process.platform === 'win32') {
    return `\\\\.\\pipe\\forge-hardening-${unique}`;
  }
  return path.join(os.tmpdir(), `forge-hardening-${unique}.sock`);
}

function makeAuthHello(idNum = 1, token = AUTH_TOKEN) {
  return {
    jsonrpc: '2.0' as const,
    id: formatC2dRequestId(idNum),
    method: 'auth.hello',
    params: {
      token,
      clientVersion: '0.1.0',
      clientNonce: TEST_NONCE,
    },
  };
}

class LegacyVoidConnection implements IpcConnection {
  private readonly dataListeners = new Set<(chunk: Buffer) => void>();
  private readonly closeListeners = new Set<() => void>();
  private readonly errorListeners = new Set<(err: Error) => void>();
  readonly writtenPayloads: string[] = [];
  destroyed = false;

  onData(listener: (chunk: Buffer) => void): void {
    this.dataListeners.add(listener);
  }

  onClose(listener: () => void): void {
    this.closeListeners.add(listener);
  }

  onError(listener: (err: Error) => void): void {
    this.errorListeners.add(listener);
  }

  write(data: string | Buffer, onFlushed?: () => void): void {
    this.writtenPayloads.push(typeof data === 'string' ? data : data.toString('utf8'));
    if (onFlushed) {
      queueMicrotask(() => {
        onFlushed();
      });
    }
  }

  destroy(): void {
    if (this.destroyed) {
      return;
    }
    this.destroyed = true;
    for (const listener of [...this.closeListeners]) {
      listener();
    }
  }

  pushIncoming(raw: string | Buffer): void {
    const buf = typeof raw === 'string' ? Buffer.from(raw, 'utf8') : raw;
    for (const listener of [...this.dataListeners]) {
      listener(buf);
    }
  }
}

class FaultInjectionConnection implements IpcConnection {
  private readonly dataListeners = new Set<(chunk: Buffer) => void>();
  private readonly closeListeners = new Set<() => void>();
  private readonly errorListeners = new Set<(err: Error) => void>();
  private readonly drainListeners = new Set<() => void>();
  private readonly pendingWriteCallbacks: Array<{
    bytes: number;
    cb: ((err?: Error) => void) | undefined;
  }> = [];

  readonly writes: Buffer[] = [];
  readonly writtenStrings: string[] = [];
  pauseCount = 0;
  resumeCount = 0;
  readPaused = false;
  destroyed = false;
  autoAckWrites = true;
  backpressuredOnWrite = false;
  simulatedNativeQueuedBytes = 0;
  simulatedOsInFlightBytes = 0;
  failNextWriteWith: Error | null = null;

  onData(listener: (chunk: Buffer) => void): void {
    this.dataListeners.add(listener);
  }

  onClose(listener: () => void): void {
    this.closeListeners.add(listener);
  }

  onError(listener: (err: Error) => void): void {
    this.errorListeners.add(listener);
  }

  onDrain(listener: () => void): () => void {
    this.drainListeners.add(listener);
    return () => {
      this.drainListeners.delete(listener);
    };
  }

  write(data: string | Buffer, onFlushed?: () => void): void {
    this.writeControlled(
      data,
      onFlushed
        ? () => {
            onFlushed();
          }
        : undefined,
    );
  }

  writeControlled(data: string | Buffer, onComplete?: (err?: Error) => void): boolean {
    const buf = typeof data === 'string' ? Buffer.from(data, 'utf8') : data;
    if (this.destroyed) {
      if (onComplete) {
        queueMicrotask(() => {
          onComplete(new Error('FaultInjectionConnection destroyed'));
        });
      }
      return false;
    }

    if (this.failNextWriteWith) {
      const err = this.failNextWriteWith;
      this.failNextWriteWith = null;
      if (onComplete) {
        queueMicrotask(() => {
          onComplete(err);
        });
      }
      return false;
    }

    this.writes.push(buf);
    this.writtenStrings.push(buf.toString('utf8'));

    if (this.autoAckWrites) {
      if (onComplete) {
        queueMicrotask(() => {
          onComplete(undefined);
        });
      }
      return !this.backpressuredOnWrite;
    }

    this.simulatedOsInFlightBytes += buf.byteLength;
    this.pendingWriteCallbacks.push({ bytes: buf.byteLength, cb: onComplete });
    return !this.backpressuredOnWrite;
  }

  flushManualWrite(ok = true, errorMessage = 'Injected writeAck failure'): void {
    const entry = this.pendingWriteCallbacks.shift();
    if (!entry) {
      return;
    }
    this.simulatedOsInFlightBytes = Math.max(0, this.simulatedOsInFlightBytes - entry.bytes);
    entry.cb?.(ok ? undefined : new Error(errorMessage));
  }

  emitDrainSignal(): void {
    this.backpressuredOnWrite = false;
    for (const listener of [...this.drainListeners]) {
      listener();
    }
  }

  pause(): void {
    this.readPaused = true;
    this.pauseCount += 1;
  }

  resume(): void {
    this.readPaused = false;
    this.resumeCount += 1;
  }

  getWriteTelemetry(): IpcBackpressureTelemetry {
    return {
      jsPendingBytes: 0,
      nativeQueuedBytes: this.simulatedNativeQueuedBytes,
      osInFlightBytes: this.simulatedOsInFlightBytes,
    };
  }

  destroy(): void {
    if (this.destroyed) {
      return;
    }
    this.destroyed = true;
    const pending = [...this.pendingWriteCallbacks];
    this.pendingWriteCallbacks.length = 0;
    this.simulatedNativeQueuedBytes = 0;
    this.simulatedOsInFlightBytes = 0;
    const err = new Error('Connection destroyed');
    for (const entry of pending) {
      entry.cb?.(err);
    }
    for (const listener of [...this.closeListeners]) {
      listener();
    }
  }

  pushIncoming(raw: string | Buffer): void {
    const buf = typeof raw === 'string' ? Buffer.from(raw, 'utf8') : raw;
    for (const listener of [...this.dataListeners]) {
      listener(buf);
    }
  }
}

class MemoryTransportServer implements IpcTransportServer {
  private onConnectionCb: ((conn: IpcConnection) => void) | null = null;
  closed = false;

  listen(onConnection: (conn: IpcConnection) => void): Promise<void> {
    this.closed = false;
    this.onConnectionCb = onConnection;
    return Promise.resolve();
  }

  close(): Promise<void> {
    this.closed = true;
    this.onConnectionCb = null;
    return Promise.resolve();
  }

  accept(conn: IpcConnection): void {
    this.onConnectionCb?.(conn);
  }
}

interface PipeTestClient {
  socket: net.Socket;
  readFrame: () => Promise<string>;
  sendFrame: (envelope: unknown) => void;
  sendRaw: (raw: string | Buffer) => void;
  waitForClose: () => Promise<void>;
}

function connectSocketClient(pipePath: string): Promise<PipeTestClient> {
  return new Promise((resolve, reject) => {
    const socket = net.connect(pipePath);
    let buffer = '';
    const frames: string[] = [];
    const waiters: Array<(line: string) => void> = [];
    let closed = false;
    const closeWaiters: Array<() => void> = [];

    socket.on('data', (chunk) => {
      buffer += chunk.toString('utf8');
      let nl = buffer.indexOf('\n');
      while (nl !== -1) {
        const line = buffer.slice(0, nl).trim();
        buffer = buffer.slice(nl + 1);
        if (line.length > 0) {
          const waiter = waiters.shift();
          if (waiter) {
            waiter(line);
          } else {
            frames.push(line);
          }
        }
        nl = buffer.indexOf('\n');
      }
    });

    socket.on('close', () => {
      closed = true;
      for (const cw of closeWaiters.splice(0)) {
        cw();
      }
    });

    socket.once('error', reject);
    socket.once('connect', () => {
      socket.removeListener('error', reject);
      socket.on('error', () => {
        // swallow expected reset errors when server forcibly terminates pipe
      });
      resolve({
        socket,
        readFrame: () => {
          const immediate = frames.shift();
          if (immediate !== undefined) {
            return Promise.resolve(immediate);
          }
          return new Promise<string>((res) => {
            waiters.push(res);
          });
        },
        sendFrame: (envelope: unknown) => {
          socket.write(`${JSON.stringify(envelope)}\n`);
        },
        sendRaw: (raw: string | Buffer) => {
          socket.write(raw);
        },
        waitForClose: () => {
          if (closed) {
            return Promise.resolve();
          }
          return new Promise<void>((res) => {
            closeWaiters.push(res);
          });
        },
      });
    });
  });
}

async function authenticateClient(client: PipeTestClient, idNum = 1): Promise<void> {
  client.sendFrame(makeAuthHello(idNum));
  const raw = await client.readFrame();
  const parsed = parseNdjsonFrame(raw) as JsonRpcSuccessResponse;
  expect(parsed.id).toBe(formatC2dRequestId(idNum));
  expect('result' in parsed).toBe(true);
}

async function flushMicrotasks(ticks = 6): Promise<void> {
  for (let i = 0; i < ticks; i += 1) {
    await new Promise<void>((resolve) => {
      setTimeout(resolve, 0);
    });
  }
}

describe('apps/daemon: IPC Server Hardening Suite', () => {
  const activeServers: DaemonIpcServer[] = [];
  const activeSockets: net.Socket[] = [];
  const unhandledErrors: unknown[] = [];
  const onUnhandled = (reason: unknown) => {
    unhandledErrors.push(reason);
  };

  process.on('unhandledRejection', onUnhandled);

  afterEach(async () => {
    for (const socket of activeSockets.splice(0)) {
      socket.destroy();
    }
    for (const srv of activeServers.splice(0)) {
      await srv.stop();
    }
    expect(unhandledErrors).toEqual([]);
    unhandledErrors.length = 0;
  });

  afterAll(() => {
    process.off('unhandledRejection', onUnhandled);
  });

  it('preserves full backward compatibility with void-only IpcConnection implementations', async () => {
    const transport = new MemoryTransportServer();
    const server = new DaemonIpcServer({
      pipePath: uniquePipePath('legacy-void'),
      authToken: AUTH_TOKEN,
      transport,
    });
    activeServers.push(server);

    server.registerHandler('echo.void', (params) => ({ ok: true, params }));
    await server.start();

    const conn = new LegacyVoidConnection();
    transport.accept(conn);

    conn.pushIncoming(`${JSON.stringify(makeAuthHello(1))}\n`);
    conn.pushIncoming(
      `${JSON.stringify({ jsonrpc: '2.0', id: formatC2dRequestId(2), method: 'echo.void', params: { v: 42 } })}\n`,
    );

    await flushMicrotasks();

    expect(conn.writtenPayloads).toHaveLength(2);
    const resp = parseNdjsonFrame(conn.writtenPayloads[1] ?? '') as JsonRpcSuccessResponse;
    expect(resp.result).toEqual({ ok: true, params: { v: 42 } });
    expect(server.getInFlightCount()).toBe(0);
  });

  it('decodes multi-byte UTF-8 split across chunks cleanly and allows aggregate chunks > maxFrameBytes when individual frames are within limit', () => {
    const frames: Array<{ line: string; bytes: number }> = [];
    const errors: NdjsonFrameError[] = [];

    const framer = new NdjsonByteFramer({
      maxFrameBytes: 128,
      onFrame: (line, bytes) => {
        frames.push({ line, bytes });
      },
      onError: (err) => {
        errors.push(err);
      },
    });

    // Scenario 1: Split 4-byte UTF-8 emoji '🚀' (F0 9F 9A 80) across two chunks
    const line1 = Buffer.from('{"msg":"🚀-ok"}\n', 'utf8');
    const emojiIdx = line1.indexOf(0xf0);
    expect(framer.push(line1.subarray(0, emojiIdx + 2))).toBe(true);
    expect(framer.push(line1.subarray(emojiIdx + 2))).toBe(true);
    expect(errors).toHaveLength(0);
    expect(frames).toHaveLength(1);
    expect(frames[0]?.line).toBe('{"msg":"🚀-ok"}');

    // Scenario 16: Two valid frames <= 128 bytes each whose combined single chunk exceeds 128 bytes
    const partA = `{"a":"${'x'.repeat(80)}"}\r\n`;
    const partB = `{"b":"${'y'.repeat(80)}"}\n`;
    const combined = Buffer.from(partA + partB, 'utf8');
    expect(combined.byteLength).toBeGreaterThan(128);

    expect(framer.push(combined)).toBe(true);
    expect(errors).toHaveLength(0);
    expect(frames).toHaveLength(3);
    expect(frames[1]?.line).toBe(`{"a":"${'x'.repeat(80)}"}`);
    expect(frames[2]?.line).toBe(`{"b":"${'y'.repeat(80)}"}`);
  });

  it('rejects invalid UTF-8 sequences and runaway incomplete frames fail-closed', () => {
    const utf8Errors: NdjsonFrameError[] = [];
    const utf8Framer = new NdjsonByteFramer({
      maxFrameBytes: 256,
      onFrame: () => undefined,
      onError: (err) => {
        utf8Errors.push(err);
      },
    });

    expect(utf8Framer.push(Buffer.from([0x7b, 0xff, 0xfe, 0x0a]))).toBe(false);
    expect(utf8Errors).toHaveLength(1);
    expect(utf8Errors[0]?.code).toBe('INVALID_UTF8');

    const sizeErrors: NdjsonFrameError[] = [];
    const sizeFramer = new NdjsonByteFramer({
      maxFrameBytes: 32,
      onFrame: () => undefined,
      onError: (err) => {
        sizeErrors.push(err);
      },
    });

    expect(sizeFramer.push(Buffer.alloc(33, 0x61))).toBe(false);
    expect(sizeErrors).toHaveLength(1);
    expect(sizeErrors[0]?.code).toBe('FRAME_TOO_LARGE');
  });

  it('keeps authTimer armed during AUTHENTICATING and rejects late async auth completion with -32001', async () => {
    const transport = new MemoryTransportServer();
    let resolveLateAuth!: (
      val:
        | { success: false; reason: string }
        | {
            success: true;
            result: { daemonVersion: string; protocolVersion: 1; serverProof: string };
          },
    ) => void;
    const server = new DaemonIpcServer({
      pipePath: uniquePipePath('async-auth-timeout'),
      authToken: AUTH_TOKEN,
      authTimeoutMs: 40,
      transport,
      authVerifier: () =>
        new Promise((resolve) => {
          resolveLateAuth = resolve;
        }),
    });
    activeServers.push(server);
    await server.start();

    const conn = new FaultInjectionConnection();
    transport.accept(conn);

    conn.pushIncoming(`${JSON.stringify(makeAuthHello(1))}\n`);
    await new Promise<void>((resolve) => {
      setTimeout(resolve, 90);
    });

    expect(conn.destroyed).toBe(true);
    expect(conn.writtenStrings).toHaveLength(1);
    const errResp = parseNdjsonFrame(conn.writtenStrings[0] ?? '') as JsonRpcErrorResponse;
    expect(errResp.error.code).toBe(RPC_ERROR_CODES.UNAUTHORIZED);

    // Late async resolution after timeout must never promote or leak errors
    resolveLateAuth({
      success: true,
      result: { daemonVersion: '1', protocolVersion: 1, serverProof: 'late' },
    });
    await flushMicrotasks();
    expect(conn.writtenStrings).toHaveLength(1);
  });

  it('rejects all pre-auth frames (notifications, responses, malformed JSON, non-auth requests) and duplicate auth.hello', async () => {
    const transport = new MemoryTransportServer();
    const server = new DaemonIpcServer({
      pipePath: uniquePipePath('preauth-matrix'),
      authToken: AUTH_TOKEN,
      authTimeoutMs: 1000,
      transport,
    });
    activeServers.push(server);
    server.registerHandler('daemon.ping', () => ({ pong: true }));
    await server.start();

    const preAuthInputs = [
      `${JSON.stringify({ jsonrpc: '2.0', method: 'daemon.notify' })}\n`,
      `${JSON.stringify({ jsonrpc: '2.0', method: CANCEL_REQUEST_METHOD, params: { id: formatC2dRequestId(1) } })}\n`,
      `${JSON.stringify({ jsonrpc: '2.0', id: formatC2dRequestId(1), result: { ok: true } })}\n`,
      `${JSON.stringify({ jsonrpc: '2.0', id: formatC2dRequestId(1), method: 'daemon.ping' })}\n`,
      '{"broken_json": \n',
      `${JSON.stringify({ notJsonRpc: true })}\n`,
    ];

    for (const payload of preAuthInputs) {
      const c = new FaultInjectionConnection();
      transport.accept(c);
      c.pushIncoming(payload);
      await flushMicrotasks();
      expect(c.destroyed).toBe(true);
      const err = parseNdjsonFrame(c.writtenStrings[0] ?? '') as JsonRpcErrorResponse;
      expect(err.error.code).toBe(RPC_ERROR_CODES.UNAUTHORIZED);
    }

    // Authenticated duplicate auth.hello returns -32600 without closing session
    const dupConn = new FaultInjectionConnection();
    transport.accept(dupConn);
    dupConn.pushIncoming(`${JSON.stringify(makeAuthHello(1))}\n`);
    dupConn.pushIncoming(`${JSON.stringify(makeAuthHello(2))}\n`);
    dupConn.pushIncoming(
      `${JSON.stringify({ jsonrpc: '2.0', id: formatC2dRequestId(3), method: 'daemon.ping' })}\n`,
    );
    await flushMicrotasks();

    expect(dupConn.destroyed).toBe(false);
    expect(dupConn.writtenStrings).toHaveLength(3);
    const dupResp = parseNdjsonFrame(dupConn.writtenStrings[1] ?? '') as JsonRpcErrorResponse;
    expect(dupResp.error.code).toBe(RPC_ERROR_CODES.INVALID_REQUEST);
    const pingResp = parseNdjsonFrame(dupConn.writtenStrings[2] ?? '') as JsonRpcSuccessResponse;
    expect(pingResp.result).toEqual({ pong: true });
  });

  it('FIX 1: buffers pipelined frames in one chunk and separate chunks during async AUTHENTICATING, preserving strict FIFO execution after auth', async () => {
    const transport = new MemoryTransportServer();
    const pendingAuthResolvers: Array<() => void> = [];
    const server = new DaemonIpcServer({
      pipePath: uniquePipePath('auth-pipelining-ok'),
      authToken: AUTH_TOKEN,
      authTimeoutMs: 2000,
      transport,
      authVerifier: () =>
        new Promise((resolve) => {
          pendingAuthResolvers.push(() => {
            resolve({
              success: true,
              result: { daemonVersion: '1', protocolVersion: 1, serverProof: 'async-proof' },
            });
          });
        }),
    });
    activeServers.push(server);

    const execLog: string[] = [];
    let releaseSlow!: () => void;
    server.registerHandler('daemon.slow', () => {
      execLog.push('slow:start');
      return new Promise((resolve) => {
        releaseSlow = () => {
          execLog.push('slow:end');
          resolve({ done: 'slow' });
        };
      });
    });
    server.registerHandler('daemon.ping', (params) => {
      execLog.push('ping');
      return { pong: true, params };
    });

    await server.start();

    // Case 1: auth.hello + daemon.slow + daemon.ping + duplicate auth.hello all in ONE chunk
    const singleChunkConn = new FaultInjectionConnection();
    transport.accept(singleChunkConn);
    singleChunkConn.pushIncoming(
      `${JSON.stringify(makeAuthHello(1))}\n` +
        `${JSON.stringify({ jsonrpc: '2.0', id: formatC2dRequestId(2), method: 'daemon.slow' })}\n` +
        `${JSON.stringify({ jsonrpc: '2.0', id: formatC2dRequestId(3), method: 'daemon.ping', params: { seq: 1 } })}\n` +
        `${JSON.stringify(makeAuthHello(4))}\n`,
    );
    await flushMicrotasks();

    // Zero RPCs executed and zero frames sent while still AUTHENTICATING
    expect(execLog).toEqual([]);
    expect(singleChunkConn.writtenStrings).toHaveLength(0);

    // Resolve async auth #1
    pendingAuthResolvers.shift()?.();
    await flushMicrotasks();

    // Auth response + duplicate auth error sent immediately; slow started serially while ping waits
    expect(execLog).toEqual(['slow:start']);
    expect(singleChunkConn.writtenStrings).toHaveLength(2);
    const authOk1 = parseNdjsonFrame(
      singleChunkConn.writtenStrings[0] ?? '',
    ) as JsonRpcSuccessResponse;
    expect(authOk1.id).toBe(formatC2dRequestId(1));
    const dupErr = parseNdjsonFrame(
      singleChunkConn.writtenStrings[1] ?? '',
    ) as JsonRpcErrorResponse;
    expect(dupErr.id).toBe(formatC2dRequestId(4));
    expect(dupErr.error.code).toBe(RPC_ERROR_CODES.INVALID_REQUEST);

    releaseSlow();
    await flushMicrotasks();

    expect(execLog).toEqual(['slow:start', 'slow:end', 'ping']);
    expect(singleChunkConn.writtenStrings).toHaveLength(4);
    const slowResp = parseNdjsonFrame(
      singleChunkConn.writtenStrings[2] ?? '',
    ) as JsonRpcSuccessResponse;
    expect(slowResp.id).toBe(formatC2dRequestId(2));
    const pingResp1 = parseNdjsonFrame(
      singleChunkConn.writtenStrings[3] ?? '',
    ) as JsonRpcSuccessResponse;
    expect(pingResp1.id).toBe(formatC2dRequestId(3));
    expect(pingResp1.result).toEqual({ pong: true, params: { seq: 1 } });

    // Case 2: auth.hello and daemon.ping sent in SEPARATE chunks while auth is pending
    execLog.length = 0;
    const splitChunkConn = new FaultInjectionConnection();
    transport.accept(splitChunkConn);
    splitChunkConn.pushIncoming(`${JSON.stringify(makeAuthHello(10))}\n`);
    await flushMicrotasks();
    splitChunkConn.pushIncoming(
      `${JSON.stringify({ jsonrpc: '2.0', id: formatC2dRequestId(11), method: 'daemon.ping', params: { split: true } })}\n`,
    );
    await flushMicrotasks();

    expect(execLog).toEqual([]);
    expect(splitChunkConn.writtenStrings).toHaveLength(0);

    pendingAuthResolvers.shift()?.();
    await flushMicrotasks();

    expect(execLog).toEqual(['ping']);
    expect(splitChunkConn.writtenStrings).toHaveLength(2);
    expect(
      (parseNdjsonFrame(splitChunkConn.writtenStrings[0] ?? '') as JsonRpcSuccessResponse).id,
    ).toBe(formatC2dRequestId(10));
    expect(
      (parseNdjsonFrame(splitChunkConn.writtenStrings[1] ?? '') as JsonRpcSuccessResponse).id,
    ).toBe(formatC2dRequestId(11));
  });

  it('FIX 1: discards buffered frames and closes on failed auth, auth timeout, and queue overflow during auth', async () => {
    const transport = new MemoryTransportServer();
    let mode: 'fail' | 'hang' = 'fail';
    let failAuth!: () => void;

    const server = new DaemonIpcServer({
      pipePath: uniquePipePath('auth-pipelining-fail'),
      authToken: AUTH_TOKEN,
      authTimeoutMs: 50,
      maxPendingRequestsPerConnection: 3,
      maxInboundQueueBytes: 512,
      transport,
      authVerifier: () =>
        new Promise((resolve) => {
          if (mode === 'fail') {
            failAuth = () => {
              resolve({ success: false, reason: 'Bad pipelined token' });
            };
          }
          // when mode === 'hang', intentionally never resolve
        }),
    });
    activeServers.push(server);

    let executedCount = 0;
    server.registerHandler('daemon.ping', () => {
      executedCount += 1;
      return { ok: true };
    });

    await server.start();

    // Case 3: Failed authentication with buffered RPC + notification
    mode = 'fail';
    const failConn = new FaultInjectionConnection();
    transport.accept(failConn);
    failConn.pushIncoming(
      `${JSON.stringify(makeAuthHello(1))}\n` +
        `${JSON.stringify({ jsonrpc: '2.0', id: formatC2dRequestId(2), method: 'daemon.ping' })}\n` +
        `${JSON.stringify({ jsonrpc: '2.0', method: 'daemon.notify' })}\n`,
    );
    failAuth();
    await flushMicrotasks();

    expect(executedCount).toBe(0);
    expect(failConn.destroyed).toBe(true);
    expect(failConn.writtenStrings).toHaveLength(1);
    const failResp = parseNdjsonFrame(failConn.writtenStrings[0] ?? '') as JsonRpcErrorResponse;
    expect(failResp.error.code).toBe(RPC_ERROR_CODES.UNAUTHORIZED);

    // Case 4: Authentication timeout with buffered RPC
    mode = 'hang';
    const timeoutConn = new FaultInjectionConnection();
    transport.accept(timeoutConn);
    timeoutConn.pushIncoming(
      `${JSON.stringify(makeAuthHello(1))}\n` +
        `${JSON.stringify({ jsonrpc: '2.0', id: formatC2dRequestId(2), method: 'daemon.ping' })}\n`,
    );
    await new Promise<void>((resolve) => {
      setTimeout(resolve, 90);
    });

    expect(executedCount).toBe(0);
    expect(timeoutConn.destroyed).toBe(true);
    expect(timeoutConn.writtenStrings).toHaveLength(1);
    const toResp = parseNdjsonFrame(timeoutConn.writtenStrings[0] ?? '') as JsonRpcErrorResponse;
    expect(toResp.error.code).toBe(RPC_ERROR_CODES.UNAUTHORIZED);

    // Case 5: Queue overflow during authentication (exceeds maxPendingRequestsPerConnection=3)
    const overflowConn = new FaultInjectionConnection();
    transport.accept(overflowConn);
    overflowConn.pushIncoming(
      `${JSON.stringify(makeAuthHello(1))}\n` +
        `${JSON.stringify({ jsonrpc: '2.0', id: formatC2dRequestId(2), method: 'daemon.ping' })}\n` +
        `${JSON.stringify({ jsonrpc: '2.0', id: formatC2dRequestId(3), method: 'daemon.ping' })}\n` +
        `${JSON.stringify({ jsonrpc: '2.0', id: formatC2dRequestId(4), method: 'daemon.ping' })}\n` +
        `${JSON.stringify({ jsonrpc: '2.0', id: formatC2dRequestId(5), method: 'daemon.ping' })}\n`,
    );
    await flushMicrotasks();

    expect(executedCount).toBe(0);
    expect(overflowConn.destroyed).toBe(true);
    expect(overflowConn.writtenStrings).toHaveLength(1);
    const ovResp = parseNdjsonFrame(overflowConn.writtenStrings[0] ?? '') as JsonRpcErrorResponse;
    expect(ovResp.error.code).toBe(RPC_ERROR_CODES.IPC_BACKPRESSURE_OVERFLOW);
    expect(server.getInFlightCount()).toBe(0);
  });

  it('enforces per-connection serial execution without cross-connection head-of-line blocking', async () => {
    const transport = new MemoryTransportServer();
    const server = new DaemonIpcServer({
      pipePath: uniquePipePath('serial-order'),
      authToken: AUTH_TOKEN,
      transport,
    });
    activeServers.push(server);

    const events: string[] = [];
    let releaseSlow!: () => void;
    server.registerHandler('slow.step', () => {
      events.push('slow:start');
      return new Promise((resolve) => {
        releaseSlow = () => {
          events.push('slow:end');
          resolve({ step: 1 });
        };
      });
    });
    server.registerHandler('fast.step', (params) => {
      events.push('fast:run');
      return { step: 2, params };
    });

    await server.start();

    const connA = new FaultInjectionConnection();
    const connB = new FaultInjectionConnection();
    transport.accept(connA);
    transport.accept(connB);

    connA.pushIncoming(`${JSON.stringify(makeAuthHello(1))}\n`);
    connB.pushIncoming(`${JSON.stringify(makeAuthHello(1))}\n`);

    connA.pushIncoming(
      `${JSON.stringify({ jsonrpc: '2.0', id: formatC2dRequestId(2), method: 'slow.step' })}\n`,
    );
    connA.pushIncoming(
      `${JSON.stringify({ jsonrpc: '2.0', id: formatC2dRequestId(3), method: 'fast.step', params: { from: 'A' } })}\n`,
    );
    connB.pushIncoming(
      `${JSON.stringify({ jsonrpc: '2.0', id: formatC2dRequestId(4), method: 'fast.step', params: { from: 'B' } })}\n`,
    );

    await flushMicrotasks();

    // Connection B ran immediately while Connection A's fast tail stayed queued behind slow.step
    expect(events).toEqual(['slow:start', 'fast:run']);
    expect(connB.writtenStrings).toHaveLength(2);
    expect(connA.writtenStrings).toHaveLength(1); // Only auth response so far

    releaseSlow();
    await flushMicrotasks();

    expect(events).toEqual(['slow:start', 'fast:run', 'slow:end', 'fast:run']);
    expect(connA.writtenStrings).toHaveLength(3);
    const respA2 = parseNdjsonFrame(connA.writtenStrings[1] ?? '') as JsonRpcSuccessResponse;
    const respA3 = parseNdjsonFrame(connA.writtenStrings[2] ?? '') as JsonRpcSuccessResponse;
    expect(respA2.id).toBe(formatC2dRequestId(2));
    expect(respA3.id).toBe(formatC2dRequestId(3));
  });

  it('implements $/cancelRequest fast path deterministically for queued, active, unknown, and completed IDs', async () => {
    const transport = new MemoryTransportServer();
    const server = new DaemonIpcServer({
      pipePath: uniquePipePath('cancel-fast-path'),
      authToken: AUTH_TOKEN,
      transport,
    });
    activeServers.push(server);

    const ran: string[] = [];
    const activeAbortSignalRef: { current: AbortSignal | null } = { current: null };
    server.registerHandler('abortable.work', (params, ctx) => {
      const label = (params as { label: string }).label;
      ran.push(`start:${label}`);
      activeAbortSignalRef.current = ctx.signal;
      return new Promise((resolve, reject) => {
        if (ctx.signal.aborted) {
          reject(new Error('already aborted'));
          return;
        }
        ctx.signal.addEventListener(
          'abort',
          () => {
            ran.push(`aborted:${label}`);
            reject(new Error('handler aborted'));
          },
          { once: true },
        );
        if (label === 'complete-fast') {
          ran.push(`done:${label}`);
          resolve({ label });
        }
      });
    });

    await server.start();
    const conn = new FaultInjectionConnection();
    transport.accept(conn);
    conn.pushIncoming(`${JSON.stringify(makeAuthHello(1))}\n`);

    // 1. Active blocking request (c2d:2) + Queued request (c2d:3) + Tail request (c2d:4)
    conn.pushIncoming(
      `${JSON.stringify({ jsonrpc: '2.0', id: formatC2dRequestId(2), method: 'abortable.work', params: { label: 'req2' } })}\n` +
        `${JSON.stringify({ jsonrpc: '2.0', id: formatC2dRequestId(3), method: 'abortable.work', params: { label: 'req3-queued' } })}\n` +
        `${JSON.stringify({ jsonrpc: '2.0', id: formatC2dRequestId(4), method: 'abortable.work', params: { label: 'complete-fast' } })}\n`,
    );
    await flushMicrotasks();
    expect(server.getInFlightCount()).toBe(3);

    // Cancel queued req3 OUTSIDE the serial queue while req2 is still running
    conn.pushIncoming(
      `${JSON.stringify({ jsonrpc: '2.0', method: CANCEL_REQUEST_METHOD, params: { id: formatC2dRequestId(3) } })}\n`,
    );
    await flushMicrotasks();

    expect(server.getInFlightCount()).toBe(2);
    expect(conn.writtenStrings).toHaveLength(2); // auth + req3 cancellation
    const cancelledQueued = parseNdjsonFrame(conn.writtenStrings[1] ?? '') as JsonRpcErrorResponse;
    expect(cancelledQueued.id).toBe(formatC2dRequestId(3));
    expect(cancelledQueued.error.code).toBe(RPC_ERROR_CODES.REQUEST_CANCELLED);

    // Cancel active req2
    expect(activeAbortSignalRef.current?.aborted).toBe(false);
    conn.pushIncoming(
      `${JSON.stringify({ jsonrpc: '2.0', method: CANCEL_REQUEST_METHOD, params: { id: formatC2dRequestId(2) } })}\n`,
    );
    await flushMicrotasks();

    expect(ran).toEqual([
      'start:req2',
      'aborted:req2',
      'start:complete-fast',
      'done:complete-fast',
    ]);
    expect(server.getInFlightCount()).toBe(0);
    expect(conn.writtenStrings).toHaveLength(4); // auth, req3(-32800), req2(-32800), req4(ok)

    const cancelledActive = parseNdjsonFrame(conn.writtenStrings[2] ?? '') as JsonRpcErrorResponse;
    expect(cancelledActive.id).toBe(formatC2dRequestId(2));
    expect(cancelledActive.error.code).toBe(RPC_ERROR_CODES.REQUEST_CANCELLED);

    const req4Resp = parseNdjsonFrame(conn.writtenStrings[3] ?? '') as JsonRpcSuccessResponse;
    expect(req4Resp.id).toBe(formatC2dRequestId(4));
    expect(req4Resp.result).toEqual({ label: 'complete-fast' });

    // Unknown and already-completed request IDs -> deterministic no-op
    conn.pushIncoming(
      `${JSON.stringify({ jsonrpc: '2.0', method: CANCEL_REQUEST_METHOD, params: { id: formatC2dRequestId(999) } })}\n` +
        `${JSON.stringify({ jsonrpc: '2.0', method: CANCEL_REQUEST_METHOD, params: { id: formatC2dRequestId(4) } })}\n`,
    );
    await flushMicrotasks();
    expect(conn.writtenStrings).toHaveLength(4);
  });

  it('enforces global MAX_INBOUND_IN_FLIGHT = 128 admission cap and releases permits across all exit paths', async () => {
    const transport = new MemoryTransportServer();
    const server = new DaemonIpcServer({
      pipePath: uniquePipePath('global-128'),
      authToken: AUTH_TOKEN,
      maxPendingRequestsPerConnection: 64,
      transport,
    });
    activeServers.push(server);

    const gates = new Map<string, () => void>();
    server.registerHandler('hold', (params, ctx) => {
      const key = (params as { key: string }).key;
      return new Promise((resolve, reject) => {
        ctx.signal.addEventListener(
          'abort',
          () => {
            reject(new Error('cancelled'));
          },
          { once: true },
        );
        gates.set(key, () => {
          resolve({ key });
        });
      });
    });

    await server.start();

    // Open 4 connections, each with 32 held requests = 128 in-flight
    const conns: FaultInjectionConnection[] = [];
    for (let c = 0; c < 4; c += 1) {
      const conn = new FaultInjectionConnection();
      conns.push(conn);
      transport.accept(conn);
      conn.pushIncoming(`${JSON.stringify(makeAuthHello(1))}\n`);
      let batch = '';
      for (let r = 0; r < 32; r += 1) {
        batch += `${JSON.stringify({
          jsonrpc: '2.0',
          id: formatC2dRequestId(c * 100 + r + 10),
          method: 'hold',
          params: { key: `${String(c)}-${String(r)}` },
        })}\n`;
      }
      conn.pushIncoming(batch);
    }

    await flushMicrotasks();
    expect(MAX_INBOUND_IN_FLIGHT).toBe(128);
    expect(server.getInFlightCount()).toBe(128);

    // 129th request on a 5th connection MUST be rejected with -32006 IPC_BACKPRESSURE_OVERFLOW
    const conn5 = new FaultInjectionConnection();
    transport.accept(conn5);
    conn5.pushIncoming(`${JSON.stringify(makeAuthHello(1))}\n`);
    conn5.pushIncoming(
      `${JSON.stringify({ jsonrpc: '2.0', id: formatC2dRequestId(900), method: 'hold', params: { key: 'overflow' } })}\n`,
    );
    await flushMicrotasks();

    expect(server.getInFlightCount()).toBe(128);
    const overflowResp = parseNdjsonFrame(conn5.writtenStrings[1] ?? '') as JsonRpcErrorResponse;
    expect(overflowResp.error.code).toBe(RPC_ERROR_CODES.IPC_BACKPRESSURE_OVERFLOW);

    // Release permits cleanly: 1 via completion, 1 via cancel, 32 via disconnect of conn[1]
    gates.get('0-0')?.();
    await flushMicrotasks();
    expect(server.getInFlightCount()).toBe(127);

    conns[0]?.pushIncoming(
      `${JSON.stringify({ jsonrpc: '2.0', method: CANCEL_REQUEST_METHOD, params: { id: formatC2dRequestId(11) } })}\n`,
    );
    await flushMicrotasks();
    expect(server.getInFlightCount()).toBe(126);

    conns[1]?.destroy();
    await flushMicrotasks();
    expect(server.getInFlightCount()).toBe(94);

    // Server shutdown releases all remaining 94 permits deterministically
    await server.stop();
    expect(server.getInFlightCount()).toBe(0);
  });

  it('resolves server.stop() deterministically when a handler never resolves and releases all resources', async () => {
    const transport = new MemoryTransportServer();
    const server = new DaemonIpcServer({
      pipePath: uniquePipePath('never-resolving-stop'),
      authToken: AUTH_TOKEN,
      shutdownGraceMs: 40,
      transport,
    });
    activeServers.push(server);

    const signalSeenRef: { current: AbortSignal | null } = { current: null };
    server.registerHandler('hang.forever', (_params, ctx) => {
      signalSeenRef.current = ctx.signal;
      return new Promise(() => {
        // intentionally never resolves
      });
    });

    await server.start();
    const conn = new FaultInjectionConnection();
    transport.accept(conn);
    conn.pushIncoming(`${JSON.stringify(makeAuthHello(1))}\n`);
    conn.pushIncoming(
      `${JSON.stringify({ jsonrpc: '2.0', id: formatC2dRequestId(2), method: 'hang.forever' })}\n`,
    );
    await flushMicrotasks();

    expect(server.getInFlightCount()).toBe(1);
    const startMs = Date.now();
    await server.stop();
    const elapsedMs = Date.now() - startMs;

    expect(elapsedMs).toBeLessThan(1000);
    expect(signalSeenRef.current?.aborted).toBe(true);
    expect(server.getInFlightCount()).toBe(0);
    expect(server.getConnectionCount()).toBe(0);
    expect(conn.destroyed).toBe(true);
  });

  it('separates JS/native/OS pending byte accounting without double counting and handles writeAck failure + stall watchdog', async () => {
    const conn = new FaultInjectionConnection();
    conn.autoAckWrites = false;
    conn.backpressuredOnWrite = true;

    const fatalErrors: ProtocolError[] = [];
    const queue = new BoundedOutboundQueue(conn, {
      reservedSlots: 128,
      reservedBytes: 1024,
      emergencyMaxBytes: 2048,
      writeStallTimeoutMs: 60,
      onFatalError: (err) => {
        fatalErrors.push(err);
      },
    });

    const settled: Array<ProtocolError | undefined> = [];
    const payload = '{"jsonrpc":"2.0","id":"c2d:1","result":{"n":1}}\n';
    const byteLen = Buffer.byteLength(payload, 'utf8');

    // First frame enters transport (OS in-flight = byteLen, JS queue = 0), triggers backpressure
    expect(queue.tryEnqueue(payload, (e) => settled.push(e))).toBe(true);
    // Second frame waits strictly in JS queue until drain
    expect(queue.tryEnqueue(payload, (e) => settled.push(e))).toBe(true);

    const m1 = queue.getMetrics();
    expect(m1.jsQueuedSlots).toBe(1);
    expect(m1.jsPendingBytes).toBe(byteLen);
    expect(m1.osInFlightBytes).toBe(byteLen);
    expect(m1.totalBufferedBytes).toBe(byteLen * 2);

    // Move first frame manually to simulated fail ack (ok = false)
    conn.flushManualWrite(false, 'Broken Pipe writeAck failed');
    await flushMicrotasks();

    expect(fatalErrors).toHaveLength(1);
    expect(fatalErrors[0]?.code).toBe(RPC_ERROR_CODES.IPC_CONNECTION_CLOSED);
    expect(settled).toHaveLength(2);
    expect(settled[0]?.code).toBe(RPC_ERROR_CODES.IPC_CONNECTION_CLOSED);
    expect(settled[1]?.code).toBe(RPC_ERROR_CODES.IPC_CONNECTION_CLOSED);

    // Stall watchdog test on separate connection
    const stallConn = new FaultInjectionConnection();
    stallConn.autoAckWrites = false;
    stallConn.backpressuredOnWrite = true;
    const stallFatal: ProtocolError[] = [];
    const stallQueue = new BoundedOutboundQueue(stallConn, {
      writeStallTimeoutMs: 40,
      onFatalError: (err) => {
        stallFatal.push(err);
        stallConn.destroy();
      },
    });
    expect(stallQueue.tryEnqueue(payload)).toBe(true);
    await new Promise<void>((resolve) => {
      setTimeout(resolve, 90);
    });
    expect(stallFatal).toHaveLength(1);
    expect(stallFatal[0]?.code).toBe(RPC_ERROR_CODES.IPC_CONNECTION_CLOSED);
    expect(stallConn.destroyed).toBe(true);
  });

  it('cycles inbound pause() and resume() cleanly without losing, duplicating, or reordering chunks', async () => {
    const transport = new MemoryTransportServer();
    const server = new DaemonIpcServer({
      pipePath: uniquePipePath('pause-resume-cycle'),
      authToken: AUTH_TOKEN,
      maxPendingRequestsPerConnection: 8,
      transport,
    });
    activeServers.push(server);

    const gates: Array<() => void> = [];
    const processedSeqs: number[] = [];
    server.registerHandler('seq.op', (params) => {
      const seq = (params as { seq: number }).seq;
      return new Promise((resolve) => {
        gates.push(() => {
          processedSeqs.push(seq);
          resolve({ seq });
        });
      });
    });

    await server.start();
    const conn = new FaultInjectionConnection();
    transport.accept(conn);
    conn.pushIncoming(`${JSON.stringify(makeAuthHello(1))}\n`);

    // Enqueue 7 requests (maxPendingRequestsPerConnection=8 -> highWater=6 triggers pause())
    for (let i = 1; i <= 7; i += 1) {
      conn.pushIncoming(
        `${JSON.stringify({ jsonrpc: '2.0', id: formatC2dRequestId(i + 10), method: 'seq.op', params: { seq: i } })}\n`,
      );
    }
    await flushMicrotasks();
    expect(conn.pauseCount).toBe(1);
    expect(conn.readPaused).toBe(true);

    // 9th simultaneous request gets -32006 overflow when already holding 8
    conn.pushIncoming(
      `${JSON.stringify({ jsonrpc: '2.0', id: formatC2dRequestId(18), method: 'seq.op', params: { seq: 8 } })}\n` +
        `${JSON.stringify({ jsonrpc: '2.0', id: formatC2dRequestId(19), method: 'seq.op', params: { seq: 9 } })}\n`,
    );
    await flushMicrotasks();
    const overflowMsg = conn.writtenStrings.find((s) =>
      s.includes(`"id":"${formatC2dRequestId(19)}"`),
    );
    expect(overflowMsg).toBeDefined();
    expect((parseNdjsonFrame(overflowMsg ?? '') as JsonRpcErrorResponse).error.code).toBe(
      RPC_ERROR_CODES.IPC_BACKPRESSURE_OVERFLOW,
    );

    // Drain until low-water resumes reads, then push next batch
    while (gates.length > 0) {
      const fn = gates.shift();
      fn?.();
      await flushMicrotasks();
    }

    expect(conn.resumeCount).toBeGreaterThanOrEqual(1);
    expect(conn.readPaused).toBe(false);

    // Second cycle across resumed stream
    for (let i = 9; i <= 16; i += 1) {
      conn.pushIncoming(
        `${JSON.stringify({ jsonrpc: '2.0', id: formatC2dRequestId(i + 20), method: 'seq.op', params: { seq: i } })}\n`,
      );
    }
    await flushMicrotasks();
    while (gates.length > 0) {
      const fn = gates.shift();
      fn?.();
      await flushMicrotasks();
    }

    expect(processedSeqs).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16]);
  });

  it('handles abrupt client disconnect with pending outbound writes without dangling state or errors', async () => {
    const transport = new MemoryTransportServer();
    const server = new DaemonIpcServer({
      pipePath: uniquePipePath('disconnect-pending-writes'),
      authToken: AUTH_TOKEN,
      transport,
    });
    activeServers.push(server);
    server.registerHandler('bulk', () => ({ data: 'x'.repeat(256) }));
    await server.start();

    const conn = new FaultInjectionConnection();
    conn.autoAckWrites = false;
    conn.backpressuredOnWrite = true;
    transport.accept(conn);

    conn.pushIncoming(`${JSON.stringify(makeAuthHello(1))}\n`);
    for (let i = 2; i <= 10; i += 1) {
      conn.pushIncoming(
        `${JSON.stringify({ jsonrpc: '2.0', id: formatC2dRequestId(i), method: 'bulk' })}\n`,
      );
    }
    await flushMicrotasks();
    expect(server.getConnectionCount()).toBe(1);

    conn.destroy();
    await flushMicrotasks();

    expect(server.getConnectionCount()).toBe(0);
    expect(server.getInFlightCount()).toBe(0);
  });

  runWin32Test(
    'real Windows Named Pipe: slow Connection A cannot block Connection B and handles chunked pause/resume + $/cancelRequest cleanly',
    async () => {
      const pipePath = uniquePipePath('win32-concurrency-cancel');
      const server = new DaemonIpcServer({
        pipePath,
        authToken: AUTH_TOKEN,
        maxPendingRequestsPerConnection: 16,
      });
      activeServers.push(server);

      let releaseSlowA!: () => void;
      server.registerHandler('slow.gate', (_params, ctx) => {
        return new Promise((resolve, reject) => {
          ctx.signal.addEventListener(
            'abort',
            () => {
              reject(new Error('aborted'));
            },
            { once: true },
          );
          releaseSlowA = () => {
            resolve({ unblocked: true });
          };
        });
      });
      server.registerHandler('fast.ping', (params) => ({ pong: true, params }));

      await server.start();

      const clientA = await connectSocketClient(pipePath);
      const clientB = await connectSocketClient(pipePath);
      activeSockets.push(clientA.socket, clientB.socket);

      await authenticateClient(clientA, 1);
      await authenticateClient(clientB, 2);

      // Client A sends blocking request (c2d:10) and queued request (c2d:11)
      clientA.sendFrame({
        jsonrpc: '2.0',
        id: formatC2dRequestId(10),
        method: 'slow.gate',
      });
      clientA.sendFrame({
        jsonrpc: '2.0',
        id: formatC2dRequestId(11),
        method: 'fast.ping',
        params: { shouldCancel: true },
      });

      // Client B sends 12 pipelined fast requests while Client A is completely blocked
      for (let i = 1; i <= 12; i += 1) {
        clientB.sendFrame({
          jsonrpc: '2.0',
          id: formatC2dRequestId(100 + i),
          method: 'fast.ping',
          params: { idx: i },
        });
      }

      for (let i = 1; i <= 12; i += 1) {
        const resp = parseNdjsonFrame(await clientB.readFrame()) as JsonRpcSuccessResponse;
        expect(resp.id).toBe(formatC2dRequestId(100 + i));
        expect(resp.result).toEqual({ pong: true, params: { idx: i } });
      }

      // Cancel queued c2d:11 on Client A before releasing c2d:10
      clientA.sendFrame({
        jsonrpc: '2.0',
        method: CANCEL_REQUEST_METHOD,
        params: { id: formatC2dRequestId(11) },
      });

      const cancelResp = parseNdjsonFrame(await clientA.readFrame()) as JsonRpcErrorResponse;
      expect(cancelResp.id).toBe(formatC2dRequestId(11));
      expect(cancelResp.error.code).toBe(RPC_ERROR_CODES.REQUEST_CANCELLED);

      releaseSlowA();
      const slowResp = parseNdjsonFrame(await clientA.readFrame()) as JsonRpcSuccessResponse;
      expect(slowResp.id).toBe(formatC2dRequestId(10));
      expect(slowResp.result).toEqual({ unblocked: true });
      expect(server.getInFlightCount()).toBe(0);
    },
  );

  runWin32Test(
    'real Windows Named Pipe: stalled non-reading client triggers write-stall watchdog (-32007) and destroys pipe cleanly',
    async () => {
      const pipePath = uniquePipePath('win32-stall-watchdog');
      const server = new DaemonIpcServer({
        pipePath,
        authToken: AUTH_TOKEN,
        outboundQueueOptions: {
          reservedSlots: 16,
          reservedBytes: 512 * 1024,
          emergencyMaxBytes: 1024 * 1024,
          writeStallTimeoutMs: 120,
        },
      });
      activeServers.push(server);

      const largeChunk = 'Z'.repeat(256 * 1024);
      server.registerHandler('big.payload', () => ({ data: largeChunk }));

      await server.start();

      const client = await connectSocketClient(pipePath);
      activeSockets.push(client.socket);
      await authenticateClient(client, 1);

      // Pause client socket reading so Windows kernel named pipe buffer fills and stalls server writes
      client.socket.pause();

      for (let i = 2; i <= 10; i += 1) {
        client.sendFrame({
          jsonrpc: '2.0',
          id: formatC2dRequestId(i),
          method: 'big.payload',
        });
      }

      // Allow first responses to back up into kernel/native/JS buffers before stall timeout fires
      await new Promise<void>((resolve) => {
        setTimeout(resolve, 40);
      });
      const snaps = server.getSessionSnapshots();
      if (snaps.length === 1 && snaps[0]) {
        const out = snaps[0].outbound;
        expect(out.totalBufferedBytes).toBe(
          out.jsPendingBytes + out.nativeQueuedBytes + out.osInFlightBytes,
        );
      }

      // Server detects write-stall / P0-RESP exhaustion independently and tears down connection
      const deadlineMs = Date.now() + 3000;
      while (server.getConnectionCount() > 0 && Date.now() < deadlineMs) {
        await new Promise<void>((resolve) => {
          setTimeout(resolve, 20);
        });
      }
      expect(server.getConnectionCount()).toBe(0);
      expect(server.getInFlightCount()).toBe(0);

      // Resume paused client pipe so Node's pipe reader observes kernel EOF / broken pipe immediately
      client.socket.resume();
      await expect(
        Promise.race([
          client.waitForClose(),
          new Promise<never>((_res, rej) => {
            setTimeout(() => {
              rej(new Error('Timed out waiting for stalled Win32 pipe closure after resume'));
            }, 2000);
          }),
        ]),
      ).resolves.toBeUndefined();
    },
  );

  runWin32Test(
    'real Windows Named Pipe: abrupt client disconnect during backed-up native writes settles cleanly with zero leaks',
    async () => {
      const pipePath = uniquePipePath('win32-abrupt-write-abort');
      const server = new DaemonIpcServer({
        pipePath,
        authToken: AUTH_TOKEN,
        outboundQueueOptions: {
          writeStallTimeoutMs: 5000,
        },
      });
      activeServers.push(server);

      const largeChunk = 'W'.repeat(128 * 1024);
      server.registerHandler('big.payload', () => ({ data: largeChunk }));
      await server.start();

      const client = await connectSocketClient(pipePath);
      activeSockets.push(client.socket);
      await authenticateClient(client, 1);

      client.socket.pause();
      for (let i = 2; i <= 8; i += 1) {
        client.sendFrame({
          jsonrpc: '2.0',
          id: formatC2dRequestId(i),
          method: 'big.payload',
        });
      }

      await new Promise<void>((resolve) => {
        setTimeout(resolve, 40);
      });

      // Abruptly sever the Win32 named pipe while OS WriteFile & native queue have pending chunks
      client.socket.destroy();

      await new Promise<void>((resolve) => {
        setTimeout(resolve, 80);
      });

      expect(server.getConnectionCount()).toBe(0);
      expect(server.getInFlightCount()).toBe(0);
    },
  );

  runWin32Test(
    'real Windows Named Pipe: pre-auth invalid frame and split multi-byte UTF-8 arrive cleanly',
    async () => {
      const pipePath = uniquePipePath('win32-utf8-preauth');
      const server = new DaemonIpcServer({
        pipePath,
        authToken: AUTH_TOKEN,
        authTimeoutMs: 500,
      });
      activeServers.push(server);
      server.registerHandler('echo.utf8', (params) => params);
      await server.start();

      // Bad pre-auth frame closes Win32 pipe with -32001
      const badClient = await connectSocketClient(pipePath);
      activeSockets.push(badClient.socket);
      badClient.sendRaw('{"invalidJson": \n');
      const badResp = parseNdjsonFrame(await badClient.readFrame()) as JsonRpcErrorResponse;
      expect(badResp.error.code).toBe(RPC_ERROR_CODES.UNAUTHORIZED);
      await badClient.waitForClose();

      // Split 4-byte UTF-8 emoji across two pipe writes
      const goodClient = await connectSocketClient(pipePath);
      activeSockets.push(goodClient.socket);
      await authenticateClient(goodClient, 1);

      const utf8Buf = Buffer.from(
        `${JSON.stringify({ jsonrpc: '2.0', id: formatC2dRequestId(2), method: 'echo.utf8', params: { icon: '🔥🚀' } })}\n`,
        'utf8',
      );
      const fireIdx = utf8Buf.indexOf(0xf0);
      goodClient.sendRaw(utf8Buf.subarray(0, fireIdx + 2));
      await new Promise<void>((resolve) => {
        setTimeout(resolve, 15);
      });
      goodClient.sendRaw(utf8Buf.subarray(fireIdx + 2));

      const okResp = parseNdjsonFrame(await goodClient.readFrame()) as JsonRpcSuccessResponse;
      expect(okResp.result).toEqual({ icon: '🔥🚀' });
    },
  );

  it('FIX 2: counts transport-submitted unacked writes toward P0-RESP 128-slot cap, enforces reservedBytes/emergencyMaxBytes, and releases accounting once', async () => {
    // 1. Delayed acknowledgements cannot bypass the 128-slot limit even when JS queue is empty
    const slotConn = new FaultInjectionConnection();
    slotConn.autoAckWrites = false;
    slotConn.backpressuredOnWrite = false; // Every write hands straight to transport immediately

    const slotFatals: ProtocolError[] = [];
    const slotQueue = new BoundedOutboundQueue(slotConn, {
      // default reservedSlots = 128, reservedBytes = 16 MiB, emergencyMaxBytes = 32 MiB
      writeStallTimeoutMs: 5000,
      onFatalError: (err) => {
        slotFatals.push(err);
      },
    });
    expect(slotQueue.reservedSlots).toBe(128);
    expect(slotQueue.reservedBytes).toBe(16 * 1024 * 1024);
    expect(slotQueue.emergencyMaxBytes).toBe(32 * 1024 * 1024);

    const smallFrame = '{"jsonrpc":"2.0","id":"c2d:1","result":true}\n';
    const settleCounts = new Array<number>(129).fill(0);
    const settledErrs: Array<ProtocolError | undefined> = new Array<ProtocolError | undefined>(129);

    for (let i = 0; i < 128; i += 1) {
      const ok = slotQueue.tryEnqueue(smallFrame, (err) => {
        settleCounts[i] = (settleCounts[i] ?? 0) + 1;
        settledErrs[i] = err;
      });
      expect(ok).toBe(true);
    }

    const midMetrics = slotQueue.getMetrics();
    expect(midMetrics.jsQueuedSlots).toBe(0);
    expect(midMetrics.submittedUnackedSlots).toBe(128);
    expect(midMetrics.totalOutstandingSlots).toBe(128);
    expect(midMetrics.emergencyHeadroomActive).toBe(false);

    // Ack 1 write -> frees 1 slot -> admitting 1 more succeeds without overflow
    slotConn.flushManualWrite(true);
    await flushMicrotasks();
    expect(settleCounts[0]).toBe(1);
    expect(settledErrs[0]).toBeUndefined();
    expect(slotQueue.getMetrics().totalOutstandingSlots).toBe(127);

    expect(
      slotQueue.tryEnqueue(smallFrame, (err) => {
        settleCounts[0] = (settleCounts[0] ?? 0) + 1; // reuse idx 0 tracker after initial ack
        settledErrs[0] = err;
      }),
    ).toBe(true);
    expect(slotQueue.getMetrics().totalOutstandingSlots).toBe(128);

    // 129th concurrent unacked frame MUST breach 128-slot cap with -32007 and settle everything ONCE
    const rejected129 = slotQueue.tryEnqueue(smallFrame, (err) => {
      settleCounts[128] = (settleCounts[128] ?? 0) + 1;
      settledErrs[128] = err;
    });
    expect(rejected129).toBe(false);
    expect(slotFatals).toHaveLength(1);
    expect(slotFatals[0]?.code).toBe(RPC_ERROR_CODES.IPC_CONNECTION_CLOSED);
    expect(slotQueue.getMetrics().totalOutstandingSlots).toBe(0);
    expect(settleCounts[128]).toBe(1);
    expect(settledErrs[128]?.code).toBe(RPC_ERROR_CODES.IPC_CONNECTION_CLOSED);

    // Late duplicate transport acks or subsequent dispose must NEVER double-fire settled callbacks
    slotConn.flushManualWrite(true);
    slotConn.destroy();
    slotQueue.dispose('redundant dispose');
    await flushMicrotasks();
    expect(settleCounts[128]).toBe(1);
    for (let i = 1; i < 128; i += 1) {
      expect(settleCounts[i]).toBe(1);
      expect(settledErrs[i]?.code).toBe(RPC_ERROR_CODES.IPC_CONNECTION_CLOSED);
    }

    // 2. reservedBytes triggers inbound pressure pause without dropping P0-RESP up to emergencyMaxBytes
    const headroomTransitions: boolean[] = [];
    const pressureConn = new FaultInjectionConnection();
    pressureConn.autoAckWrites = false;
    pressureConn.backpressuredOnWrite = false;
    const pressureFatals: ProtocolError[] = [];
    const pressureQueue = new BoundedOutboundQueue(pressureConn, {
      reservedSlots: 16,
      reservedBytes: 128,
      emergencyMaxBytes: 256,
      writeStallTimeoutMs: 5000,
      onEmergencyHeadroomChange: (active) => {
        headroomTransitions.push(active);
      },
      onFatalError: (err) => {
        pressureFatals.push(err);
        pressureConn.destroy();
      },
    });

    const f80 = 'A'.repeat(79) + '\n'; // 80 bytes
    expect(pressureQueue.tryEnqueue(f80)).toBe(true); // 80 <= 128
    expect(pressureQueue.getMetrics().emergencyHeadroomActive).toBe(false);
    expect(headroomTransitions).toEqual([]);

    expect(pressureQueue.tryEnqueue(f80)).toBe(true); // 160 in (128, 256] emergency headroom
    expect(pressureQueue.getMetrics().emergencyHeadroomActive).toBe(true);
    expect(headroomTransitions).toEqual([true]);

    // Ack first 80B -> total drops to 80 <= 128 -> exits emergency headroom cleanly
    pressureConn.flushManualWrite(true);
    await flushMicrotasks();
    expect(pressureQueue.getMetrics().emergencyHeadroomActive).toBe(false);
    expect(headroomTransitions).toEqual([true, false]);

    // Pushing > 256 emergencyMaxBytes triggers -32007 fatal overflow and cleans up
    expect(pressureQueue.tryEnqueue('B'.repeat(179) + '\n')).toBe(false); // 80 + 180 = 260 > 256
    expect(pressureFatals).toHaveLength(1);
    expect(pressureFatals[0]?.code).toBe(RPC_ERROR_CODES.IPC_CONNECTION_CLOSED);
    expect(pressureQueue.getMetrics().totalBufferedBytes).toBe(0);
    expect(pressureQueue.getMetrics().totalOutstandingSlots).toBe(0);
  });

  it('FIX 2: outbound reservedBytes triggers ConnectionSession pause/resume and server.stop releases submitted accounting', async () => {
    const transport = new MemoryTransportServer();
    const server = new DaemonIpcServer({
      pipePath: uniquePipePath('session-outbound-reserved'),
      authToken: AUTH_TOKEN,
      outboundQueueOptions: {
        reservedSlots: 16,
        reservedBytes: 256,
        emergencyMaxBytes: 1024,
        writeStallTimeoutMs: 5000,
      },
      transport,
    });
    activeServers.push(server);
    server.registerHandler('big', () => ({ pad: 'X'.repeat(240) }));
    await server.start();

    const conn = new FaultInjectionConnection();
    conn.autoAckWrites = false;
    transport.accept(conn);

    conn.pushIncoming(`${JSON.stringify(makeAuthHello(1))}\n`);
    await flushMicrotasks();
    conn.flushManualWrite(true); // ack auth response
    await flushMicrotasks();

    // Trigger one big response (> 150 reservedBytes when combined or single)
    conn.pushIncoming(
      `${JSON.stringify({ jsonrpc: '2.0', id: formatC2dRequestId(2), method: 'big' })}\n`,
    );
    await flushMicrotasks();

    expect(conn.readPaused).toBe(true);
    expect(conn.pauseCount).toBe(1);
    const snapBeforeDrain = server.getSessionSnapshots()[0];
    expect(snapBeforeDrain?.outbound.emergencyHeadroomActive).toBe(true);
    expect(snapBeforeDrain?.outbound.totalOutstandingSlots).toBe(1);

    // Ack response -> exits emergency headroom & resumes inbound reads
    conn.flushManualWrite(true);
    await flushMicrotasks();
    expect(conn.readPaused).toBe(false);
    expect(conn.resumeCount).toBe(1);

    // Queue another unacked response and verify clean shutdown release
    conn.pushIncoming(
      `${JSON.stringify({ jsonrpc: '2.0', id: formatC2dRequestId(3), method: 'big' })}\n`,
    );
    await flushMicrotasks();
    expect(server.getSessionSnapshots()[0]?.outbound.totalOutstandingSlots).toBe(1);

    await server.stop();
    expect(server.getConnectionCount()).toBe(0);
    expect(server.getInFlightCount()).toBe(0);
  });

  runWin32Test(
    'FIX 1 (real Windows Named Pipe): pipelined auth.hello + RPC frames in single write with async verifier succeed in order',
    async () => {
      const pipePath = uniquePipePath('win32-auth-pipeline');
      let releaseAuth!: () => void;
      const server = new DaemonIpcServer({
        pipePath,
        authToken: AUTH_TOKEN,
        authTimeoutMs: 2000,
        authVerifier: () =>
          new Promise((resolve) => {
            releaseAuth = () => {
              resolve({
                success: true,
                result: { daemonVersion: '1', protocolVersion: 1, serverProof: 'win32-pipelined' },
              });
            };
          }),
      });
      activeServers.push(server);

      const order: string[] = [];
      server.registerHandler('echo.pipeline', (params) => {
        order.push(String((params as { step: number }).step));
        return params;
      });
      await server.start();

      const client = await connectSocketClient(pipePath);
      activeSockets.push(client.socket);

      client.sendRaw(
        `${JSON.stringify(makeAuthHello(1))}\n` +
          `${JSON.stringify({ jsonrpc: '2.0', id: formatC2dRequestId(2), method: 'echo.pipeline', params: { step: 1 } })}\n` +
          `${JSON.stringify({ jsonrpc: '2.0', id: formatC2dRequestId(3), method: 'echo.pipeline', params: { step: 2 } })}\n`,
      );

      await new Promise<void>((resolve) => {
        setTimeout(resolve, 40);
      });
      expect(order).toEqual([]);

      releaseAuth();

      const r1 = parseNdjsonFrame(await client.readFrame()) as JsonRpcSuccessResponse;
      const r2 = parseNdjsonFrame(await client.readFrame()) as JsonRpcSuccessResponse;
      const r3 = parseNdjsonFrame(await client.readFrame()) as JsonRpcSuccessResponse;
      expect(r1.id).toBe(formatC2dRequestId(1));
      expect(r2.id).toBe(formatC2dRequestId(2));
      expect(r3.id).toBe(formatC2dRequestId(3));
      expect(order).toEqual(['1', '2']);
    },
  );
});
