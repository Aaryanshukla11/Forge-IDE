import {
  CANCEL_REQUEST_METHOD,
  CancelRequestParamsSchema,
  MAX_NDJSON_FRAME_BYTES,
  parseNdjsonFrame,
  ProtocolError,
  RPC_ERROR_CODES,
  serializeNdjsonFrame,
  serializeProtocolError,
  type JsonRpcEnvelope,
  type JsonRpcErrorResponse,
  type JsonRpcRequest,
  type JsonRpcSuccessResponse,
  type RpcRequestId,
} from '@forge/protocol';
import { handleAuthHello } from '../auth-handler.js';
import type { IpcConnection } from '../transports/ipc-transport.js';
import type { AdmissionSemaphore, PermitGrant } from './admission-semaphore.js';
import { NdjsonByteFramer, type NdjsonFrameError } from './ndjson-framer.js';
import {
  BoundedOutboundQueue,
  type BoundedOutboundQueueOptions,
  type OutboundBackpressureMetrics,
} from './outbound-queue.js';

export type ConnectionAuthState =
  'AWAITING_AUTH' | 'AUTHENTICATING' | 'AUTHENTICATED' | 'CLOSING' | 'CLOSED';

export interface RpcHandlerContext {
  readonly signal: AbortSignal;
  readonly requestId: RpcRequestId;
}

export type RpcHandler = (params: unknown, context: RpcHandlerContext) => unknown;

export type AuthVerificationOutcome = ReturnType<typeof handleAuthHello>;

export type AuthVerifier = (
  params: unknown,
) => AuthVerificationOutcome | Promise<AuthVerificationOutcome>;

export interface ConnectionSessionOptions {
  authToken: string;
  pipePath: string;
  authTimeoutMs: number;
  maxFrameBytes?: number | undefined;
  maxPendingRequestsPerConnection?: number | undefined;
  maxInboundQueueBytes?: number | undefined;
  shutdownGraceMs?: number | undefined;
  outboundQueueOptions?: Omit<BoundedOutboundQueueOptions, 'onFatalError'> | undefined;
  authVerifier?: AuthVerifier | undefined;
  semaphore: AdmissionSemaphore;
  getHandler: (method: string) => RpcHandler | undefined;
  onSessionClosed: (session: ConnectionSession) => void;
}

interface QueuedRequestTask {
  id: RpcRequestId;
  method: string;
  params: unknown;
  frameByteLength: number;
  grant: PermitGrant;
  abortController: AbortController;
  cancelled: boolean;
}

interface PendingAuthFrame {
  rawLine: string;
  byteLength: number;
}

const DEFAULT_MAX_PENDING_PER_CONNECTION = 64;
const DEFAULT_MAX_INBOUND_QUEUE_BYTES = 32 * 1024 * 1024;
const DEFAULT_SHUTDOWN_GRACE_MS = 250;

/**
 * Owns the complete per-connection lifecycle for an IPC client: strict auth state machine,
 * byte-level NDJSON framing, inbound queue bounds with read pause/resume flow control,
 * authenticated `$/cancelRequest` fast path, per-connection FIFO serial request pump, and bounded
 * `P0-RESP` outbound delivery.
 */
export class ConnectionSession {
  private readonly conn: IpcConnection;
  private readonly authToken: string;
  private readonly pipePath: string;
  private readonly authTimeoutMs: number;
  private readonly maxFrameBytes: number;
  private readonly maxPendingRequestsPerConnection: number;
  private readonly maxInboundQueueBytes: number;
  private readonly shutdownGraceMs: number;
  private readonly semaphore: AdmissionSemaphore;
  private readonly getHandler: (method: string) => RpcHandler | undefined;
  private readonly onSessionClosed: (session: ConnectionSession) => void;
  private readonly authVerifier: AuthVerifier | undefined;

