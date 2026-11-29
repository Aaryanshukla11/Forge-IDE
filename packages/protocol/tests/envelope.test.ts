import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import {
  CANCEL_REQUEST_METHOD,
  CancelRequestNotificationSchema,
  C2dRequestIdSchema,
  D2hRequestIdSchema,
  IPC_LANE_LIMITS,
  IpcPriorityLaneSchema,
  JsonRpcEnvelopeSchema,
  JsonRpcNotificationSchema,
  JsonRpcRequestSchema,
  JsonRpcResponseSchema,
  MAX_NDJSON_FRAME_BYTES,
  MAX_P2_FRAME_BYTES,
  ProtocolError,
  RPC_ERROR_CODES,
  RpcRequestIdSchema,
  formatC2dRequestId,
  formatD2hRequestId,
  isC2dRequestId,
  isD2hRequestId,
  parseNdjsonFrame,
  serializeNdjsonFrame,
  serializeProtocolError,
  utf8ByteLength,
} from '../src/index.js';

describe('JSON-RPC 2.0 envelopes, IDs, lanes and NDJSON framing', () => {
  it('validates c2d: and d2h: prefixed request IDs and rejects unprefixed IDs', () => {
    expect(formatC2dRequestId(42)).toBe('c2d:42');
    expect(formatD2hRequestId('abc-7')).toBe('d2h:abc-7');
    expect(isC2dRequestId('c2d:1')).toBe(true);
    expect(isD2hRequestId('d2h:99')).toBe(true);
    expect(isC2dRequestId('d2h:1')).toBe(false);

    expect(C2dRequestIdSchema.safeParse('c2d:req_1').success).toBe(true);
    expect(D2hRequestIdSchema.safeParse('d2h:host-2').success).toBe(true);

    for (const badId of ['1', 'c2d:', 'd2h:', 'x2y:1', 'c2d:bad space', '']) {
      expect(RpcRequestIdSchema.safeParse(badId).success).toBe(false);
    }
  });

  it('validates requests, responses and notifications while rejecting invalid envelopes', () => {
    const validRequest = {
      jsonrpc: '2.0',
      id: 'c2d:1',
      method: 'workspace.open',
      params: { rootPath: 'C:\\repo' },
    };
    expect(JsonRpcRequestSchema.safeParse(validRequest).success).toBe(true);
    expect(JsonRpcEnvelopeSchema.safeParse(validRequest).success).toBe(true);

    const validSuccess = { jsonrpc: '2.0', id: 'd2h:2', result: { plaintext: null } };
    expect(JsonRpcResponseSchema.safeParse(validSuccess).success).toBe(true);

    const validError = {
      jsonrpc: '2.0',
      id: null,
      error: { code: RPC_ERROR_CODES.INVALID_REQUEST, message: 'Bad frame' },
    };
    expect(JsonRpcResponseSchema.safeParse(validError).success).toBe(true);

    const validNotification = {
      jsonrpc: '2.0',
      method: CANCEL_REQUEST_METHOD,
      params: { id: 'c2d:1' },
    };
    expect(JsonRpcNotificationSchema.safeParse(validNotification).success).toBe(true);
    expect(CancelRequestNotificationSchema.safeParse(validNotification).success).toBe(true);

    // Notification must not contain an id field
    expect(
      JsonRpcNotificationSchema.safeParse({
        jsonrpc: '2.0',
        id: 'c2d:1',
        method: 'vault.secretChanged',
      }).success,
    ).toBe(false);

    // Unknown fields and wrong jsonrpc version must fail
    expect(
      JsonRpcRequestSchema.safeParse({
        jsonrpc: '1.0',
        id: 'c2d:1',
        method: 'workspace.listRecent',
      }).success,
    ).toBe(false);
    expect(
      JsonRpcRequestSchema.safeParse({
        jsonrpc: '2.0',
        id: 'c2d:1',
        method: 'workspace.listRecent',
        extra: true,
      }).success,
    ).toBe(false);
  });

  it('enforces NDJSON framing, single-line integrity, and 16 MiB byte limit', () => {
    const raw = serializeNdjsonFrame({
      jsonrpc: '2.0',
      id: 'c2d:7',
      method: 'workspace.listRecent',
      params: {},
    });
    expect(raw.endsWith('\n')).toBe(true);
    const parsed = parseNdjsonFrame(raw);
    expect(parsed).toEqual({
      jsonrpc: '2.0',
      id: 'c2d:7',
      method: 'workspace.listRecent',
      params: {},
    });

    expect(() => parseNdjsonFrame('')).toThrow(ProtocolError);
    expect(() => parseNdjsonFrame('{"jsonrpc":"2.0"}\n{"jsonrpc":"2.0"}')).toThrow(ProtocolError);
    expect(() => parseNdjsonFrame('{bad json}\n')).toThrow(ProtocolError);

    // Verify UTF-8 byte ceiling (multi-byte emoji exceeds byte limit even when char length is smaller)
    const multiByteString = '🚀'.repeat(400);
    expect(utf8ByteLength(multiByteString)).toBeGreaterThan(multiByteString.length);
    const oversizedFrame = JSON.stringify({
      jsonrpc: '2.0',
      id: 'c2d:9',
      method: 'test',
      params: { text: multiByteString },
    });
    expect(() => parseNdjsonFrame(oversizedFrame, 512)).toThrow(ProtocolError);

    try {
      parseNdjsonFrame(oversizedFrame, 512);
    } catch (err) {
      expect(err).toBeInstanceOf(ProtocolError);
      expect((err as ProtocolError).code).toBe(RPC_ERROR_CODES.INVALID_REQUEST);
    }
  });

  it('defines all 4 priority lanes and keeps P2 category limits inside 16 MiB aggregate cap', () => {
    for (const lane of ['P0-RESP', 'P0-CTRL', 'P1', 'P2']) {
      expect(IpcPriorityLaneSchema.safeParse(lane).success).toBe(true);
    }
    expect(IpcPriorityLaneSchema.safeParse('P3').success).toBe(false);

    expect(MAX_NDJSON_FRAME_BYTES).toBe(16 * 1024 * 1024);
    expect(MAX_P2_FRAME_BYTES).toBe(64 * 1024);

    const p2 = IPC_LANE_LIMITS.P2;
    const categorySum =
      p2.categories['terminal.data'].aggregateMaxBytes +
      p2.categories['agent.message.delta'].aggregateMaxBytes +
      p2.categories['workspace.fs.changed'].aggregateMaxBytes +
      p2.categories['workspace.index.progress'].aggregateMaxBytes;
    expect(categorySum).toBeLessThanOrEqual(p2.globalMaxBytes);
    expect(IPC_LANE_LIMITS['P0-RESP'].reservedSlots).toBe(128);
  });

  it('serializes ProtocolError, ZodError and unexpected errors consistently', () => {
    const pErr = serializeProtocolError(
      'c2d:10',
      new ProtocolError(RPC_ERROR_CODES.IPC_BACKPRESSURE_OVERFLOW, 'Queue full', {
        reason: 'IPC_BACKPRESSURE_OVERFLOW',
      }),
    );
    expect(pErr).toEqual({
      jsonrpc: '2.0',
      id: 'c2d:10',
      error: {
        code: -32006,
        message: 'Queue full',
        data: { reason: 'IPC_BACKPRESSURE_OVERFLOW' },
      },
    });

    const zodParse = z.object({ workspaceId: z.string() }).safeParse({});
    expect(zodParse.success).toBe(false);
    if (!zodParse.success) {
      const zErr = serializeProtocolError('d2h:3', zodParse.error);
      expect(zErr.error.code).toBe(RPC_ERROR_CODES.INVALID_PARAMS);
      expect(Array.isArray(zErr.error.data)).toBe(true);
    }

    const uErr = serializeProtocolError(null, new Error('Unexpected crash'));
    expect(uErr).toEqual({
      jsonrpc: '2.0',
      id: null,
      error: {
        code: RPC_ERROR_CODES.INTERNAL_ERROR,
        message: 'Unexpected crash',
      },
    });
  });
});
