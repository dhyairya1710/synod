export type SynodCliRunner =
  | 'codex'
  | 'codex_cli'
  | 'claude'
  | 'claude_cli'
  | 'clipboard'
  | 'browser_handoff'
  | 'manual'
  | 'manual_handoff';

export type SynodRunnerKind = 'codex_cli' | 'claude_cli' | 'browser_handoff' | 'manual_handoff';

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
}

export interface SynodRunOptions {
  runId?: string;
  step?: string;
  directive?: string;
  handoffFile?: string;
  auto?: boolean;
  maxTurns?: number;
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
  steerStep: (stepId:string, directive:string, runId?:string) => Promise<SynodWorkflowRun>;
  startRun: (options: SynodRunOptions) => Promise<{ streamId: string }>;
  cancelRun: (streamId: string) => Promise<boolean>;
  onEvent: (callback: (payload: { streamId: string; event: EngineEvent }) => void) => () => void;
  onStreamEnd: (
    callback: (payload: { streamId: string; exitCode: number | null; error?: string }) => void,
  ) => () => void;
}

export interface IElectronAPI {
  conversation?: import('../conversation/types').ConversationAPI;
  boss: import('../workflows/boss').BossAPI;
  platform: string;
  synod: ISynodAPI;
  installedAgents: () => Promise<import('../utils/agents').AgentId[]>;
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
