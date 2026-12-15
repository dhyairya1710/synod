import { beforeAll, describe, expect, it, vi } from 'vitest';
import { EventEmitter } from 'node:events';
import { SynodEngineManager } from './synodEngine';
import { homedir } from 'node:os';
import path from 'node:path';
import { isAppDocument } from './rendererAccess';

const { handlers, listeners, spawnPty, getWindow, app } = vi.hoisted(() => ({
  handlers: new Map(), listeners: new Map(), spawnPty: vi.fn(), getWindow: vi.fn(), app: {on: vi.fn(), quit: vi.fn()},
}));

vi.mock('node-pty', () => ({ spawn: spawnPty }));
vi.mock('electron', () => ({
  app: { ...app, isPackaged: true, commandLine: { appendSwitch: vi.fn() }, whenReady: () => Promise.resolve() },
  ipcMain: { handle: (channel: string, cb: unknown) => handlers.set(channel, cb), on: (channel: string, cb: unknown) => listeners.set(channel, cb) },
  safeStorage: {}, dialog: {},
  BrowserWindow: class extends EventEmitter {
    webContents = Object.assign(new EventEmitter(), {
      mainFrame: {url: ''}, setWindowOpenHandler: vi.fn(), send: vi.fn(), isDestroyed: () => false,
    });
    constructor() { super(); getWindow.mockReturnValue(this); }
    isDestroyed() { return false; }
    loadURL(url: string) { this.webContents.mainFrame.url = url; return Promise.resolve(); }
  },
}));

