import { describe, expect, it } from 'vitest';
import type { Conversation } from '../conversation/types';
import {
  applyConversationEvent,
  clearConversationError,
  createInitialConversationState,
  getLastUserPromptForRegeneration,
  groupConversationsByRecency,
  isConversationFailed,
  isConversationStreaming,
  removeConversationFromState,
  renameConversationInState,
  resolveConversationProvider,
  setConversationDeleting,
  setConversationSummaries,
  setPendingSubmission,
  settleConversationSendSuccess,
  upsertConversationRecord,
} from './conversationState';

const convA = '11111111-1111-4111-8111-111111111111';
const convB = '22222222-2222-4222-8222-222222222222';

describe('conversationState reducer', () => {
  it('reconciles deltas by conversationId and messageId and replaces streamed text authoritatively on terminal message', () => {
    let state = createInitialConversationState();

    state = applyConversationEvent(state, {
      type: 'message',
      message: {
        id: 'u1',
        conversationId: convA,
        role: 'user',
        content: 'Explain lock files',
        createdAt: '2026-12-14T08:00:00.000Z',
        status: 'complete',
      },
    });
    state = applyConversationEvent(state, {
      type: 'message',
      message: {
        id: 'a1',
        conversationId: convA,
        role: 'assistant',
        content: '',
        createdAt: '2026-12-14T08:00:01.000Z',
        status: 'streaming',
      },
    });

    expect(isConversationStreaming(state, convA)).toBe(true);

    state = applyConversationEvent(state, {
      type: 'delta',
      conversationId: convA,
      messageId: 'a1',
      text: 'Locks prevent ',
    });
    state = applyConversationEvent(state, {
      type: 'delta',
      conversationId: convA,
      messageId: 'a1',
      text: 'concurrent writes.',
    });
    expect(state.threads[convA].messages[1].content).toBe('Locks prevent concurrent writes.');

    // Terminal message replaces content authoritatively without duplication
    state = applyConversationEvent(state, {
      type: 'message',
      message: {
        id: 'a1',
        conversationId: convA,
        role: 'assistant',
        content: 'Locks prevent concurrent writes.',
        createdAt: '2026-12-14T08:00:02.000Z',
        status: 'complete',
      },
    });
    // Late delta after completion is ignored
    state = applyConversationEvent(state, {
      type: 'delta',
      conversationId: convA,
      messageId: 'a1',
      text: ' STALE',
    });

    expect(isConversationStreaming(state, convA)).toBe(false);
    expect(state.threads[convA].messages).toHaveLength(2);
    expect(state.threads[convA].messages[1].content).toBe('Locks prevent concurrent writes.');
  });

  it('isolates concurrent threads and ignores late events for deleted conversations', () => {
    let state = createInitialConversationState();
    const seed = (id: string, title: string): Conversation => ({
      id,
      title,
      createdAt: '2026-12-14T08:00:00.000Z',
      updatedAt: '2026-12-14T08:00:00.000Z',
      messages: [],
    });

    state = upsertConversationRecord(state, seed(convA, 'Thread A'));
    state = upsertConversationRecord(state, seed(convB, 'Thread B'));

    state = applyConversationEvent(state, {
      type: 'message',
      message: {
        id: 'a-msg',
        conversationId: convA,
        role: 'assistant',
        content: '',
        createdAt: '2026-12-14T08:01:00.000Z',
        status: 'streaming',
      },
    });
    state = applyConversationEvent(state, {
      type: 'delta',
      conversationId: convA,
      messageId: 'a-msg',
      text: 'Only in A',
    });

    expect(state.threads[convB].messages).toEqual([]);
    expect(isConversationStreaming(state, convB)).toBe(false);
    expect(state.threads[convA].messages[0].content).toBe('Only in A');

    // Deleting A blocks late events and stale summary reloads
    state = removeConversationFromState(state, convA);
    state = applyConversationEvent(state, {
      type: 'delta',
      conversationId: convA,
      messageId: 'a-msg',
      text: ' resurrected',
    });
    state = setConversationSummaries(state, [
      {
        id: convA,
        title: 'Thread A',
        createdAt: '2026-12-14T08:00:00.000Z',
        updatedAt: '2026-12-14T08:02:00.000Z',
      },
      {
        id: convB,
        title: 'Thread B',
        createdAt: '2026-12-14T08:00:00.000Z',
        updatedAt: '2026-12-14T08:00:00.000Z',
      },
    ]);

    expect(state.threads[convA]).toBeUndefined();
    expect(state.summaries.map((s) => s.id)).toEqual([convB]);
  });

  it('tracks retryable failed submission requestId, rename, error clearing, and regeneration prompts', () => {
    let state = createInitialConversationState();
    state = upsertConversationRecord(state, {
      id: convA,
      title: 'New conversation',
      createdAt: '2026-12-14T08:00:00.000Z',
      updatedAt: '2026-12-14T08:00:00.000Z',
      messages: [
        {
          id: 'u1',
          conversationId: convA,
          role: 'user',
          content: 'Draft a checklist',
          createdAt: '2026-12-14T08:00:00.000Z',
          status: 'complete',
        },
        {
          id: 'a1',
          conversationId: convA,
          role: 'assistant',
          content: '',
          createdAt: '2026-12-14T08:00:01.000Z',
          status: 'error',
        },
      ],
    });

    state = setPendingSubmission(state, convA, {
      requestId: 'stable-req-uuid',
      conversationId: convA,
      content: 'Draft a checklist',
      model: 'gpt-4o',
      status: 'failed',
      error: 'Network timeout',
    });

    expect(state.pendingByConversation[convA].requestId).toBe('stable-req-uuid');
    expect(state.pendingByConversation[convA].failureKind).toBe('transport');
    expect(getLastUserPromptForRegeneration(state.threads[convA])).toBe('Draft a checklist');

    state = renameConversationInState(state, convA, 'Checklist thread');
    expect(state.threads[convA].title).toBe('Checklist thread');

    state = clearConversationError(setPendingSubmission(state, convA, null), convA);
    expect(state.pendingByConversation[convA]).toBeUndefined();
  });
  it('preserves conversation data and late callbacks when deletion fails', () => {
    let state = createInitialConversationState();
    state = upsertConversationRecord(state, {
      id: convA,
      title: 'Protected thread',
      createdAt: '2026-12-14T08:00:00.000Z',
      updatedAt: '2026-12-14T08:00:00.000Z',
      messages: [
        {
          id: 'u1',
          conversationId: convA,
          role: 'user',
          content: 'Keep alive',
          createdAt: '2026-12-14T08:00:00.000Z',
          status: 'complete',
        },
        {
          id: 'a1',
          conversationId: convA,
          role: 'assistant',
          content: 'Partial',
          createdAt: '2026-12-14T08:00:01.000Z',
          status: 'streaming',
        },
      ],
    });

    // Deletion begins: conversation remains intact while awaiting backend remove()
    state = setConversationDeleting(state, convA, true);
    expect(state.deletingIds[convA]).toBe(true);
    expect(state.deletedIds[convA]).toBeUndefined();

    // Late stopped/final message arrives before remove() rejects
    state = applyConversationEvent(state, {
      type: 'message',
      message: {
        id: 'a1',
        conversationId: convA,
        role: 'assistant',
        content: 'Partial stopped output',
        createdAt: '2026-12-14T08:00:02.000Z',
        status: 'stopped',
      },
    });

    // Deletion failed -> clear deleting flag, conversation stays accessible with updated output
    state = setConversationDeleting(state, convA, false);
    expect(state.deletingIds[convA]).toBeUndefined();
    expect(state.deletedIds[convA]).toBeUndefined();
    expect(state.summaries.map((s) => s.id)).toEqual([convA]);
    expect(state.threads[convA].messages[1].content).toBe('Partial stopped output');
    expect(state.threads[convA].messages[1].status).toBe('stopped');
  });

  it('distinguishes uncertain transport failure from confirmed provider failure with consumed requestId', () => {
    let state = createInitialConversationState();
    state = upsertConversationRecord(state, {
      id: convA,
      title: 'Retry test',
      createdAt: '2026-12-14T08:00:00.000Z',
      updatedAt: '2026-12-14T08:00:00.000Z',
      messages: [],
    });

    // Transport failure before host commits assistant turn -> failureKind === 'transport'
    state = setPendingSubmission(state, convA, {
      requestId: 'req-transport-1',
      conversationId: convA,
      content: 'Prompt 1',
      model: 'gpt-4o',
      status: 'sending',
    });
    state = setPendingSubmission(state, convA, {
      requestId: 'req-transport-1',
      conversationId: convA,
      content: 'Prompt 1',
      model: 'gpt-4o',
      status: 'failed',
      error: 'IPC disconnected',
    });
    expect(state.pendingByConversation[convA].failureKind).toBe('transport');
    expect(state.committedRequestIds['req-transport-1']).toBeUndefined();

    // Confirmed provider failure: host commits assistant turn & emits error -> failureKind === 'provider'
    state = setPendingSubmission(state, convA, {
      requestId: 'req-provider-2',
      conversationId: convA,
      content: 'Prompt 2',
      model: 'qwen2.5-coder:14b',
      status: 'sending',
    });
    state = applyConversationEvent(state, {
      type: 'message',
      message: {
        id: 'a2',
        conversationId: convA,
        role: 'assistant',
        content: '',
        createdAt: '2026-12-14T08:02:00.000Z',
        status: 'error',
      },
    });
    state = applyConversationEvent(state, {
      type: 'error',
      conversationId: convA,
      messageId: 'a2',
      message: '401 Invalid API key',
    });
    state = setPendingSubmission(state, convA, {
      requestId: 'req-provider-2',
      conversationId: convA,
      content: 'Prompt 2',
      model: 'qwen2.5-coder:14b',
      status: 'failed',
      error: '401 Invalid API key',
    });
    expect(state.committedRequestIds['req-provider-2']).toBe(true);
    expect(state.pendingByConversation[convA].failureKind).toBe('provider');
    expect(state.pendingByConversation[convA].model).toBe('qwen2.5-coder:14b');
    expect(isConversationFailed(state, convA)).toBe(true);

    // If transport retry returns a deduplicated failed snapshot, surface provider failure rather than silently succeeding
    state = setPendingSubmission(state, convA, {
      requestId: 'req-dedup-3',
      conversationId: convA,
      content: 'Prompt 3',
      model: 'gpt-4o',
      status: 'sending',
    });
    state = settleConversationSendSuccess(state, convA, 'req-dedup-3', {
      id: convA,
      title: 'Retry test',
      createdAt: '2026-12-14T08:00:00.000Z',
      updatedAt: '2026-12-14T08:03:00.000Z',
      messages: [
        {
          id: 'u3',
          conversationId: convA,
          role: 'user',
          content: 'Prompt 3',
          createdAt: '2026-12-14T08:03:00.000Z',
          status: 'complete',
        },
        {
          id: 'a3',
          conversationId: convA,
          role: 'assistant',
          content: '',
          createdAt: '2026-12-14T08:03:01.000Z',
          status: 'error',
        },
      ],
    });
    expect(state.pendingByConversation[convA]?.failureKind).toBe('provider');
    expect(state.committedRequestIds['req-dedup-3']).toBe(true);
  });

  it('prevents stale snapshots from overwriting newer terminal messages when switching threads', () => {
    let state = createInitialConversationState();
    state = upsertConversationRecord(state, {
      id: convA,
      title: 'Thread A',
      createdAt: '2026-12-14T08:00:00.000Z',
      updatedAt: '2026-12-14T08:05:00.000Z',
      messages: [
        {
          id: 'u1',
          conversationId: convA,
          role: 'user',
          content: 'First',
          createdAt: '2026-12-14T08:00:00.000Z',
          status: 'complete',
        },
        {
          id: 'a1',
          conversationId: convA,
          role: 'assistant',
          content: 'Final terminal answer',
          createdAt: '2026-12-14T08:01:00.000Z',
          status: 'complete',
        },
      ],
    });

    // Late stale get() returns an older streaming snapshot missing complete content
    state = upsertConversationRecord(state, {
      id: convA,
      title: 'New conversation',
      createdAt: '2026-12-14T08:00:00.000Z',
      updatedAt: '2026-12-14T08:00:10.000Z',
      messages: [
        {
          id: 'u1',
          conversationId: convA,
          role: 'user',
          content: 'First',
          createdAt: '2026-12-14T08:00:00.000Z',
          status: 'complete',
        },
        {
          id: 'a1',
          conversationId: convA,
          role: 'assistant',
          content: 'Final ',
          createdAt: '2026-12-14T08:00:10.000Z',
          status: 'streaming',
        },
      ],
    });

    expect(state.threads[convA].title).toBe('Thread A');
    expect(state.threads[convA].messages[1].status).toBe('complete');
    expect(state.threads[convA].messages[1].content).toBe('Final terminal answer');
  });

  it('groups conversations by calendar recency and omits empty buckets', () => {
    const now = new Date(2026, 11, 14, 15, 30, 0).getTime();
    const groups = groupConversationsByRecency(
      [
        {
          id: 't1',
          title: 'Today chat',
          createdAt: new Date(2026, 11, 14, 9, 0, 0).toISOString(),
          updatedAt: new Date(2026, 11, 14, 10, 0, 0).toISOString(),
        },
        {
          id: 't2',
          title: 'Yesterday chat',
          createdAt: new Date(2026, 11, 13, 9, 0, 0).toISOString(),
          updatedAt: new Date(2026, 11, 13, 18, 0, 0).toISOString(),
        },
        {
          id: 't3',
          title: 'Earlier this week',
          createdAt: new Date(2026, 11, 10, 9, 0, 0).toISOString(),
          updatedAt: new Date(2026, 11, 10, 12, 0, 0).toISOString(),
        },
        {
          id: 't4',
          title: 'Last month',
          createdAt: new Date(2026, 10, 10, 9, 0, 0).toISOString(),
          updatedAt: new Date(2026, 10, 10, 12, 0, 0).toISOString(),
        },
      ],
      now,
    );

    expect(groups.map((g) => g.label)).toEqual([
      'Today',
      'Yesterday',
      'Previous 7 days',
      'Older',
    ]);
    expect(groups[0].items.map((x) => x.id)).toEqual(['t1']);
    expect(groups[3].items.map((x) => x.id)).toEqual(['t4']);
  });
});

