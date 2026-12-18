import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ChatMessage, Conversation, ConversationEvent, SendMessageInput } from '@synod/shared/conversation/types';
import { webRuntime, type WebTransport } from '../runtime/webRuntime';
import { modelPreferences, webConversation, type ConversationTransport } from './webConversation';

const id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const userId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const replyId = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const date = '2026-12-15T10:12:00.123456789Z';
const input: SendMessageInput = { conversationId: id, content: 'Hi 👋', requestId: 'turn-1', model: 'local/model' };
const user: ChatMessage = { id: userId, conversationId: id, content: input.content, createdAt: date, role: 'user', status: 'complete' };
const partial: ChatMessage = { ...user, id: replyId, role: 'assistant', status: 'streaming', content: '' };
const final: ChatMessage = { ...partial, content: 'Hello 👋', status: 'complete' };
const summary = { id, title: 'Hi 👋', createdAt: date, updatedAt: date };
const record: Conversation = { ...summary, messages: [user, final] };
const event = (message: ChatMessage): ConversationEvent => ({ type: 'message', message });
const delta: ConversationEvent = { type: 'delta', conversationId: id, messageId: replyId, text: '👋' };
function transport(): ConversationTransport {
  return {
    create: vi.fn(async (workspace?: string) => ({ ...summary, workspace, messages: [] })),
    list: vi.fn(async () => [{ ...summary, diagnostic: 'private' }]),
    get: vi.fn(async () => record),
    rename: vi.fn(async (_, title: string) => ({ ...summary, title })),
    remove: vi.fn(async () => undefined),
    stop: vi.fn(async () => undefined),
    send: vi.fn<ConversationTransport['send']>(async (_, listener) => {
      [event(user), event(partial), delta, event(final)].forEach(listener);
      return final;
    }),
  };
}

const provider = { configured: false, valid: true, streamRequested: true, reachability: 'unknown' };
function browser(conversations?: ConversationTransport, metadata: unknown = provider): WebTransport {
  return {
    conversations,
    read: async name => ({
      health: { version: 1, status: 'ok' },
      session: { version: 1, authenticated: true },
      capabilities: {
        version: 1, embeddedFrontend: true, conversation: true, streaming: true, workflows: false,
        terminal: false, workspaceInspection: false, fileModification: false, provider: metadata,
      },
    })[name],
  };
}

afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

