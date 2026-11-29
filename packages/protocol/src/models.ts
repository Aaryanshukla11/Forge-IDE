import { z } from 'zod';

export const AgentRunStatusSchema = z.enum([
  'idle',
  'planning',
  'awaiting_approval',
  'executing',
  'verifying',
  'paused',
  'waiting_on_human',
  'completed',
  'failed',
  'cancelled',
]);
export type AgentRunStatus = z.infer<typeof AgentRunStatusSchema>;

export const ACTIVE_RECOVERY_RUN_STATUSES = ['planning', 'executing', 'verifying'] as const;

export const AgentRunRoleSchema = z.enum([
  'coordinator',
  'researcher',
  'implementer',
  'reviewer',
  'browser_tester',
]);
export type AgentRunRole = z.infer<typeof AgentRunRoleSchema>;

export const IsolationModeSchema = z.enum(['shared_read', 'git_worktree', 'file_lock', 'primary']);
export type IsolationMode = z.infer<typeof IsolationModeSchema>;

export const MessageRoleSchema = z.enum([
  'user',
  'assistant',
  'system',
  'tool',
  'compaction_summary',
]);
export type MessageRole = z.infer<typeof MessageRoleSchema>;

export const MessageContentBlockSchema = z.discriminatedUnion('type', [
  z
    .object({
      type: z.literal('text'),
      text: z.string(),
    })
    .strict(),
  z
    .object({
      type: z.literal('reasoning_summary'),
      text: z.string(),
      opaqueSignature: z.string().optional(),
    })
    .strict(),
  z
    .object({
      type: z.literal('tool_use'),
      callId: z.string().min(1),
      name: z.string().min(1),
      input: z.record(z.string(), z.unknown()),
    })
    .strict(),
  z
    .object({
      type: z.literal('tool_result'),
      callId: z.string().min(1),
      isError: z.boolean(),
      outputText: z.string(),
      offloadedArtifactId: z.string().nullable().optional(),
    })
    .strict(),
  z
    .object({
      type: z.literal('compaction_summary'),
      summaryText: z.string(),
      compactedUpToSeq: z.number().int().nonnegative(),
    })
    .strict(),
]);
export type MessageContentBlock = z.infer<typeof MessageContentBlockSchema>;

export const MessageDtoSchema = z
  .object({
    id: z.string().min(1),
    threadId: z.string().min(1),
    runId: z.string().min(1).nullable(),
    seq: z.number().int().nonnegative(),
    role: MessageRoleSchema,
    content: z.array(MessageContentBlockSchema),
    isCompacted: z.boolean(),
    createdAt: z.number().int().nonnegative(),
  })
  .strict();
export type MessageDto = z.infer<typeof MessageDtoSchema>;

export const AgentRunDtoSchema = z
  .object({
    id: z.string().min(1),
    threadId: z.string().min(1),
    parentRunId: z.string().min(1).nullable(),
    role: AgentRunRoleSchema,
    status: AgentRunStatusSchema,
    previousStatus: AgentRunStatusSchema.nullable(),
    activePlanStepId: z.string().min(1).nullable(),
    modelProfileId: z.string().min(1),
    isolationMode: IsolationModeSchema,
    worktreePath: z.string().nullable(),
    worktreeBranch: z.string().nullable(),
    promptSummary: z.string(),
    maxSteps: z.number().int().positive(),
    currentStep: z.number().int().nonnegative(),
    tokenBudget: z.number().int().positive().nullable(),
    errorCode: z.string().nullable(),
    errorMessage: z.string().nullable(),
    startedAt: z.number().int().nonnegative(),
    endedAt: z.number().int().nonnegative().nullable(),
  })
  .strict();
export type AgentRunDto = z.infer<typeof AgentRunDtoSchema>;
