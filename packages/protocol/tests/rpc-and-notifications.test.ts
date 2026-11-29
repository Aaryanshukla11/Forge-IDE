import { describe, expect, it } from 'vitest';
import {
  AuthHelloParamsSchema,
  AuthHelloResultSchema,
  NOTIFICATION_PRIORITY_LANE,
  PHASE_0_1_RPC_CONTRACTS,
  ServerPushNotificationSchema,
  SessionSubscribeParamsSchema,
  StdinDaemonBootstrapSchema,
  isRendererRpcMethodAllowed,
} from '../src/index.js';

describe('Auth handshake, workspace notifications, and Phase 0/1 RPC contracts', () => {
  it('validates stdin daemon bootstrap, auth.hello, and session.subscribe contracts', () => {
    const validToken = 'a'.repeat(64);
    const validNonce = 'b'.repeat(32);

    expect(
      StdinDaemonBootstrapSchema.safeParse({
        pipePath: '\\\\.\\pipe\\forge-ide-1234-' + 'c'.repeat(32),
        authToken: validToken,
      }).success,
    ).toBe(true);
    expect(StdinDaemonBootstrapSchema.safeParse({ pipePath: '', authToken: 'short' }).success).toBe(
      false,
    );

    expect(
      AuthHelloParamsSchema.safeParse({
        token: validToken,
        clientVersion: '0.1.0',
        clientNonce: validNonce,
      }).success,
    ).toBe(true);
    expect(
      AuthHelloParamsSchema.safeParse({
        token: 'not-hex',
        clientVersion: '0.1.0',
        clientNonce: 'tiny',
      }).success,
    ).toBe(false);

    expect(
      AuthHelloResultSchema.safeParse({
        daemonVersion: '0.1.0',
        protocolVersion: 1,
        serverProof: validToken,
      }).success,
    ).toBe(true);
    expect(
      AuthHelloResultSchema.safeParse({
        daemonVersion: '0.1.0',
        protocolVersion: 2,
        serverProof: validToken,
      }).success,
    ).toBe(false);

    expect(
      SessionSubscribeParamsSchema.safeParse({
        workspaceIds: ['ws-1', 'ws-2'],
        includeGlobal: true,
      }).success,
    ).toBe(true);
  });

  it('requires workspaceId on every server-push notification and assigns exact priority lanes', () => {
    const samples = [
      {
        jsonrpc: '2.0',
        method: 'agent.run.status',
        params: { workspaceId: 'ws-1', runId: 'r-1', status: 'executing', currentStep: 1 },
      },
      {
        jsonrpc: '2.0',
        method: 'agent.message.delta',
        params: {
          workspaceId: 'ws-1',
          threadId: 't-1',
          runId: 'r-1',
          messageId: 'm-1',
          blockType: 'text',
          delta: 'hi',
        },
      },
      {
        jsonrpc: '2.0',
        method: 'agent.stream.resync',
        params: { workspaceId: 'ws-1', threadId: 't-1', runId: 'r-1', latestMessageId: 'm-1' },
      },
      {
        jsonrpc: '2.0',
        method: 'agent.tool.event',
        params: {
          workspaceId: 'ws-1',
          runId: 'r-1',
          invocationId: 'inv-1',
          toolName: 'read_file',
          phase: 'completed',
        },
      },
      {
        jsonrpc: '2.0',
        method: 'plan.updated',
        params: { workspaceId: 'ws-1', runId: 'r-1', plan: { id: 'p-1' } },
      },
      {
        jsonrpc: '2.0',
        method: 'approval.requested',
        params: { workspaceId: 'ws-1', approval: { id: 'a-1' } },
      },
      {
        jsonrpc: '2.0',
        method: 'artifact.created',
        params: { workspaceId: 'ws-1', artifact: { id: 'art-1' } },
      },
      {
        jsonrpc: '2.0',
        method: 'terminal.data',
        params: { workspaceId: 'ws-1', sessionId: 'term-1', data: 'ok\n' },
      },
      {
        jsonrpc: '2.0',
        method: 'terminal.exit',
        params: { workspaceId: 'ws-1', sessionId: 'term-1', exitCode: 0 },
      },
      {
        jsonrpc: '2.0',
        method: 'workspace.fs.changed',
        params: { workspaceId: 'ws-1', paths: [], overflowRescan: true },
      },
      {
        jsonrpc: '2.0',
        method: 'workspace.index.progress',
        params: { workspaceId: 'ws-1', indexedCount: 10, totalCount: 100, state: 'indexing' },
      },
      {
        jsonrpc: '2.0',
        method: 'browser.event',
        params: {
          workspaceId: 'ws-1',
          sessionId: 'br-1',
          type: 'navigated',
          payload: { url: 'http://localhost:5173' },
        },
      },
    ] as const;

    for (const sample of samples) {
      expect(ServerPushNotificationSchema.safeParse(sample).success).toBe(true);
      expect(['P1', 'P2']).toContain(NOTIFICATION_PRIORITY_LANE[sample.method]);

      const paramsWithoutWs: Record<string, unknown> = { ...sample.params };
      delete paramsWithoutWs['workspaceId'];
      expect(
        ServerPushNotificationSchema.safeParse({
          ...sample,
          params: paramsWithoutWs,
        }).success,
      ).toBe(false);
    }

    expect(NOTIFICATION_PRIORITY_LANE['agent.stream.resync']).toBe('P1');
    expect(NOTIFICATION_PRIORITY_LANE['agent.message.delta']).toBe('P2');
    expect(NOTIFICATION_PRIORITY_LANE['terminal.data']).toBe('P2');
  });

  it('validates foundational Phase 0/1 RPC contracts and blocks restricted renderer prefixes', () => {
    expect(
      PHASE_0_1_RPC_CONTRACTS['workspace.open'].params.safeParse({ rootPath: 'C:\\repo' }).success,
    ).toBe(true);
    expect(PHASE_0_1_RPC_CONTRACTS['workspace.close'].result.safeParse({ ok: true }).success).toBe(
      true,
    );
    expect(
      PHASE_0_1_RPC_CONTRACTS['audit.list'].params.safeParse({
        workspaceId: 'ws-1',
        limit: 50,
      }).success,
    ).toBe(true);
    expect(
      PHASE_0_1_RPC_CONTRACTS['audit.list'].params.safeParse({
        workspaceId: 'ws-1',
        limit: 9999,
      }).success,
    ).toBe(false);
    expect(
      PHASE_0_1_RPC_CONTRACTS['settings.get'].params.safeParse({ scope: 'global' }).success,
    ).toBe(true);
    expect(
      PHASE_0_1_RPC_CONTRACTS['settings.get'].params.safeParse({ scope: 'workspace:ws-1' }).success,
    ).toBe(true);
    expect(
      PHASE_0_1_RPC_CONTRACTS['settings.get'].params.safeParse({ scope: 'invalid' }).success,
    ).toBe(false);
    expect(
      PHASE_0_1_RPC_CONTRACTS['vault.secretChanged'].params.safeParse({
        secretRef: 'openai_default',
        action: 'updated',
      }).success,
    ).toBe(true);
    expect(
      PHASE_0_1_RPC_CONTRACTS['host.secret.resolve'].result.safeParse({ plaintext: null }).success,
    ).toBe(true);

    expect(isRendererRpcMethodAllowed('workspace.open')).toBe(true);
    expect(isRendererRpcMethodAllowed('$/cancelRequest')).toBe(true);
    expect(isRendererRpcMethodAllowed('auth.hello')).toBe(false);
    expect(isRendererRpcMethodAllowed('host.secret.resolve')).toBe(false);
    expect(isRendererRpcMethodAllowed('vault.secretChanged')).toBe(false);
    expect(isRendererRpcMethodAllowed('internal.gc')).toBe(false);
    expect(isRendererRpcMethodAllowed('')).toBe(false);
  });
});
