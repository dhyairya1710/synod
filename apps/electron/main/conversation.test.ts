import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import * as fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { routes } from '@synod/shared/workflows/boss';
import type { ConversationEvent } from '@synod/shared/conversation/types';
import { BossHost } from './boss';
import { ConversationHost } from './conversationHost';
import { CONVERSATION_SCHEMA_VERSION, ConversationStore } from './conversationStore';
import { validArguments } from './validation';

async function startLocalServer(
  handler: (req: IncomingMessage, body: string, res: ServerResponse) => void,
) {
  const server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      handler(req, Buffer.concat(chunks).toString('utf8'), res);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw Error('Expected TCP port');
  return {
    url: `http://127.0.0.1:${address.port}/v1/chat/completions`,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

let tmpRoot: string;
let chatRoot: string;
let bossRoot: string;
let repoRoot: string;

beforeEach(async () => {
  tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'synod-conv-test-'));
  chatRoot = path.join(tmpRoot, 'conversations');
  bossRoot = path.join(tmpRoot, 'boss');
  repoRoot = path.join(tmpRoot, 'project');
  await fs.mkdir(repoRoot, { recursive: true });
  await fs.writeFile(path.join(repoRoot, 'README.md'), 'original repo file\n', 'utf8');
});

afterEach(async () => {
  vi.unstubAllEnvs();
  await fs.rm(tmpRoot, { recursive: true, force: true });
});

