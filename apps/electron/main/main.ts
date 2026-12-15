import { app, BrowserWindow, ipcMain, safeStorage, dialog } from 'electron';
import path from 'path';
import { installedAgents } from './agents';
import { modelEndpoint } from './bossMemory';
import { BossHost } from './boss';
import { ConversationHost } from './conversationHost';
import { WorkspaceConfig } from './config';
import { terminalDirectory, validArguments } from './validation';
import { fileURLToPath, pathToFileURL } from 'url';
import * as pty from 'node-pty';
import { isAppDocument } from './rendererAccess';
import type { SynodRunOptions } from '@synod/shared/types/workflow';
import { SynodEngineManager } from './synodEngine';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

let mainWindow: BrowserWindow | null = null;

const devURL = !app.isPackaged && process.env.VITE_DEV_SERVER_URL;
const entryURL = devURL || pathToFileURL(path.join(__dirname, 'renderer/index.html')).href;

function trusted(event: Electron.IpcMainEvent | Electron.IpcMainInvokeEvent) {
  return !!mainWindow && !mainWindow.isDestroyed() && event.sender === mainWindow.webContents
    && event.senderFrame === event.sender.mainFrame && isAppDocument(event.senderFrame?.url, entryURL);
}

let generation = 0;
let drain = Promise.resolve();
const pending = new Set<Promise<unknown>>();

function handle(channel: string, callback: Parameters<typeof ipcMain.handle>[1]) {
  ipcMain.handle(channel, (event, ...args) => {
    if (!trusted(event)) throw new Error('Untrusted IPC sender');
    if (!validArguments(channel,args)) throw Error('Invalid IPC arguments');
    const source = generation;
    const operation = drain.then(() => {
      if (source !== generation || !trusted(event)) throw Error('Renderer reloaded');
      return callback(event,...args);
    });
    if (channel.startsWith('synod:') || channel === 'save-config') {
      pending.add(operation);
      const remove = () => pending.delete(operation);
      void operation.then(remove,remove);
    }
    return operation;
  });
}

function on<T extends unknown[]>(channel: string, callback: (event: Electron.IpcMainEvent, ...args: T) => void) {
  ipcMain.on(channel, (event, ...args) => {
    if (trusted(event) && validArguments(channel, args)) callback(event, ...args as T);
  });
}

let boss: BossHost | undefined;
const bossHost=()=>boss??=new BossHost(path.join(app.getPath('userData'),'boss'));
handle('synod:boss',(_,input)=>bossHost().request(input));
handle('synod:boss-list',()=>bossHost().list());
handle('synod:boss-stop',()=>boss?.stop());

let chat: ConversationHost | undefined;
let unsubscribeChat: (() => void) | undefined;
function conversation(event: Electron.IpcMainInvokeEvent) {
  if (!chat) {
    if (!app.requestSingleInstanceLock()) {
      throw Error('Conversation history is open in another Synod instance.');
    }
    chat = new ConversationHost(path.join(app.getPath('userData'), 'conversations'));
  }
  const source = generation;
  unsubscribeChat ??= chat.subscribe(payload => {
    if (source === generation && trusted(event)) event.sender.send('synod:conversation-event', payload);
  });
  return chat;
}

handle('synod:conversation-list', event => conversation(event).list());
handle('synod:conversation-create', (event, workspace) => conversation(event).create(workspace));
handle('synod:conversation-get', (event, id) => conversation(event).get(id));
handle('synod:conversation-send', (event, input) => conversation(event).send(input));
handle('synod:conversation-stop', (event, id) => conversation(event).stop(id));
handle('synod:conversation-rename', (event, id, title) => conversation(event).rename(id, title));
handle('synod:conversation-remove', (event, id) => conversation(event).remove(id));

