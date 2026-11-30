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

export type HistoryMessage = { role: string; content: string };

export type SynodCliRunner =
  | 'codex'
  | 'codex_cli'
  | 'claude'
  | 'claude_cli'
  | 'manual'
  | 'manual_handoff';

export type SynodRunnerKind = 'codex_cli' | 'claude_cli' | 'manual_handoff';

export type SynodRoleKind =
  | { kind: 'boss' }
  | { kind: 'planner' }
  | { kind: 'implementer' }
  | { kind: 'ui_bot' }
  | { kind: 'verifier' }
  | { kind: 'custom'; name: string };

export type SynodStepStatus =
  | { state: 'pending' }
  | { state: 'ready' }
  | { state: 'running' }
  | { state: 'needs_verification' }
  | { state: 'needs_approval' }
  | { state: 'approved' }
  | { state: 'stale' }
  | { state: 'blocked'; reason: string }
  | { state: 'failed'; reason: string };

export interface SynodStepNode {
  id: string;
  title: string;
  role: SynodRoleKind;
  runner: SynodRunnerKind;
  model_override: string | null;
  instructions: string;
  depends_on: string[];
  status: SynodStepStatus;
  revision: number;
  retry_count: number;
  max_retries: number;
  verify_command: string | null;
  requires_verification: boolean;
  session_id: string | null;
  last_snapshot: string | null;
  last_output: string | null;
  last_diff: string | null;
  last_verifier_log: string | null;
  last_verifier_exit_code: number | null;
  pending_directive: string | null;
}

export interface SynodBotTurn {
  id: string;
  run_id: string;
  step_id: string;
  turn_index: number;
  revision: number;
  role: SynodRoleKind;
  runner: SynodRunnerKind;
  model: string | null;
  session_id: string | null;
  boss_directive: string | null;
  prompt: string;
  output: string;
  git_snapshot: string | null;
  git_diff: string | null;
  verifier_exit_code: number | null;
  verifier_log: string | null;
  passed: boolean | null;
  created_at: string;
}

export interface SynodWorkflowRun {
  id: string;
  goal: string;
  repo_path: string;
  default_runner: SynodRunnerKind;
  default_model: string | null;
  max_concurrency: number;
  steps: SynodStepNode[];
  turns: SynodBotTurn[];
  created_at: string;
  updated_at: string;
}

export interface SynodRunSummary {
  id: string;
  goal: string;
  repo_path: string;
  default_runner: SynodRunnerKind;
  max_concurrency: number;
  total_steps: number;
  approved_steps: number;
  active_status: string | null;
  created_at: string;
  updated_at: string;
}

export interface SynodInitOptions {
  goal: string;
  repo?: string;
  runner?: SynodCliRunner;
  planRunner?: SynodCliRunner;
  implementRunner?: SynodCliRunner;
  verifyRunner?: SynodCliRunner;
  model?: string;
  maxConcurrency?: number;
  maxRetries?: number;
  verifyCmd?: string;
  dagFile?: string;
  planInstructions?: string;
  implementInstructions?: string;
  verifyInstructions?: string;
  dbPath?: string;
}

export interface SynodRunOptions {
  runId?: string;
  step?: string;
  directive?: string;
  handoffFile?: string;
  auto?: boolean;
  dbPath?: string;
  cwd?: string;
}

export type SynodStreamKind = 'stdout' | 'stderr';

export type EngineEvent =
  | {
      type: 'step_started';
      timestamp: string;
      run_id: string;
      step_id: string;
      role: SynodRoleKind;
      runner: SynodRunnerKind;
      revision: number;
    }
  | {
      type: 'runner_chunk';
      timestamp: string;
      run_id: string;
      step_id: string;
      stream: SynodStreamKind;
      text: string;
    }
  | {
      type: 'verify_shell_started';
      timestamp: string;
      run_id: string;
      step_id: string;
      command: string;
    }
  | {
      type: 'verify_shell_finished';
      timestamp: string;
      run_id: string;
      step_id: string;
      command: string;
      exit_code: number;
      output: string;
    }
  | {
      type: 'step_finished';
      timestamp: string;
      run_id: string;
      step_id: string;
      status: SynodStepStatus;
      revision: number;
      retries: number;
      output_preview: string;
    }
  | {
      type: 'step_failed';
      timestamp: string;
      run_id: string;
      step_id: string;
      error: string;
    };

export interface ISynodAPI {
  listRuns: (limit?: number) => Promise<SynodRunSummary[]>;
  getStatus: (runId?: string) => Promise<SynodWorkflowRun>;
  initRun: (options: SynodInitOptions) => Promise<SynodWorkflowRun>;
  approveStep: (stepId: string, runId?: string) => Promise<SynodWorkflowRun>;
  fixStep: (stepId: string, reason: string, runId?: string) => Promise<SynodWorkflowRun>;
  startRun: (options: SynodRunOptions) => Promise<{ streamId: string }>;
  cancelRun: (streamId: string) => Promise<boolean>;
  onEvent: (callback: (payload: { streamId: string; event: EngineEvent }) => void) => () => void;
  onStreamEnd: (
    callback: (payload: { streamId: string; exitCode: number | null; error?: string }) => void,
  ) => () => void;
}

export interface IElectronAPI {
  platform: string;
  synod: ISynodAPI;
  checkTool: (command: string, isHttp: boolean) => Promise<boolean>;
  executeTool: (command: string, isHttp: boolean, history: HistoryMessage[]) => Promise<string>;
  streamTool: (tool: any, history: HistoryMessage[], reqId: string) => void;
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