describe('ConversationHost & real provider integration', { timeout: 20000 }, () => {
  it('handles casual greetings, advice, and multi-turn brainstorming with role-separated context and zero repo writes', async () => {
    const seenPayloads: Array<{ model: string; messages: Array<{ role: string; content: string }> }> = [];

    const srv = await startLocalServer((_req, body, res) => {
      const parsed = JSON.parse(body) as {
        model: string;
        messages: Array<{ role: string; content: string }>;
      };
      seenPayloads.push(parsed);
      const lastUser = parsed.messages.at(-1)?.content ?? '';
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          choices: [{ message: { content: `Reply to: ${lastUser}` } }],
        }),
      );
    });

    try {
      vi.stubEnv('SYNOD_CHAT_URL', srv.url);
      const host = new ConversationHost(chatRoot);
      const boss = new BossHost(bossRoot);

      const conv = await host.create(repoRoot);
      expect(conv.title).toBe('New conversation');
      expect(conv.workspace).toBe(repoRoot);

      // Turn 1: casual greeting (no hardcoded greeting bypass, no questionnaire, no task)
      const t1 = await host.send({
        conversationId: conv.id,
        content: 'Hello!',
        model: 'gpt-4o',
        requestId: 'req-greeting',
      });
      expect(t1.title).toBe('Hello!');
      expect(t1.messages).toHaveLength(2);
      expect(t1.messages[1].content).toBe('Reply to: Hello!');
      expect(t1.messages[1].status).toBe('complete');

      // Turn 2: technical advice without task creation
      const t2 = await host.send({
        conversationId: conv.id,
        content: 'Should we store chats per file or in one big blob?',
        model: 'gpt-4o',
        requestId: 'req-advice',
      });
      expect(t2.messages).toHaveLength(4);

      // Turn 3: follow-up brainstorming referencing turn 2
      const t3 = await host.send({
        conversationId: conv.id,
        content: 'What about concurrent rename safety?',
        model: 'gpt-4o',
        requestId: 'req-brainstorm',
      });
      expect(t3.messages).toHaveLength(6);

      // Verify full role-separated multi-turn history sent on Turn 3
      const thirdCall = seenPayloads[2];
      expect(thirdCall.model).toBe('gpt-4o');
      expect(thirdCall.messages.map((m) => m.role)).toEqual([
        'system',
        'user',
        'assistant',
        'user',
        'assistant',
        'user',
      ]);
      expect(thirdCall.messages[3].content).toContain('one big blob');
      expect(thirdCall.messages[4].content).toContain('Reply to:');

      // Zero repository mutations, zero Boss workflows created
      expect(await fs.readdir(repoRoot)).toEqual(['README.md']);
      expect(await fs.readFile(path.join(repoRoot, 'README.md'), 'utf8')).toBe('original repo file\n');
      expect(await boss.list()).toEqual([]);
    } finally {
      await srv.close();
    }
  });

  it('streams SSE chunks in order, preserves split multi-byte Unicode, and reconciles without duplicating text', async () => {
    const srv = await startLocalServer((_req, _body, res) => {
      res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8' });
      // Split a 4-byte UTF-8 rocket emoji 🚀 (F0 9F 9A 80) across two chunks
      const part1 = Buffer.from('data: {"choices":[{"delta":{"content":"Hello "}}]}\n\n');
      const emojiPrefix = Buffer.from('data: {"choices":[{"delta":{"content":"こんにちは ');
      const rocket = Buffer.from('🚀', 'utf8');
      const part2 = Buffer.concat([emojiPrefix, rocket.subarray(0, 2)]);
      const part3 = Buffer.concat([
        rocket.subarray(2),
        Buffer.from('"}}]}\n\ndata: [DONE]\n\n'),
      ]);
      res.write(part1);
      setTimeout(() => {
        res.write(part2);
        setTimeout(() => {
          res.write(part3);
          res.end();
        }, 15);
      }, 15);
    });

    try {
      vi.stubEnv('SYNOD_CHAT_URL', srv.url);
      const host = new ConversationHost(chatRoot);
      const conv = await host.create();
      const events: ConversationEvent[] = [];
      const unsubscribe = host.subscribe((ev) => events.push(ev));

      const finalConv = await host.send({
        conversationId: conv.id,
        content: 'Greet me with unicode',
        model: 'gpt-4o',
        requestId: 'req-sse',
      });

      const assistant = finalConv.messages[1];
      expect(assistant.status).toBe('complete');
      expect(assistant.content).toBe('Hello こんにちは 🚀');

      const types = events.map((e) => e.type);
      expect(types[0]).toBe('message'); // user
      expect(types[1]).toBe('message'); // assistant streaming placeholder
      expect(types.slice(2, -1).every((t) => t === 'delta')).toBe(true);
      expect(types.at(-1)).toBe('message'); // final reconciled assistant message

      const deltas = events
        .filter((e): e is Extract<ConversationEvent, { type: 'delta' }> => e.type === 'delta')
        .map((e) => e.text)
        .join('');
      expect(deltas).toBe('Hello こんにちは 🚀');

      // Subscription cleanup stops future events
      unsubscribe();
      const countAtUnsub = events.length;
      await host.send({
        conversationId: conv.id,
        content: 'Second turn',
        model: 'gpt-4o',
        requestId: 'req-sse-2',
      });
      expect(events).toHaveLength(countAtUnsub);
    } finally {
      await srv.close();
    }
  });

  it('supports independent per-conversation cancellation while preserving partial output', async () => {
    let releaseSecond!: () => void;
    const waitSecond = new Promise<void>((r) => {
      releaseSecond = r;
    });

    const srv = await startLocalServer((_req, body, res) => {
      const parsed = JSON.parse(body) as { messages: Array<{ content: string }> };
      const last = parsed.messages.at(-1)?.content ?? '';
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      if (last === 'Conv A') {
        res.write('data: {"choices":[{"delta":{"content":"Partial A "}}]}\n\n');
        // Keep Conv A open until aborted
      } else {
        void waitSecond.then(() => {
          res.write('data: {"choices":[{"delta":{"content":"Complete B"}}]}\n\n');
          res.write('data: [DONE]\n\n');
          res.end();
        });
      }
    });

    try {
      vi.stubEnv('SYNOD_CHAT_URL', srv.url);
      const host = new ConversationHost(chatRoot);
      const convA = await host.create();
      const convB = await host.create();

      const eventsA: ConversationEvent[] = [];
      const unsub = host.subscribe((e) => {
        if ('conversationId' in e ? e.conversationId === convA.id : e.message.conversationId === convA.id) {
          eventsA.push(e);
        }
      });

      const sendA = host.send({
        conversationId: convA.id,
        content: 'Conv A',
        model: 'gpt-4o',
        requestId: 'req-a',
      });
      const sendB = host.send({
        conversationId: convB.id,
        content: 'Conv B',
        model: 'gpt-4o',
        requestId: 'req-b',
      });

      await vi.waitFor(() =>
        expect(eventsA.some((e) => e.type === 'delta' && e.text === 'Partial A ')).toBe(true),
      );

      // Cancel only A; B must stay alive and complete normally
      await host.stop(convA.id);
      const resA = await sendA;
      expect(resA.messages[1].status).toBe('stopped');
      expect(resA.messages[1].content).toBe('Partial A ');

      releaseSecond();
      const resB = await sendB;
      expect(resB.messages[1].status).toBe('complete');
      expect(resB.messages[1].content).toBe('Complete B');
      unsub();
    } finally {
      releaseSecond?.();
      await srv.close();
    }
  });

  it('prevents deleting a conversation during generation from recreating the deleted file', async () => {
    let resolveProvider!: () => void;
    const providerGate = new Promise<void>((r) => {
      resolveProvider = r;
    });

    const host = new ConversationHost(chatRoot, {
      provider: async ({ signal, onDelta }) => {
        onDelta('Partial ');
        await providerGate;
        return { content: 'Should never persist', streamed: true, aborted: signal.aborted };
      },
    });

    const conv = await host.create();
    const pending = host.send({
      conversationId: conv.id,
      content: 'Start',
      model: 'gpt-4o',
      requestId: 'req-del',
    });

    await vi.waitFor(() => expect(host.generating).toBe(true));
    await host.remove(conv.id);
    resolveProvider();
    await pending;

    expect(await host.list()).toEqual([]);
    await expect(host.get(conv.id)).rejects.toThrow('Conversation not found');
    expect(await fs.readdir(chatRoot)).toEqual([]);
  });

  it('deduplicates repeated requestIds both sequentially and concurrently, and prevents concurrent writes from clobbering', async () => {
    let calls = 0;
    const host = new ConversationHost(chatRoot, {
      provider: async () => {
        calls++;
        await new Promise((r) => setTimeout(r, 25));
        return { content: `Answer #${calls}`, streamed: false, aborted: false };
      },
    });

    const conv = await host.create();
    const [r1, r2] = await Promise.all([
      host.send({ conversationId: conv.id, content: 'Once', model: 'gpt-4o', requestId: 'same-id' }),
      host.send({ conversationId: conv.id, content: 'Once', model: 'gpt-4o', requestId: 'same-id' }),
    ]);
    const r3 = await host.send({
      conversationId: conv.id,
      content: 'Once',
      model: 'gpt-4o',
      requestId: 'same-id',
    });

    expect(calls).toBe(1);
    expect(r1.messages).toHaveLength(2);
    expect(r2.messages).toHaveLength(2);
    expect(r3.messages).toHaveLength(2);

    // Concurrent rename + get preserve history
    await host.rename(conv.id, 'Brainstorm Session');
    const loaded = await host.get(conv.id);
    expect(loaded.title).toBe('Brainstorm Session');
    expect(loaded.messages).toHaveLength(2);
  });

  it('supports restart recovery and reconciles interrupted streaming messages honestly', async () => {
    const store = new ConversationStore(chatRoot);
    const id = '22222222-2222-4222-8222-222222222222';
    await store.create({
      schemaVersion: CONVERSATION_SCHEMA_VERSION,
      id,
      title: 'Before crash',
      createdAt: '2026-12-14T00:00:00.000Z',
      updatedAt: '2026-12-14T00:00:05.000Z',
      messages: [
        {
          id: 'm1',
          conversationId: id,
          role: 'user',
          content: 'Explain lock recovery',
          createdAt: '2026-12-14T00:00:00.000Z',
          status: 'complete',
        },
        {
          id: 'm2',
          conversationId: id,
          role: 'assistant',
          content: 'Partial content before crash',
          createdAt: '2026-12-14T00:00:05.000Z',
          status: 'streaming',
        },
      ],
      processedRequestIds: ['req-before-crash'],
    });

    // Write a corrupted file alongside to confirm list() skips malformed records safely
    await fs.writeFile(
      path.join(chatRoot, '33333333-3333-4333-8333-333333333333.json'),
      '{not valid json',
      'utf8',
    );

    const restartedHost = new ConversationHost(chatRoot);
    const list = await restartedHost.list();
    expect(list).toHaveLength(1);
    expect(list[0].id).toBe(id);

    const recovered = await restartedHost.get(id);
    expect(recovered.messages[1].status).toBe('stopped');
    expect(recovered.messages[1].content).toBe('Partial content before crash');
    await expect(
      restartedHost.get('33333333-3333-4333-8333-333333333333'),
    ).rejects.toThrow('corrupted');
  });

  it('handles provider 401 auth errors, malformed outputs, and timeouts honestly without leaking credentials', async () => {
    const authSrv = await startLocalServer((_req, _body, res) => {
      res.writeHead(401, { 'Content-Type': 'application/json' });
      res.end('{"error":"unauthorized"}');
    });
    const badJsonSrv = await startLocalServer((_req, _body, res) => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end('{broken-json');
    });
    const slowSrv = await startLocalServer((_req, _body, _res) => {
      // Never ends -> triggers timeoutMs
    });

    try {
      vi.stubEnv('SYNOD_CHAT_KEY', 'super-secret-token-value');

      vi.stubEnv('SYNOD_CHAT_URL', authSrv.url);
      const authHost = new ConversationHost(chatRoot);
      const c1 = await authHost.create();
      const events1: ConversationEvent[] = [];
      authHost.subscribe((e) => events1.push(e));
      await expect(
        authHost.send({ conversationId: c1.id, content: 'Hi', model: 'gpt-4o', requestId: 'a1' }),
      ).rejects.toThrow(/authentication failed \(HTTP 401\)/);
      const stored1 = await fs.readFile(path.join(chatRoot, `${c1.id}.json`), 'utf8');
      expect(stored1).not.toContain('super-secret-token-value');
      expect((await authHost.get(c1.id)).messages[1].status).toBe('error');
      expect(events1.some((e) => e.type === 'error')).toBe(true);

      vi.stubEnv('SYNOD_CHAT_URL', badJsonSrv.url);
      const badHost = new ConversationHost(chatRoot);
      const c2 = await badHost.create();
      await expect(
        badHost.send({ conversationId: c2.id, content: 'Hi', model: 'gpt-4o', requestId: 'b1' }),
      ).rejects.toThrow(/malformed JSON/);

      vi.stubEnv('SYNOD_CHAT_URL', slowSrv.url);
      const timeoutHost = new ConversationHost(chatRoot, { timeoutMs: 80 });
      const c3 = await timeoutHost.create();
      await expect(
        timeoutHost.send({ conversationId: c3.id, content: 'Hi', model: 'gpt-4o', requestId: 't1' }),
      ).rejects.toThrow(/timed out/);
    } finally {
      await Promise.all([authSrv.close(), badJsonSrv.close(), slowSrv.close()]);
    }
  });

  it('rejects unsupported providers and leaves legacy Boss sessions completely untouched', async () => {
    const providerSpy = vi.fn();
    const host = new ConversationHost(chatRoot, { provider: providerSpy });
    const boss = new BossHost(bossRoot);

    const bossAsk = await boss.request({
      action: 'ask',
      goal: 'Fix panel bug',
      models: routes,
    });
    expect(bossAsk.questions).toHaveLength(5);

    const conv = await host.create();
    for (const model of ['@codex', 'manual', 'local', '@claude']) {
      await expect(
        host.send({ conversationId: conv.id, content: 'Hello', model, requestId: `r-${model}` }),
      ).rejects.toThrow();
    }
    expect(providerSpy).not.toHaveBeenCalled();
    expect((await host.get(conv.id)).messages).toEqual([]);
  });

  it('validates Electron IPC arguments for conversation channels', () => {
    const id = '11111111-1111-4111-8111-111111111111';
    expect(validArguments('synod:conversation-list', [])).toBe(true);
    expect(validArguments('synod:conversation-create', ['/repo/path'])).toBe(true);
    expect(validArguments('synod:conversation-get', [id])).toBe(true);
    expect(validArguments('synod:conversation-get', ['bad-id'])).toBe(false);
    expect(
      validArguments('synod:conversation-send', [
        { conversationId: id, content: 'Hello', model: 'gpt-4o', requestId: 'req-1' },
      ]),
    ).toBe(true);
    expect(
      validArguments('synod:conversation-send', [
        { conversationId: id, content: 'Hello', model: '@codex', requestId: 'req-1' },
      ]),
    ).toBe(false);
    expect(validArguments('synod:conversation-rename', [id, 'Title'])).toBe(true);
    expect(validArguments('synod:conversation-rename', [id, '   '])).toBe(false);
    expect(validArguments('synod:conversation-remove', [id])).toBe(true);
  });
});