describe('privileged renderer IPC', () => {
  beforeAll(async () => { await import('./main'); });
  it('reports only a valid server origin during setup without making a request', async () => {
    const { webContents: sender } = getWindow();
    const origin = () => handlers.get('model-origin')({ sender, senderFrame: sender.mainFrame });
    const fetch = vi.fn();
    vi.stubGlobal('fetch', fetch);
    try {
      vi.stubEnv('SYNOD_CHAT_URL', 'https://example.com/v1/chat?token=private');
      expect(await origin()).toBe('https://example.com');
      for (const url of ['http://example.com', 'https://secret@example.com', 'invalid']) {
        vi.stubEnv('SYNOD_CHAT_URL', url);
        expect(await origin()).toBe('Invalid SYNOD_CHAT_URL');
      }
      expect(fetch).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
      vi.unstubAllEnvs();
    }
  });
  it('requires the owning main frame and the exact entry document', () => {
    const { webContents: sender } = getWindow();
    expect(isAppDocument(sender.mainFrame.url + '#details', sender.mainFrame.url)).toBe(true);
    expect(isAppDocument('file:///another/document', sender.mainFrame.url)).toBe(false);
    expect(() => handlers.get('get-config')({ sender, senderFrame: {url: sender.mainFrame.url} })).toThrow('Untrusted');
    expect(handlers.has('execute-agent-command')).toBe(false);
    expect(handlers.has('read-workspace-file')).toBe(false);
    const event = { url: 'about:blank', isMainFrame: true, preventDefault: vi.fn() };
    sender.emit('will-frame-navigate', event);
    expect(event.preventDefault).toHaveBeenCalledOnce();
    expect(sender.setWindowOpenHandler.mock.calls[0][0]()).toEqual({action: 'deny'});
  });
  it('releases a terminal on document reload and tolerates resize racing shell exit', () => {
    const sender = getWindow().webContents;
    const event = { sender, senderFrame: sender.mainFrame };
    const terminal = {kill: vi.fn(), onData: vi.fn(), onExit: vi.fn(), resize: vi.fn(() => { throw Error('PTY closed'); })};
    spawnPty.mockReturnValueOnce(terminal);
    listeners.get('terminal-create')(event, 'reload', '/workspace');
    expect(spawnPty.mock.calls.at(-1)?.[2].useConptyDll).toBe(process.platform === 'win32');
    const warning = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      expect(() => listeners.get('terminal-resize')(event, 'reload', 80, 24)).not.toThrow();
      expect(warning).toHaveBeenCalledOnce();
    } finally { warning.mockRestore(); }
    sender.emit('did-start-navigation', {isMainFrame: true, isSameDocument: true, url: sender.mainFrame.url});
    expect(terminal.kill).not.toHaveBeenCalled();
    sender.emit('did-start-navigation', {isMainFrame: true, isSameDocument: false, url: sender.mainFrame.url});
    expect(terminal.kill).toHaveBeenCalledOnce();
    terminal.onExit.mock.calls[0][0]({exitCode: 0});
  });
  it('rejects invalid inputs before invoking a child or PTY', async () => {
    const sender = getWindow().webContents;
    const event = {sender, senderFrame: sender.mainFrame};
    const init = vi.spyOn(SynodEngineManager.prototype, 'initRun').mockRejectedValue(Error('invoked'));
    try {
      for (const args of [{ goal:'run', dbPath:'other.db' }, {goal:' ', runner:'unknown'}, {goal:'ok', maxRetries:-1}, {goal:'ok', repo:'   '}]) {
        await expect(async () => handlers.get('synod:init')(event, args)).rejects.toThrow('Invalid');
      }
      expect(init).not.toHaveBeenCalled();
    } finally { init.mockRestore(); }
    const count = spawnPty.mock.calls.length;
    listeners.get('terminal-create')(event, 42, {});
    expect(spawnPty.mock.calls).toHaveLength(count);
    spawnPty.mockReturnValueOnce({kill: vi.fn(), onData: vi.fn(), onExit: vi.fn()});
    listeners.get('terminal-create')(event, 'home', '~/project');
    expect(spawnPty.mock.calls.at(-1)?.[2].cwd).toBe(path.join(homedir(), 'project'));
    spawnPty.mock.results.at(-1)?.value.onExit.mock.calls[0][0]({exitCode: 0});
  });

  it('waits for old child close across repeated reload before listing', async () => {
    const sender = getWindow().webContents;
    const event = {sender, senderFrame: sender.mainFrame};
    const list = vi.spyOn(SynodEngineManager.prototype,'listRuns').mockResolvedValue([]);
    let release!: () => void;
    const wait = new Promise<void>(resolve => { release = resolve; });
    const cancel = vi.spyOn(SynodEngineManager.prototype,'cancelAll').mockImplementationOnce(() => wait).mockResolvedValue(undefined);
    try {
      await handlers.get('synod:list-runs')(event);
      list.mockClear();
      for (let i=0;i<2;i++) sender.emit('did-start-navigation', {isMainFrame:true, isSameDocument:false,url:sender.mainFrame.url});
      const pending = handlers.get('synod:list-runs')(event);
      await new Promise(resolve => setTimeout(resolve, 0));
      expect(list).not.toHaveBeenCalled();
      release();
      await pending;
      expect(list).toHaveBeenCalledOnce();
    } finally { release(); list.mockRestore(); cancel.mockRestore(); }
  });

  it('reports spawn failures, removes exited shells and kills live shells on window close', async () => {
    const win = getWindow();
    const sender = win.webContents;
    const event = { sender, senderFrame: sender.mainFrame };
    const exited = { kill: vi.fn(), onData: vi.fn(), onExit: vi.fn() };
    const live = { kill: vi.fn(), onData: vi.fn(), onExit: vi.fn() };
    spawnPty.mockImplementationOnce(() => { throw Error('invalid cwd'); })
      .mockReturnValueOnce(exited).mockReturnValueOnce(live);
    listeners.get('terminal-create')(event, 'failed', '/missing');
    expect(sender.send).toHaveBeenCalledWith('terminal-on-data', 'failed', expect.stringContaining('invalid cwd'));
    listeners.get('terminal-create')(event, 'shell', '/workspace');
    exited.onExit.mock.calls[0][0]({exitCode: 0});
    listeners.get('terminal-create')(event, 'shell', '/workspace');
    win.emit('closed');
    expect(live.kill).toHaveBeenCalledOnce();
    expect(exited.kill).not.toHaveBeenCalled();
    const beforeQuit = app.on.mock.calls.find(([name]) => name === 'before-quit')![1];
    const preventDefault = vi.fn();
    beforeQuit({ preventDefault });
    expect(preventDefault).toHaveBeenCalledOnce();
    expect(app.quit).not.toHaveBeenCalled();
    live.onExit.mock.calls[0][0]({exitCode: 0});
    await vi.waitFor(() => expect(app.quit).toHaveBeenCalledOnce());
  });
});
