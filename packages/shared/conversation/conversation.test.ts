import { describe, expect, it } from 'vitest';
import { getProviderCapability } from './capabilities';
import {
  BOSS_CONVERSATION_SYSTEM_PROMPT,
  buildConversationPromptMessages,
} from './prompt';
import { DEFAULT_CONVERSATION_TITLE, deriveConversationTitle } from './title';
import type { ChatMessage } from './types';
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
