import { describe, expect, it, vi } from 'vitest';
import { getProviderCapability } from './capabilities';
import { createDemoConversationApi } from './demoAdapter';
import {
  BOSS_CONVERSATION_SYSTEM_PROMPT,
  buildConversationPromptMessages,
} from './prompt';
import { DEFAULT_CONVERSATION_TITLE, deriveConversationTitle } from './title';
import type { ChatMessage, ConversationEvent } from './types';
import { validateConversationTitle, validateSendMessageInput } from './validation';

function makeMessage(
  role: 'user' | 'assistant',
  content: string,
  idx: number,
  status: ChatMessage['status'] = 'complete',
): ChatMessage {
  return {
    id: `msg-${idx}`,
    conversationId: '11111111-1111-4111-8111-111111111111',
    role,
    content,
    createdAt: new Date(1_700_000_000_000 + idx * 1000).toISOString(),
    status,
  };
}

describe('conversation domain helpers', () => {
  it('routes OpenAI-compatible models and rejects unsupported routes honestly', () => {
    expect(getProviderCapability('gpt-4o')).toEqual({
      supported: true,
      kind: 'openai-compatible',
      streaming: true,
    });
    expect(getProviderCapability('qwen2.5-coder:14b')).toEqual({
      supported: true,
      kind: 'openai-compatible',
      streaming: true,
    });

    for (const unsupported of ['local', 'manual', '@codex', '@claude', '@chatgpt', '@cursor', '']) {
      const result = getProviderCapability(unsupported);
      expect(result.supported).toBe(false);
    }
  });

  it('builds role-separated history preserving system prompt and bounding context size', () => {
    const history: ChatMessage[] = [
      makeMessage('user', 'A'.repeat(200), 1),
      makeMessage('assistant', 'B'.repeat(200), 2),
      makeMessage('user', 'Latest question about caching', 3),
    ];

    const full = buildConversationPromptMessages(history);
    expect(full).toEqual([
      { role: 'system', content: BOSS_CONVERSATION_SYSTEM_PROMPT },
      { role: 'user', content: 'A'.repeat(200) },
      { role: 'assistant', content: 'B'.repeat(200) },
      { role: 'user', content: 'Latest question about caching' },
    ]);

    const bounded = buildConversationPromptMessages(
      history,
      BOSS_CONVERSATION_SYSTEM_PROMPT,
      BOSS_CONVERSATION_SYSTEM_PROMPT.length + 100,
    );
    expect(bounded).toEqual([
      { role: 'system', content: BOSS_CONVERSATION_SYSTEM_PROMPT },
      { role: 'user', content: 'Latest question about caching' },
    ]);
  });

  it('derives titles from first user message without keyword classification', () => {
    expect(deriveConversationTitle('   ')).toBe(DEFAULT_CONVERSATION_TITLE);
    expect(deriveConversationTitle('Hi there!')).toBe('Hi there!');
    const long =
      'Help me brainstorm database indexing tradeoffs for high write throughput on local SQLite workloads';
    const derived = deriveConversationTitle(long);
    expect(derived.length).toBeLessThanOrEqual(60);
    expect(derived.endsWith('…')).toBe(true);
  });

  it('validates conversation send payloads and titles strictly', () => {
    expect(() => validateConversationTitle('   ')).toThrow();
    expect(() => validateConversationTitle('Valid Title')).not.toThrow();

    expect(() =>
      validateSendMessageInput({
        conversationId: 'not-a-uuid',
        content: 'Hello',
        model: 'gpt-4o',
        requestId: 'req-1',
      }),
    ).toThrow('Invalid conversation ID');

    expect(() =>
      validateSendMessageInput({
        conversationId: '11111111-1111-4111-8111-111111111111',
        content: 'Hello\0world',
        model: 'gpt-4o',
        requestId: 'req-1',
      }),
    ).toThrow();
  });

  it('system prompt forbids forced workflows, fake tool claims, and unrequested mutations', () => {
    expect(BOSS_CONVERSATION_SYSTEM_PROMPT).toContain('Never force a questionnaire');
    expect(BOSS_CONVERSATION_SYSTEM_PROMPT).toContain('Never claim to have inspected files');
    expect(BOSS_CONVERSATION_SYSTEM_PROMPT).toContain('repository-writing tools');
  });
});

describe('explicit demo conversation adapter', () => {
  it('operates purely in memory without network calls and honors cancellation & deduplication', async () => {
    const fetchSpy = vi.fn();
    vi.stubGlobal('fetch', fetchSpy);

    try {
      const api = createDemoConversationApi();
      const events: ConversationEvent[] = [];
      const unsubscribe = api.subscribe((ev) => events.push(ev));

      const created = await api.create('/demo/workspace');
      expect(created.title).toBe(DEFAULT_CONVERSATION_TITLE);
      expect(created.workspace).toBe('/demo/workspace');

      const sent = await api.send({
        conversationId: created.id,
        content: 'Hello Boss, let us brainstorm caching.',
        model: 'gpt-4o',
        requestId: 'req-1',
      });
      expect(sent.messages).toHaveLength(2);
      expect(sent.messages[1].content).toContain('Demo preview');
      expect(sent.title).toBe('Hello Boss, let us brainstorm caching.');

      // Duplicate requestId must be idempotent
      const dup = await api.send({
        conversationId: created.id,
        content: 'Hello Boss, let us brainstorm caching.',
        model: 'gpt-4o',
        requestId: 'req-1',
      });
      expect(dup.messages).toHaveLength(2);

      // Unsupported model fails even in demo mode
      await expect(
        api.send({
          conversationId: created.id,
          content: 'Check this',
          model: '@codex',
          requestId: 'req-2',
        }),
      ).rejects.toThrow(/Codex CLI/);

      // Cancellation stops generation cleanly
      const pending = api.send({
        conversationId: created.id,
        content: 'Long turn',
        model: 'gpt-4o',
        requestId: 'req-3',
      });
      await api.stop(created.id);
      const stopped = await pending;
      expect(stopped.messages.at(-1)?.status).toBe('stopped');

      await api.rename(created.id, 'Renamed Demo');
      expect((await api.get(created.id)).title).toBe('Renamed Demo');

      await api.remove(created.id);
      await expect(api.get(created.id)).rejects.toThrow('Conversation not found');

      unsubscribe();
      const countBefore = events.length;
      const another = await api.create();
      await api.send({
        conversationId: another.id,
        content: 'After unsubscribe',
        model: 'gpt-4o',
        requestId: 'req-4',
      });
      expect(events).toHaveLength(countBefore);
      expect(fetchSpy).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
