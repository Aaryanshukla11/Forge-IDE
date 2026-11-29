import { z } from 'zod';
import {
  AuthHelloParamsSchema,
  AuthHelloResultSchema,
  SessionSubscribeParamsSchema,
  SessionSubscribeResultSchema,
} from './auth.js';
import { type IpcPriorityLane } from './constants.js';
import { CANCEL_REQUEST_METHOD, CancelRequestParamsSchema } from './envelope.js';

export const WorkspaceSummarySchema = z
  .object({
    id: z.string().uuid(),
    name: z.string().min(1),
    rootPath: z.string().min(1),
    vcsType: z.enum(['git', 'none']),
    permissionMode: z.enum(['strict', 'standard', 'trusted']),
    lastOpenedAt: z.number().int().nonnegative(),
    createdAt: z.number().int().nonnegative(),
  })
  .strict();
export type WorkspaceSummary = z.infer<typeof WorkspaceSummarySchema>;

export const WorkspaceOpenParamsSchema = z
  .object({
    rootPath: z.string().min(1),
  })
  .strict();

export const WorkspaceOpenResultSchema = z
  .object({
    workspace: WorkspaceSummarySchema,
    gitStatus: z.record(z.string(), z.unknown()).nullable(),
    indexStatus: z.record(z.string(), z.unknown()),
  })
  .strict();

export const WorkspaceCloseParamsSchema = z
  .object({
    workspaceId: z.string().min(1),
  })
  .strict();

export const WorkspaceRelocateParamsSchema = z
  .object({
    workspaceId: z.string().uuid(),
    newRootPath: z.string().min(1),
  })
  .strict();
export type WorkspaceRelocateParams = z.infer<typeof WorkspaceRelocateParamsSchema>;

export const WorkspaceRelocateResultSchema = z
  .object({
    workspace: WorkspaceSummarySchema,
  })
  .strict();
export type WorkspaceRelocateResult = z.infer<typeof WorkspaceRelocateResultSchema>;

export const ProjectScriptTrustDependencySchema = z
  .object({
    path: z.string().min(1),
    sha256: z.string().length(64),
  })
  .strict();
export type ProjectScriptTrustDependency = z.infer<typeof ProjectScriptTrustDependencySchema>;

export const ProjectScriptTrustStateSchema = z.enum(['trusted', 'revoked', 'invalidated_drift']);
export type ProjectScriptTrustState = z.infer<typeof ProjectScriptTrustStateSchema>;

export const ProjectScriptTrustedBySchema = z.enum(['user_explicit_dialog', 'user_approval_gate']);
export type ProjectScriptTrustedBy = z.infer<typeof ProjectScriptTrustedBySchema>;

export const ProjectScriptTrustEntrySchema = z
  .object({
    id: z.string().uuid(),
    workspaceId: z.string().uuid(),
    scriptScope: z.string().min(1),
    scriptTarget: z.string().min(1),
    definingFile: z.string().min(1),
    definingFileSha256: z.string().length(64),
    configDependencies: z.array(ProjectScriptTrustDependencySchema),
    trustState: ProjectScriptTrustStateSchema,
    trustedBy: ProjectScriptTrustedBySchema,
    approvalId: z.string().min(1).nullable(),
    createdAt: z.number().int().nonnegative(),
    invalidatedAt: z.number().int().nonnegative().nullable(),
    invalidationReason: z.string().nullable(),
  })
  .strict();
export type ProjectScriptTrustEntry = z.infer<typeof ProjectScriptTrustEntrySchema>;

export const WorkspaceGetScriptTrustParamsSchema = z
  .object({
    workspaceId: z.string().uuid(),
    scriptScope: z.string().min(1).optional(),
  })
  .strict();
export type WorkspaceGetScriptTrustParams = z.infer<typeof WorkspaceGetScriptTrustParamsSchema>;

export const WorkspaceGetScriptTrustResultSchema = z
  .object({
    trustEntries: z.array(ProjectScriptTrustEntrySchema),
  })
  .strict();
export type WorkspaceGetScriptTrustResult = z.infer<typeof WorkspaceGetScriptTrustResultSchema>;

export const WorkspaceRevokeScriptTrustParamsSchema = z
  .object({
    workspaceId: z.string().uuid(),
    scriptScope: z.string().min(1),
  })
  .strict();
export type WorkspaceRevokeScriptTrustParams = z.infer<
  typeof WorkspaceRevokeScriptTrustParamsSchema
>;

export const OkResultSchema = z.object({ ok: z.literal(true) }).strict();

export const WorkspaceListRecentParamsSchema = z.object({}).strict();
export const WorkspaceListRecentResultSchema = z
  .object({
    workspaces: z.array(WorkspaceSummarySchema),
  })
  .strict();