let config: WorkspaceConfig | undefined;
function workspaceConfig() {
  return config ??= new WorkspaceConfig(path.join(app.getPath('userData'),'synod-config.json'),safeStorage);
}
handle('installed-agents', () => installedAgents());
handle('model-origin', () => {
  try {
    return modelEndpoint().origin;
  } catch {return 'Invalid SYNOD_CHAT_URL';}
});
handle('get-config', () => workspaceConfig().read());
handle('save-config', async (_, value: unknown) => {
  await workspaceConfig().save(value);
  return true;
});

handle('open-project-folder', async (event) => {
  const win = BrowserWindow.fromWebContents(event.sender);
  if (!win) return null;
  const result = await dialog.showOpenDialog(win, {
    properties: ['openDirectory'],
    title: 'Select Project Directory'
  });
  if (result.canceled || result.filePaths.length === 0) {
    return null;
  }
  return result.filePaths[0];
});

const terminals = new Map<string, pty.IPty>();

// Native PTY callbacks must finish before Electron tears down the Node runtime.
const stopping = new Map<pty.IPty, { done: Promise<void>; finish: () => void }>();

function stopTerminal(id: string) {
  const terminal = terminals.get(id);
  if (!terminal) return;
  terminals.delete(id);
  let resolveExit!: () => void;
  const done = new Promise<void>(resolve => { resolveExit = resolve; });
  const finish = () => {
    clearTimeout(timer);
    stopping.delete(terminal);
    resolveExit();
  };
  const timer = setTimeout(finish, 2000);
  stopping.set(terminal, { done, finish });
  try { terminal.kill(); } catch { finish(); }
}

function closeTerminals() {
  for (const id of terminals.keys()) stopTerminal(id);
}

on('terminal-create', (event, id: string, cwd?: string) => {
  if (terminals.has(id)) return;
  const shell = process.env[process.platform === 'win32' ? 'COMSPEC' : 'SHELL'] ||
    (process.platform === 'win32' ? 'powershell.exe' : 'bash');
  const sender = event.sender;
  const source = generation;
  const send = (data: string) => {
    if (source === generation && !sender.isDestroyed()) sender.send('terminal-on-data', id, data);
  };
  try {
    const terminal = pty.spawn(shell, [], {
      // Use node-pty's bundled ConPTY so closing a session needs no AttachConsole helper.
      useConptyDll: process.platform === 'win32',
      name: 'xterm-color', cols: 80, rows: 30, cwd: terminalDirectory(cwd), env: process.env,
    });
    terminals.set(id, terminal);
    terminal.onData(data => { if (terminals.get(id) === terminal) send(data); });
    terminal.onExit(({exitCode}) => {
      stopping.get(terminal)?.finish();
      if (terminals.get(id) !== terminal) return;
      terminals.delete(id);
      send(`\r\nShell exited (${exitCode}).\r\n`);
    });
  } catch (err) { send(`Could not start terminal: ${String(err)}\r\n`); }
});
on('terminal-write', (_, id: string, data: string) => {
  try { terminals.get(id)?.write(data); } catch { /* already closed */ }
});
on('terminal-resize', (_, id: string, cols: number, rows: number) => {
  if (!Number.isInteger(cols) || !Number.isInteger(rows) || cols < 1 || rows < 1) return;
  try {
    terminals.get(id)?.resize(cols, rows);
  } catch (error) {
    // The OS can close the PTY before node-pty dispatches its exit callback.
    console.warn('Could not resize terminal', error);
  }
});
on('terminal-kill', (_, id: string) => {
  stopTerminal(id);
});

handle('window-minimize', () => {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.minimize();
    return "Success: Minimized";
  }
  return "Error: Window not found";
});

handle('window-maximize', () => {
  if (mainWindow && !mainWindow.isDestroyed()) {
    if (mainWindow.isMaximized()) {
      mainWindow.unmaximize();
      return "Success: Unmaximized";
    } else {
      mainWindow.maximize();
      return "Success: Maximized";
    }
  }
  return "Error: Window not found";
});

handle('window-close', () => {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.close();
  }
  if (process.platform !== 'darwin') {
    app.quit();
  }
  return "Success: Closed";
});

let synodEngineInstance: SynodEngineManager | null = null;

