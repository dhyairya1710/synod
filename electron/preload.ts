// Bypass esbuild ESM transpilation completely
const electron = (globalThis as any).require('electron');
const { contextBridge, ipcRenderer } = electron;

contextBridge.exposeInMainWorld('electronAPI', {
  checkTool: (command: string, isHttp: boolean) => ipcRenderer.invoke('check-tool', command, isHttp),
  executeTool: (command: string, isHttp: boolean, history: { role: string, content: string }[]) => ipcRenderer.invoke('execute-tool', command, isHttp, history),
  executeCloudTool: (tool: any, history: { role: string, content: string }[]) => ipcRenderer.invoke('execute-cloud-tool', tool, history),
  streamCloudTool: (tool: any, history: { role: string, content: string }[], reqId: string) => ipcRenderer.send('stream-cloud-tool', tool, history, reqId),
  onStreamChunk: (callback: (reqId: string, chunk: string) => void) => ipcRenderer.on('stream-chunk', (_event, reqId, chunk) => callback(reqId, chunk)),
  onStreamEnd: (callback: (reqId: string, error?: string) => void) => ipcRenderer.on('stream-end', (_event, reqId, error) => callback(reqId, error)),
  offStreamChunk: () => ipcRenderer.removeAllListeners('stream-chunk'),
  offStreamEnd: () => ipcRenderer.removeAllListeners('stream-end'),
  getConfig: () => ipcRenderer.invoke('get-config'),
  saveConfig: (config: any) => ipcRenderer.invoke('save-config', config),
  getThreads: () => ipcRenderer.invoke('get-threads'),
  saveThreads: (threads: any) => ipcRenderer.invoke('save-threads', threads),
  scanTools: () => ipcRenderer.invoke('scan-tools'),
  
  createTerminal: (id: string) => ipcRenderer.send('terminal-create', id),
  writeTerminal: (id: string, data: string) => ipcRenderer.send('terminal-write', id, data),
  resizeTerminal: (id: string, cols: number, rows: number) => ipcRenderer.send('terminal-resize', id, cols, rows),
  killTerminal: (id: string) => ipcRenderer.send('terminal-kill', id),
  onTerminalData: (callback: (id: string, data: string) => void) => {
    ipcRenderer.on('terminal-on-data', (_, id, data) => callback(id, data));
  },
  offTerminalData: () => {
    ipcRenderer.removeAllListeners('terminal-on-data');
  },
  
  windowMinimize: () => ipcRenderer.invoke('window-minimize'),
  windowMaximize: () => ipcRenderer.invoke('window-maximize'),
  windowClose: () => ipcRenderer.invoke('window-close'),
  onWindowMaximizeChange: (callback: (isMaximized: boolean) => void) => {
    ipcRenderer.on('window-maximized', (_, isMaximized) => callback(isMaximized));
  },
  offWindowMaximizeChange: () => {
    ipcRenderer.removeAllListeners('window-maximized');
  }
})

// Preload script
window.addEventListener('DOMContentLoaded', () => {
  const replaceText = (selector: string, text: string) => {
    const element = document.getElementById(selector)
    if (element) element.innerText = text
  }

  for (const type of ['chrome', 'node', 'electron']) {
    replaceText(`${type}-version`, process.versions[type as keyof NodeJS.ProcessVersions]!)
  }
})
