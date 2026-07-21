import { app, BrowserWindow, ipcMain, safeStorage } from 'electron';
import path from 'path';
import fs from 'fs/promises';
import { execFile } from 'child_process';
import { fileURLToPath } from 'url';
import * as pty from 'node-pty';
import os from 'os';

async function fetchWithRetry(url: string, options: RequestInit, maxRetries = 2): Promise<Response> {
  let attempt = 0;
  while (attempt <= maxRetries) {
    try {
      const res = await fetch(url, options);
      if (res.ok || res.status < 500 && res.status !== 429) {
        return res;
      }
      if (attempt === maxRetries) return res;
    } catch (error) {
      if (attempt === maxRetries) throw error;
    }
    const backoff = Math.pow(2, attempt) * 500;
    await new Promise(r => setTimeout(r, backoff));
    attempt++;
  }
  throw new Error("fetchWithRetry failed");
}

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

let mainWindow: BrowserWindow | null = null;

const getConfigPath = () => path.join(app.getPath('userData'), 'synod-config.json');

async function readConfig() {
  try {
    const data = await fs.readFile(getConfigPath(), 'utf-8');
    const parsed = JSON.parse(data);
    if (safeStorage.isEncryptionAvailable() && parsed.encrypted && parsed.data) {
      return JSON.parse(safeStorage.decryptString(Buffer.from(parsed.data, 'base64')));
    }
    return parsed;
  } catch {
    return {};
  }
}

ipcMain.handle('get-config', async () => {
  const config = await readConfig();
  const safeConfig = { ...config };
  for (const key of Object.keys(safeConfig)) {
    if (key.endsWith('_key') && safeConfig[key]) {
      safeConfig[key] = '***';
    }
  }
  return safeConfig;
});

ipcMain.handle('save-config', async (_, config: any) => {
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
    await fs.writeFile(getConfigPath(), outData, 'utf-8');
    return true;
  } catch {
    return false;
  }
});

const getThreadsPath = () => path.join(app.getPath('userData'), 'synod-threads.json');

ipcMain.handle('get-threads', async () => {
  try {
    const data = await fs.readFile(getThreadsPath(), 'utf-8');
    const parsed = JSON.parse(data);
    if (safeStorage.isEncryptionAvailable() && parsed.encrypted && parsed.data) {
      return JSON.parse(safeStorage.decryptString(Buffer.from(parsed.data, 'base64')));
    }
    return parsed;
  } catch {
    return [];
  }
});

ipcMain.handle('save-threads', async (_, threads: any) => {
  try {
    let outData = JSON.stringify(threads, null, 2);
    if (safeStorage.isEncryptionAvailable()) {
      const encrypted = safeStorage.encryptString(outData);
      outData = JSON.stringify({ encrypted: true, data: encrypted.toString('base64') }, null, 2);
    }
    await fs.writeFile(getThreadsPath(), outData, 'utf-8');
    return true;
  } catch {
    return false;
  }
});

ipcMain.handle('scan-tools', async () => {
  const tools = ['ollama', 'cursor', 'codex', 'opencode', 'zcode', 'hermes'];
  return new Promise((resolve) => {
    const cmd = process.platform === 'win32' ? 'where.exe' : 'which';
    execFile(cmd, tools, (error, stdout) => {
      const paths = stdout.split('\n').map(p => p.trim()).filter(p => p);
      const results: Record<string, string> = {};
      
      for (const tool of tools) {
        // Find the first path that ends with the tool name (ignoring .exe or .cmd)
        const matchedPath = paths.find(p => p.toLowerCase().includes(`\\${tool}.`) || p.toLowerCase().endsWith(`\\${tool}`));
        if (matchedPath) {
          results[tool] = matchedPath;
        }
      }
      resolve(results);
    });
  });
});

ipcMain.handle('check-tool', async (_, command: string, isHttp: boolean) => {
  if (isHttp) {
    try {
      const res = await fetch(command);
      return res.ok;
    } catch {
      return false;
    }
  }
  
  return new Promise(async (resolve) => {
    // If command is an absolute path, just check if the file exists
    if (path.isAbsolute(command)) {
      try {
        await fs.access(command);
        resolve(true);
      } catch {
        resolve(false);
      }
      return;
    }

    execFile(command, ['--version'], (error, stdout, stderr) => {
      // If it returns anything in stdout or stderr, it exists. 
      // Command not found usually has a specific error code or empty stdout.
      if (!error) return resolve(true);
      if (stdout.length > 0 || stderr.length > 0) return resolve(true);
      resolve(false);
    });
  });
});

