import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type {
  IpcBackpressureTelemetry,
  IpcConnection,
  IpcTransportServer,
  NamedPipeKernelSecurityInfo,
} from './ipc-transport.js';

interface NativePipeEvent {
  type: 'connection' | 'data' | 'close' | 'writeAck' | 'error';
  connId: number;
  data?: Buffer;
  writeSeq?: number;
  ok?: boolean;
  message?: string;
}

interface NativeNamedPipeServerHandle {
  write(connId: number, data: Buffer, writeSeq: number): boolean;
  destroyConnection(connId: number): boolean;
  pauseRead(connId: number): boolean;
  resumeRead(connId: number): boolean;
  getWriteTelemetry(connId: number): { nativeQueuedBytes: number; osInFlightBytes: number };
  stop(): Promise<void>;
  getSecurityInfo(): NamedPipeKernelSecurityInfo;
}

interface Win32PipeAddon {
  createNamedPipeServer(
    pipePath: string,
    onEvent: (event: NativePipeEvent) => void,
  ): NativeNamedPipeServerHandle;
  getCurrentUserSid(): string;
}

const LOCAL_WINDOWS_PIPE_REGEX = /^\\\\\.\\pipe\\[^\\/]+$/;

function resolveWin32AddonPath(): string {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const candidates = [
    path.resolve(here, '..', '..', 'dist', 'native', 'forge_win32_pipe.node'),
    path.resolve(here, '..', 'native', 'forge_win32_pipe.node'),
    path.resolve(process.cwd(), 'apps', 'daemon', 'dist', 'native', 'forge_win32_pipe.node'),
    path.resolve(process.cwd(), 'dist', 'native', 'forge_win32_pipe.node'),
  ];

  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) {
      return candidate;
    }
  }

  throw new Error(
    `Native Win32 Named Pipe binding 'forge_win32_pipe.node' not found. Searched: ${candidates.join(', ')}`,
  );
}

let cachedAddon: Win32PipeAddon | null = null;

export function loadWin32NamedPipeAddon(): Win32PipeAddon {
  if (process.platform !== 'win32') {
    throw new Error('Win32 Named Pipe native addon is only supported on Windows');
  }

  if (cachedAddon) {
    return cachedAddon;
  }

  const addonPath = resolveWin32AddonPath();
  const req = createRequire(import.meta.url);
  const loaded = req(addonPath) as Partial<Win32PipeAddon>;

  if (
    typeof loaded.createNamedPipeServer !== 'function' ||
    typeof loaded.getCurrentUserSid !== 'function'
  ) {
    throw new Error(`Invalid Win32 Named Pipe addon exports at ${addonPath}`);
  }

  cachedAddon = loaded as Win32PipeAddon;
  return cachedAddon;
}

const WIN32_WRITE_HIGH_WATER_BYTES = 64 * 1024;
const WIN32_WRITE_LOW_WATER_BYTES = 32 * 1024;

interface PendingWriteEntry {
  bytes: number;
  onComplete: ((err?: Error) => void) | undefined;
}

class Win32NamedPipeConnection implements IpcConnection {
  private readonly dataListeners = new Set<(chunk: Buffer) => void>();
  private readonly closeListeners = new Set<() => void>();
  private readonly errorListeners = new Set<(err: Error) => void>();
  private readonly drainListeners = new Set<() => void>();
  private readonly pendingWrites = new Map<number, PendingWriteEntry>();
  private nextWriteSeq = 1;
  private unackedBytes = 0;
  private writeBackpressured = false;
  private readPaused = false;
  private closed = false;

  constructor(
    private readonly connId: number,
    private readonly nativeHandle: NativeNamedPipeServerHandle,
  ) {}

  onData(listener: (chunk: Buffer) => void): void {
    if (this.closed) {
      return;
    }
    this.dataListeners.add(listener);
  }

  onClose(listener: () => void): void {
    if (this.closed) {
      queueMicrotask(() => {
        listener();
      });
      return;
    }
    this.closeListeners.add(listener);
  }

  onError(listener: (err: Error) => void): void {
    if (this.closed) {
      return;
    }
    this.errorListeners.add(listener);
  }

  onDrain(listener: () => void): () => void {
    if (this.closed) {
      return () => {
        // noop
      };
    }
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
    if (this.closed) {
      if (onComplete) {
        queueMicrotask(() => {
          onComplete(new Error('Win32 named pipe connection closed'));
        });
      }
      return false;
    }

    const buf = typeof data === 'string' ? Buffer.from(data, 'utf8') : data;
    const seq = this.nextWriteSeq++;
    this.pendingWrites.set(seq, { bytes: buf.byteLength, onComplete });
    this.unackedBytes += buf.byteLength;

    const posted = this.nativeHandle.write(this.connId, buf, seq);
    if (!posted) {
      this.pendingWrites.delete(seq);
      this.unackedBytes = Math.max(0, this.unackedBytes - buf.byteLength);
      if (onComplete) {
        queueMicrotask(() => {
          onComplete(new Error('Win32 named pipe write rejected by native server'));
        });
      }
      return false;
    }

    const belowHighWater = this.unackedBytes < WIN32_WRITE_HIGH_WATER_BYTES;
    if (!belowHighWater) {
      this.writeBackpressured = true;
    }
    return belowHighWater;
  }

  pause(): void {
    if (!this.closed && !this.readPaused) {
      this.readPaused = true;
      this.nativeHandle.pauseRead(this.connId);
    }
  }

  resume(): void {
    if (!this.closed && this.readPaused) {
      this.readPaused = false;
      this.nativeHandle.resumeRead(this.connId);
    }
  }

