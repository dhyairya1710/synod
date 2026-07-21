export interface Tool {
  id: string;
  name: string;
  command: string;
  specialty: string;
  isHttp: boolean;
  requiresKey?: boolean;
  status: 'checking' | 'connected' | 'disconnected';
}

export interface Message {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  tool?: Tool;
}

export interface Thread {
  id: string;
  title: string;
  messages: Message[];
  createdAt: number;
}

export interface IElectronAPI {
  checkTool: (command: string, isHttp: boolean) => Promise<boolean>;
  executeTool: (command: string, isHttp: boolean, history: { role: string, content: string }[]) => Promise<string>;
  executeCloudTool: (tool: any, history: { role: string, content: string }[]) => Promise<string>;
  streamCloudTool: (tool: any, history: { role: string, content: string }[], reqId: string) => void;
  onStreamChunk: (callback: (reqId: string, chunk: string) => void) => void;
  onStreamEnd: (callback: (reqId: string, error?: string) => void) => void;
  offStreamChunk: () => void;
  offStreamEnd: () => void;
  getConfig: () => Promise<Record<string, string>>;
  saveConfig: (config: Record<string, string>) => Promise<boolean>;
  getThreads: () => Promise<Thread[]>;
  saveThreads: (threads: Thread[]) => Promise<Thread[]>;
  scanTools: () => Promise<Record<string, string>>;
  createTerminal: (id: string) => void;
  writeTerminal: (id: string, data: string) => void;
  resizeTerminal: (id: string, cols: number, rows: number) => void;
  killTerminal: (id: string) => void;
  onTerminalData: (callback: (id: string, data: string) => void) => void;
  offTerminalData: () => void;
  windowMinimize: () => Promise<string>;
  windowMaximize: () => Promise<string>;
  windowClose: () => Promise<string>;
  onWindowMaximizeChange: (callback: (isMaximized: boolean) => void) => void;
  offWindowMaximizeChange: () => void;
}

declare global {
  interface Window {
    electronAPI: IElectronAPI;
  }
}