export const AuditEntrySchema = z
  .object({
    id: z.number().int().positive(),
    runId: z.string().min(1).nullable(),
    approvalId: z.string().min(1).nullable(),
    actor: z.string().min(1),
    action: z.string().min(1),
    target: z.string(),
    outcome: z.enum(['allowed', 'denied', 'succeeded', 'failed']),
    detailJson: z.string(),
    createdAt: z.number().int().nonnegative(),
  })
  .strict();
export type AuditEntry = z.infer<typeof AuditEntrySchema>;

export const AuditListParamsSchema = z
  .object({
    workspaceId: z.string().min(1),
    runId: z.string().min(1).optional(),
    approvalId: z.string().min(1).optional(),
    action: z.string().min(1).optional(),
    limit: z.number().int().positive().max(500).optional(),
    cursor: z.string().min(1).optional(),
  })
  .strict();

export const AuditListResultSchema = z
  .object({
    entries: z.array(AuditEntrySchema),
    nextCursor: z.string().min(1).optional(),
  })
  .strict();

export const TerminalSessionStatusSchema = z.enum([
  'active',
  'exited',
  'killed',
  'unconfirmed_orphan',
]);
export type TerminalSessionStatus = z.infer<typeof TerminalSessionStatusSchema>;

export const TerminalSessionTerminationStateSchema = z.enum([
  'not_applicable',
  'forge_kill_confirmed',
  'terminated_unattributed',
  'unconfirmed_orphan',
  'pid_reused_detected',
]);
export type TerminalSessionTerminationState = z.infer<typeof TerminalSessionTerminationStateSchema>;

export const TerminalSessionSummarySchema = z
  .object({
    id: z.string().min(1),
    owner: z.enum(['user', 'agent']),
    runId: z.string().min(1).nullable(),
    shell: z.string().min(1),
    cwd: z.string().min(1),
    status: TerminalSessionStatusSchema,
    terminationState: TerminalSessionTerminationStateSchema,
    exitCode: z.number().int().nullable(),
    createdAt: z.number().int().nonnegative(),
    endedAt: z.number().int().nonnegative().nullable(),
  })
  .strict();
export type TerminalSessionSummary = z.infer<typeof TerminalSessionSummarySchema>;

export const TerminalListParamsSchema = z
  .object({
    workspaceId: z.string().min(1).optional(),
  })
  .strict();

export const TerminalListResultSchema = z
  .object({
    sessions: z.array(TerminalSessionSummarySchema),
  })
  .strict();

export const TerminalKillCommandParamsSchema = z
  .object({
    commandId: z.string().min(1),
  })
  .strict();

export const SettingsScopeSchema = z.union([
  z.literal('global'),
  z.string().regex(/^workspace:.+$/, 'Scope must be "global" or "workspace:<id>"'),
]);

export const SettingsGetParamsSchema = z
  .object({
    scope: SettingsScopeSchema,
  })
  .strict();

export const SettingsResultSchema = z
  .object({
    scope: SettingsScopeSchema,
    values: z.record(z.string(), z.unknown()),
  })
  .strict();

export const SettingsUpdateParamsSchema = z
  .object({
    scope: SettingsScopeSchema,
    patch: z.record(z.string(), z.unknown()),
  })
  .strict();

export const VaultSecretChangedParamsSchema = z
  .object({
    secretRef: z.string().min(1),
    action: z.enum(['updated', 'deleted']),
  })
  .strict();

export const HostSecretResolveParamsSchema = z
  .object({
    secretRef: z.string().min(1),
  })
  .strict();

export const HostSecretResolveResultSchema = z
  .object({
    plaintext: z.string().nullable(),
  })
  .strict();

