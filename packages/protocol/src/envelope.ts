import { z } from 'zod';
import { MAX_NDJSON_FRAME_BYTES } from './constants.js';
import { JsonRpcErrorObjectSchema, ProtocolError, RPC_ERROR_CODES } from './errors.js';

const C2D_ID_REGEX = /^c2d:[A-Za-z0-9_-]+$/;
const D2H_ID_REGEX = /^d2h:[A-Za-z0-9_-]+$/;

export const C2dRequestIdSchema = z
  .string()
  .regex(C2D_ID_REGEX, 'Expected c2d:<id> request identifier')
  .transform((val) => val as `c2d:${string}`);
export type C2dRequestId = z.infer<typeof C2dRequestIdSchema>;

export const D2hRequestIdSchema = z
  .string()
  .regex(D2H_ID_REGEX, 'Expected d2h:<id> request identifier')
  .transform((val) => val as `d2h:${string}`);
export type D2hRequestId = z.infer<typeof D2hRequestIdSchema>;

export const RpcRequestIdSchema = z.union([C2dRequestIdSchema, D2hRequestIdSchema]);
export type RpcRequestId = z.infer<typeof RpcRequestIdSchema>;

export function formatC2dRequestId(seq: number | string): C2dRequestId {
  return C2dRequestIdSchema.parse(`c2d:${String(seq)}`);
}

export function formatD2hRequestId(seq: number | string): D2hRequestId {
  return D2hRequestIdSchema.parse(`d2h:${String(seq)}`);
}

export function isC2dRequestId(id: string): id is C2dRequestId {
  return C2D_ID_REGEX.test(id);
}

export function isD2hRequestId(id: string): id is D2hRequestId {
  return D2H_ID_REGEX.test(id);
}

export const JsonRpcRequestSchema = z
  .object({
    jsonrpc: z.literal('2.0'),
    id: RpcRequestIdSchema,
    method: z.string().min(1),
    params: z.unknown().optional(),
  })
  .strict();
export type JsonRpcRequest = z.infer<typeof JsonRpcRequestSchema>;

export const JsonRpcSuccessResponseSchema = z
  .object({
    jsonrpc: z.literal('2.0'),
    id: RpcRequestIdSchema,
    result: z.unknown(),
  })
  .strict();
export type JsonRpcSuccessResponse = z.infer<typeof JsonRpcSuccessResponseSchema>;

export const JsonRpcErrorResponseSchema = z
  .object({
    jsonrpc: z.literal('2.0'),
    id: RpcRequestIdSchema.nullable(),
    error: JsonRpcErrorObjectSchema,
  })
  .strict();
export type JsonRpcErrorResponse = z.infer<typeof JsonRpcErrorResponseSchema>;

export const JsonRpcResponseSchema = z.union([
  JsonRpcSuccessResponseSchema,
  JsonRpcErrorResponseSchema,
]);
export type JsonRpcResponse = z.infer<typeof JsonRpcResponseSchema>;

export const JsonRpcNotificationSchema = z
  .object({
    jsonrpc: z.literal('2.0'),
    method: z.string().min(1),
    params: z.unknown().optional(),
  })
  .strict();
export type JsonRpcNotification = z.infer<typeof JsonRpcNotificationSchema>;

export const JsonRpcEnvelopeSchema = z.union([
  JsonRpcRequestSchema,
  JsonRpcSuccessResponseSchema,
  JsonRpcErrorResponseSchema,
  JsonRpcNotificationSchema,
]);
export type JsonRpcEnvelope = z.infer<typeof JsonRpcEnvelopeSchema>;

export const CANCEL_REQUEST_METHOD = '$/cancelRequest' as const;

export const CancelRequestParamsSchema = z
  .object({
    id: RpcRequestIdSchema,
  })
  .strict();
export type CancelRequestParams = z.infer<typeof CancelRequestParamsSchema>;

export const CancelRequestNotificationSchema = z
  .object({
    jsonrpc: z.literal('2.0'),
    method: z.literal(CANCEL_REQUEST_METHOD),
    params: CancelRequestParamsSchema,
  })
  .strict();
export type CancelRequestNotification = z.infer<typeof CancelRequestNotificationSchema>;

const textEncoder = new TextEncoder();

export function utf8ByteLength(value: string): number {
  return textEncoder.encode(value).byteLength;
}

export function validateNdjsonFrameBytes(
  rawLine: string,
  maxBytes: number = MAX_NDJSON_FRAME_BYTES,
): number {
  const bytes = utf8ByteLength(rawLine);
  if (bytes > maxBytes) {
    throw new ProtocolError(
      RPC_ERROR_CODES.INVALID_REQUEST,
      `NDJSON frame size (${String(bytes)} bytes) exceeds maxFrameBytes (${String(maxBytes)} bytes)`,
      { bytes, maxBytes },
    );
  }
  return bytes;
}

export function parseNdjsonFrame(
  rawLine: string,
  maxBytes: number = MAX_NDJSON_FRAME_BYTES,
): JsonRpcEnvelope {
  const line = rawLine.endsWith('\n') ? rawLine.slice(0, -1) : rawLine;
  if (line.length === 0) {
    throw new ProtocolError(RPC_ERROR_CODES.INVALID_REQUEST, 'Empty NDJSON frame');
  }
  if (line.includes('\n') || line.includes('\r')) {
    throw new ProtocolError(
      RPC_ERROR_CODES.INVALID_REQUEST,
      'NDJSON frame must not contain embedded newline characters',
    );
  }

  validateNdjsonFrameBytes(line, maxBytes);

  let parsed: unknown;
  try {
    parsed = JSON.parse(line);
  } catch (err) {
    throw new ProtocolError(RPC_ERROR_CODES.INVALID_REQUEST, 'Malformed JSON in NDJSON frame', {
      cause: err instanceof Error ? err.message : String(err),
    });
  }

  const envelope = JsonRpcEnvelopeSchema.safeParse(parsed);
  if (!envelope.success) {
    throw new ProtocolError(
      RPC_ERROR_CODES.INVALID_REQUEST,
      'Invalid JSON-RPC 2.0 envelope',
      envelope.error.issues,
    );
  }
  return envelope.data;
}

export function serializeNdjsonFrame(
  envelope: JsonRpcEnvelope,
  maxBytes: number = MAX_NDJSON_FRAME_BYTES,
): string {
  const validated = JsonRpcEnvelopeSchema.parse(envelope);
  const json = JSON.stringify(validated);
  validateNdjsonFrameBytes(json, maxBytes);
  return `${json}\n`;
}
