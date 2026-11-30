import { PROTOCOL_VERSION } from '@forge/protocol';

export const PACKAGE_ID = '@forge/core-persistence' as const;
export const ARCHITECTURE_LAYER = 1 as const;
export const TARGET_PROTOCOL_VERSION = PROTOCOL_VERSION;

export * from './database.js';
export * from './migrations/types.js';
export * from './migrations/runner.js';
export * from './migrations/global/v1.js';
export * from './migrations/workspace/v1.js';
export * from './migrations/workspace/v2.js';
export * from './manager.js';
export * from './repositories/workspace-repo.js';
