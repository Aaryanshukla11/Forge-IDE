import { PROTOCOL_VERSION } from '@forge/protocol';
import { TARGET_PROTOCOL_VERSION as PERSISTENCE_PROTOCOL_VERSION } from '@forge/core-persistence';

export const PACKAGE_ID = '@forge/core-security' as const;
export const ARCHITECTURE_LAYER = 1 as const;
export const TARGET_PROTOCOL_VERSION = PROTOCOL_VERSION;
export const VERIFIED_DEPENDENCY_PROTOCOL = PERSISTENCE_PROTOCOL_VERSION;

export * from './path-guard.js';
export * from './secret-redactor.js';
export * from './protected-manifest-guard.js';
export * from './project-script-trust-guard.js';
export * from './audit-logger.js';
export * from './command-policy-engine.js';