  private readonly framer: NdjsonByteFramer;
  private readonly outboundQueue: BoundedOutboundQueue;
  private readonly pendingAuthFrames: PendingAuthFrame[] = [];
  private pendingAuthBytes = 0;
  private readonly inboundQueue: QueuedRequestTask[] = [];
  private inboundQueuedBytes = 0;
  private inboundReadPaused = false;
  private activeTask: QueuedRequestTask | null = null;
  private activeTaskSettledNotify: (() => void) | null = null;
  private pumping = false;
  private state: ConnectionAuthState = 'AWAITING_AUTH';
  private authTimer: ReturnType<typeof setTimeout> | null = null;
  private lastFatalError: ProtocolError | null = null;

  constructor(conn: IpcConnection, options: ConnectionSessionOptions) {
    this.conn = conn;
    this.authToken = options.authToken;
    this.pipePath = options.pipePath;
    this.authTimeoutMs = options.authTimeoutMs;
    this.maxFrameBytes = options.maxFrameBytes ?? MAX_NDJSON_FRAME_BYTES;
    this.maxPendingRequestsPerConnection =
      options.maxPendingRequestsPerConnection ?? DEFAULT_MAX_PENDING_PER_CONNECTION;
    this.maxInboundQueueBytes = options.maxInboundQueueBytes ?? DEFAULT_MAX_INBOUND_QUEUE_BYTES;
    this.shutdownGraceMs = options.shutdownGraceMs ?? DEFAULT_SHUTDOWN_GRACE_MS;
    this.semaphore = options.semaphore;
    this.getHandler = options.getHandler;
    this.onSessionClosed = options.onSessionClosed;
    this.authVerifier = options.authVerifier;

    this.outboundQueue = new BoundedOutboundQueue(conn, {
      ...options.outboundQueueOptions,
      onEmergencyHeadroomChange: () => {
        this.syncInboundReadFlowControl();
      },
      onFatalError: (err) => {
        this.handleOutboundFatalError(err);
      },
    });

    this.framer = new NdjsonByteFramer({
      maxFrameBytes: this.maxFrameBytes,
      onFrame: (rawLine, byteLength) => {
        this.handleInboundFrame(rawLine, byteLength);
      },
      onError: (err) => {
        this.handleFramerError(err);
      },
    });

    this.armAuthTimer();
    this.bindTransportListeners();
  }

  get authState(): ConnectionAuthState {
    return this.state;
  }

  get fatalError(): ProtocolError | null {
    return this.lastFatalError;
  }

  getOutboundMetrics(): OutboundBackpressureMetrics {
    return this.outboundQueue.getMetrics();
  }

  getInboundStats(): { queuedRequests: number; queuedBytes: number; readPaused: boolean } {
    return {
      queuedRequests: this.inboundQueue.length + this.pendingAuthFrames.length,
      queuedBytes: this.inboundQueuedBytes + this.pendingAuthBytes,
      readPaused: this.inboundReadPaused,
    };
  }

  async shutdown(): Promise<void> {
    if (this.state === 'CLOSED') {
      return;
    }

    if (this.state !== 'CLOSING') {
      this.state = 'CLOSING';
    }
    this.clearAuthTimer();
    this.framer.dispose();
    this.discardPendingAuthFrames();
    this.releaseQueuedTasks();

    if (this.activeTask) {
      const current = this.activeTask;
      current.cancelled = true;
      current.abortController.abort(
        new ProtocolError(RPC_ERROR_CODES.IPC_CONNECTION_CLOSED, 'IPC server stopping'),
      );
      current.grant.release();

      await new Promise<void>((resolve) => {
        let settled = false;
        const done = () => {
          if (settled) {
            return;
          }
          settled = true;
          clearTimeout(timer);
          this.activeTaskSettledNotify = null;
          resolve();
        };

        const timer = setTimeout(() => {
          done();
        }, this.shutdownGraceMs);

        if (!this.activeTask) {
          done();
          return;
        }
        this.activeTaskSettledNotify = done;
      });
    }

    this.outboundQueue.dispose('IPC server stopping');
    this.finalizeClosedState();
    this.conn.destroy();
  }