describe('resolveConversationProvider', () => {
  it('never fabricates provider availability in desktop mode and rejects unsupported routes', () => {
    expect(
      resolveConversationProvider({
        hasConversationApi: false,
        preview: false,
        configuredChatModel: 'gpt-4o',
        bossTriageRoute: 'gpt-4o',
      }).available,
    ).toBe(false);

    expect(
      resolveConversationProvider({
        hasConversationApi: true,
        preview: false,
        configuredChatModel: undefined,
        bossTriageRoute: 'local',
        scan: { installed: [], origin: 'http://127.0.0.1:11434' },
      }),
    ).toMatchObject({ available: false, model: '' });

    expect(
      resolveConversationProvider({
        hasConversationApi: true,
        preview: false,
        configuredChatModel: '@codex',
        bossTriageRoute: 'local',
        scan: { installed: ['codex'], origin: 'http://127.0.0.1:11434' },
      }),
    ).toMatchObject({ available: false, model: '@codex' });

    expect(
      resolveConversationProvider({
        hasConversationApi: true,
        preview: false,
        configuredChatModel: 'qwen2.5-coder:14b',
        bossTriageRoute: 'local',
        scan: { installed: [], origin: 'Invalid SYNOD_CHAT_URL' },
      }),
    ).toMatchObject({ available: false, origin: 'Invalid SYNOD_CHAT_URL' });

    expect(
      resolveConversationProvider({
        hasConversationApi: true,
        preview: false,
        configuredChatModel: 'qwen2.5-coder:14b',
        bossTriageRoute: 'local',
        scan: { installed: [], origin: 'http://127.0.0.1:11434' },
      }),
    ).toEqual({
      available: true,
      model: 'qwen2.5-coder:14b',
      origin: 'http://127.0.0.1:11434',
    });
  });

  it('supports demo preview explicitly while allowing unavailable state testing', () => {
    expect(
      resolveConversationProvider({
        hasConversationApi: true,
        preview: true,
        configuredChatModel: undefined,
        bossTriageRoute: 'local',
      }),
    ).toEqual({
      available: true,
      model: 'demo-preview',
      origin: 'In-memory preview',
    });

    expect(
      resolveConversationProvider({
        hasConversationApi: true,
        preview: true,
        configuredChatModel: '',
        bossTriageRoute: 'local',
      }).available,
    ).toBe(false);
  });
});
