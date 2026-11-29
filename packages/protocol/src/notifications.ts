import { z } from 'zod';
import { type IpcPriorityLane } from './constants.js';
import { AgentRunStatusSchema } from './models.js';

const WorkspaceIdField = z.string().min(1);

export const AgentRunStatusNotificationParamsSchema = z
  .object({
    workspaceId: WorkspaceIdField,
    runId: z.string().min(1),
    status: AgentRunStatusSchema,
    previousStatus: AgentRunStatusSchema.optional(),
    activePlanStepId: z.string().min(1).nullable().optional(),
    currentStep: z.number().int().nonnegative(),
    error: z
      .object({
        code: z.string().min(1),
        message: z.string(),
      })
      .strict()
      .optional(),
  })
  .strict();

export const AgentMessageDeltaNotificationParamsSchema = z
  .object({
    workspaceId: WorkspaceIdField,
    threadId: z.string().min(1),
    runId: z.string().min(1),
    messageId: z.string().min(1),
    blockType: z.enum(['text', 'reasoning']),
    delta: z.string(),
  })
  .strict();

export const AgentStreamResyncNotificationParamsSchema = z
  .object({
    workspaceId: WorkspaceIdField,
    threadId: z.string().min(1),
    runId: z.string().min(1),
    latestMessageId: z.string().min(1),
  })
  .strict();

export const AgentToolEventNotificationParamsSchema = z
  .object({
    workspaceId: WorkspaceIdField,
    runId: z.string().min(1),
    invocationId: z.string().min(1),
    toolName: z.string().min(1),
    phase: z.enum(['started', 'output', 'completed', 'failed']),
    summary: z.string().optional(),
  })
  .strict();

export const PlanUpdatedNotificationParamsSchema = z
  .object({
    workspaceId: WorkspaceIdField,
    runId: z.string().min(1),
    plan: z.record(z.string(), z.unknown()),
  })
  .strict();

export const ApprovalRequestedNotificationParamsSchema = z
  .object({
    workspaceId: WorkspaceIdField,
    approval: z.record(z.string(), z.unknown()),
  })
  .strict();

export const ArtifactCreatedNotificationParamsSchema = z
  .object({
    workspaceId: WorkspaceIdField,
    artifact: z.record(z.string(), z.unknown()),
  })
  .strict();

export const TerminalDataNotificationParamsSchema = z
  .object({
    workspaceId: WorkspaceIdField,
    sessionId: z.string().min(1),
    data: z.string(),
  })
  .strict();

export const TerminalExitNotificationParamsSchema = z
  .object({
    workspaceId: WorkspaceIdField,
    sessionId: z.string().min(1),
    exitCode: z.number().int().nullable(),
  })
  .strict();

export const WorkspaceFsChangedNotificationParamsSchema = z
  .object({
    workspaceId: WorkspaceIdField,
    paths: z.array(z.string().min(1)),
    overflowRescan: z.boolean().optional(),
  })
  .strict();

export const WorkspaceIndexProgressNotificationParamsSchema = z
  .object({
    workspaceId: WorkspaceIdField,
    indexedCount: z.number().int().nonnegative(),
    totalCount: z.number().int().nonnegative(),
    state: z.enum(['idle', 'indexing', 'error']),
  })
  .strict();

export const BrowserEventNotificationParamsSchema = z
  .object({
    workspaceId: WorkspaceIdField,
    sessionId: z.string().min(1),
    type: z.enum(['navigated', 'console', 'network_error', 'human_handoff']),
    payload: z.record(z.string(), z.unknown()),
  })
  .strict();

export const ServerPushNotificationSchema = z.discriminatedUnion('method', [
  z
    .object({
      jsonrpc: z.literal('2.0'),
      method: z.literal('agent.run.status'),
      params: AgentRunStatusNotificationParamsSchema,
    })
    .strict(),
  z
    .object({
      jsonrpc: z.literal('2.0'),
      method: z.literal('agent.message.delta'),
      params: AgentMessageDeltaNotificationParamsSchema,
    })
    .strict(),
  z
    .object({
      jsonrpc: z.literal('2.0'),
      method: z.literal('agent.stream.resync'),
      params: AgentStreamResyncNotificationParamsSchema,
    })
    .strict(),
  z
    .object({
      jsonrpc: z.literal('2.0'),
      method: z.literal('agent.tool.event'),
      params: AgentToolEventNotificationParamsSchema,
    })
    .strict(),
  z
    .object({
      jsonrpc: z.literal('2.0'),
      method: z.literal('plan.updated'),
      params: PlanUpdatedNotificationParamsSchema,
    })
    .strict(),
  z
    .object({
      jsonrpc: z.literal('2.0'),
      method: z.literal('approval.requested'),
      params: ApprovalRequestedNotificationParamsSchema,
    })
    .strict(),
  z
    .object({
      jsonrpc: z.literal('2.0'),
      method: z.literal('artifact.created'),
      params: ArtifactCreatedNotificationParamsSchema,
    })
    .strict(),
  z
    .object({
      jsonrpc: z.literal('2.0'),
      method: z.literal('terminal.data'),
      params: TerminalDataNotificationParamsSchema,
    })
    .strict(),
  z
    .object({
      jsonrpc: z.literal('2.0'),
      method: z.literal('terminal.exit'),
      params: TerminalExitNotificationParamsSchema,
    })
    .strict(),
  z
    .object({
      jsonrpc: z.literal('2.0'),
      method: z.literal('workspace.fs.changed'),
      params: WorkspaceFsChangedNotificationParamsSchema,
    })
    .strict(),
  z
    .object({
      jsonrpc: z.literal('2.0'),
      method: z.literal('workspace.index.progress'),
      params: WorkspaceIndexProgressNotificationParamsSchema,
    })
    .strict(),
  z
    .object({
      jsonrpc: z.literal('2.0'),
      method: z.literal('browser.event'),
      params: BrowserEventNotificationParamsSchema,
    })
    .strict(),
]);
export type ServerPushNotification = z.infer<typeof ServerPushNotificationSchema>;

export type ServerPushNotificationMethod = ServerPushNotification['method'];

export const NOTIFICATION_PRIORITY_LANE: Record<ServerPushNotificationMethod, IpcPriorityLane> = {
  'agent.run.status': 'P1',
  'agent.message.delta': 'P2',
  'agent.stream.resync': 'P1',
  'agent.tool.event': 'P1',
  'plan.updated': 'P1',
  'approval.requested': 'P1',
  'artifact.created': 'P1',
  'terminal.data': 'P2',
  'terminal.exit': 'P1',
  'workspace.fs.changed': 'P2',
  'workspace.index.progress': 'P2',
  'browser.event': 'P1',
};