  private isAuthenticated(): boolean {
    return this.state === 'AUTHENTICATED';
  }

  private isTerminalState(): boolean {
    return this.state === 'CLOSING' || this.state === 'CLOSED';
  }

  private armAuthTimer(): void {
    this.clearAuthTimer();
    this.authTimer = setTimeout(() => {
      this.authTimer = null;
      if (this.state === 'AWAITING_AUTH' || this.state === 'AUTHENTICATING') {
        const message =
          this.state === 'AUTHENTICATING'
            ? `Authentication timeout: auth.hello did not complete within ${String(this.authTimeoutMs)}ms`
            : `Authentication timeout: auth.hello was not received within ${String(this.authTimeoutMs)}ms`;
        void this.closeWithErrorResponse(
          null,
          new ProtocolError(RPC_ERROR_CODES.UNAUTHORIZED, message),
        );
      }
    }, this.authTimeoutMs);
  }

  private clearAuthTimer(): void {
    if (this.authTimer !== null) {
      clearTimeout(this.authTimer);
      this.authTimer = null;
    }
  }

  private bindTransportListeners(): void {
    this.conn.onData((chunk) => {
      if (this.isTerminalState()) {
        return;
      }
      this.framer.push(chunk);
    });

    this.conn.onClose(() => {
      this.handleTransportClosed('Transport connection closed');
    });

    this.conn.onError((err) => {
      this.handleTransportClosed(`Transport connection error: ${err.message}`);
    });
  }

  private handleTransportClosed(reason: string): void {
    if (this.state === 'CLOSED') {
      return;
    }
    this.clearAuthTimer();
    this.framer.dispose();
    this.discardPendingAuthFrames();
    this.releaseQueuedTasks();

    if (this.activeTask) {
      this.activeTask.cancelled = true;
      this.activeTask.abortController.abort(
        new ProtocolError(RPC_ERROR_CODES.IPC_CONNECTION_CLOSED, reason),
      );
      this.activeTask.grant.release();
    }

    this.outboundQueue.dispose(reason);
    this.finalizeClosedState();
  }

  private handleOutboundFatalError(error: ProtocolError): void {
    this.lastFatalError = error;
    if (this.isTerminalState()) {
      return;
    }
    this.state = 'CLOSING';
    this.clearAuthTimer();
    this.framer.dispose();
    this.discardPendingAuthFrames();
    this.releaseQueuedTasks();

    if (this.activeTask) {
      this.activeTask.cancelled = true;
      this.activeTask.abortController.abort(error);
      this.activeTask.grant.release();
    }

    this.outboundQueue.dispose(error.message);
    this.finalizeClosedState();
    this.conn.destroy();
  }

  private handleFramerError(error: NdjsonFrameError): void {
    if (this.isTerminalState()) {
      return;
    }
    if (!this.isAuthenticated()) {
      void this.closeWithErrorResponse(
        null,
        new ProtocolError(RPC_ERROR_CODES.UNAUTHORIZED, error.message),
      );
      return;
    }

    void this.closeWithErrorResponse(
      null,
      new ProtocolError(RPC_ERROR_CODES.INVALID_REQUEST, error.message),
    );
  }

  private handleInboundFrame(rawLine: string, byteLength: number): void {
    if (this.isTerminalState()) {
      return;
    }

    if (this.state === 'AUTHENTICATING') {
      this.bufferFrameDuringAuth(rawLine, byteLength);
      return;
    }

    if (this.state === 'AWAITING_AUTH') {
      let envelope: JsonRpcEnvelope;
      try {
        envelope = parseNdjsonFrame(rawLine, this.maxFrameBytes);
      } catch (err: unknown) {
        const reason = err instanceof Error ? err.message : 'Malformed pre-auth NDJSON frame';
        void this.closeWithErrorResponse(
          null,
          new ProtocolError(RPC_ERROR_CODES.UNAUTHORIZED, reason),
        );
        return;
      }

      this.handleAwaitingAuthEnvelope(envelope);
      return;
    }

    this.handleAuthenticatedRawFrame(rawLine, byteLength);
  }

