import {
  IPC_LANE_LIMITS,
  IPC_WRITE_STALL_TIMEOUT_MS,
  ProtocolError,
  RPC_ERROR_CODES,
} from '@forge/protocol';
import type { IpcConnection } from '../transports/ipc-transport.js';

export interface OutboundBackpressureMetrics {
  jsQueuedSlots: number;
  jsPendingBytes: number;
  nativeQueuedBytes: number;
  osInFlightBytes: number;
  totalBufferedBytes: number;
}

export interface BoundedOutboundQueueOptions {
  reservedSlots?: number | undefined;
  reservedBytes?: number | undefined;
  emergencyMaxBytes?: number | undefined;
  writeStallTimeoutMs?: number | undefined;
  closeFlushTimeoutMs?: number | undefined;
  onFatalError?: ((error: ProtocolError) => void) | undefined;
}

interface QueuedFrameItem {
  payload: string;
  byteLength: number;
  onSettled: ((err?: ProtocolError) => void) | undefined;
}

const DEFAULT_CLOSE_FLUSH_TIMEOUT_MS = 250;

/**
 * Bounded per-connection outbound write scheduler dedicated to `P0-RESP` traffic.
 *
 * Enforces `IPC_LANE_LIMITS['P0-RESP']` limits, serializes transport handoff against `drain`
 * backpressure, separates JS/native/OS pending byte accounting without double counting, and runs a
 * write-stall watchdog that deterministically fails closed with `-32007 IPC_CONNECTION_CLOSED`.
 */
export class BoundedOutboundQueue {
  readonly reservedSlots: number;
  readonly reservedBytes: number;
  readonly emergencyMaxBytes: number;
  readonly writeStallTimeoutMs: number;
  readonly closeFlushTimeoutMs: number;

  private readonly conn: IpcConnection;
  private readonly onFatalError: ((error: ProtocolError) => void) | undefined;
  private readonly queue: QueuedFrameItem[] = [];
  private jsQueueBytes = 0;
  private fallbackSubmittedBytes = 0;
  private submittedUnackedCount = 0;
  private transportBackpressured = false;
  private flushing = false;
  private closed = false;
  private fatalTriggered = false;
  private stallTimer: ReturnType<typeof setTimeout> | null = null;
  private unsubscribeDrain: (() => void) | null = null;

  constructor(conn: IpcConnection, options?: BoundedOutboundQueueOptions) {
    const defaults = IPC_LANE_LIMITS['P0-RESP'];
    this.conn = conn;
    this.reservedSlots = options?.reservedSlots ?? defaults.reservedSlots;
    this.reservedBytes = options?.reservedBytes ?? defaults.reservedBytes;
    this.emergencyMaxBytes = options?.emergencyMaxBytes ?? defaults.emergencyMaxBytes;
    this.writeStallTimeoutMs = options?.writeStallTimeoutMs ?? IPC_WRITE_STALL_TIMEOUT_MS;
    this.closeFlushTimeoutMs = options?.closeFlushTimeoutMs ?? DEFAULT_CLOSE_FLUSH_TIMEOUT_MS;
    this.onFatalError = options?.onFatalError;

    if (this.conn.onDrain) {
      this.unsubscribeDrain = this.conn.onDrain(() => {
        this.handleTransportDrain();
      });
    }
  }

  getMetrics(): OutboundBackpressureMetrics {
    if (this.conn.getWriteTelemetry) {
      const transport = this.conn.getWriteTelemetry();
      const jsPendingBytes = this.jsQueueBytes + transport.jsPendingBytes;
      const nativeQueuedBytes = transport.nativeQueuedBytes;
      const osInFlightBytes = transport.osInFlightBytes;
      return {
        jsQueuedSlots: this.queue.length,
        jsPendingBytes,
        nativeQueuedBytes,
        osInFlightBytes,
        totalBufferedBytes: jsPendingBytes + nativeQueuedBytes + osInFlightBytes,
      };
    }

    const jsPendingBytes = this.jsQueueBytes + this.fallbackSubmittedBytes;
    return {
      jsQueuedSlots: this.queue.length,
      jsPendingBytes,
      nativeQueuedBytes: 0,
      osInFlightBytes: 0,
      totalBufferedBytes: jsPendingBytes,
    };
  }