function getSynodEngine(): SynodEngineManager {
  if (!synodEngineInstance) {
    synodEngineInstance = new SynodEngineManager({
      searchRoots: app.isPackaged ? [] : [app.getAppPath(), path.resolve(__dirname, '..')],
      resourcesPath: app.isPackaged ? process.resourcesPath : undefined,
    });
  }
  return synodEngineInstance;
}

handle('synod:list-runs', async (_, limit?: number) => {
  return getSynodEngine().listRuns(limit);
});

handle('synod:status', async (_, runId?: string) => {
  return getSynodEngine().getStatus(runId);
});

// Keep historical runs readable without exposing an ungated task creation path.
handle('synod:init', () => {
  throw Error('Create new tasks through the Boss interview.');
});

handle('synod:approve', async (_, stepId: string, runId?: string) => {
  return getSynodEngine().approveStep(stepId, runId);
});

handle('synod:fix', async (_, stepId: string, reason: string, runId?: string) => {
  return getSynodEngine().fixStep(stepId, reason, runId);
});

handle('synod:steer', (_, stepId:string, directive:string, runId?:string) =>
  getSynodEngine().steerStep(stepId,directive,runId));

handle('synod:start-run', (event, options: SynodRunOptions) => {
  const sender = event.sender;
  const source = generation;
  return getSynodEngine().startRun(options, {
    onEvent: (streamId, engineEvent) => {
      if (source === generation && !sender.isDestroyed()) {
        sender.send('synod:event', { streamId, event: engineEvent });
      }
    },
    onStreamEnd: (streamId, exitCode, error) => {
      if (source === generation && !sender.isDestroyed()) {
        sender.send('synod:stream-end', { streamId, exitCode, error });
      }
    },
  });
});

handle('synod:cancel-run', (_, streamId: string) => {
  return getSynodEngine().cancel(streamId);
});

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1440,
    height: 900,
    frame: false,
    backgroundColor: '#000000',
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      sandbox: true,
      nodeIntegration: false,
      contextIsolation: true,
    },
  });

  const contents = mainWindow.webContents;
  contents.setWindowOpenHandler(() => ({ action: 'deny' }));
  contents.on('will-frame-navigate', event => {
    if (!event.isMainFrame || !isAppDocument(event.url, entryURL)) event.preventDefault();
  });
  contents.on('will-redirect', event => {
    if (!isAppDocument(event.url, entryURL)) event.preventDefault();
  });
  const releaseRenderer = () => {
    generation++;
    unsubscribeChat?.();
    unsubscribeChat = undefined;
    const stoppingChat = chat?.stopAll();
    boss?.stop();
    closeTerminals();
    const closing = synodEngineInstance?.cancelAll();
    drain = Promise.all([drain, closing, stoppingChat, Promise.allSettled([...pending])]).then(() => {});
  };
  contents.on('did-start-navigation', event => {
    if (event.isMainFrame && !event.isSameDocument && isAppDocument(event.url, entryURL)) releaseRenderer();
  });
  contents.on('render-process-gone', releaseRenderer);
  mainWindow.on('closed', () => {
    mainWindow = null;
    releaseRenderer();
  });
  void mainWindow.loadURL(new URL('#synod-desktop', entryURL).href).catch(err => console.error('Could not load workspace', err));

}

app.whenReady().then(createWindow);

let waitingToQuit = false;
app.on('before-quit', event => {
  if (!synodEngineInstance?.activeRunCount() && !terminals.size && !stopping.size && !chat?.generating) return;
  event.preventDefault();
  if (waitingToQuit) return;
  waitingToQuit = true;
  closeTerminals();
  void Promise.all([synodEngineInstance?.cancelAll(), chat?.stopAll(),
    ...Array.from(stopping.values(), t => t.done)]).then(() => {
    waitingToQuit = false;
    app.quit();
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit();
  }
});

app.on('activate', () => {
  if (BrowserWindow.getAllWindows().length === 0) {
    createWindow();
  }
});
