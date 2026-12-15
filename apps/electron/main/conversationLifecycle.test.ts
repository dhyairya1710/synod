import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { ConversationHost } from './conversationHost';
import { ConversationStore } from './conversationStore';
import type { ConversationProvider, ConversationCompletionResult } from './conversationProvider';
import type { ConversationEvent } from '@synod/shared/conversation/types';
import { BOSS_CONVERSATION_SYSTEM_PROMPT as conversationInstructions } from '@synod/shared/conversation/prompt';

let root: string;
let store: string;
beforeEach(() => {
  root = mkdtempSync(path.join(tmpdir(), 'synod-chat-'));
  store = path.join(root, 'history');
});
afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

function input(conversationId: string, content = 'hello', requestId = 'one') {
  return { conversationId, content, model: 'org/model:tag', requestId };
}

function response(content: string): ConversationCompletionResult {
  return { content, streamed: false, aborted: false };
}

function controlled() {
  const calls: (Parameters<ConversationProvider>[0] & { finish: (text: string) => void })[] = [];
  const provider: ConversationProvider = params =>
    new Promise(resolve => calls.push({ ...params, finish: text => resolve(response(text)) }));
  return { host: new ConversationHost(store, { provider }), calls };
}

describe('conversation records', () => {
  it('sends greetings, advice and brainstorming directly with role history and no project access', async () => {
    const folder = path.join(root, 'private-project');
    mkdirSync(folder);
    writeFileSync(path.join(folder, 'notes'), 'project secret');
    const legacy = path.join(root, 'boss');
    mkdirSync(legacy);
    writeFileSync(path.join(legacy, 'session.json'), 'legacy');
    const provider = vi.fn<ConversationProvider>().mockResolvedValue(response('controlled reply'));
    const host = new ConversationHost(store, { provider });
    const { id } = await host.create(folder);
    const prompts = ['Hi 👋', 'Any advice for a UI bug?', 'Brainstorm two options', 'Compare those. No changes.'];
    const history = [{ role: 'system', content: conversationInstructions }];
    for (const [i, content] of prompts.entries()) {
      history.push({ role: 'user', content });
      const result = await host.send(input(id, content, String(i)));
      expect(provider).toHaveBeenCalledTimes(i + 1);
      expect(provider.mock.calls[i][0].model).toBe('org/model:tag');
      expect(provider.mock.calls[i][0].messages).toEqual(history);
      expect(result.messages).toHaveLength(2 * i + 2);
      history.push({ role: 'assistant', content: 'controlled reply' });
    }
    expect(conversationInstructions).not.toContain('GRILL_ME');
    expect(readdirSync(folder)).toEqual(['notes']);
    expect(readFileSync(path.join(folder, 'notes'), 'utf8')).toBe('project secret');
    expect(readdirSync(legacy)).toEqual(['session.json']);
    expect(readFileSync(path.join(legacy, 'session.json'), 'utf8')).toBe('legacy');
    expect(await host.list()).toEqual([expect.objectContaining({ id, title: prompts[0], workspace: folder })]);
  });

  it('bounds context by whole turns, preserving the system instruction and latest input', async () => {
    const provider = vi.fn<ConversationProvider>().mockResolvedValue(response('y'.repeat(30_000)));
    const host = new ConversationHost(store, { provider });
    const { id } = await host.create();
    for (let i = 0; i < 5; i++) await host.send(input(id, 'prompt' + i, String(i)));
    const history = provider.mock.calls[4][0].messages;
    expect(history.reduce((sum, m) => sum + m.content.length, 0)).toBeLessThanOrEqual(96_000);
    expect(history[0].content).toBe(conversationInstructions);
    expect(history[1].role).toBe('user');
    expect(history.at(-1)?.content).toBe('prompt4');
    expect((await host.get(id)).messages).toHaveLength(10);
  });

  it('preserves names and IDs across restart, deduplicates requests and removes durably', async () => {
    const provider = vi.fn<ConversationProvider>().mockResolvedValue(response('reply'));
    let host = new ConversationHost(store, { provider });
    const { id } = await host.create();
    await host.rename(id, 'Ideas');
    const first = await host.send(input(id));
    expect(first.title).toBe('Ideas');
    host = new ConversationHost(store, { provider });
    expect(await host.send(input(id))).toEqual(first);
    expect(provider).toHaveBeenCalledOnce();
    expect((await host.send(input(id, 'changed'))).messages).toEqual(first.messages);
    await host.remove(id);
    await expect(host.get(id)).rejects.toThrow('not found');
    expect(await host.list()).toEqual([]);
  });

  it('reconciles interrupted records on restart and keeps invalid data untouched', async () => {
    const host = new ConversationHost(store, { provider: async () => response('partial') });
    const { id } = await host.create();
    const good = await host.create();
    await host.send(input(id));
    const file = path.join(store, id + '.json');
    const data = JSON.parse(readFileSync(file, 'utf8'));
    data.messages[1].status = 'streaming';
    writeFileSync(file, JSON.stringify(data));
    const restarted = new ConversationHost(store);
    expect((await restarted.get(id)).messages[1]).toMatchObject({ status: 'stopped', content: 'partial' });
    writeFileSync(file, '{"broken":true}');
    await expect(restarted.get(id)).rejects.toThrow('corrupted');
    expect(await restarted.list()).toEqual([expect.objectContaining({ id: good.id })]);
    expect(readFileSync(file, 'utf8')).toBe('{"broken":true}');
  });

  it('rejects failed initial persistence before starting the model', async () => {
    const provider = vi.fn<ConversationProvider>();
    const host = new ConversationHost(store, { provider });
    const { id } = await host.create();
    const write = vi.spyOn(ConversationStore.prototype, 'update').mockRejectedValueOnce(Error('private path'));
    try {
      await expect(host.send(input(id))).rejects.toThrow('Failed to persist');
      expect(provider).not.toHaveBeenCalled();
      expect((await host.get(id)).messages).toEqual([]);
    } finally { write.mockRestore(); }
  });

  it('keeps a final write failure distinct from a provider failure', async () => {
    const host = new ConversationHost(store, { provider: async () => {
      vi.spyOn(ConversationStore.prototype, 'update').mockRejectedValueOnce(Error('disk full'));
      return response('answer');
    } });
    const { id } = await host.create();
    const emitted: ConversationEvent[] = [];
    host.subscribe(event => emitted.push(event));
    try {
      await expect(host.send(input(id))).rejects.toThrow('Failed to persist');
      expect(emitted.at(-1)).toMatchObject({ type: 'error', message: expect.stringContaining('storage') });
      expect((await host.get(id)).messages[1].status).toBe('stopped');
    } finally { vi.restoreAllMocks(); }
  });

  it('isolates cancellations, preserves partials, merges rename and ignores late callbacks', async () => {
    const { host, calls } = controlled();
    const a = await host.create();
    const b = await host.create();
    const events: ConversationEvent[] = [];
    const off = host.subscribe(event => events.push(event));
    const first = host.send(input(a.id));
    const duplicate = host.send(input(a.id));
    await expect(host.send(input(a.id, 'different', 'two'))).rejects.toThrow('already generating');
    await vi.waitFor(() => expect(calls).toHaveLength(1));
    const second = host.send(input(b.id));
    await vi.waitFor(() => expect(calls).toHaveLength(2));
    calls[0].onDelta('partial');
    calls[1].onDelta('other');
    await host.rename(a.id, 'Still here');
    expect((await host.get(a.id)).messages[1]).toMatchObject({ status: 'streaming', content: 'partial' });
    await host.stop(a.id);
    expect(calls[0].signal.aborted).toBe(true);
    expect(calls[1].signal.aborted).toBe(false);
    const result = await first;
    expect(await duplicate).toEqual(result);
    expect(result.title).toBe('Still here');
    expect(result.messages[1]).toMatchObject({ content: 'partial', status: 'stopped' });
    calls[1].finish('other');
    expect((await second).messages[1]).toMatchObject({ content: 'other', status: 'complete' });
    const retry = host.send(input(a.id, 'again', 'fresh'));
    await vi.waitFor(() => expect(calls).toHaveLength(3));
    calls[0].onDelta('late');
    calls[0].finish('too late');
    calls[2].finish('fresh answer');
    expect((await retry).messages[3].content).toBe('fresh answer');
    expect(events.filter(e => e.type === 'delta')).toMatchObject([
      { conversationId: a.id, messageId: result.messages[1].id, text: 'partial' },
      { conversationId: b.id, text: 'other' },
    ]);
    off();
    off();
    const count = events.length;
    const removed = host.send(input(a.id, 'delete me', 'last'));
    await vi.waitFor(() => expect(calls).toHaveLength(4));
    await host.remove(a.id);
    calls[3].onDelta('stale');
    calls[3].finish('late reply');
    expect((await removed).messages.at(-1)).toMatchObject({ status: 'stopped', content: '' });
    await expect(host.get(a.id)).rejects.toThrow('not found');
    expect(events).toHaveLength(count);
    expect(readdirSync(store)).toEqual([b.id + '.json']);
  });
});