  tryEnqueue(payload: string, onSettled?: (err?: ProtocolError) => void): boolean {
    if (this.closed || this.fatalTriggered) {
      const closedErr = new ProtocolError(
        RPC_ERROR_CODES.IPC_CONNECTION_CLOSED,
        'IPC outbound queue is closed',
      );
      onSettled?.(closedErr);
      return false;
    }

    const byteLength = Buffer.byteLength(payload, 'utf8');
    const metrics = this.getMetrics();
    const projectedSlots = this.queue.length + 1;
    const projectedBytes = metrics.totalBufferedBytes + byteLength;

    if (projectedSlots > this.reservedSlots || projectedBytes > this.emergencyMaxBytes) {
      const overflowErr = new ProtocolError(
        RPC_ERROR_CODES.IPC_CONNECTION_CLOSED,
        `IPC P0-RESP outbound queue exhausted (slots=${String(projectedSlots)}/${String(this.reservedSlots)}, bytes=${String(projectedBytes)}/${String(this.emergencyMaxBytes)})`,
      );
      onSettled?.(overflowErr);
      this.triggerFatal(overflowErr);
      return false;
    }

    this.queue.push({ payload, byteLength, onSettled });
    this.jsQueueBytes += byteLength;
    this.pump();
    return true;
  }

  /**
   * Sends a final error frame best-effort bounded by `closeFlushTimeoutMs` and then tears down the
   * outbound queue and destroys the transport connection.
   */
  async closeWithError(finalFrame: string, timeoutMs = this.closeFlushTimeoutMs): Promise<void> {
    if (this.closed) {
      return;
    }
    this.closed = true;
    this.clearStallTimer();
    this.disposeDrainListener();

    const closeErr = new ProtocolError(
      RPC_ERROR_CODES.IPC_CONNECTION_CLOSED,
      'IPC connection closed with terminal error',
    );
    this.rejectQueuedItems(closeErr);

    const boundedTimeout = Math.max(0, Math.min(timeoutMs, this.closeFlushTimeoutMs));
    await new Promise<void>((resolve) => {
      let finished = false;
      const done = () => {
        if (finished) {
          return;
        }
        finished = true;
        clearTimeout(timer);
        this.fallbackSubmittedBytes = 0;
        try {
          this.conn.destroy();
        } finally {
          resolve();
        }
      };

      const timer = setTimeout(() => {
        done();
      }, boundedTimeout);

      try {
        if (this.conn.writeControlled) {
          this.conn.writeControlled(finalFrame, () => {
            done();
          });
        } else {
          this.conn.write(finalFrame, () => {
            done();
          });
        }
      } catch {
        done();
      }
    });
  }

  /**
   * Immediately closes the outbound queue, failing all pending callbacks without touching transport
   * flush waits. Safe and idempotent to call on transport close/error/shutdown.
   */
  dispose(reason = 'IPC connection closed'): void {
    if (this.closed) {
      return;
    }
    this.closed = true;
    this.clearStallTimer();
    this.disposeDrainListener();
    this.transportBackpressured = false;
    this.fallbackSubmittedBytes = 0;
    this.submittedUnackedCount = 0;

    this.rejectQueuedItems(new ProtocolError(RPC_ERROR_CODES.IPC_CONNECTION_CLOSED, reason));
  }

  private handleTransportDrain(): void {
    if (this.closed || this.fatalTriggered) {
      return;
    }
    this.transportBackpressured = false;
    this.refreshStallWatchdog();
    this.pump();
  }

  private isQueueActive(): boolean {
    return !this.closed && !this.fatalTriggered;
  }

