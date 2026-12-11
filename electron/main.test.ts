import { beforeAll, describe, expect, it, vi } from 'vitest';
import { EventEmitter } from 'node:events';
import { isAppDocument } from './rendererAccess';

const { handlers, listeners, spawnPty, getWindow } = vi.hoisted(() => ({
  handlers: new Map(), listeners: new Map(), spawnPty: vi.fn(), getWindow: vi.fn(),
}));

vi.mock('node-pty', () => ({ spawn: spawnPty }));
vi.mock('electron', () => ({
  app: { isPackaged: true, commandLine: { appendSwitch: vi.fn() }, whenReady: () => Promise.resolve(), on: vi.fn() },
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
    const warning = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      expect(() => listeners.get('terminal-resize')(event, 'reload', 80, 24)).not.toThrow();
      expect(warning).toHaveBeenCalledOnce();
    } finally { warning.mockRestore(); }
    sender.emit('did-start-navigation', {isMainFrame: true, isSameDocument: true, url: sender.mainFrame.url});
    expect(terminal.kill).not.toHaveBeenCalled();
    sender.emit('did-start-navigation', {isMainFrame: true, isSameDocument: false, url: sender.mainFrame.url});
    expect(terminal.kill).toHaveBeenCalledOnce();
  });
  it('reports spawn failures, removes exited shells and kills live shells on window close', () => {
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
  });
});