  private bufferFrameDuringAuth(rawLine: string, byteLength: number): void {
    const projectedCount = this.pendingAuthFrames.length + 1;
    const projectedBytes = this.pendingAuthBytes + byteLength;
    if (
      projectedCount > this.maxPendingRequestsPerConnection ||
      projectedBytes > this.maxInboundQueueBytes
    ) {
      void this.closeWithErrorResponse(
        null,
        new ProtocolError(
          RPC_ERROR_CODES.IPC_BACKPRESSURE_OVERFLOW,
          'Connection inbound request queue limit exceeded during authentication',
        ),
      );
      return;
    }

    this.pendingAuthFrames.push({ rawLine, byteLength });
    this.pendingAuthBytes += byteLength;
    this.syncInboundReadFlowControl();
  }

  private handleAuthenticatedRawFrame(rawLine: string, byteLength: number): void {
    let envelope: JsonRpcEnvelope;
    try {
      envelope = parseNdjsonFrame(rawLine, this.maxFrameBytes);
    } catch (err: unknown) {
      const errorPayload = serializeProtocolError(null, err);
      this.enqueueFrameSafe(errorPayload);
      return;
    }

    if (!('method' in envelope)) {
      // Unsolicited response envelopes are ignored on daemon server inbound channel.
      return;
    }

    if (envelope.method === CANCEL_REQUEST_METHOD) {
      this.handleCancelRequestFastPath(envelope);
      return;
    }

    if (!('id' in envelope)) {
      // Other client notifications are currently ignored per JSON-RPC 2.0 notification semantics.
      return;
    }

    const request: JsonRpcRequest = envelope;

    if (request.method === 'auth.hello') {
      this.enqueueFrameSafe(
        serializeProtocolError(
          request.id,
          new ProtocolError(
            RPC_ERROR_CODES.INVALID_REQUEST,
            'Duplicate auth.hello is not allowed after connection authentication',
          ),
        ),
      );
      return;
    }

    this.enqueueAuthenticatedRequest(request, byteLength);
  }

  private handleAwaitingAuthEnvelope(envelope: JsonRpcEnvelope): void {
    if (!('id' in envelope) || !('method' in envelope)) {
      const errId = 'id' in envelope ? envelope.id : null;
      void this.closeWithErrorResponse(
        errId,
        new ProtocolError(
          RPC_ERROR_CODES.UNAUTHORIZED,
          'Connection is unauthenticated: auth.hello request is required first',
        ),
      );
      return;
    }

    if (envelope.method !== 'auth.hello') {
      void this.closeWithErrorResponse(
        envelope.id,
        new ProtocolError(
          RPC_ERROR_CODES.UNAUTHORIZED,
          'Connection is unauthenticated: auth.hello is required first',
        ),
      );
      return;
    }

    this.state = 'AUTHENTICATING';
    const requestId = envelope.id;

    let outcome: AuthVerificationOutcome | Promise<AuthVerificationOutcome>;
    try {
      outcome = this.authVerifier
        ? this.authVerifier(envelope.params)
        : handleAuthHello(envelope.params, this.authToken, this.pipePath);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      void this.closeWithErrorResponse(
        requestId,
        new ProtocolError(RPC_ERROR_CODES.UNAUTHORIZED, `Authentication failed: ${msg}`),
      );
      return;
    }

    if (outcome instanceof Promise) {
      void outcome.then(
        (resolved) => {
          this.completeAuthTransition(requestId, resolved);
        },
        (err: unknown) => {
          if (this.state !== 'AUTHENTICATING') {
            return;
          }
          const msg = err instanceof Error ? err.message : String(err);
          void this.closeWithErrorResponse(
            requestId,
            new ProtocolError(RPC_ERROR_CODES.UNAUTHORIZED, `Authentication failed: ${msg}`),
          );
        },
      );
      return;
    }

    this.completeAuthTransition(requestId, outcome);
  }

