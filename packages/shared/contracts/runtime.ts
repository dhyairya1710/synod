import type { BossAPI, Session } from '../workflows/boss';
import type { Conversation, ConversationAPI } from '../conversation/types';
import type { ConversationStoreState } from '../conversation/state';
import type { EngineEvent, ISynodAPI } from '../types/workflow';
import type { AgentScan } from '../utils/agents';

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

export interface DemoSampleStep {
  id: string;
  title: string;
  files: string[];
  detail: string;
}

export interface DemoSampleActivity {
  agent: string;
  role: string;
  status: string;
  scope: string;
  summary: string;
}

export interface DemoSampleDriver {
  conversationId: string;
  sessionId: string;
  revisionPrompt: string;
  planSteps: readonly DemoSampleStep[];
  activity(revised: boolean): readonly DemoSampleActivity[];
  seedConversation(api: ConversationAPI, revised: boolean): Conversation | null;
  startSession(api: BossAPI): Session | null;
  reviseSession(api: BossAPI): Session | null;
  simulateRecovery(api: BossAPI): Session | null;
  resetSession(api: BossAPI): Session | null;
  replaceConversation(state: ConversationStoreState, conv: Conversation): ConversationStoreState;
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
        sample?: never;
      }
    | {
        kind: 'demo';
        initialEvents(id: string): EngineEvent[];
        sample?: DemoSampleDriver;
        discover?: never;
        chooseFolder?: never;
        terminal?: never;
        controls?: never;
      }
  );
