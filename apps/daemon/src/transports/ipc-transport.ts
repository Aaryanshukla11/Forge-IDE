export interface NamedPipeAceInfo {
  sid: string;
  accessMask: number;
  aceType: number;
}

export interface NamedPipeKernelSecurityInfo {
  pipeFlags: number;
  rejectRemoteClients: boolean;
  firstInstanceFlagUsed: boolean;
  ownerSid: string;
  currentUserSid: string;
  sddl: string;
  daclAces: NamedPipeAceInfo[];
}

export interface IpcBackpressureTelemetry {
  /** Bytes buffered in the JS layer awaiting native/kernel handoff or ack. */
  jsPendingBytes: number;
  /** Bytes buffered inside the native C++ addon write queue (0 on direct Node streams). */
  nativeQueuedBytes: number;
  /** Bytes currently submitted to OS kernel writes (overlapped WriteFile / socket.writableLength). */
  osInFlightBytes: number;
}

export interface IpcConnection {
  onData(listener: (chunk: Buffer) => void): void;
  onClose(listener: () => void): void;
  onError(listener: (err: Error) => void): void;
  write(data: string | Buffer, onFlushed?: () => void): void;
  destroy(): void;
  /**
   * Additive backpressure-aware write capability.
   * Returns true if transport write buffer remains below high-water mark, false if backpressured.
   */
  writeControlled?(data: string | Buffer, onComplete?: (err?: Error) => void): boolean;
  /** Subscribe to transport drain notifications after writeControlled() returns false. */
  onDrain?(listener: () => void): () => void;
  /** Pause inbound OS reads on this connection when upstream consumers are backed up. */
  pause?(): void;
  /** Resume inbound OS reads on this connection after backpressure clears. */
  resume?(): void;
  /** Inspect current layer-separated write buffer telemetry without double counting. */
  getWriteTelemetry?(): IpcBackpressureTelemetry;
}

export interface IpcTransportServer {
  listen(onConnection: (conn: IpcConnection) => void): Promise<void>;
  close(): Promise<void>;
  getKernelSecurityInfo?(): NamedPipeKernelSecurityInfo | null;
}
