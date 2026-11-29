import { describe, expect, it } from 'vitest';
import {
  AuditEntrySchema,
  AuditListParamsSchema,
  AuthHelloParamsSchema,
  AuthHelloResultSchema,
  NOTIFICATION_PRIORITY_LANE,
  PHASE_0_1_RPC_CONTRACTS,
  ProjectScriptTrustEntrySchema,
  ServerPushNotificationSchema,
  SessionSubscribeParamsSchema,
  StdinDaemonBootstrapSchema,
  TerminalSessionStatusSchema,
  TerminalSessionSummarySchema,
  TerminalSessionTerminationStateSchema,
  WorkspaceGetScriptTrustParamsSchema,
  WorkspaceGetScriptTrustResultSchema,
  WorkspaceRelocateParamsSchema,
  WorkspaceRelocateResultSchema,
  WorkspaceRevokeScriptTrustParamsSchema,
  WorkspaceSummarySchema,
  isRendererRpcMethodAllowed,
} from '../src/index.js';

describe('Auth, subscription, notification, and Phase 0/1 RPC Zod schemas', () => {
  it('validates stdin daemon bootstrap, auth.hello, and session.subscribe schemas', () => {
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

  it('validates Phase 1 synchronized protocol schemas and newly added RPC contracts', () => {
    const validUuid = '123e4567-e89b-12d3-a456-426614174000';
    const validSha256 = 'a'.repeat(64);

    // WorkspaceSummary requires UUIDv4 id
    const validWs = {
      id: validUuid,
      name: 'Forge Monorepo',
      rootPath: 'C:\\projects\\forge',
      vcsType: 'git' as const,
      permissionMode: 'standard' as const,
      lastOpenedAt: Date.now(),
      createdAt: Date.now(),
    };
    expect(WorkspaceSummarySchema.safeParse(validWs).success).toBe(true);
    expect(WorkspaceSummarySchema.safeParse({ ...validWs, id: 'non-uuid' }).success).toBe(false);

    // WorkspaceRelocate
    expect(
      WorkspaceRelocateParamsSchema.safeParse({
        workspaceId: validUuid,
        newRootPath: 'D:\\forge-new',
      }).success,
    ).toBe(true);
    expect(
      WorkspaceRelocateParamsSchema.safeParse({
        workspaceId: 'not-a-uuid',
        newRootPath: '',
      }).success,
    ).toBe(false);
    expect(
      WorkspaceRelocateResultSchema.safeParse({
        workspace: validWs,
      }).success,
    ).toBe(true);

    // AuditEntry with runId and approvalId
    const validAudit = {
      id: 1,
      runId: 'run-123',
      approvalId: 'appr-456',
      actor: 'user',
      action: 'file.write',
      target: 'src/main.ts',
      outcome: 'allowed' as const,
      detailJson: '{}',
      createdAt: Date.now(),
    };
    expect(AuditEntrySchema.safeParse(validAudit).success).toBe(true);
    // Nullable correlation IDs
    expect(
      AuditEntrySchema.safeParse({ ...validAudit, runId: null, approvalId: null }).success,
    ).toBe(true);

    // AuditListParams with approvalId
    expect(
      AuditListParamsSchema.safeParse({
        workspaceId: validUuid,
        approvalId: 'appr-1',
      }).success,
    ).toBe(true);

    // TerminalSessionSummary: unconfirmed_orphan status & terminationState provenance
    const validTerminal = {
      id: 'term-1',
      owner: 'agent' as const,
      runId: 'run-1',
      shell: 'cmd.exe',
      cwd: 'C:\\repo',
      status: 'unconfirmed_orphan' as const,
      terminationState: 'terminated_unattributed' as const,
      exitCode: null,
      createdAt: Date.now(),
      endedAt: Date.now(),
    };
    expect(TerminalSessionSummarySchema.safeParse(validTerminal).success).toBe(true);
    expect(TerminalSessionStatusSchema.safeParse('unconfirmed_orphan').success).toBe(true);
    expect(TerminalSessionTerminationStateSchema.safeParse('forge_kill_confirmed').success).toBe(
      true,
    );
    expect(TerminalSessionTerminationStateSchema.safeParse('pid_reused_detected').success).toBe(
      true,
    );
    expect(
      TerminalSessionSummarySchema.safeParse({ ...validTerminal, status: 'invalid_status' })
        .success,
    ).toBe(false);
    expect(
      TerminalSessionSummarySchema.safeParse({
        ...validTerminal,
        terminationState: 'invalid_provenance',
      }).success,
    ).toBe(false);

    // ProjectScriptTrustEntry
    const validTrust = {
      id: validUuid,
      workspaceId: validUuid,
      scriptScope: 'script:package.json:test',
      scriptTarget: 'pnpm test',
      definingFile: 'package.json',
      definingFileSha256: validSha256,
      configDependencies: [{ path: 'tsconfig.json', sha256: validSha256 }],
      trustState: 'trusted' as const,
      trustedBy: 'user_explicit_dialog' as const,
      approvalId: 'appr-1',
      createdAt: Date.now(),
      invalidatedAt: null,
      invalidationReason: null,
    };
    expect(ProjectScriptTrustEntrySchema.safeParse(validTrust).success).toBe(true);
    expect(
      ProjectScriptTrustEntrySchema.safeParse({ ...validTrust, trustState: 'invalidated_drift' })
        .success,
    ).toBe(true);
    expect(
      ProjectScriptTrustEntrySchema.safeParse({ ...validTrust, definingFileSha256: 'short' })
        .success,
    ).toBe(false);

    // Script trust RPCs
    expect(
      WorkspaceGetScriptTrustParamsSchema.safeParse({
        workspaceId: validUuid,
      }).success,
    ).toBe(true);
    expect(
      WorkspaceGetScriptTrustResultSchema.safeParse({
        trustEntries: [validTrust],
      }).success,
    ).toBe(true);
    expect(
      WorkspaceRevokeScriptTrustParamsSchema.safeParse({
        workspaceId: validUuid,
        scriptScope: 'script:package.json:test',
      }).success,
    ).toBe(true);

    // Registered in PHASE_0_1_RPC_CONTRACTS
    expect(PHASE_0_1_RPC_CONTRACTS['workspace.relocate']).toBeDefined();
    expect(PHASE_0_1_RPC_CONTRACTS['workspace.getScriptTrust']).toBeDefined();
    expect(PHASE_0_1_RPC_CONTRACTS['workspace.revokeScriptTrust']).toBeDefined();
  });
});
