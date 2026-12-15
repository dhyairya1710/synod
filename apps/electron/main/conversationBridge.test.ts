import { EventEmitter } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, it, vi } from 'vitest';
import type { Conversation, ConversationEvent } from '@synod/shared/conversation/types';

const { handlers, lock, location, windowRef } = vi.hoisted(() => ({
  handlers: new Map<string, (...args: unknown[]) => Promise<unknown>>(),
  lock: vi.fn(() => true),
  location: vi.fn<() => string>(),
  windowRef: vi.fn(),
}));

vi.mock('node-pty', () => ({ spawn: vi.fn() }));
vi.mock('electron', () => ({
  app: {
    isPackaged: true, whenReady: () => Promise.resolve(), on: vi.fn(),
    requestSingleInstanceLock: lock, getPath: location,
  },
  ipcMain: { handle: (channel: string, fn: () => Promise<unknown>) => handlers.set(channel, fn), on: vi.fn() },
  safeStorage: {}, dialog: {},
  BrowserWindow: class extends EventEmitter {
    webContents = Object.assign(new EventEmitter(), {
      mainFrame: { url: '' }, setWindowOpenHandler: vi.fn(), send: vi.fn(), isDestroyed: () => false,
    });
    constructor() { super(); windowRef.mockReturnValue(this); }
    isDestroyed() { return false; }
    async loadURL(url: string) { this.webContents.mainFrame.url = url; }
  },
}));

it('gates chat on the owning frame and profile, then drains a live stream before reload', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'synod-chat-bridge-'));
  location.mockReturnValue(root);
  const cancelled = vi.fn();
  vi.stubEnv('SYNOD_CHAT_URL', 'http://127.0.0.1:1');
  vi.stubEnv('SYNOD_CHAT_KEY', '');
  vi.stubGlobal('fetch', async () => new Response(new ReadableStream({
    start(controller) {
      controller.enqueue(new TextEncoder().encode('data: {"choices":[{"delta":{"content":"first"}}]}\n\n'));
    },
    cancel: cancelled,
  }), { headers: { 'Content-Type': 'text/event-stream' } }));
  try {
    await import('./main');
    const sender = windowRef().webContents;
    const event = { sender, senderFrame: sender.mainFrame };
    const create = handlers.get('synod:conversation-create')!;
    expect(() => create({ sender, senderFrame: { ...sender.mainFrame } })).toThrow('Untrusted');
    expect(() => create(event, { workspace: 'bad' })).toThrow('Invalid IPC');
    expect(lock).not.toHaveBeenCalled();
    lock.mockReturnValueOnce(false);
    await expect(create(event)).rejects.toThrow('another Synod instance');
    const { id } = await create(event) as Conversation;
    const running = handlers.get('synod:conversation-send')!(event, {
      conversationId: id, model: 'test', content: 'hello', requestId: 'bridge',
    });
    await vi.waitFor(() => expect(sender.send).toHaveBeenCalledWith(
      'synod:conversation-event', expect.objectContaining({ type: 'delta', conversationId: id }),
    ));
    const count = sender.send.mock.calls.length;
    sender.emit('did-start-navigation', { isMainFrame: true, isSameDocument: false, url: sender.mainFrame.url });
    const read = handlers.get('synod:conversation-get')!(event, id);
    expect((await running as Conversation).messages[1].status).toBe('stopped');
    expect((await read as Conversation).messages[1]).toMatchObject({ status: 'stopped', content: 'first' });
    expect(cancelled).toHaveBeenCalledOnce();
    expect(sender.send.mock.calls).toHaveLength(count);
    expect(sender.send.mock.calls.map(([, e]: [string, ConversationEvent]) => e.type))
      .toEqual(['message', 'message', 'delta']);
  } finally {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    await rm(root, { recursive: true, force: true });
  }
});