  private completeAuthTransition(
    requestId: RpcRequestId,
    authResult: AuthVerificationOutcome,
  ): void {
    if (this.state !== 'AUTHENTICATING') {
      this.discardPendingAuthFrames();
      return;
    }

    if (authResult.success) {
      this.clearAuthTimer();
      this.state = 'AUTHENTICATED';
      const successResp: JsonRpcSuccessResponse = {
        jsonrpc: '2.0',
        id: requestId,
        result: authResult.result,
      };
      this.enqueueFrameSafe(successResp);

      const buffered = this.pendingAuthFrames.splice(0);
      this.pendingAuthBytes = 0;
      this.syncInboundReadFlowControl();

      for (const frame of buffered) {
        if (this.isTerminalState()) {
          break;
        }
        this.handleAuthenticatedRawFrame(frame.rawLine, frame.byteLength);
      }
      return;
    }

    void this.closeWithErrorResponse(
      requestId,
      new ProtocolError(
        RPC_ERROR_CODES.UNAUTHORIZED,
        `Authentication failed: ${authResult.reason}`,
      ),
    );
  }

  private handleCancelRequestFastPath(
    envelope: Extract<JsonRpcEnvelope, { method: string }>,
  ): void {
    const parsed = CancelRequestParamsSchema.safeParse(envelope.params);
    if (!parsed.success) {
      if ('id' in envelope) {
        this.enqueueFrameSafe(
          serializeProtocolError(
            envelope.id,
            new ProtocolError(
              RPC_ERROR_CODES.INVALID_PARAMS,
              'Invalid $/cancelRequest parameters',
              parsed.error.issues,
            ),
          ),
        );
      }
      return;
    }

    const targetId = parsed.data.id;

    // 1. Cancel queued task before it starts executing.
    const queuedIdx = this.inboundQueue.findIndex((task) => task.id === targetId);
    if (queuedIdx !== -1) {
      const [removed] = this.inboundQueue.splice(queuedIdx, 1);
      if (removed) {
        this.inboundQueuedBytes = Math.max(0, this.inboundQueuedBytes - removed.frameByteLength);
        removed.cancelled = true;
        removed.abortController.abort(
          new ProtocolError(RPC_ERROR_CODES.REQUEST_CANCELLED, 'Request cancelled'),
        );
        removed.grant.release();
        this.syncInboundReadFlowControl();
        this.enqueueFrameSafe(
          serializeProtocolError(
            removed.id,
            new ProtocolError(RPC_ERROR_CODES.REQUEST_CANCELLED, 'Request cancelled'),
          ),
        );
      }
      return;
    }

    // 2. Abort active task currently running on this connection's serial pump.
    if (this.activeTask && this.activeTask.id === targetId) {
      if (!this.activeTask.cancelled) {
        this.activeTask.cancelled = true;
        this.activeTask.abortController.abort(
          new ProtocolError(RPC_ERROR_CODES.REQUEST_CANCELLED, 'Request cancelled'),
        );
      }
      return;
    }

    // 3. Unknown or already-completed request ID: deterministic no-op.
  }