ipcMain.handle('execute-tool', async (_, command: string, isHttp: boolean, history: { role: string, content: string }[]) => {
  if (isHttp) {
    try {
      const endpoint = command.endsWith('/') ? command.slice(0, -1) : command;
      // Assuming Ollama API for prototype
      const res = await fetch(`${endpoint}/api/chat`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ model: 'llama3', messages: history, stream: false })
      });
      if (!res.ok) return `HTTP Error: ${res.statusText}`;
      const data: any = await res.json();
      return data.message?.content || JSON.stringify(data);
    } catch (e: any) {
      return `Error: ${e.message}`;
    }
  }

  const prompt = history[history.length - 1].content;

  return new Promise((resolve) => {
    execFile(command, [prompt], { timeout: 60000 }, (error, stdout, stderr) => {
      if (error) {
        resolve(`Error: ${stderr || error.message}`);
      } else {
        resolve(stdout || 'Command executed successfully.');
      }
    });
  });
});

ipcMain.handle('execute-cloud-tool', async (_, tool: any, history: { role: string, content: string }[]) => {
  const config = await readConfig();
  const apiKey = config[`${tool.id}_key`];
  if (!apiKey) return `Error: Missing API Key for ${tool.name}`;

  const userModel = config[`${tool.id}_model`];
  
  try {
    if (tool.id === 'gemini') {
      const geminiModel = userModel || 'gemini-1.5-flash';
      const url = `${tool.command}/v1beta/models/${geminiModel}:generateContent?key=${apiKey}`;
      const contents = history.map(m => ({
        role: m.role === 'assistant' ? 'model' : 'user',
        parts: [{ text: m.content }]
      }));
      const res = await fetchWithRetry(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ contents })
      });
      if (!res.ok) {
        let errorDetail = res.statusText;
        try {
          const errJson = await res.json();
          errorDetail = JSON.stringify(errJson);
        } catch (e) {
          errorDetail = await res.text();
        }
        return `Error: Gemini API Error: ${errorDetail}`;
      }
      const data: any = await res.json();
      return data.candidates?.[0]?.content?.parts?.[0]?.text || "No response generated.";
    } 
    
    let defaultModel = 'gpt-3.5-turbo';
    let url = `${tool.command}/chat/completions`;
    
    if (tool.id === 'openrouter') {
      defaultModel = 'meta-llama/llama-3.1-8b-instruct:free';
    } else if (tool.id === 'nim') {
      defaultModel = 'meta/llama3-8b-instruct';
    } else if (tool.id === 'openai') {
      defaultModel = 'gpt-4o-mini';
    } else if (tool.id === 'groq') {
      defaultModel = 'llama3-8b-8192';
    }

    const finalModel = userModel || defaultModel;

    const res = await fetchWithRetry(url, {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
        'HTTP-Referer': 'app://synod',
        'X-Title': 'Synod App'
      },
      body: JSON.stringify({
        model: finalModel,
        messages: history
      })
    });
    
    if (!res.ok) {
      let errorDetail = res.statusText;
      try {
        const errJson = await res.json();
        errorDetail = JSON.stringify(errJson);
      } catch (e) {
        errorDetail = await res.text();
      }
      return `Error: ${tool.name} API Error: ${errorDetail}`;
    }
    const data: any = await res.json();
    return data.choices?.[0]?.message?.content || "No response generated.";
  } catch (e: any) {
    return `Error: ${e.message}`;
  }
});

const ptyProcesses: Record<string, pty.IPty> = {};

ipcMain.on('terminal-create', (event, id: string) => {
  const shell = process.env[process.platform === 'win32' ? 'COMSPEC' : 'SHELL'] || 
    (process.platform === 'win32' ? 'powershell.exe' : 'bash');
  
  const ptyProcess = pty.spawn(shell, [], {
    name: 'xterm-color',
    cols: 80,
    rows: 30,
    cwd: process.env.HOME || process.cwd(),
    env: process.env as any
  });

  ptyProcess.onData((data) => {
    event.sender.send('terminal-on-data', id, data);
  });

  ptyProcesses[id] = ptyProcess;
});

ipcMain.on('terminal-write', (event, id: string, data: string) => {
  if (ptyProcesses[id]) {
    ptyProcesses[id].write(data);
  }
});

ipcMain.on('terminal-resize', (event, id: string, cols: number, rows: number) => {
  if (ptyProcesses[id]) {
    try {
      ptyProcesses[id].resize(cols, rows);
    } catch (e) {
      console.error('Failed to resize pty', e);
    }
  }
});

ipcMain.on('terminal-kill', (event, id: string) => {
  const ptyProcess = ptyProcesses[id];
  if (ptyProcess) {
    ptyProcess.kill();
    delete ptyProcesses[id];
  }
});