  getWriteTelemetry(): IpcBackpressureTelemetry {
    if (this.closed) {
      return { jsPendingBytes: 0, nativeQueuedBytes: 0, osInFlightBytes: 0 };
    }
    const nativeSnap = this.nativeHandle.getWriteTelemetry(this.connId);
    const totalUnacked = this.unackedBytes;
    const nativeQueuedBytes = Math.min(totalUnacked, Math.max(0, nativeSnap.nativeQueuedBytes));
    const remaining = Math.max(0, totalUnacked - nativeQueuedBytes);
    const osInFlightBytes = Math.min(remaining, Math.max(0, nativeSnap.osInFlightBytes));
    const jsPendingBytes = Math.max(0, remaining - osInFlightBytes);
    return {
      jsPendingBytes,
      nativeQueuedBytes,
      osInFlightBytes,
    };
  }

  destroy(): void {
    if (this.closed) {
      return;
    }
    this.nativeHandle.destroyConnection(this.connId);
  }

  emitData(chunk: Buffer): void {
    for (const listener of [...this.dataListeners]) {
      listener(chunk);
    }
  }

  emitWriteAck(writeSeq: number, ok = true, errorMessage?: string): void {
    const entry = this.pendingWrites.get(writeSeq);
    if (entry) {
      this.pendingWrites.delete(writeSeq);
      this.unackedBytes = Math.max(0, this.unackedBytes - entry.bytes);
      const err = ok ? undefined : new Error(errorMessage ?? 'Win32 pipe write failed');
      if (entry.onComplete) {
        entry.onComplete(err);
      }
    }

    if (
      !this.closed &&
      this.writeBackpressured &&
      this.unackedBytes <= WIN32_WRITE_LOW_WATER_BYTES
    ) {
      this.writeBackpressured = false;
      for (const listener of [...this.drainListeners]) {
        listener();
      }
    }
  }

  emitError(err: Error): void {
    for (const listener of [...this.errorListeners]) {
      listener(err);
    }
  }

  emitClose(): void {
    if (this.closed) {
      return;
    }
    this.closed = true;

    const pending = [...this.pendingWrites.values()];
    this.pendingWrites.clear();
    this.unackedBytes = 0;
    this.writeBackpressured = false;

    const closeErr = new Error('Win32 named pipe connection closed');
    for (const entry of pending) {
      entry.onComplete?.(closeErr);
    }

    const listeners = [...this.closeListeners];
    this.dataListeners.clear();
    this.closeListeners.clear();
    this.errorListeners.clear();
    this.drainListeners.clear();

    for (const listener of listeners) {
      listener();
    }
  }
}

export class WindowsNamedPipeTransport implements IpcTransportServer {
  private nativeServer: NativeNamedPipeServerHandle | null = null;
  private closePromise: Promise<void> | null = null;
  private readonly connections = new Map<number, Win32NamedPipeConnection>();

  constructor(private readonly pipePath: string) {
    if (process.platform !== 'win32') {
      throw new Error('WindowsNamedPipeTransport can only be used on win32');
    }
    if (!LOCAL_WINDOWS_PIPE_REGEX.test(pipePath)) {
      throw new Error(
        `Invalid local Windows Named Pipe path '${pipePath}': expected '\\\\.\\pipe\\<name>'`,
      );
    }
  }

  listen(onConnection: (conn: IpcConnection) => void): Promise<void> {
    if (this.nativeServer) {
      return Promise.reject(new Error('WindowsNamedPipeTransport is already listening'));
    }

    try {
      const addon = loadWin32NamedPipeAddon();
      this.nativeServer = addon.createNamedPipeServer(this.pipePath, (ev) => {
        this.handleNativeEvent(ev, onConnection);
      });
      return Promise.resolve();
    } catch (err: unknown) {
      return Promise.reject(err instanceof Error ? err : new Error(String(err), { cause: err }));
    }
  }

  async close(): Promise<void> {
    if (this.closePromise) {
      return this.closePromise;
    }

    const handle = this.nativeServer;
    if (!handle) {
      return Promise.resolve();
    }

    this.closePromise = (async () => {
      try {
        await handle.stop();
      } finally {
        for (const conn of this.connections.values()) {
          conn.emitClose();
        }
        this.connections.clear();
        this.nativeServer = null;
      }
    })();

    return this.closePromise;
  }

  getKernelSecurityInfo(): NamedPipeKernelSecurityInfo | null {
    return this.nativeServer ? this.nativeServer.getSecurityInfo() : null;
  }

  private handleNativeEvent(
    ev: NativePipeEvent,
    onConnection: (conn: IpcConnection) => void,
  ): void {
    const server = this.nativeServer;
    if (!server) {
      return;
    }

    switch (ev.type) {
      case 'connection': {
        const conn = new Win32NamedPipeConnection(ev.connId, server);
        this.connections.set(ev.connId, conn);
        onConnection(conn);
        break;
      }
      case 'data': {
        const conn = this.connections.get(ev.connId);
        if (conn && ev.data) {
          conn.emitData(ev.data);
        }
        break;
      }
      case 'writeAck': {
        const conn = this.connections.get(ev.connId);
        if (conn && ev.writeSeq !== undefined) {
          conn.emitWriteAck(ev.writeSeq, ev.ok ?? true, ev.message);
        }
        break;
      }
      case 'close': {
        const conn = this.connections.get(ev.connId);
        if (conn) {
          this.connections.delete(ev.connId);
          conn.emitClose();
        }
        break;
      }
      case 'error': {
        const conn = this.connections.get(ev.connId);
        if (conn) {
          conn.emitError(new Error(ev.message ?? 'Win32 pipe connection error'));
        }
        break;
      }
    }
  }
}
