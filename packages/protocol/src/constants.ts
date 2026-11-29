import { z } from 'zod';

export const PROTOCOL_VERSION = 1 as const;

export const MAX_NDJSON_FRAME_BYTES = 16 * 1024 * 1024;
export const MAX_P2_FRAME_BYTES = 64 * 1024;
export const MAX_SCREENSHOT_PNG_BYTES = 8 * 1024 * 1024;

export const MAX_INBOUND_IN_FLIGHT = 128;
export const MAX_C2D_OUTBOUND_IN_FLIGHT = 64;
export const MAX_D2H_OUTBOUND_IN_FLIGHT = 32;
export const RESERVED_INBOUND_D2H_SLOTS = 32;

export const AUTH_HANDSHAKE_TIMEOUT_MS = 3_000;
export const IPC_WRITE_STALL_TIMEOUT_MS = 10_000;

export const IpcPriorityLaneSchema = z.enum(['P0-RESP', 'P0-CTRL', 'P1', 'P2']);
export type IpcPriorityLane = z.infer<typeof IpcPriorityLaneSchema>;

export const P2EventCategorySchema = z.enum([
  'terminal.data',
  'agent.message.delta',
  'workspace.fs.changed',
  'workspace.index.progress',
]);
export type P2EventCategory = z.infer<typeof P2EventCategorySchema>;

export const P2_SHEDDING_ORDER = [
  'workspace.index.progress',
  'workspace.fs.changed',
  'terminal.data',
  'agent.message.delta',
] as const;

export const IPC_LANE_LIMITS = {
  'P0-RESP': {
    reservedSlots: 128,
    reservedBytes: 16 * 1024 * 1024,
    emergencyMaxBytes: 32 * 1024 * 1024,
  },
  'P0-CTRL': {
    maxMessages: 256,
    maxBytes: 8 * 1024 * 1024,
    cancelReserveSlots: 32,
    weightedFairnessP1YieldInterval: 16,
  },
  P1: {
    maxMessages: 256,
    maxBytes: 24 * 1024 * 1024,
  },
  P2: {
    globalMaxBytes: 16 * 1024 * 1024,
    maxFrameBytes: MAX_P2_FRAME_BYTES,
    categories: {
      'terminal.data': {
        maxBytesPerSession: 2 * 1024 * 1024,
        maxLinesPerSession: 10_000,
        aggregateMaxBytes: 8 * 1024 * 1024,
        coalesceWindowMs: 16,
        lossless: false,
      },
      'agent.message.delta': {
        maxBytesPerRun: 512 * 1024,
        aggregateMaxBytes: 4 * 1024 * 1024,
        lossless: false,
      },
      'workspace.fs.changed': {
        maxBytesPerWorkspace: 512 * 1024,
        maxPathsPerWorkspace: 2_000,
        aggregateMaxBytes: 2 * 1024 * 1024,
        watcherDebounceMs: 300,
        lossless: false,
      },
      'workspace.index.progress': {
        maxSlotsPerWorkspace: 1,
        aggregateMaxBytes: 64 * 1024,
        lossless: false,
      },
    },
  },
} as const;
