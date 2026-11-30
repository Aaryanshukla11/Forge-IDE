import { PROTOCOL_VERSION } from '@forge/protocol';

export const APP_ID = '@forge/daemon' as const;
export const ARCHITECTURE_LAYER = 5 as const;
export const TARGET_PROTOCOL_VERSION = PROTOCOL_VERSION;

export * from './bootstrap.js';
export * from './auth-handler.js';
export * from './ipc-server.js';
export * from './ipc/admission-semaphore.js';
export * from './ipc/ndjson-framer.js';
export * from './ipc/outbound-queue.js';
export * from './recovery-service.js';
export * from './daemon-runtime.js';
export * from './transports/ipc-transport.js';
export * from './transports/win32-named-pipe-transport.js';
export * from './transports/posix-uds-transport.js';
