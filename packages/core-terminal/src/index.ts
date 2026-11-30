import { PROTOCOL_VERSION } from '@forge/protocol';

export const PACKAGE_ID = '@forge/core-terminal' as const;
export const ARCHITECTURE_LAYER = 2 as const;
export const TARGET_PROTOCOL_VERSION = PROTOCOL_VERSION;

export * from './process-tracker.js';
export * from './win32-process-ops.js';
