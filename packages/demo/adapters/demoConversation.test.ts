import { describe, expect, it, vi } from 'vitest';
import { DEFAULT_CONVERSATION_TITLE } from '@synod/shared/conversation/title';
import type { ConversationEvent } from '@synod/shared/conversation/types';
import { createDemoConversationApi } from './demoConversation';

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