  private enqueueAuthenticatedRequest(request: JsonRpcRequest, frameByteLength: number): void {
    const projectedCount = this.inboundQueue.length + (this.activeTask ? 1 : 0) + 1;
    const projectedBytes = this.inboundQueuedBytes + frameByteLength;

    if (
      projectedCount > this.maxPendingRequestsPerConnection ||
      projectedBytes > this.maxInboundQueueBytes
    ) {
      this.enqueueFrameSafe(
        serializeProtocolError(
          request.id,
          new ProtocolError(
            RPC_ERROR_CODES.IPC_BACKPRESSURE_OVERFLOW,
            'Connection inbound request queue limit exceeded',
          ),
        ),
      );
      return;
    }

    const grant = this.semaphore.tryAcquire();
    if (!grant) {
      this.enqueueFrameSafe(
        serializeProtocolError(
          request.id,
          new ProtocolError(
            RPC_ERROR_CODES.IPC_BACKPRESSURE_OVERFLOW,
            `Server maximum in-flight request limit (${String(this.semaphore.capacity)}) exceeded`,
          ),
        ),
      );
      return;
    }

    const task: QueuedRequestTask = {
      id: request.id,
      method: request.method,
      params: request.params,
      frameByteLength,
      grant,
      abortController: new AbortController(),
      cancelled: false,
    };

    this.inboundQueue.push(task);
    this.inboundQueuedBytes += frameByteLength;
    this.syncInboundReadFlowControl();
    this.pumpInboundQueue();
  }

  private syncInboundReadFlowControl(): void {
    if (this.isTerminalState()) {
      return;
    }

    const totalPendingCount = this.inboundQueue.length + this.pendingAuthFrames.length;
    const totalPendingBytes = this.inboundQueuedBytes + this.pendingAuthBytes;
    const highWaterCount = Math.max(2, Math.floor(this.maxPendingRequestsPerConnection * 0.75));
    const highWaterBytes = Math.max(1024, Math.floor(this.maxInboundQueueBytes * 0.75));
    const lowWaterCount = Math.max(1, Math.floor(this.maxPendingRequestsPerConnection * 0.25));
    const lowWaterBytes = Math.max(512, Math.floor(this.maxInboundQueueBytes * 0.25));
    const outboundEmergency = this.outboundQueue.isInEmergencyHeadroom();

    if (!this.inboundReadPaused) {
      if (
        outboundEmergency ||
        totalPendingCount >= highWaterCount ||
        totalPendingBytes >= highWaterBytes
      ) {
        this.inboundReadPaused = true;
        this.conn.pause?.();
      }
      return;
    }

    if (
      !outboundEmergency &&
      totalPendingCount <= lowWaterCount &&
      totalPendingBytes <= lowWaterBytes
    ) {
      this.inboundReadPaused = false;
      this.conn.resume?.();
    }
  }

  private pumpInboundQueue(): void {
    if (this.pumping || this.state !== 'AUTHENTICATED') {
      return;
    }

    this.pumping = true;
    void this.runPumpLoop().finally(() => {
      this.pumping = false;
      if (this.state === 'AUTHENTICATED' && this.inboundQueue.length > 0 && !this.activeTask) {
        this.pumpInboundQueue();
      }
    });
  }

  private async runPumpLoop(): Promise<void> {
    while (this.state === 'AUTHENTICATED') {
      const task = this.inboundQueue.shift();
      if (!task) {
        break;
      }

      this.inboundQueuedBytes = Math.max(0, this.inboundQueuedBytes - task.frameByteLength);
      this.syncInboundReadFlowControl();
      this.activeTask = task;

      try {
        await this.executeRequestTask(task);
      } finally {
        this.activeTask = null;
        task.grant.release();
        if (this.activeTaskSettledNotify) {
          const notify = this.activeTaskSettledNotify;
          this.activeTaskSettledNotify = null;
          notify();
        }
      }
    }
  }