describe('browser chat discovery', () => {
  it('requires a workspace grant and never inspects files during chat', async () => {
    vi.useFakeTimers();
    const workspace = { info: vi.fn(), list: vi.fn(), read: vi.fn() };
    for (const enabled of [true, false]) {
      const base = browser(transport());
      const session = webRuntime({
        ...base, workspace,
        read: async name => ({ ...await base.read(name) as object, workspaceInspection: enabled }),
      });
      const off = session.subscribe(vi.fn());
      await vi.advanceTimersByTimeAsync(0);
      const status = session.getSnapshot();
      if (status.state !== 'connected' || !status.chat) throw Error('Expected chat');
      expect(Boolean(status.project)).toBe(enabled);
      expect(await status.chat.api.list()).toEqual([summary]);
      expect(await status.chat.api.send(input)).toEqual(record);
      off();
    }
    for (const method of Object.values(workspace)) expect(method).not.toHaveBeenCalled();
  });

  it('accepts authenticated v1 with an unconfigured local fallback and ignores private fields', async () => {
    vi.useFakeTimers();
    const net = vi.fn();
    vi.stubGlobal('fetch', net);
    const wire = transport();
    const session = webRuntime(browser(wire, { ...provider, key: 'private' }));
    const off = session.subscribe(vi.fn());
    await vi.advanceTimersByTimeAsync(0);
    const status = session.getSnapshot();
    if (status.state !== 'connected') throw Error('Expected a connected session');
    expect(status.chat?.provider).toEqual(provider);
    expect(await status.chat?.api.list()).toEqual([summary]);
    expect(status.chat).not.toHaveProperty('workflows');
    expect(net).not.toHaveBeenCalled();
    off();
  });

  it('keeps metadata only for absent or incomplete methods', async () => {
    vi.useFakeTimers();
    for (const wire of [undefined, { ...transport(), send: null } as unknown as ConversationTransport]) {
      const session = webRuntime(browser(wire));
      const off = session.subscribe(vi.fn());
      await vi.advanceTimersByTimeAsync(0);
      expect(session.getSnapshot().state).toBe('connected');
      expect(session.getSnapshot()).not.toHaveProperty('chat');
      off();
    }
  });

  it('rejects malformed provider metadata and unsupported versions', async () => {
    vi.useFakeTimers();
    for (const helper of [browser(transport(), { ...provider, valid: 'yes' }),
      { ...browser(transport()), read: async () => ({ version: 2 }) }]) {
      const session = webRuntime(helper);
      const off = session.subscribe(vi.fn());
      await vi.advanceTimersByTimeAsync(0);
      expect(session.getSnapshot().state).toBe('error');
      off();
    }
  });

  it('retains the same adapter across a transient authenticated health failure', async () => {
    vi.useFakeTimers();
    const helper = browser(transport());
    const read = vi.spyOn(helper, 'read');
    const session = webRuntime(helper);
    const off = session.subscribe(vi.fn());
    await vi.advanceTimersByTimeAsync(0);
    const first = session.getSnapshot();
    if (first.state !== 'connected') throw Error();
    read.mockRejectedValueOnce({ code: 'disconnected' });
    await vi.advanceTimersByTimeAsync(10_000);
    expect(session.getSnapshot().state).toBe('disconnected');
    session.retry();
    await vi.advanceTimersByTimeAsync(0);
    const next = session.getSnapshot();
    if (next.state !== 'connected') throw Error();
    expect(next.chat?.api).toBe(first.chat?.api);
    off();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('limits the server preference to validated model IDs', async () => {
    const set = vi.fn(async (model: string) => ({ model }));
    const prefs = modelPreferences({ get: async () => ({ model: 'manual' }), set })!;
    await expect(prefs.load()).rejects.toMatchObject({ code: 'malformed' });
    await expect(prefs.save('@codex')).rejects.toMatchObject({ code: 'unsupported_model' });
    expect(set).not.toHaveBeenCalled();
    await prefs.save('team/model:8b');
    expect(set).toHaveBeenCalledWith('team/model:8b');
  });

  it('discovers models and checks a manual ID without sending chat, saving or returning host details', async () => {
    const set = vi.fn(async (model: string) => ({ model }));
    const check = vi.fn(async (model: string) => ({
      version: 1, status: model ? 'available' : 'reachable', models: ['local/model'], diagnostic: 'private',
    }));
    const prefs = modelPreferences({ get: async () => ({ model: '' }), set, check })!;
    await expect(prefs.check!('')).resolves.toEqual({ status: 'reachable', models: ['local/model'] });
    await expect(prefs.check!('other/model:8b')).resolves.toEqual({ status: 'available', models: ['local/model'] });
    await expect(prefs.save('@codex')).rejects.toMatchObject({ code: 'unsupported_model' });
    expect(check.mock.calls).toEqual([[''], ['other/model:8b']]);
    expect(set).not.toHaveBeenCalled();
  });

  it('routes Codex discovery without admitting a provider alias or unsafe model names for generation', async () => {
    const check = vi.fn(async () => ({ version: 1, status: 'reachable', models: ['@codex/one'] }));
    const set = vi.fn(async (model: string) => ({ model }));
    const prefs = modelPreferences({ get: async () => ({ model: '' }), set, check })!;
    await expect(prefs.check!('@codex')).resolves.toMatchObject({ models: ['@codex/one'] });
    expect(check).toHaveBeenCalledWith('@codex');
    await prefs.save('@codex/one');
    for (const id of ['@codex', '@codex/', '@codex/--arg', '@codex/../../file']) {
      await expect(prefs.save(id)).rejects.toMatchObject({ code: 'unsupported_model' });
    }
    expect(set.mock.calls).toEqual([['@codex/one']]);
  });

  it.each([{ version: 2 }, { status: 'connected' }, { models: ['manual'] },
    { models: ['a'.repeat(121)] }, { models: Array(101).fill('one') }, { models: null }])(
    'rejects malformed or unbounded model metadata %#', async fields => {
      const prefs = modelPreferences({
        get: async () => ({ model: '' }), set: async model => ({ model }),
        check: async () => ({ version: 1, status: 'reachable', models: [], ...fields }),
      })!;
      await expect(prefs.check!('')).rejects.toMatchObject({ code: 'malformed' });
    },
  );
});

describe('authenticated conversation adapter', () => {
  it('maps all CRUD results and removes unknown fields', async () => {
    const wire = transport();
    const api = webConversation(wire);
    expect(await api.list()).toEqual([summary]);
    expect(await api.create()).toEqual({ ...summary, messages: [] });
    expect((await api.create(' label ')).workspace).toBe('label');
    expect(await api.get(id)).toEqual(record);
    expect(await api.rename(id, ' Title ')).toBeUndefined();
    expect(wire.rename).toHaveBeenCalledWith(id, 'Title');
    await api.remove(id);
    expect(wire.remove).toHaveBeenCalledWith(id);
  });

  it('streams a validated pair then retrieves the saved record once and ignores late deltas', async () => {
    const wire = transport();
    const api = webConversation(wire);
    const events: ConversationEvent[] = [];
    const off = api.subscribe(e => events.push(e));
    expect(await api.send(input)).toEqual(record);
    expect(wire.get).toHaveBeenCalledOnce();
    vi.mocked(wire.send).mock.calls[0][1](delta);
    off();
    await api.send(input);
    expect(events).toEqual([event(user), event(partial), delta, event(final)]);
  });

  it('retains a stop target on lost delivery even before history can be retrieved', async () => {
    const wire = transport();
    wire.send = async (_, emit) => {
      emit(event(user)); emit(event(partial));
      throw { code: 'disconnected' };
    };
    const api = webConversation(wire);
    await expect(api.send(input)).rejects.toMatchObject({ code: 'disconnected' });
    await api.stop(id);
    expect(wire.stop).toHaveBeenCalledWith(id, replyId);
    expect(wire.get).not.toHaveBeenCalled();
  });

  it('accepts a settled replay without a placeholder', async () => {
    const wire = transport();
    wire.send = async (_, emit) => { emit(event(user)); emit(event(final)); return final; };
    await expect(webConversation(wire).send(input)).resolves.toEqual(record);
  });

  it('targets the accepted generation even on an immediate stop and rejects overlapping sends', async () => {
    const wire = transport();
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    wire.send = async (_, emit) => {
      await gate;
      emit(event(user)); emit(event(partial)); emit(event(final));
      return final;
    };
    const api = webConversation(wire);
    const pending = api.send(input);
    const stopping = api.stop(id);
    await expect(api.send(input)).rejects.toMatchObject({ code: 'generation_busy' });
    expect(wire.stop).not.toHaveBeenCalled();
    release();
    await Promise.all([pending, stopping]);
    expect(wire.stop).toHaveBeenCalledWith(id, replyId);
  });

  it.each([
    { ...record, id: userId },
    { ...record, messages: [user, { ...final, id: user.id }] },
    { ...record, messages: [user, { ...final, conversationId: user.id }] },
    { ...record, messages: [final, user] },
    { ...record, messages: [user] },
    { ...record, createdAt: 'not a date' },
    { ...record, title: ' ' },
    { ...record, messages: [user, { ...final, content: 'a'.repeat(500_001) }] },
  ])('rejects an inconsistent or oversized record %#', async bad => {
    const api = webConversation({ ...transport(), get: async () => bad });
    await expect(api.get(id)).rejects.toMatchObject({ code: 'malformed' });
  });

  it.each([
    { ...delta, conversationId: userId }, { ...delta, messageId: userId },
    event({ ...final, id: userId }), event({ ...user, content: 'unrelated' }),
  ])('rejects a misrouted event %#', async wrong => {
    const wire = transport();
    wire.send = async (_, emit) => {
      emit(event(user)); emit(event(partial)); emit(wrong);
      return final;
    };
    await expect(webConversation(wire).send(input)).rejects.toMatchObject({ code: 'malformed' });
  });

  it('rejects contradictory terminals and incomplete streams', async () => {
    const wire = transport();
    for (const last of [event(partial), event({ ...final, content: 'wrong' })]) {
      wire.send = async (_, emit) => { emit(event(user)); emit(last); return final; };
      await expect(webConversation(wire).send(input)).rejects.toMatchObject({ code: 'malformed' });
    }
  });

  it('publishes a sanitized provider error and never forwards untrusted diagnostics', async () => {
    const wire = transport();
    wire.send = async (_, emit) => {
      emit(event(user)); emit(event({ ...partial, status: 'error' }));
      const failure = { type: 'error' as const, conversationId: id, messageId: replyId,
        code: 'provider_authentication', message: 'private' };
      emit(failure);
      throw failure;
    };
    const api = webConversation(wire);
    const listener = vi.fn();
    api.subscribe(listener);
    await expect(api.send(input)).rejects.toMatchObject({ code: 'provider_authentication' });
    expect(JSON.stringify(listener.mock.calls)).not.toContain('private');
    wire.get = async () => { throw { get code() { throw Error('private'); } }; };
    await expect(api.get(id)).rejects.toMatchObject({ code: 'request_failed' });
  });
});
