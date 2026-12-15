import type { ConversationAPI } from '@synod/shared/conversation/types';
import type { ISynodAPI } from '@synod/shared/types/workflow';
import type { AgentId } from '@synod/shared/utils/agents';
import type { BossAPI } from '@synod/shared/workflows/boss';

export interface IElectronAPI {
  conversation?: ConversationAPI;
  boss: BossAPI;
  platform: string;
  synod: ISynodAPI;
  installedAgents: () => Promise<AgentId[]>;
  modelOrigin: () => Promise<string>;
  openProjectFolder: () => Promise<string | null>;
  getConfig: () => Promise<Record<string, string>>;
  saveConfig: (config: Record<string, string>) => Promise<boolean>;
  createTerminal: (id: string, cwd?: string) => void;
  writeTerminal: (id: string, data: string) => void;
  resizeTerminal: (id: string, cols: number, rows: number) => void;
  killTerminal: (id: string) => void;
  onTerminalData: (callback: (id: string, data: string) => void) => () => void;
  windowMinimize: () => Promise<string>;
  windowMaximize: () => Promise<string>;
  windowClose: () => Promise<string>;
}

declare global {
  interface Window {
    electronAPI?: IElectronAPI;
  }
}
