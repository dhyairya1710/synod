import { createServer } from 'node:http';
import { once } from 'node:events';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ConversationHost } from './conversationHost';
import { createConversationProvider } from './conversationProvider';
import { validArguments } from './validation';
import type { ConversationEvent } from '@synod/shared/conversation/types';

const key = 'fixture-key-never-in-transcript';
const model = 'org/chat:small';
const prompt = 'Would this work? 你好';
const sse = { 'Content-Type': 'text/event-stream; charset=utf-8' };
const chunk = (content: string) => 'data: ' + JSON.stringify({ choices: [{ delta: { content } }] }) + '\r\n\r\n';
let dir: string;
let host: ConversationHost;
let events: ConversationEvent[];
beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'synod-provider-'));
  host = new ConversationHost(dir);
  events = [];
  host.subscribe(event => events.push(event));
  vi.stubEnv('SYNOD_CHAT_KEY', key);
  vi.stubEnv('SYNOD_CHAT_URL', 'http://127.0.0.1:1/v1/chat/completions');
  vi.stubEnv('SYNOD_CHAT_STREAM', '1');
});
afterEach(async () => {
  await host.stopAll();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  await rm(dir, { recursive: true, force: true });
});

function send(conversationId: string, requestId = 'first') {
  return host.send({ conversationId, content: prompt, requestId, model });
}

it('uses the real HTTP adapter with isolated role history and authenticates only in headers', async () => {
  const bodies: string[] = [];
  const auth: (string | undefined)[] = [];
  const server = createServer(async (req, res) => {
    let body = '';
    for await (const bytes of req) body += bytes;
    bodies.push(body);
    auth.push(req.headers.authorization);
    if (bodies.length === 1) {
      res.writeHead(200, sse);
      res.write(': keepalive\r\n\r\n' + chunk('Hello ') + chunk('🌱'));
      res.end('data: [DONE]\r\n\r\n');
    } else {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ choices: [{ message: { content: 'second' } }] }));
    }
  });
  server.listen(0, '127.0.0.1');
  try {
    await once(server, 'listening');
    const address = server.address();
    if (!address || typeof address === 'string') throw Error('Missing loopback address');
    vi.stubEnv('SYNOD_CHAT_URL', 'http://127.0.0.1:' + address.port + '/v1/chat/completions');
    const { id } = await host.create('workspace-private');
    const first = await send(id);
    const answer = first.messages[1];
    expect(answer.content).toBe('Hello 🌱');
    expect(events).toMatchObject([
      { type: 'message', message: { role: 'user', status: 'complete' } },
      { type: 'message', message: { id: answer.id, status: 'streaming', content: '' } },
      { type: 'delta', conversationId: id, messageId: answer.id, text: 'Hello ' },
      { type: 'delta', conversationId: id, messageId: answer.id, text: '🌱' },
      { type: 'message', message: answer },
    ]);
    events.length = 0;
    vi.stubEnv('SYNOD_CHAT_STREAM', '0');
    await send(id, 'next');
    expect(events.map(e => e.type)).toEqual(['message', 'message', 'message']);
    expect(auth).toEqual(['Bearer ' + key, 'Bearer ' + key]);
    expect(JSON.parse(bodies[0])).toMatchObject({ model, stream: true });
    expect(JSON.parse(bodies[1])).toEqual({
      model, stream: false, max_tokens: expect.any(Number),
      messages: [
        { role: 'system', content: expect.stringContaining('Boss') },
        { role: 'user', content: prompt },
        { role: 'assistant', content: 'Hello 🌱' },
        { role: 'user', content: prompt },
      ],
    });
    expect(bodies.join('')).not.toContain('workspace-private');
    expect(bodies.join('')).not.toContain(key);
    expect(await readFile(path.join(dir, id + '.json'), 'utf8')).not.toContain(key);
  } finally {
    server.closeAllConnections();
    server.close();
  }
});

it('decodes split UTF-8 and SSE delimiters without duplicating the final content', async () => {
  const bytes = new TextEncoder().encode(chunk('🔬 हिन्दी') + 'data: [DONE]');
  const stream = new ReadableStream({
    start(controller) {
      for (const byte of bytes) controller.enqueue(Uint8Array.of(byte));
      controller.close();
    },
  });
  vi.stubGlobal('fetch', async () => new Response(stream, { headers: sse }));
  const result = await send((await host.create()).id);
  expect(result.messages[1].content).toBe('🔬 हिन्दी');
  expect(events.filter(e => e.type === 'delta')).toHaveLength(1);
});

it.each([
  [401, key, /authentication/],
  [503, key, /HTTP 503/],
  [200, 'malformed', /malformed/],
  [200, '{"choices":[]}', /empty/],
  [200, '{"choices":[{"message":{"content":"act","tool_calls":[{}]}}]}', /Invalid/],
  [200, JSON.stringify({ choices: [{ message: { content: 'a'.repeat(500_001) } }] }), /oversized/],
] as const)('rejects invalid HTTP replies (%s) without exposing server details', async (status, body, reason) => {
  vi.stubGlobal('fetch', async () => new Response(body, { status }));
  const { id } = await host.create();
  await expect(send(id)).rejects.toThrow(reason);
  expect((await host.get(id)).messages[1].status).toBe('error');
  expect(events.at(-1)?.type).toBe('error');
  expect(JSON.stringify(events)).not.toContain(key);
});

it.each(['', 'data: broken\n\n', 'data: {"error":{"message":"sensitive"}}\n\n'])(
  'keeps partial text on interrupted or malformed SSE (%s)', async tail => {
    vi.stubGlobal('fetch', async () => new Response(chunk('partial') + tail, { headers: sse }));
    const { id } = await host.create();
    await expect(send(id)).rejects.toThrow();
    expect((await host.get(id)).messages[1]).toMatchObject({ status: 'error', content: 'partial' });
    expect(JSON.stringify(events)).not.toContain('sensitive');
  },
);

it('times out a stalled response body and cancels its reader', async () => {
  const cancel = vi.fn();
  vi.stubGlobal('fetch', async () => new Response(new ReadableStream({ cancel }), { headers: sse }));
  const provider = createConversationProvider(25);
  await expect(provider({ model, messages: [], signal: new AbortController().signal, onDelta: vi.fn() }))
    .rejects.toThrow('timed out');
  expect(cancel).toHaveBeenCalledOnce();
});

it('rejects invalid IPC payloads and unsupported providers before I/O', async () => {
  const fetch = vi.fn();
  vi.stubGlobal('fetch', fetch);
  const { id } = await host.create();
  const valid = { conversationId: id, content: prompt, requestId: 'req-1', model };
  expect(validArguments('synod:conversation-send', [valid])).toBe(true);
  for (const bad of [{ model: 'bad name' }, { model: '@codex' }, { model: 'manual' },
    { content: 'a'.repeat(65_537) }, { content: ' ' }, { conversationId: '../secret' },
    { requestId: '' }, { tools: [] }, { apiKey: key }]) {
    expect(validArguments('synod:conversation-send', [{ ...valid, ...bad }])).toBe(false);
  }
  expect(validArguments('synod:conversation-rename', [id, ''])).toBe(false);
  expect(validArguments('synod:conversation-remove', ['../'])).toBe(false);
  for (const route of ['@codex', 'manual', 'local', '@cursor']) {
    await expect(host.send({ ...valid, model: route })).rejects.toThrow();
  }
  expect((await host.get(id)).messages).toEqual([]);
  expect(fetch).not.toHaveBeenCalled();
});
