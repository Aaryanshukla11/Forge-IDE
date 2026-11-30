import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type {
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

class Win32NamedPipeConnection implements IpcConnection {
  private readonly dataListeners: Array<(chunk: Buffer) => void> = [];
  private readonly closeListeners: Array<() => void> = [];
  private readonly errorListeners: Array<(err: Error) => void> = [];
  private readonly pendingWriteCallbacks = new Map<number, () => void>();
  private nextWriteSeq = 1;
  private closed = false;

  constructor(
    private readonly connId: number,
    private readonly nativeHandle: NativeNamedPipeServerHandle,
  ) {}

  onData(listener: (chunk: Buffer) => void): void {
    this.dataListeners.push(listener);
  }

  onClose(listener: () => void): void {
    this.closeListeners.push(listener);
  }

  onError(listener: (err: Error) => void): void {
    this.errorListeners.push(listener);
  }

  write(data: string | Buffer, onFlushed?: () => void): void {
    if (this.closed) {
      if (onFlushed) {
        queueMicrotask(onFlushed);
      }
      return;
    }

    const buf = typeof data === 'string' ? Buffer.from(data, 'utf8') : data;
    const seq = this.nextWriteSeq++;
    if (onFlushed) {
      this.pendingWriteCallbacks.set(seq, onFlushed);
    }

    const posted = this.nativeHandle.write(this.connId, buf, seq);
    if (!posted && onFlushed) {
      this.pendingWriteCallbacks.delete(seq);
      queueMicrotask(onFlushed);
    }
  }

  destroy(): void {
    if (this.closed) {
      return;
    }
    this.nativeHandle.destroyConnection(this.connId);
  }

  emitData(chunk: Buffer): void {
    for (const listener of this.dataListeners) {
      listener(chunk);
    }
  }

  emitWriteAck(writeSeq: number): void {
    const cb = this.pendingWriteCallbacks.get(writeSeq);
    if (cb) {
      this.pendingWriteCallbacks.delete(writeSeq);
      cb();
    }
  }

  emitError(err: Error): void {
    for (const listener of this.errorListeners) {
      listener(err);
    }
  }

  emitClose(): void {
    if (this.closed) {
      return;
    }
    this.closed = true;

    for (const cb of this.pendingWriteCallbacks.values()) {
      cb();
    }
    this.pendingWriteCallbacks.clear();

    for (const listener of this.closeListeners) {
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
          conn.emitWriteAck(ev.writeSeq);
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