  private pump(): void {
    if (this.flushing || this.closed || this.fatalTriggered) {
      return;
    }

    this.flushing = true;
    try {
      while (this.isQueueActive() && !this.transportBackpressured) {
        const next = this.queue.shift();
        if (!next) {
          break;
        }

        this.jsQueueBytes = Math.max(0, this.jsQueueBytes - next.byteLength);
        this.submittedUnackedCount += 1;
        const usesControlled = this.conn.writeControlled !== undefined;
        if (!usesControlled) {
          this.fallbackSubmittedBytes += next.byteLength;
        }
        this.armStallWatchdogIfNeeded();

        let completed = false;
        const settleWrite = (err?: Error) => {
          if (completed) {
            return;
          }
          completed = true;
          this.submittedUnackedCount = Math.max(0, this.submittedUnackedCount - 1);
          if (!usesControlled) {
            this.fallbackSubmittedBytes = Math.max(
              0,
              this.fallbackSubmittedBytes - next.byteLength,
            );
          }

          if (err) {
            const protoErr = new ProtocolError(RPC_ERROR_CODES.IPC_CONNECTION_CLOSED, err.message, {
              cause: err,
            });
            next.onSettled?.(protoErr);
            if (!this.closed && !this.fatalTriggered) {
              this.triggerFatal(protoErr);
            }
            return;
          }

          next.onSettled?.(undefined);
          if (!this.closed && !this.fatalTriggered) {
            this.refreshStallWatchdog();
            this.pump();
          }
        };

        try {
          if (this.conn.writeControlled) {
            const belowHighWater = this.conn.writeControlled(next.payload, settleWrite);
            if (
              this.isQueueActive() &&
              !belowHighWater &&
              this.conn.onDrain &&
              this.submittedUnackedCount > 0
            ) {
              this.transportBackpressured = true;
            }
          } else {
            this.conn.write(next.payload, () => {
              settleWrite(undefined);
            });
          }
        } catch (err: unknown) {
          const wrapped = err instanceof Error ? err : new Error(String(err), { cause: err });
          settleWrite(wrapped);
          break;
        }
      }
    } finally {
      this.flushing = false;
    }
  }

  private armStallWatchdogIfNeeded(): void {
    if (this.closed || this.fatalTriggered || this.stallTimer !== null) {
      return;
    }
    if (this.hasPendingWork()) {
      this.stallTimer = setTimeout(() => {
        this.stallTimer = null;
        if (this.closed || this.fatalTriggered) {
          return;
        }
        if (this.hasPendingWork()) {
          this.triggerFatal(
            new ProtocolError(
              RPC_ERROR_CODES.IPC_CONNECTION_CLOSED,
              `IPC write stalled for more than ${String(this.writeStallTimeoutMs)}ms`,
            ),
          );
        }
      }, this.writeStallTimeoutMs);
    }
  }

  private refreshStallWatchdog(): void {
    this.clearStallTimer();
    this.armStallWatchdogIfNeeded();
  }

  private hasPendingWork(): boolean {
    return this.submittedUnackedCount > 0 || this.queue.length > 0 || this.transportBackpressured;
  }

  private clearStallTimer(): void {
    if (this.stallTimer !== null) {
      clearTimeout(this.stallTimer);
      this.stallTimer = null;
    }
  }

  private disposeDrainListener(): void {
    if (this.unsubscribeDrain) {
      this.unsubscribeDrain();
      this.unsubscribeDrain = null;
    }
  }

  private rejectQueuedItems(error: ProtocolError): void {
    while (this.queue.length > 0) {
      const item = this.queue.shift();
      if (!item) {
        continue;
      }
      this.jsQueueBytes = Math.max(0, this.jsQueueBytes - item.byteLength);
      item.onSettled?.(error);
    }
    this.jsQueueBytes = 0;
  }

  private triggerFatal(error: ProtocolError): void {
    if (this.fatalTriggered || this.closed) {
      return;
    }
    this.fatalTriggered = true;
    this.clearStallTimer();
    this.disposeDrainListener();
    this.rejectQueuedItems(error);
    this.onFatalError?.(error);
  }
}
