import {
  IPC_LANE_LIMITS,
  IPC_WRITE_STALL_TIMEOUT_MS,
  ProtocolError,
  RPC_ERROR_CODES,
} from '@forge/protocol';
import type { IpcConnection } from '../transports/ipc-transport.js';

export interface OutboundBackpressureMetrics {
  jsQueuedSlots: number;
  submittedUnackedSlots: number;
  totalOutstandingSlots: number;
  jsPendingBytes: number;
  nativeQueuedBytes: number;
  osInFlightBytes: number;
  totalBufferedBytes: number;
  reservedBytes: number;
  emergencyMaxBytes: number;
  emergencyHeadroomActive: boolean;
}

export interface BoundedOutboundQueueOptions {
  reservedSlots?: number | undefined;
  reservedBytes?: number | undefined;
  emergencyMaxBytes?: number | undefined;
  writeStallTimeoutMs?: number | undefined;
  closeFlushTimeoutMs?: number | undefined;
  onEmergencyHeadroomChange?: ((active: boolean) => void) | undefined;
  onFatalError?: ((error: ProtocolError) => void) | undefined;
}

interface QueuedFrameItem {
  payload: string;
  byteLength: number;
  onSettled: ((err?: ProtocolError) => void) | undefined;
}

interface ActiveSubmissionEntry {
  subId: number;
  byteLength: number;
  usesControlled: boolean;
  onSettled: ((err?: ProtocolError) => void) | undefined;
}

const DEFAULT_CLOSE_FLUSH_TIMEOUT_MS = 250;

/**
 * Bounded per-connection outbound write scheduler dedicated to `P0-RESP` traffic.
 *
 * Enforces `IPC_LANE_LIMITS['P0-RESP']` (`reservedSlots = 128`, `reservedBytes = 16 MiB`,
 * `emergencyMaxBytes = 32 MiB`) across all outstanding frames (JS queued + transport-submitted
 * awaiting acknowledgement), drives backpressure headroom signaling, separates JS/native/OS pending
 * byte accounting without double counting, and runs a write-stall watchdog that deterministically
 * fails closed with `-32007 IPC_CONNECTION_CLOSED`.
 */
export class BoundedOutboundQueue {
  readonly reservedSlots: number;
  readonly reservedBytes: number;
  readonly emergencyMaxBytes: number;
  readonly writeStallTimeoutMs: number;
  readonly closeFlushTimeoutMs: number;

  private readonly conn: IpcConnection;
  private readonly onEmergencyHeadroomChange: ((active: boolean) => void) | undefined;
  private readonly onFatalError: ((error: ProtocolError) => void) | undefined;
  private readonly queue: QueuedFrameItem[] = [];
  private readonly activeSubmissions = new Map<number, ActiveSubmissionEntry>();
  private nextSubmissionId = 1;
  private jsQueueBytes = 0;
  private fallbackSubmittedBytes = 0;
  private transportBackpressured = false;
  private emergencyHeadroomActive = false;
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
    this.onEmergencyHeadroomChange = options?.onEmergencyHeadroomChange;
    this.onFatalError = options?.onFatalError;

    if (!Number.isInteger(this.reservedSlots) || this.reservedSlots <= 0) {
      throw new RangeError(
        `BoundedOutboundQueue reservedSlots must be a positive integer, got ${String(this.reservedSlots)}`,
      );
    }
    if (!Number.isFinite(this.reservedBytes) || this.reservedBytes <= 0) {
      throw new RangeError(
        `BoundedOutboundQueue reservedBytes must be positive, got ${String(this.reservedBytes)}`,
      );
    }
    if (!Number.isFinite(this.emergencyMaxBytes) || this.emergencyMaxBytes < this.reservedBytes) {
      throw new RangeError(
        `BoundedOutboundQueue emergencyMaxBytes (${String(this.emergencyMaxBytes)}) must be >= reservedBytes (${String(this.reservedBytes)})`,
      );
    }

