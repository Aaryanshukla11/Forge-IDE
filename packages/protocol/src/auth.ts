import { z } from 'zod';
import { PROTOCOL_VERSION } from './constants.js';

const HEX_64_REGEX = /^[0-9a-f]{64}$/i;
const HEX_NONCE_REGEX = /^[0-9a-f]{32,128}$/i;

export const StdinDaemonBootstrapSchema = z
  .object({
    pipePath: z.string().min(1),
    authToken: z.string().regex(HEX_64_REGEX, 'authToken must be a 64-character hex string'),
  })
  .strict();
export type StdinDaemonBootstrap = z.infer<typeof StdinDaemonBootstrapSchema>;

export const AuthHelloParamsSchema = z
  .object({
    token: z.string().regex(HEX_64_REGEX, 'token must be a 64-character hex string'),
    clientVersion: z.string().min(1),
    clientNonce: z.string().regex(HEX_NONCE_REGEX, 'clientNonce must be 32-128 hex characters'),
  })
  .strict();
export type AuthHelloParams = z.infer<typeof AuthHelloParamsSchema>;

export const AuthHelloResultSchema = z
  .object({
    daemonVersion: z.string().min(1),
    protocolVersion: z.literal(PROTOCOL_VERSION),
    serverProof: z
      .string()
      .regex(HEX_64_REGEX, 'serverProof must be a 64-character HMAC-SHA256 hex digest'),
  })
  .strict();
export type AuthHelloResult = z.infer<typeof AuthHelloResultSchema>;

export const SessionSubscribeParamsSchema = z
  .object({
    workspaceIds: z.array(z.string().min(1)),
    includeGlobal: z.boolean().optional(),
  })
  .strict();
export type SessionSubscribeParams = z.infer<typeof SessionSubscribeParamsSchema>;

export const SessionSubscribeResultSchema = z
  .object({
    subscribedWorkspaceIds: z.array(z.string().min(1)),
  })
  .strict();
export type SessionSubscribeResult = z.infer<typeof SessionSubscribeResultSchema>;
