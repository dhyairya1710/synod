import { app, BrowserWindow, ipcMain, safeStorage, dialog } from 'electron';
import path from 'path';
import fs from 'fs/promises';
import { randomUUID } from 'node:crypto';
import { fileURLToPath, pathToFileURL } from 'url';
import * as pty from 'node-pty';
import { isAppDocument } from './rendererAccess';
import type { SynodInitOptions, SynodRunOptions } from '../src/types';
import { SynodEngineManager } from './synodEngine';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

let mainWindow: BrowserWindow | null = null;

const devURL = !app.isPackaged && process.env.VITE_DEV_SERVER_URL;
const entryURL = devURL || pathToFileURL(path.join(__dirname, '../dist/index.html')).href;

function trusted(event: Electron.IpcMainEvent | Electron.IpcMainInvokeEvent) {
  return !!mainWindow && !mainWindow.isDestroyed() && event.sender === mainWindow.webContents
    && event.senderFrame === event.sender.mainFrame && isAppDocument(event.senderFrame?.url, entryURL);
}

function handle(channel: string, callback: Parameters<typeof ipcMain.handle>[1]) {
  ipcMain.handle(channel, (event, ...args) => {
    if (!trusted(event)) throw new Error('Untrusted IPC sender');
    return callback(event, ...args);
  });
}

function on(channel: string, callback: (event: Electron.IpcMainEvent, ...args: any[]) => void) {
  ipcMain.on(channel, (event, ...args) => {
    if (trusted(event)) callback(event, ...args);
  });
}

const getConfigPath = () => path.join(app.getPath('userData'), 'synod-config.json');

async function readConfig() {
  try {
    const data = await fs.readFile(getConfigPath(), 'utf-8');
    const parsed = JSON.parse(data);
    if (safeStorage.isEncryptionAvailable() && parsed.encrypted && parsed.data) {
      try {
        return JSON.parse(safeStorage.decryptString(Buffer.from(parsed.data, 'base64')));
      } catch (e) {
        console.error('Failed to decrypt config. Backing up corrupted file.', e);
        await fs.copyFile(getConfigPath(), getConfigPath() + '.bak').catch(() => {});
        return {};
      }
    }
    return parsed;
  } catch {
    return {};
  }
}

handle('get-config', async () => {
  const config = await readConfig();
  const safeConfig = { ...config };
  for (const key of Object.keys(safeConfig)) {
    if (key.endsWith('_key') && safeConfig[key]) {
      safeConfig[key] = '***';
    }
  }
  return safeConfig;
});

handle('save-config', async (_, config: any) => {
  try {
    const oldConfig = await readConfig();
    for (const key of Object.keys(config)) {
      if (key.endsWith('_key') && config[key] === '***') {
        config[key] = oldConfig[key];
      }
    }
    let outData = JSON.stringify(config, null, 2);
    if (safeStorage.isEncryptionAvailable()) {
      const encrypted = safeStorage.encryptString(outData);
      outData = JSON.stringify({ encrypted: true, data: encrypted.toString('base64') }, null, 2);
    }
    const tempPath = getConfigPath() + '.' + randomUUID() + '.tmp';
    await fs.writeFile(tempPath, outData, {mode: 0o600, flag: 'wx'});
    await fs.rename(tempPath, getConfigPath());
    return true;
  } catch (e) {
    console.error('Failed to save config', e);
    return false;
  }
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

function closeTerminals() {
  for (const terminal of terminals.values()) terminal.kill();
  terminals.clear();
}

on('terminal-create', (event, id: string, cwd?: string) => {
  if (terminals.has(id)) return;
  const shell = process.env[process.platform === 'win32' ? 'COMSPEC' : 'SHELL'] ||
    (process.platform === 'win32' ? 'powershell.exe' : 'bash');
  const sender = event.sender;
  const send = (data: string) => {
    if (!sender.isDestroyed()) sender.send('terminal-on-data', id, data);
  };
  try {
    const terminal = pty.spawn(shell, [], {
      name: 'xterm-color', cols: 80, rows: 30, cwd: cwd || app.getPath('home'), env: process.env,
    });
    terminals.set(id, terminal);
    terminal.onData(send);
    terminal.onExit(({exitCode}) => {
      if (terminals.get(id) !== terminal) return;
      terminals.delete(id);
      send(`\r\nShell exited (${exitCode}).\r\n`);
    });
  } catch (err) { send(`Could not start terminal: ${String(err)}\r\n`); }
});
on('terminal-write', (_, id: string, data: string) => terminals.get(id)?.write(data));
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
  const terminal = terminals.get(id);
  terminals.delete(id);
  terminal?.kill();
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

handle('synod:init', async (_, options: SynodInitOptions) => {
  return getSynodEngine().initRun(options);
});

handle('synod:approve', async (_, stepId: string, runId?: string) => {
  return getSynodEngine().approveStep(stepId, runId);
});

handle('synod:fix', async (_, stepId: string, reason: string, runId?: string) => {
  return getSynodEngine().fixStep(stepId, reason, runId);
});

handle('synod:start-run', (event, options: SynodRunOptions) => {
  const sender = event.sender;
  return getSynodEngine().startRun(options, {
    onEvent: (streamId, engineEvent) => {
      if (!sender.isDestroyed()) {
        sender.send('synod:event', { streamId, event: engineEvent });
      }
    },
    onStreamEnd: (streamId, exitCode, error) => {
      if (!sender.isDestroyed()) {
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
    backgroundColor: '#090a0d',
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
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
    closeTerminals();
    void synodEngineInstance?.cancelAll();
  };
  contents.on('did-start-navigation', event => {
    if (event.isMainFrame && !event.isSameDocument && isAppDocument(event.url, entryURL)) releaseRenderer();
  });
  contents.on('render-process-gone', releaseRenderer);
  mainWindow.on('closed', () => {
    mainWindow = null;
    releaseRenderer();
  });
  void mainWindow.loadURL(entryURL).catch(err => console.error('Could not load workspace', err));
  if (devURL) contents.openDevTools();
}

app.commandLine.appendSwitch('enable-gpu-rasterization');
app.commandLine.appendSwitch('enable-zero-copy');

app.whenReady().then(createWindow);

let waitingToQuit = false;
app.on('before-quit', event => {
  if (!synodEngineInstance?.activeRunCount()) return;
  event.preventDefault();
  if (waitingToQuit) return;
  waitingToQuit = true;
  void synodEngineInstance.cancelAll().then(() => {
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