  private async executeRequestTask(task: QueuedRequestTask): Promise<void> {
    let responded = false;

    const sendResponseOnce = (envelope: JsonRpcSuccessResponse | JsonRpcErrorResponse) => {
      if (responded || this.isTerminalState()) {
        return;
      }
      responded = true;
      this.enqueueFrameSafe(envelope, task.id);
    };

    if (task.cancelled) {
      sendResponseOnce(
        serializeProtocolError(
          task.id,
          new ProtocolError(RPC_ERROR_CODES.REQUEST_CANCELLED, 'Request cancelled'),
        ),
      );
      return;
    }

    const handler = this.getHandler(task.method);
    if (!handler) {
      sendResponseOnce(
        serializeProtocolError(
          task.id,
          new ProtocolError(RPC_ERROR_CODES.INVALID_REQUEST, `Method '${task.method}' not found`),
        ),
      );
      return;
    }

    try {
      const result = await handler(task.params, {
        signal: task.abortController.signal,
        requestId: task.id,
      });

      if (this.wasTaskCancelled(task)) {
        sendResponseOnce(
          serializeProtocolError(
            task.id,
            new ProtocolError(RPC_ERROR_CODES.REQUEST_CANCELLED, 'Request cancelled'),
          ),
        );
        return;
      }

      sendResponseOnce({
        jsonrpc: '2.0',
        id: task.id,
        result,
      });
    } catch (err: unknown) {
      if (this.wasTaskCancelled(task)) {
        sendResponseOnce(
          serializeProtocolError(
            task.id,
            new ProtocolError(RPC_ERROR_CODES.REQUEST_CANCELLED, 'Request cancelled'),
          ),
        );
        return;
      }
      sendResponseOnce(serializeProtocolError(task.id, err));
    }
  }

  private wasTaskCancelled(task: QueuedRequestTask): boolean {
    return task.cancelled;
  }

  private enqueueFrameSafe(
    envelope: JsonRpcSuccessResponse | JsonRpcErrorResponse,
    fallbackId: RpcRequestId | null = 'id' in envelope ? envelope.id : null,
  ): void {
    if (this.isTerminalState()) {
      return;
    }

    let serialized: string;
    try {
      serialized = serializeNdjsonFrame(envelope, this.maxFrameBytes);
    } catch (serErr: unknown) {
      try {
        serialized = serializeNdjsonFrame(
          serializeProtocolError(fallbackId, serErr),
          this.maxFrameBytes,
        );
      } catch {
        serialized =
          JSON.stringify({
            jsonrpc: '2.0',
            id: fallbackId,
            error: {
              code: RPC_ERROR_CODES.INTERNAL_ERROR,
              message: 'Failed serializing IPC response payload',
            },
          }) + '\n';
      }
    }

    this.outboundQueue.tryEnqueue(serialized);
  }

  private async closeWithErrorResponse(
    id: RpcRequestId | null,
    error: ProtocolError,
  ): Promise<void> {
    if (this.isTerminalState()) {
      return;
    }

    this.lastFatalError = error;
    this.state = 'CLOSING';
    this.clearAuthTimer();
    this.framer.dispose();
    this.discardPendingAuthFrames();
    this.releaseQueuedTasks();

    if (this.activeTask) {
      this.activeTask.cancelled = true;
      this.activeTask.abortController.abort(error);
      this.activeTask.grant.release();
    }

    let serialized: string;
    try {
      serialized = serializeNdjsonFrame(serializeProtocolError(id, error), this.maxFrameBytes);
    } catch {
      serialized =
        JSON.stringify({
          jsonrpc: '2.0',
          id,
          error: {
            code: error.code,
            message: error.message,
          },
        }) + '\n';
    }

    await this.outboundQueue.closeWithError(serialized);
    this.finalizeClosedState();
  }

  private discardPendingAuthFrames(): void {
    this.pendingAuthFrames.length = 0;
    this.pendingAuthBytes = 0;
  }

  private releaseQueuedTasks(): void {
    while (this.inboundQueue.length > 0) {
      const item = this.inboundQueue.shift();
      if (!item) {
        continue;
      }
      item.cancelled = true;
      item.abortController.abort(
        new ProtocolError(RPC_ERROR_CODES.IPC_CONNECTION_CLOSED, 'Connection closed'),
      );
      item.grant.release();
    }
    this.inboundQueuedBytes = 0;
  }

  private finalizeClosedState(): void {
    if (this.state === 'CLOSED') {
      return;
    }
    this.state = 'CLOSED';
    this.inboundReadPaused = false;
    this.onSessionClosed(this);
  }
}