export const PHASE_0_1_RPC_CONTRACTS = {
  'auth.hello': {
    direction: 'c2d' as const,
    kind: 'request' as const,
    lane: 'P0-CTRL' as IpcPriorityLane,
    params: AuthHelloParamsSchema,
    result: AuthHelloResultSchema,
  },
  [CANCEL_REQUEST_METHOD]: {
    direction: 'bidirectional' as const,
    kind: 'notification' as const,
    lane: 'P0-CTRL' as IpcPriorityLane,
    params: CancelRequestParamsSchema,
  },
  'session.subscribe': {
    direction: 'c2d' as const,
    kind: 'request' as const,
    lane: 'P1' as IpcPriorityLane,
    params: SessionSubscribeParamsSchema,
    result: SessionSubscribeResultSchema,
  },
  'workspace.open': {
    direction: 'c2d' as const,
    kind: 'request' as const,
    lane: 'P1' as IpcPriorityLane,
    params: WorkspaceOpenParamsSchema,
    result: WorkspaceOpenResultSchema,
  },
  'workspace.close': {
    direction: 'c2d' as const,
    kind: 'request' as const,
    lane: 'P1' as IpcPriorityLane,
    params: WorkspaceCloseParamsSchema,
    result: OkResultSchema,
  },
  'workspace.relocate': {
    direction: 'c2d' as const,
    kind: 'request' as const,
    lane: 'P1' as IpcPriorityLane,
    params: WorkspaceRelocateParamsSchema,
    result: WorkspaceRelocateResultSchema,
  },
  'workspace.getScriptTrust': {
    direction: 'c2d' as const,
    kind: 'request' as const,
    lane: 'P1' as IpcPriorityLane,
    params: WorkspaceGetScriptTrustParamsSchema,
    result: WorkspaceGetScriptTrustResultSchema,
  },
  'workspace.revokeScriptTrust': {
    direction: 'c2d' as const,
    kind: 'request' as const,
    lane: 'P1' as IpcPriorityLane,
    params: WorkspaceRevokeScriptTrustParamsSchema,
    result: OkResultSchema,
  },
  'workspace.listRecent': {
    direction: 'c2d' as const,
    kind: 'request' as const,
    lane: 'P1' as IpcPriorityLane,
    params: WorkspaceListRecentParamsSchema,
    result: WorkspaceListRecentResultSchema,
  },
  'audit.list': {
    direction: 'c2d' as const,
    kind: 'request' as const,
    lane: 'P1' as IpcPriorityLane,
    params: AuditListParamsSchema,
    result: AuditListResultSchema,
  },
  'terminal.list': {
    direction: 'c2d' as const,
    kind: 'request' as const,
    lane: 'P1' as IpcPriorityLane,
    params: TerminalListParamsSchema,
    result: TerminalListResultSchema,
  },
  'terminal.killCommand': {
    direction: 'c2d' as const,
    kind: 'request' as const,
    lane: 'P1' as IpcPriorityLane,
    params: TerminalKillCommandParamsSchema,
    result: OkResultSchema,
  },
  'settings.get': {
    direction: 'c2d' as const,
    kind: 'request' as const,
    lane: 'P1' as IpcPriorityLane,
    params: SettingsGetParamsSchema,
    result: SettingsResultSchema,
  },
  'settings.update': {
    direction: 'c2d' as const,
    kind: 'request' as const,
    lane: 'P1' as IpcPriorityLane,
    params: SettingsUpdateParamsSchema,
    result: SettingsResultSchema,
  },
  'vault.secretChanged': {
    direction: 'c2d' as const,
    kind: 'notification' as const,
    lane: 'P1' as IpcPriorityLane,
    params: VaultSecretChangedParamsSchema,
  },
  'host.secret.resolve': {
    direction: 'd2h' as const,
    kind: 'request' as const,
    lane: 'P0-CTRL' as IpcPriorityLane,
    params: HostSecretResolveParamsSchema,
    result: HostSecretResolveResultSchema,
  },
} as const;

export type Phase01RpcMethod = keyof typeof PHASE_0_1_RPC_CONTRACTS;

export const PHASE_STAGED_RPC_CATALOG = {
  '0-1': [
    'auth.hello',
    '$/cancelRequest',
    'session.subscribe',
    'workspace.open',
    'workspace.close',
    'workspace.relocate',
    'workspace.getScriptTrust',
    'workspace.revokeScriptTrust',
    'workspace.listRecent',
    'audit.list',
    'terminal.list',
    'terminal.killCommand',
    'settings.get',
    'settings.update',
    'vault.secretChanged',
    'host.secret.resolve',
  ],
  '2': [
    'workspace.tree',
    'workspace.readFile',
    'workspace.writeFile',
    'workspace.searchText',
    'workspace.searchFiles',
    'git.*',
    'terminal.create',
    'terminal.write',
    'terminal.resize',
    'terminal.kill',
    'terminal.getScrollback',
  ],
  '3-4': [
    'thread.*',
    'agent.*',
    'approval.decide',
    'checkpoint.*',
    'plan.*',
    'artifact.*',
    'models.*',
    'usage.*',
  ],
  '5': ['workspace.indexStatus', 'workspace.reindex'],
  '6': ['host.browser.*', 'browser.*'],
  '7': ['worktree.*'],
  '8': ['mcp.*', 'extensions.*'],
} as const;

export const RENDERER_BLOCKED_METHOD_PREFIXES = ['auth.', 'host.', 'vault.', 'internal.'] as const;

export function isRendererRpcMethodAllowed(method: string): boolean {
  if (method.length === 0 || method === CANCEL_REQUEST_METHOD) {
    return method === CANCEL_REQUEST_METHOD;
  }
  return !RENDERER_BLOCKED_METHOD_PREFIXES.some((prefix) => method.startsWith(prefix));
}
