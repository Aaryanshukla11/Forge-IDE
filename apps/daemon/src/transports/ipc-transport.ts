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

export interface IpcConnection {
  onData(listener: (chunk: Buffer) => void): void;
  onClose(listener: () => void): void;
  onError(listener: (err: Error) => void): void;
  write(data: string | Buffer, onFlushed?: () => void): void;
  destroy(): void;
}

export interface IpcTransportServer {
  listen(onConnection: (conn: IpcConnection) => void): Promise<void>;
  close(): Promise<void>;
  getKernelSecurityInfo?(): NamedPipeKernelSecurityInfo | null;
}