    if (this.conn.onDrain) {
      this.unsubscribeDrain = this.conn.onDrain(() => {
        this.handleTransportDrain();
      });
    }
  }

  isInEmergencyHeadroom(): boolean {
    return this.emergencyHeadroomActive;
  }

  getMetrics(): OutboundBackpressureMetrics {
    const jsQueuedSlots = this.queue.length;
    const submittedUnackedSlots = this.activeSubmissions.size;
    const totalOutstandingSlots = jsQueuedSlots + submittedUnackedSlots;

    if (this.conn.getWriteTelemetry) {
      const transport = this.conn.getWriteTelemetry();
      const jsPendingBytes = this.jsQueueBytes + transport.jsPendingBytes;
      const nativeQueuedBytes = transport.nativeQueuedBytes;
      const osInFlightBytes = transport.osInFlightBytes;
      const totalBufferedBytes = jsPendingBytes + nativeQueuedBytes + osInFlightBytes;
      return {
        jsQueuedSlots,
        submittedUnackedSlots,
        totalOutstandingSlots,
        jsPendingBytes,
        nativeQueuedBytes,
        osInFlightBytes,
        totalBufferedBytes,
        reservedBytes: this.reservedBytes,
        emergencyMaxBytes: this.emergencyMaxBytes,
        emergencyHeadroomActive: this.emergencyHeadroomActive,
      };
    }

    const jsPendingBytes = this.jsQueueBytes + this.fallbackSubmittedBytes;
    return {
      jsQueuedSlots,
      submittedUnackedSlots,
      totalOutstandingSlots,
      jsPendingBytes,
      nativeQueuedBytes: 0,
      osInFlightBytes: 0,
      totalBufferedBytes: jsPendingBytes,
      reservedBytes: this.reservedBytes,
      emergencyMaxBytes: this.emergencyMaxBytes,
      emergencyHeadroomActive: this.emergencyHeadroomActive,
    };
  }

  tryEnqueue(payload: string, onSettled?: (err?: ProtocolError) => void): boolean {
    if (!this.isQueueActive()) {
      const closedErr = new ProtocolError(
        RPC_ERROR_CODES.IPC_CONNECTION_CLOSED,
        'IPC outbound queue is closed',
      );
      onSettled?.(closedErr);
      return false;
    }

    const byteLength = Buffer.byteLength(payload, 'utf8');
    const metrics = this.getMetrics();
    const projectedSlots = metrics.totalOutstandingSlots + 1;
    const projectedBytes = metrics.totalBufferedBytes + byteLength;

    if (projectedSlots > this.reservedSlots || projectedBytes > this.emergencyMaxBytes) {
      const overflowErr = new ProtocolError(
        RPC_ERROR_CODES.IPC_CONNECTION_CLOSED,
        `IPC P0-RESP outbound queue exhausted (slots=${String(projectedSlots)}/${String(this.reservedSlots)}, bytes=${String(projectedBytes)}/${String(this.emergencyMaxBytes)}, reservedBytes=${String(this.reservedBytes)})`,
      );
      onSettled?.(overflowErr);
      this.triggerFatal(overflowErr);
      return false;
    }

    this.queue.push({ payload, byteLength, onSettled });
    this.jsQueueBytes += byteLength;
    this.updateEmergencyHeadroom(projectedBytes);
    this.pump();
    this.refreshEmergencyHeadroomFromLiveMetrics();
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
    this.updateEmergencyHeadroom(0);

    const closeErr = new ProtocolError(
      RPC_ERROR_CODES.IPC_CONNECTION_CLOSED,
      'IPC connection closed with terminal error',
    );
    this.releaseAllOutstanding(closeErr);

    const boundedTimeout = Math.max(0, Math.min(timeoutMs, this.closeFlushTimeoutMs));
    await new Promise<void>((resolve) => {
      let finished = false;
      const done = () => {
        if (finished) {
          return;
        }
        finished = true;
        clearTimeout(timer);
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
   * Immediately closes the outbound queue, releasing all queued and submitted-unacked accounting
   * exactly once without touching transport flush waits. Idempotent on close/error/shutdown.
   */
  dispose(reason = 'IPC connection closed'): void {
    if (this.closed) {
      return;
    }
    this.closed = true;
    this.clearStallTimer();
    this.disposeDrainListener();
    this.transportBackpressured = false;
    this.updateEmergencyHeadroom(0);

    this.releaseAllOutstanding(new ProtocolError(RPC_ERROR_CODES.IPC_CONNECTION_CLOSED, reason));
  }

  private handleTransportDrain(): void {
    if (!this.isQueueActive()) {
      return;
    }
    this.transportBackpressured = false;
    this.refreshStallWatchdog();
    this.pump();
    this.refreshEmergencyHeadroomFromLiveMetrics();
  }

  private isQueueActive(): boolean {
    return !this.closed && !this.fatalTriggered;
  }

  private updateEmergencyHeadroom(totalBytes: number): void {
    const nextActive = this.isQueueActive() && totalBytes > this.reservedBytes;
    if (nextActive === this.emergencyHeadroomActive) {
      return;
    }
    this.emergencyHeadroomActive = nextActive;
    this.onEmergencyHeadroomChange?.(nextActive);
  }

  private refreshEmergencyHeadroomFromLiveMetrics(): void {
    if (!this.isQueueActive()) {
      this.updateEmergencyHeadroom(0);
      return;
    }
    this.updateEmergencyHeadroom(this.getMetrics().totalBufferedBytes);
  }

  private pump(): void {
    if (this.flushing || !this.isQueueActive()) {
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
        const subId = this.nextSubmissionId++;
        const usesControlled = this.conn.writeControlled !== undefined;
        this.activeSubmissions.set(subId, {
          subId,
          byteLength: next.byteLength,
          usesControlled,
          onSettled: next.onSettled,
        });
        if (!usesControlled) {
          this.fallbackSubmittedBytes += next.byteLength;
        }
        this.armStallWatchdogIfNeeded();

        const settleWrite = (err?: Error) => {
          const entry = this.activeSubmissions.get(subId);
          if (!entry) {
            // Already released once by dispose/fatal/disconnect/shutdown.
            return;
          }
          this.activeSubmissions.delete(subId);
          if (!entry.usesControlled) {
            this.fallbackSubmittedBytes = Math.max(
              0,
              this.fallbackSubmittedBytes - entry.byteLength,
            );
          }

          if (err) {
            const protoErr = new ProtocolError(RPC_ERROR_CODES.IPC_CONNECTION_CLOSED, err.message, {
              cause: err,
            });
            entry.onSettled?.(protoErr);
            if (this.isQueueActive()) {
              this.triggerFatal(protoErr);
            }
            return;
          }

          entry.onSettled?.(undefined);
          if (this.isQueueActive()) {
            this.refreshEmergencyHeadroomFromLiveMetrics();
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
              this.activeSubmissions.size > 0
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
    if (!this.isQueueActive() || this.stallTimer !== null) {
      return;
    }
    if (this.hasPendingWork()) {
      this.stallTimer = setTimeout(() => {
        this.stallTimer = null;
        if (!this.isQueueActive()) {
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
    return this.activeSubmissions.size > 0 || this.queue.length > 0 || this.transportBackpressured;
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

  private releaseAllOutstanding(error: ProtocolError): void {
    while (this.queue.length > 0) {
      const item = this.queue.shift();
      if (!item) {
        continue;
      }
      this.jsQueueBytes = Math.max(0, this.jsQueueBytes - item.byteLength);
      item.onSettled?.(error);
    }
    this.jsQueueBytes = 0;

    const inFlight = [...this.activeSubmissions.values()];
    this.activeSubmissions.clear();
    this.fallbackSubmittedBytes = 0;
    for (const entry of inFlight) {
      entry.onSettled?.(error);
    }
  }

  private triggerFatal(error: ProtocolError): void {
    if (this.fatalTriggered || this.closed) {
      return;
    }
    this.fatalTriggered = true;
    this.clearStallTimer();
    this.disposeDrainListener();
    this.updateEmergencyHeadroom(0);
    this.releaseAllOutstanding(error);
    this.onFatalError?.(error);
  }
}
