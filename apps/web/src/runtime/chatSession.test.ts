import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ChatMessage, Conversation, ConversationAPI, ConversationEvent, SendMessageInput } from '@synod/shared/conversation/types';
import { chatSession } from './chatSession';
import { ChatError } from '../adapters/webConversation';
import type { WebChat } from './webRuntime';

const a = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const b = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const date = '2026-12-15T11:11:00Z';
function thread(id: string, messages: ChatMessage[] = []): Conversation {
  return { id, title: 'Saved ' + id[0], createdAt: date, updatedAt: date, messages };
}
function pair(id: string, status: ChatMessage['status'], text: string): ChatMessage[] {
  return [
    { id: id + '-user', conversationId: id, role: 'user', content: 'Question', status: 'complete', createdAt: date },
    { id: id + '-assistant', conversationId: id, role: 'assistant', content: text, status, createdAt: date },
  ];
}
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}
function setup() {
  const off = vi.fn();
  let receive!: (event: ConversationEvent) => void;
  const api = {
    list: vi.fn<ConversationAPI['list']>(async () => [thread(a), thread(b)]),
    create: vi.fn<ConversationAPI['create']>(async () => thread(a)),
    get: vi.fn<ConversationAPI['get']>(async id => thread(id)),
    send: vi.fn<ConversationAPI['send']>(async input => thread(input.conversationId, pair(input.conversationId, 'complete', 'Saved'))),
    subscribe: vi.fn<ConversationAPI['subscribe']>(listener => { receive = listener; return off; }),
    stop: vi.fn<ConversationAPI['stop']>(async () => {}),
    rename: vi.fn<ConversationAPI['rename']>(async () => {}),
    remove: vi.fn<ConversationAPI['remove']>(async () => {}),
  };
  const provider = { configured: false, valid: true, streamRequested: true, reachability: 'unknown' } as const;
  const chat: WebChat = {
    provider, inspect: async () => provider, api,
    preferences: { load: async () => 'team/original', save: vi.fn(async () => {}) },
  };
  const session = chatSession(chat);
  const publish = (messages: ChatMessage[]) => messages.forEach(message => receive({ type: 'message', message }));
  const delta = (id: string, text: string) => receive({ type: 'delta', messageId: id + '-assistant', conversationId: id, text });
  return { session, api, publish, delta, off, snapshot: session.getSnapshot };
}
const tick = () => vi.advanceTimersByTimeAsync(0);
async function start() {
  const f = setup();
  const release = f.session.subscribe(vi.fn());
  await tick();
  return { ...f, release };
}
beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal('requestAnimationFrame', (callback: () => void) => setTimeout(callback, 16));
  vi.stubGlobal('cancelAnimationFrame', clearTimeout);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('browser workspace lifecycle', () => {
  it('stops a first message during creation without losing the draft or dispatching later', async () => {
    const { session, api, snapshot, release } = await start();
    const created = deferred<Conversation>();
    api.create.mockReturnValueOnce(created.promise);
    await session.select(null);
    session.draft('Fix pagination');
    const sending = session.send('Fix pagination');
    expect(snapshot().creating).toBe(true);
    await session.stop();
    expect(snapshot().creating).toBe(false);
    created.resolve(thread(a));
    await sending;
    expect(api.send).not.toHaveBeenCalled();
    expect(snapshot().drafts['']).toBe('Fix pagination');
    release();
  });

  it('keeps metadata checks and verified replies scoped to the selected model', async () => {
    const { session, snapshot, api, release } = await start();
    expect(snapshot().modelStatus).toBeUndefined();
    session.checked('team/original', 'available');
    expect(snapshot().modelStatus).toBe('available');
    const pending = deferred<Conversation>();
    api.send.mockReturnValueOnce(pending.promise);
    await session.select(a);
    const sending = session.send('Hi');
    await session.saveModel('team/new', 'reachable');
    session.checked('team/original', 'unreachable');
    pending.resolve(thread(a, pair(a, 'complete', 'Original model')));
    await sending;
    expect(snapshot().modelStatus).toBe('reachable');
    await session.select(b);
    await session.send('Question');
    expect(snapshot().modelStatus).toBe('responded');
    api.send.mockRejectedValueOnce(new ChatError('provider_unavailable'));
    await session.send('Question');
    expect(snapshot().modelStatus).toBe('unreachable');
    await session.saveModel('');
    expect(snapshot().modelStatus).toBeUndefined();
    release();
  });

  it('passes the optional label only at creation and keeps it out of model requests', async () => {
    const { api, session, release } = await start();
    await session.select(null);
    await session.send('Hello', false, 'Local label');
    expect(api.create).toHaveBeenCalledWith('Local label');
    expect(api.send).toHaveBeenCalledOnce();
    expect(api.send.mock.calls[0][0]).not.toHaveProperty('workspace');
    release();
  });

  it('initializes once after StrictMode cleanup, subscribes first and releases frames and callbacks', async () => {
    const { session, api, publish, delta, off, snapshot } = setup();
    session.subscribe(vi.fn())();
    const release = session.subscribe(vi.fn());
    await tick();
    expect(api.list).toHaveBeenCalledOnce();
    expect(api.subscribe).toHaveBeenCalledOnce();
    expect(api.subscribe.mock.invocationCallOrder[0]).toBeLessThan(api.list.mock.invocationCallOrder[0]);
    await session.select(a);
    const reply = deferred<Conversation>();
    api.send.mockReturnValueOnce(reply.promise);
    const sending = session.send('Question');
    publish(pair(a, 'streaming', ''));
    delta(a, 'hello');
    release();
    release();
    const saved = snapshot();
    reply.resolve(thread(a));
    await sending;
    expect(snapshot()).toBe(saved);
    expect(off).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('keeps the unsent draft on failed creation and prevents rapid duplicate creates and sends', async () => {
    const { api, session, snapshot, release } = await start();
    session.draft('Hi');
    const creation = deferred<Conversation>();
    api.create.mockReturnValueOnce(creation.promise);
    const first = session.send('Hi');
    await session.send('Hi');
    creation.reject(new ChatError('storage'));
    await first;
    expect(api.create).toHaveBeenCalledOnce();
    expect(snapshot().drafts['']).toBe('Hi');
    expect(snapshot().notice).toMatch(/storage/);
    expect(api.send).not.toHaveBeenCalled();
    const pending = deferred<Conversation>();
    api.send.mockReturnValueOnce(pending.promise);
    const sending = session.send('Hi');
    await tick();
    await session.send('Hi');
    expect(api.send).toHaveBeenCalledOnce();
    expect(snapshot().drafts['']).toBe('');
    pending.resolve(thread(a, pair(a, 'complete', 'OK')));
    await sending;
    release();
  });

  it('deduplicates selection reads and ignores stale navigation and list results', async () => {
    const { api, session, snapshot, release } = await start();
    const stale = deferred<Conversation>();
    api.get.mockReturnValueOnce(stale.promise);
    const old = session.select(a);
    const duplicate = session.select(a);
    await session.select(b);
    stale.resolve(thread(a));
    await Promise.all([old, duplicate]);
    expect(api.get).toHaveBeenCalledTimes(2);
    expect(snapshot().active).toBe(b);
    const list = deferred<Conversation[]>();
    api.list.mockReturnValueOnce(list.promise);
    const loading = session.history();
    await session.rename(b, 'New title');
    list.resolve([thread(a), thread(b)]);
    await loading;
    expect(snapshot().data.summaries.find(row => row.id === b)?.title).toBe('New title');
    release();
  });

  it('batches Unicode for simultaneous threads and replaces partial content on settlement', async () => {
    const { api, session, snapshot, delta, publish, release } = await start();
    const first = deferred<Conversation>(), second = deferred<Conversation>();
    api.send.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
    api.get.mockResolvedValueOnce({ ...thread(a), title: 'New conversation' });
    await session.select(a);
    const sendingA = session.send('Question');
    publish(pair(a, 'streaming', ''));
    expect(snapshot().data.threads[a].title).toBe('Question');
    await session.select(b);
    const sendingB = session.send('Question');
    publish(pair(b, 'streaming', ''));
    const notify = vi.fn();
    const remove = session.subscribe(notify);
    for (let i = 0; i < 100; i++) delta(a, '🍎');
    delta(b, 'β');
    await vi.advanceTimersByTimeAsync(16);
    expect(notify).toHaveBeenCalledOnce();
    expect(snapshot().data.threads[a].messages[1].content).toBe('🍎'.repeat(100));
    expect(snapshot().data.threads[b].messages[1].content).toBe('β');
    await session.select(a);
    await session.stop();
    expect(api.stop).toHaveBeenCalledWith(a);
    const stopped = pair(a, 'stopped', 'Saved partial');
    publish([stopped[1]]);
    delta(a, 'late');
    first.resolve(thread(a, stopped));
    await sendingA;
    expect(snapshot().data.threads[a].messages).toEqual(stopped);
    expect(snapshot().data.threads[b].messages[1].status).toBe('streaming');
    second.resolve(thread(b, pair(b, 'complete', 'Finished')));
    await sendingB;
    expect(api.get).toHaveBeenCalledTimes(2);
    remove();
    release();
  });

  it('preserves all four transport retry fields after checking the backend, even after a model change', async () => {
    const { api, session, release } = await start();
    await session.select(a);
    api.send.mockRejectedValueOnce(new ChatError('disconnected'));
    await session.send('Original');
    await session.saveModel('team/new');
    api.get.mockRejectedValueOnce(new ChatError('disconnected'));
    await session.retry(false);
    expect(api.send).toHaveBeenCalledOnce();
    await Promise.all([session.retry(false), session.retry(false)]);
    const sent = api.send.mock.calls.map(([input]) => input);
    expect(sent).toHaveLength(2);
    expect(sent[0]).toMatchObject({ content: 'Original', model: 'team/original', conversationId: a });
    expect(sent[1]).toEqual(sent[0]);
    expect(api.get.mock.invocationCallOrder.at(-1)).toBeLessThan(api.send.mock.invocationCallOrder[1]);
    release();
  });

  it('prevents a new charge while delivery is uncertain, including composer resubmission', async () => {
    const { session, api, release } = await start();
    await session.select(a);
    api.send.mockRejectedValueOnce(new ChatError('disconnected'));
    await session.send('Question');
    api.get.mockRejectedValueOnce(new ChatError('disconnected'));
    await session.send('Question', true);
    expect(api.send).toHaveBeenCalledOnce();
    session.draft('Question');
    await session.send('Question');
    expect(api.send.mock.calls[1]).toEqual(api.send.mock.calls[0]);
    expect(session.getSnapshot().drafts[a]).toBe('');
    release();
  });

  it('holds background deltas without rendering the active thread and flushes on selection', async () => {
    const { session, api, delta, publish, snapshot, release } = await start();
    await session.select(a);
    const pending = deferred<Conversation>();
    api.send.mockReturnValueOnce(pending.promise);
    const first = session.send('Question');
    publish(pair(a, 'streaming', ''));
    await session.select(b);
    const notify = vi.fn();
    const off = session.subscribe(notify);
    delta(a, 'Hello');
    await vi.advanceTimersByTimeAsync(40);
    expect(notify).not.toHaveBeenCalled();
    await session.select(a);
    expect(snapshot().data.threads[a].messages[1].content).toBe('Hello');
    pending.resolve(thread(a, pair(a, 'complete', 'Hello!')));
    await first;
    off();
    release();
  });

  it('gives deliberate regeneration and retry of a saved provider error fresh identities', async () => {
    const { session, api, publish, release } = await start();
    await session.select(a);
    const failed = pair(a, 'error', '');
    api.get.mockResolvedValue(thread(a, failed));
    api.send.mockImplementationOnce(async () => {
      publish(failed);
      throw new ChatError('provider_rate_limited');
    });
    await session.send('Question');
    await session.retry(false);
    expect(api.send).toHaveBeenCalledOnce();
    await session.retry(true);
    session.draft('Keep this');
    await session.send('Question', true);
    const ids = api.send.mock.calls.map(([input]: [SendMessageInput]) => input.requestId);
    expect(new Set(ids).size).toBe(3);
    expect(session.getSnapshot().drafts[a]).toBe('Keep this');
    release();
  });

  it('reconciles a detached stream without resubmission and never regresses the saved terminal', async () => {
    const { api, session, publish, snapshot, release } = await start();
    await session.select(a);
    const partial = pair(a, 'streaming', 'Partial');
    const saved = pair(a, 'complete', 'Complete');
    api.get.mockResolvedValueOnce(thread(a, partial)).mockResolvedValueOnce(thread(a, saved));
    api.send.mockImplementationOnce(async () => { publish(partial); throw new ChatError('interrupted'); });
    await session.send('Question');
    expect(snapshot().data.threads[a].messages[1].content).toBe('Partial');
    await vi.advanceTimersByTimeAsync(2000);
    expect(snapshot().data.threads[a].messages).toEqual(saved);
    expect(snapshot().data.pendingByConversation[a]).toBeUndefined();
    api.get.mockResolvedValueOnce(thread(a, partial));
    session.reconnect();
    await tick();
    expect(snapshot().data.threads[a].messages).toEqual(saved);
    expect(api.send).toHaveBeenCalledOnce();
    release();
  });

  it('keeps failed deletions visible and ignores late settlement after confirmed deletion', async () => {
    const { session, api, snapshot, publish, release } = await start();
    await session.select(a);
    api.remove.mockRejectedValueOnce(new ChatError('storage'));
    await session.remove(a);
    expect(snapshot().active).toBe(a);
    expect(snapshot().data.threads[a]).toBeDefined();
    const pending = deferred<Conversation>();
    api.send.mockReturnValueOnce(pending.promise);
    const send = session.send('Question');
    publish(pair(a, 'streaming', 'Partial'));
    await session.remove(a);
    publish(pair(a, 'complete', 'Late'));
    pending.resolve(thread(a, pair(a, 'complete', 'Late')));
    await send;
    await session.history();
    expect(snapshot().data.threads[a]).toBeUndefined();
    expect(snapshot().data.summaries.some(row => row.id === a)).toBe(false);
    release();
  });

  it('recovers stopped history after restart without dispatching a request', async () => {
    const { api, session, snapshot, release } = await start();
    api.get.mockResolvedValueOnce(thread(a, pair(a, 'stopped', 'Saved text')));
    await session.select(a);
    expect(snapshot().data.threads[a].messages[1]).toMatchObject({ content: 'Saved text', status: 'stopped' });
    expect(api.send).not.toHaveBeenCalled();
    release();
  });
});
