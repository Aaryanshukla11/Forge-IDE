import { z } from 'zod';

export const RPC_ERROR_CODES = {
  INVALID_REQUEST: -32600,
  INVALID_PARAMS: -32602,
  INTERNAL_ERROR: -32603,
  REQUEST_CANCELLED: -32800,
  UNAUTHORIZED: -32001,
  SECURITY_POLICY_DENIED: -32002,
  RESOURCE_CONFLICT: -32003,
  PROVIDER_FAILURE: -32004,
  OPERATION_TIMEOUT_OR_CANCELLED: -32005,
  IPC_BACKPRESSURE_OVERFLOW: -32006,
  IPC_CONNECTION_CLOSED: -32006,
} as const;

export const RpcErrorCodeSchema = z.union([
  z.literal(RPC_ERROR_CODES.INVALID_REQUEST),
  z.literal(RPC_ERROR_CODES.INVALID_PARAMS),
  z.literal(RPC_ERROR_CODES.INTERNAL_ERROR),
  z.literal(RPC_ERROR_CODES.REQUEST_CANCELLED),
  z.literal(RPC_ERROR_CODES.UNAUTHORIZED),
  z.literal(RPC_ERROR_CODES.SECURITY_POLICY_DENIED),
  z.literal(RPC_ERROR_CODES.RESOURCE_CONFLICT),
  z.literal(RPC_ERROR_CODES.PROVIDER_FAILURE),
  z.literal(RPC_ERROR_CODES.OPERATION_TIMEOUT_OR_CANCELLED),
  z.literal(RPC_ERROR_CODES.IPC_BACKPRESSURE_OVERFLOW),
]);
export type RpcErrorCode = z.infer<typeof RpcErrorCodeSchema>;

export const JsonRpcErrorObjectSchema = z
  .object({
    code: RpcErrorCodeSchema,
    message: z.string().min(1),
    data: z.unknown().optional(),
  })
  .strict();
export type JsonRpcErrorObject = z.infer<typeof JsonRpcErrorObjectSchema>;

export class ProtocolError extends Error {
  public readonly code: RpcErrorCode;
  public readonly data: unknown;

  public constructor(code: RpcErrorCode, message: string, data?: unknown) {
    super(message);
    this.name = 'ProtocolError';
    this.code = code;
    this.data = data;
  }

  public toRpcErrorObject(): JsonRpcErrorObject {
    if (this.data === undefined) {
      return { code: this.code, message: this.message };
    }
    return { code: this.code, message: this.message, data: this.data };
  }
}

export function serializeProtocolError(
  id: `c2d:${string}` | `d2h:${string}` | null,
  error: unknown,
): {
  jsonrpc: '2.0';
  id: `c2d:${string}` | `d2h:${string}` | null;
  error: JsonRpcErrorObject;
} {
  if (error instanceof ProtocolError) {
    return {
      jsonrpc: '2.0',
      id,
      error: error.toRpcErrorObject(),
    };
  }

  if (error instanceof z.ZodError) {
    return {
      jsonrpc: '2.0',
      id,
      error: {
        code: RPC_ERROR_CODES.INVALID_PARAMS,
        message: 'Invalid parameters',
        data: error.issues,
      },
    };
  }

  const message = error instanceof Error ? error.message : 'Internal protocol error';
  return {
    jsonrpc: '2.0',
    id,
    error: {
      code: RPC_ERROR_CODES.INTERNAL_ERROR,
      message,
    },
  };
}