ipcMain.on('stream-cloud-tool', async (event, tool: any, history: { role: string, content: string }[], reqId: string) => {
  const config = await readConfig();
  const apiKey = config[`${tool.id}_key`];
  if (!apiKey) {
    event.sender.send('stream-end', reqId, `Error: Missing API Key for ${tool.name}`);
    return;
  }

  const userModel = config[`${tool.id}_model`];
  
  try {
    if (tool.id === 'gemini') {
      const geminiModel = userModel || 'gemini-1.5-flash';
      const url = `${tool.command}/v1beta/models/${geminiModel}:streamGenerateContent?alt=sse&key=${apiKey}`;
      const contents = history.map(m => ({
        role: m.role === 'assistant' ? 'model' : 'user',
        parts: [{ text: m.content }]
      }));
      const res = await fetchWithRetry(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ contents })
      });
      if (!res.ok) {
        let errorDetail = res.statusText;
        try {
          const errJson = await res.json();
          errorDetail = JSON.stringify(errJson);
        } catch (e) {
          errorDetail = await res.text();
        }
        event.sender.send('stream-end', reqId, `Error: Gemini API Error: ${errorDetail}`);
        return;
      }
      
      const reader = res.body!.getReader();
      const decoder = new TextDecoder("utf-8");
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        const chunk = decoder.decode(value, { stream: true });
        const lines = chunk.split('\n');
        for (const line of lines) {
            if (line.startsWith('data: ') && !line.includes('data: [DONE]')) {
                try {
                    const data = JSON.parse(line.slice(6));
                    if (data.candidates?.[0]?.content?.parts?.[0]?.text) {
                        event.sender.send('stream-chunk', reqId, data.candidates[0].content.parts[0].text);
                    }
                } catch(e) {}
            }
        }
      }
      event.sender.send('stream-end', reqId);
      return;
    } 
    
    let defaultModel = 'gpt-3.5-turbo';
    let url = `${tool.command}/chat/completions`;
    
    if (tool.id === 'openrouter') {
      defaultModel = 'meta-llama/llama-3.1-8b-instruct:free';
    } else if (tool.id === 'nim') {
      defaultModel = 'meta/llama3-8b-instruct';
    } else if (tool.id === 'openai') {
      defaultModel = 'gpt-4o-mini';
    } else if (tool.id === 'groq') {
      defaultModel = 'llama3-8b-8192';
    }

    const finalModel = userModel || defaultModel;

    const res = await fetchWithRetry(url, {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
        'HTTP-Referer': 'app://synod',
        'X-Title': 'Synod App'
      },
      body: JSON.stringify({
        model: finalModel,
        messages: history,
        stream: true
      })
    });
    
    if (!res.ok) {
      let errorDetail = res.statusText;
      try {
        const errJson = await res.json();
        errorDetail = JSON.stringify(errJson);
      } catch (e) {
        errorDetail = await res.text();
      }
      event.sender.send('stream-end', reqId, `Error: API Error: ${errorDetail}`);
      return;
    }

    const reader = res.body!.getReader();
    const decoder = new TextDecoder("utf-8");
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      const chunk = decoder.decode(value, { stream: true });
      const lines = chunk.split('\n');
      for (const line of lines) {
          if (line.startsWith('data: ') && !line.includes('data: [DONE]')) {
              try {
                  const data = JSON.parse(line.slice(6));
                  if (data.choices?.[0]?.delta?.content) {
                      event.sender.send('stream-chunk', reqId, data.choices[0].delta.content);
                  }
              } catch(e) {}
          }
      }
    }
    event.sender.send('stream-end', reqId);
  } catch (e: any) {
    event.sender.send('stream-end', reqId, `Error: ${e.message}`);
  }
});

ipcMain.handle('window-minimize', (event) => {
  fs.writeFileSync('debug.log', 'Minimize called at ' + new Date().toISOString() + '\n', { flag: 'a' });
  if (mainWindow) {
    mainWindow.minimize();
    fs.writeFileSync('debug.log', 'Window minimized successfully\n', { flag: 'a' });
    return "Success: Minimized";
  }
  fs.writeFileSync('debug.log', 'Window NOT FOUND\n', { flag: 'a' });
  return "Error: Window not found";
});

ipcMain.handle('window-maximize', (event) => {
  fs.writeFileSync('debug.log', 'Maximize called at ' + new Date().toISOString() + '\n', { flag: 'a' });
  if (mainWindow) {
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

ipcMain.handle('window-close', (event) => {
  fs.writeFileSync('debug.log', 'Close called at ' + new Date().toISOString() + '\n', { flag: 'a' });
  if (mainWindow) {
    mainWindow.close();
  }
  app.quit();
  return "Success: Closed";
});

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1200,
    height: 800,
    frame: false,
    backgroundColor: '#0a0a0a',
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      nodeIntegration: false,
      contextIsolation: true,
    },
  });

  if (process.env.VITE_DEV_SERVER_URL) {
    mainWindow.loadURL(process.env.VITE_DEV_SERVER_URL);
    mainWindow.webContents.openDevTools();
  } else {
    mainWindow.loadFile(path.join(__dirname, '../dist/index.html'));
  }

  mainWindow.on('maximize', () => {
    mainWindow?.webContents.send('window-maximized', true);
  });

  mainWindow.on('unmaximize', () => {
    mainWindow?.webContents.send('window-maximized', false);
  });
}

app.whenReady().then(createWindow);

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
