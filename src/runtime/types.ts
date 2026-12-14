import type { BossAPI } from '../boss';
import type { ConversationAPI } from '../conversation/types';
import type { EngineEvent, ISynodAPI } from '../types';
import type { AgentScan } from '../utils/agents';
import type { WebRuntime } from './webRuntime';

export type RuntimeKind = 'electron' | 'web' | 'demo';
export type Config = Record<string, string>;

export interface Configuration {
  load(loaded: (values: Config) => void, failed: () => void): () => void;
  save(values: Config): Promise<'saved' | 'session'>;
}

export interface Terminal {
  create(id: string, cwd?: string): void;
  write(id: string, data: string): void;
  resize(id: string, columns: number, rows: number): void;
  kill(id: string): void;
  subscribe(listener: (id: string, data: string) => void): () => void;
}

export interface WindowControls {
  minimize(): Promise<string>;
  maximize(): Promise<string>;
  close(): Promise<string>;
}

interface Services {
  conversation?: ConversationAPI;
  boss: BossAPI;
  workflows: ISynodAPI;
  config: Configuration;
  clipboardHandoff: boolean;
  modifierKey: '⌘' | 'Ctrl';
}

export type Runtime = Services &
  (
    | {
        kind: 'electron';
        discover(): Promise<AgentScan>;
        chooseFolder?: () => Promise<string | null>;
        terminal?: Terminal;
        controls?: WindowControls;
        initialEvents?: never;
      }
    | {
        kind: 'demo';
        initialEvents(id: string): EngineEvent[];
        discover?: never;
        chooseFolder?: never;
        terminal?: never;
        controls?: never;
      }
  );

export type Connection =
  | { state: 'ready'; runtime: Runtime }
  | { state: 'web'; kind: 'web'; session: WebRuntime }
  | { state: 'unavailable'; kind: 'web' }
  | { state: 'error'; kind: 'web'; reason: 'missing' | 'transport' }
  | { state: 'error'; kind: 'electron' | 'demo' };
