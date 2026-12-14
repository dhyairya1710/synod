import { describe, expect, it } from 'vitest';
import type { Conversation } from '../conversation/types';
import {
  applyConversationEvent,
  clearConversationError,
  createInitialConversationState,
  getLastUserPromptForRegeneration,
  isConversationStreaming,
  removeConversationFromState,
  renameConversationInState,
  resolveConversationProvider,
  setConversationSummaries,
  setPendingSubmission,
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
      content: 'Draft a checklist',
      model: 'gpt-4o',
      status: 'failed',
      error: 'Network timeout',
    });

    expect(state.pendingByConversation[convA].requestId).toBe('stable-req-uuid');
    expect(getLastUserPromptForRegeneration(state.threads[convA])).toBe('Draft a checklist');

    state = renameConversationInState(state, convA, 'Checklist thread');
    expect(state.threads[convA].title).toBe('Checklist thread');

    state = clearConversationError(setPendingSubmission(state, convA, null), convA);
    expect(state.pendingByConversation[convA]).toBeUndefined();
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
