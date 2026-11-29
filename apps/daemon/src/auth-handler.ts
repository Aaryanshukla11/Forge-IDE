import {
  AuthHelloParamsSchema,
  PROTOCOL_VERSION,
  type AuthHelloParams,
  type AuthHelloResult,
} from '@forge/protocol';
import { createHmac, timingSafeEqual } from 'node:crypto';

export function computeServerProof(
  authToken: string,
  clientNonce: string,
  pipePath: string,
): string {
  return createHmac('sha256', authToken).update(`${clientNonce}:${pipePath}`).digest('hex');
}

export function verifyAuthToken(candidateToken: string, expectedAuthToken: string): boolean {
  if (candidateToken.length !== expectedAuthToken.length) {
    return false;
  }

  try {
    const candidateBuf = Buffer.from(candidateToken, 'hex');
    const expectedBuf = Buffer.from(expectedAuthToken, 'hex');

    if (candidateBuf.length !== expectedBuf.length) {
      return false;
    }

    return timingSafeEqual(candidateBuf, expectedBuf);
  } catch {
    return false;
  }
}

export function handleAuthHello(
  rawParams: unknown,
  expectedAuthToken: string,
  pipePath: string,
): { success: true; result: AuthHelloResult } | { success: false; reason: string } {
  const parsed = AuthHelloParamsSchema.safeParse(rawParams);
  if (!parsed.success) {
    return { success: false, reason: 'Invalid auth.hello params' };
  }

  const params: AuthHelloParams = parsed.data;

  if (!verifyAuthToken(params.token, expectedAuthToken)) {
    return { success: false, reason: 'Authentication token mismatch' };
  }

  const serverProof = computeServerProof(expectedAuthToken, params.clientNonce, pipePath);

  return {
    success: true,
    result: {
      daemonVersion: String(PROTOCOL_VERSION),
      protocolVersion: PROTOCOL_VERSION,
      serverProof,
    },
  };
}
