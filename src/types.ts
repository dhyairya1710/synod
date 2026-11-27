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
  role: 'user' | 'assistant' | 'system';
  content: string;
  tool?: Tool;
}

export interface Thread {
  id: string;
  title: string;
  messages: Message[];
  createdAt: number;
  folder?: string;
  projectPath?: string;
}

export interface IElectronAPI {
  platform: string;
  checkTool: (command: string, isHttp: boolean) => Promise<boolean>;
  executeTool: (command: string, isHttp: boolean, history: { role: string, content: string }[]) => Promise<string>;
  executeCloudTool: (tool: any, history: { role: string, content: string }[]) => Promise<string>;
  streamTool: (tool: any, history: { role: string, content: string }[], reqId: string) => void;
  cancelStream: (reqId: string) => void;
  onStreamChunk: (callback: (reqId: string, chunk: string) => void) => void;
  onStreamEnd: (callback: (reqId: string, error?: string) => void) => void;
  offStreamChunk: () => void;
  offStreamEnd: () => void;
  executeAgentCommand: (command: string) => Promise<{ stdout: string, stderr: string, error: string | null }>;
  listWorkspaceFiles: (projectRoot?: string) => Promise<string[]>;
  readWorkspaceFile: (filePath: string, projectRoot?: string) => Promise<string>;
  openProjectFolder: () => Promise<string | null>;
  getConfig: () => Promise<Record<string, string>>;
  saveConfig: (config: Record<string, string>) => Promise<boolean>;
  getThreads: () => Promise<Thread[]>;
  saveThreads: (threads: Thread[]) => Promise<boolean>;
  scanTools: () => Promise<Record<string, string>>;
  checkOllamaLocal: () => Promise<boolean>;
  getProviderModels: (toolId: string) => Promise<string[]>;
  createTerminal: (id: string, cwd?: string) => void;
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
