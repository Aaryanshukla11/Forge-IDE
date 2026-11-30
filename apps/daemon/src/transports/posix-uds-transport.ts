import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import type {
  IpcBackpressureTelemetry,
  IpcConnection,
  IpcTransportServer,
} from './ipc-transport.js';

class PosixUdsConnection implements IpcConnection {
  private readonly drainListeners = new Set<() => void>();
  private readonly onSocketDrain = () => {
    for (const listener of [...this.drainListeners]) {
      listener();
    }
  };

  constructor(private readonly socket: net.Socket) {
    this.socket.on('drain', this.onSocketDrain);
    this.socket.once('close', () => {
      this.drainListeners.clear();
      this.socket.off('drain', this.onSocketDrain);
    });
  }

  onData(listener: (chunk: Buffer) => void): void {
    this.socket.on('data', listener);
  }

  onClose(listener: () => void): void {
    this.socket.on('close', () => {
      listener();
    });
  }

  onError(listener: (err: Error) => void): void {
    this.socket.on('error', listener);
  }

  onDrain(listener: () => void): () => void {
    if (this.socket.destroyed) {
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
    if (this.socket.destroyed) {
      if (onComplete) {
        queueMicrotask(() => {
          onComplete(new Error('POSIX UDS socket destroyed'));
        });
      }
      return false;
    }

    if (onComplete) {
      return this.socket.write(data, (err?: Error | null) => {
        onComplete(err ?? undefined);
      });
    }

    return this.socket.write(data);
  }

  pause(): void {
    if (!this.socket.destroyed) {
      this.socket.pause();
    }
  }

  resume(): void {
    if (!this.socket.destroyed) {
      this.socket.resume();
    }
  }

  getWriteTelemetry(): IpcBackpressureTelemetry {
    return {
      jsPendingBytes: 0,
      nativeQueuedBytes: 0,
      osInFlightBytes: this.socket.destroyed ? 0 : this.socket.writableLength,
    };
  }

  destroy(): void {
    this.socket.destroy();
  }
}

export class PosixUdsTransport implements IpcTransportServer {
  private server: net.Server | null = null;
  private readonly openSockets = new Set<net.Socket>();

  constructor(private readonly socketPath: string) {
    if (process.platform === 'win32') {
      throw new Error(
        'PosixUdsTransport is not supported on Windows; use WindowsNamedPipeTransport',
      );
    }
    if (!socketPath || socketPath.startsWith('\\\\.\\pipe\\')) {
      throw new Error(`Invalid POSIX Unix domain socket path: '${socketPath}'`);
    }
  }

  listen(onConnection: (conn: IpcConnection) => void): Promise<void> {
    if (this.server) {
      return Promise.reject(new Error('PosixUdsTransport is already listening'));
    }

    const parentDir = path.dirname(this.socketPath);
    if (!fs.existsSync(parentDir)) {
      fs.mkdirSync(parentDir, { recursive: true, mode: 0o700 });
    }
    if (fs.existsSync(this.socketPath)) {
      fs.unlinkSync(this.socketPath);
    }

    return new Promise((resolve, reject) => {
      const server = net.createServer((socket) => {
        this.openSockets.add(socket);
        socket.on('close', () => {
          this.openSockets.delete(socket);
        });
        socket.on('error', () => {
          this.openSockets.delete(socket);
        });
        onConnection(new PosixUdsConnection(socket));
      });

      this.server = server;

      const onStartupError = (err: Error) => {
        this.server = null;
        reject(err);
      };

      server.once('error', onStartupError);
      server.listen(this.socketPath, () => {
        server.removeListener('error', onStartupError);
        try {
          fs.chmodSync(this.socketPath, 0o600);
          resolve();
        } catch (err: unknown) {
          server.close(() => {
            this.server = null;
            reject(err instanceof Error ? err : new Error(String(err), { cause: err }));
          });
        }
      });
    });
  }

  close(): Promise<void> {
    for (const socket of this.openSockets) {
      socket.destroy();
    }
    this.openSockets.clear();

    const server = this.server;
    if (!server) {
      return Promise.resolve();
    }

    return new Promise((resolve) => {
      server.close(() => {
        this.server = null;
        try {
          if (fs.existsSync(this.socketPath)) {
            fs.unlinkSync(this.socketPath);
          }
        } catch {
          // ignore cleanup failure on close
        }
        resolve();
      });
    });
  }
}
