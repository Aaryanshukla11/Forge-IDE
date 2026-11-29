import { describe, expect, it } from 'vitest';
import {
  ACTIVE_RECOVERY_RUN_STATUSES,
  AgentRunDtoSchema,
  AgentRunStatusSchema,
  MessageContentBlockSchema,
  MessageDtoSchema,
  MessageRoleSchema,
} from '../src/index.js';

describe('Canonical AgentRun and Message DTO schemas', () => {
  it('enforces canonical AgentRunStatus values and rejects obsolete/uppercase states', () => {
    const expectedStatuses = [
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
    ];

    for (const status of expectedStatuses) {
      expect(AgentRunStatusSchema.safeParse(status).success).toBe(true);
    }

    expect(AgentRunStatusSchema.safeParse('running').success).toBe(false);
    expect(AgentRunStatusSchema.safeParse('EXECUTING').success).toBe(false);
    expect(AgentRunStatusSchema.safeParse('WAITING_ON_HUMAN').success).toBe(false);
    expect(ACTIVE_RECOVERY_RUN_STATUSES).toEqual(['planning', 'executing', 'verifying']);
  });

  it('validates MessageRole including compaction_summary and all MessageContentBlock types', () => {
    for (const role of ['user', 'assistant', 'system', 'tool', 'compaction_summary']) {
      expect(MessageRoleSchema.safeParse(role).success).toBe(true);
    }
    expect(MessageRoleSchema.safeParse('compaction').success).toBe(false);

    const blocks = [
      { type: 'text', text: 'Inspecting files' },
      { type: 'reasoning_summary', text: 'Need protocol tests', opaqueSignature: 'sig_abc' },
      { type: 'tool_use', callId: 'call_1', name: 'read_file', input: { path: 'a.ts' } },
      {
        type: 'tool_result',
        callId: 'call_1',
        isError: false,
        outputText: 'contents',
        offloadedArtifactId: null,
      },
      { type: 'compaction_summary', summaryText: 'Summary up to seq 12', compactedUpToSeq: 12 },
    ];

    for (const block of blocks) {
      expect(MessageContentBlockSchema.safeParse(block).success).toBe(true);
    }

    // Reject negative compactedUpToSeq and missing callId
    expect(
      MessageContentBlockSchema.safeParse({
        type: 'compaction_summary',
        summaryText: 'bad',
        compactedUpToSeq: -1,
      }).success,
    ).toBe(false);
    expect(
      MessageContentBlockSchema.safeParse({
        type: 'tool_use',
        callId: '',
        name: 'read_file',
        input: {},
      }).success,
    ).toBe(false);
  });

  it('validates complete MessageDto and AgentRunDto instances', () => {
    const message = {
      id: 'msg-1',
      threadId: 'thread-1',
      runId: 'run-1',
      seq: 5,
      role: 'compaction_summary',
      content: [
        {
          type: 'compaction_summary',
          summaryText: 'Prior 4 turns compacted.',
          compactedUpToSeq: 4,
        },
      ],
      isCompacted: false,
      createdAt: 1700000000000,
    };
    expect(MessageDtoSchema.safeParse(message).success).toBe(true);

    // Invalid seq and unknown field fail
    expect(MessageDtoSchema.safeParse({ ...message, seq: -2 }).success).toBe(false);
    expect(MessageDtoSchema.safeParse({ ...message, extraField: 1 }).success).toBe(false);

    const run = {
      id: 'run-1',
      threadId: 'thread-1',
      parentRunId: null,
      role: 'coordinator',
      status: 'paused',
      previousStatus: 'executing',
      activePlanStepId: 'step-2',
      modelProfileId: 'coder',
      isolationMode: 'shared_read',
      worktreePath: null,
      worktreeBranch: null,
      promptSummary: 'Implement Phase 0',
      maxSteps: 50,
      currentStep: 2,
      tokenBudget: 100000,
      errorCode: null,
      errorMessage: null,
      startedAt: 1700000000000,
      endedAt: null,
    };
    expect(AgentRunDtoSchema.safeParse(run).success).toBe(true);

    // Invalid status and zero maxSteps fail
    expect(AgentRunDtoSchema.safeParse({ ...run, status: 'running' }).success).toBe(false);
    expect(AgentRunDtoSchema.safeParse({ ...run, maxSteps: 0 }).success).toBe(false);
    expect(AgentRunDtoSchema.safeParse({ ...run, previousStatus: 'running' }).success).toBe(false);
  });
});
