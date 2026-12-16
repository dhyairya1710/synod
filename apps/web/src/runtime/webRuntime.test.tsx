import { StrictMode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { bootstrap, createRuntime } from './createRuntime';
import { RuntimeProvider } from './RuntimeProvider';
import { WebStatusView } from './WebStatus';
import { webRuntime, type WebTransport } from './webRuntime';

const browser = { desktop: false, demo: false };
const capabilities = {
  embeddedFrontend: true, conversation: false, workflows: false, streaming: false,
  terminal: false, fileModification: false, workspaceInspection: false,
};
const replies = {
  health: { version: 1, status: 'ok' },
  session: { version: 1, authenticated: true },
  capabilities: { version: 1, ...capabilities },
};
const transport = () => ({ read: vi.fn<WebTransport['read']>(async name => replies[name]) });
const flush = () => vi.advanceTimersByTimeAsync(0);

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('web discovery and isolation', () => {
  it('discovers the global lazily and keeps the workspace unmounted', async () => {
    const web = transport();
    const fetch = vi.fn();
    vi.stubGlobal('fetch', fetch);
    vi.stubGlobal('window', { location: { hash: '' }, synodWeb: web });
    const initial = bootstrap();
    if (initial.state !== 'web') throw Error('Missing web connection');
    const html = renderToStaticMarkup(
      <StrictMode><RuntimeProvider initial={initial}>workspace</RuntimeProvider></StrictMode>,
    );
    expect(html).toContain('Connecting to Synod');
    expect(html).not.toContain('workspace');
    expect(web.read).not.toHaveBeenCalled();
    const off = initial.session.subscribe(vi.fn());
    await flush();
    expect(web.read.mock.calls).toEqual([['health'], ['session'], ['capabilities']]);
    expect(initial.session.getSnapshot()).toEqual({ state: 'connected', capabilities });
    expect(Object.keys(initial.session).sort()).toEqual(['getSnapshot', 'retry', 'subscribe']);
    expect(fetch).not.toHaveBeenCalled();
    off();
  });

  it('distinguishes a refreshed embedded page from a standalone page', () => {
    vi.stubGlobal('window', { location: { hash: '' }, document: { querySelector: () => ({}) } });
    const missing = bootstrap();
    expect(missing).toEqual({ state: 'error', kind: 'web', reason: 'missing' });
    const markup = renderToStaticMarkup(<RuntimeProvider initial={missing}>workspace</RuntimeProvider>);
    expect(markup).toContain('new launch link');
    expect(markup).not.toMatch(/Open demo|workspace|Retry connection/);
    const standalone = createRuntime(browser);
    expect(standalone.state).toBe('unavailable');
    const standaloneHtml = renderToStaticMarkup(<RuntimeProvider initial={standalone}>workspace</RuntimeProvider>);
    expect(standaloneHtml).toContain('Local server unavailable');
    expect(standaloneHtml).not.toMatch(/Open demo|Open simulated demo|desktop app/);
  });

  it.each([null, {}, { read: 7 }, [], { get read() { throw Error('private'); } }])(
    'fails closed for invalid helper %#', web => {
      expect(createRuntime({ ...browser, web })).toEqual({ state: 'error', kind: 'web', reason: 'transport' });
    },
  );

  it('cannot grant services from advertised flags or arbitrary server fields', async () => {
    const web = transport();
    web.read.mockImplementation(async name => name === 'capabilities'
      ? { ...replies.capabilities, conversation: true, boss: {}, diagnostic: 'private' }
      : replies[name]);
    const session = webRuntime(web);
    const off = session.subscribe(vi.fn());
    await flush();
    const status = session.getSnapshot();
    expect(status).toEqual({ state: 'connected', capabilities: { ...capabilities, conversation: true } });
    const html = renderToStaticMarkup(<WebStatusView status={status} />);
    expect(html).toContain('Synod local server connected');
    expect(html).toContain('Awaiting browser support');
    expect(html).not.toMatch(/textarea|<input|private|Open demo|<button/);
    off();
  });

  it('rejects a synchronous helper and a transport with a throwing error getter', async () => {
    for (const web of [
      { read: () => replies.health },
      { read: () => Promise.reject({ get code() { throw Error('private'); } }) },
    ]) {
      const initial = createRuntime({ ...browser, web });
      if (initial.state !== 'web') throw Error('Missing transport');
      const off = initial.session.subscribe(vi.fn());
      await flush();
      expect(initial.session.getSnapshot()).toEqual({ state: 'error', reason: 'transport' });
      off();
    }
  });
});

describe('v1 validation', () => {
  it.each([
    ['health', undefined, 'malformed'],
    ['health', null, 'malformed'],
    ['health', [], 'malformed'],
    ['health', { status: 'ok' }, 'malformed'],
    ['health', { version: '1', status: 'ok' }, 'malformed'],
    ['health', { version: 1, status: 'down' }, 'malformed'],
    ['health', { ...replies.health, version: 2 }, 'version'],
    ['session', { ...replies.session, version: 2 }, 'version'],
    ['session', { version: 1 }, 'malformed'],
    ['session', { version: 1, authenticated: 'true' }, 'malformed'],
    ['session', { version: 1, authenticated: false }, 'authentication'],
    ['capabilities', { ...replies.capabilities, version: 2 }, 'version'],
    ['capabilities', { version: 1 }, 'malformed'],
  ])('rejects invalid %s payload %#', async (endpoint, payload, reason) => {
    const session = webRuntime({ read: async name => name === endpoint ? payload : replies[name] });
    const off = session.subscribe(vi.fn());
    await flush();
    expect(session.getSnapshot()).toEqual({ state: 'error', reason });
    off();
  });

  it.each(Object.keys(capabilities))('requires a boolean %s', async key => {
    const session = webRuntime({ read: async name => name === 'capabilities'
      ? { ...replies.capabilities, [key]: 'false' } : replies[name] });
    const off = session.subscribe(vi.fn());
    await flush();
    expect(session.getSnapshot()).toEqual({ state: 'error', reason: 'malformed' });
    off();
  });

  it.each(['bootstrap', 'authentication', 'malformed', 'version'])(
    'sanitizes %s failures and never retries the launch ticket', async code => {
      const web = transport();
      web.read.mockRejectedValue(Object.assign(Error('private'), { code }));
      const session = webRuntime(web);
      const off = session.subscribe(vi.fn());
      await flush();
      session.retry();
      await vi.advanceTimersByTimeAsync(60_000);
      expect(session.getSnapshot()).toEqual({ state: 'error', reason: code });
      const html = renderToStaticMarkup(<WebStatusView status={session.getSnapshot()} />);
      expect(html).toContain('synod ui');
      expect(html).not.toMatch(/private|Retry connection|Open demo/);
      expect(web.read).toHaveBeenCalledOnce();
      off();
    },
  );
});

describe('browser connection lifetime', () => {
  it('survives the StrictMode subscribe, cleanup, resubscribe sequence with one probe', async () => {
    const web = transport();
    const session = webRuntime(web);
    const obsolete = vi.fn(), current = vi.fn();
    session.subscribe(obsolete)();
    const off = session.subscribe(current);
    await flush();
    expect(web.read).toHaveBeenCalledTimes(3);
    expect(obsolete).not.toHaveBeenCalled();
    expect(current).toHaveBeenCalledOnce();
    off();
    off();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(web.read).toHaveBeenCalledTimes(3);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('ignores late completions from a disposed launch', async () => {
    const web = transport();
    let resolve!: (value: unknown) => void;
    web.read.mockReturnValueOnce(new Promise(done => { resolve = done; }));
    const session = webRuntime(web);
    const off = session.subscribe(vi.fn());
    await flush();
    off();
    const release = session.subscribe(vi.fn());
    await flush();
    resolve(replies.health);
    await flush();
    expect(web.read).toHaveBeenCalledTimes(4);
    expect(session.getSnapshot()).toEqual({ state: 'connected', capabilities });
    release();
  });

  it('times out, coalesces clicks and ignores a stale completion after retry', async () => {
    const web = transport();
    let reject!: (error: Error) => void;
    web.read.mockReturnValueOnce(new Promise((_, fail) => { reject = fail; }));
    const session = webRuntime(web);
    const off = session.subscribe(vi.fn());
    await vi.advanceTimersByTimeAsync(20_000);
    expect(session.getSnapshot().state).toBe('disconnected');
    session.retry();
    session.retry();
    expect(session.getSnapshot().state).toBe('initializing');
    await flush();
    reject(Error('private'));
    await flush();
    expect(session.getSnapshot().state).toBe('connected');
    expect(web.read).toHaveBeenCalledTimes(4);
    off();
  });

  it('stops polling on disconnection, retries the same transport and recognizes session expiry', async () => {
    const web = transport();
    const session = webRuntime(web);
    const off = session.subscribe(vi.fn());
    await flush();
    web.read.mockRejectedValueOnce(Error('sensitive network details'));
    await vi.advanceTimersByTimeAsync(60_000);
    expect(session.getSnapshot()).toEqual({ state: 'disconnected' });
    expect(web.read).toHaveBeenCalledTimes(4);
    session.retry();
    await flush();
    expect(session.getSnapshot().state).toBe('connected');
    web.read.mockRejectedValueOnce({ code: 'authentication' });
    await vi.advanceTimersByTimeAsync(10_000);
    expect(session.getSnapshot()).toEqual({ state: 'error', reason: 'authentication' });
    expect(vi.getTimerCount()).toBe(0);
    off();
  });
});
