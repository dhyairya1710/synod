import type {
  EngineEvent,
  SynodRunnerKind,
  SynodStepNode,
  SynodStepStatus,
  SynodWorkflowRun,
} from '../types/workflow';

export interface StreamLogEntry {
  id: string;
  timestamp: string;
  stepId: string;
  kind: 'info' | 'stdout' | 'stderr' | 'shell' | 'error' | 'success';
  label: string;
  text: string;
}

export interface StepActionAvailability {
  canRunBatch: boolean;
  canRunSelectedStep: boolean;
  canApproveSelectedStep: boolean;
  canFixSelectedStep: boolean;
  canCancelStream: boolean;
}

export function formatRoleLabel(role: SynodStepNode['role']): string {
  switch (role.kind) {
    case 'boss':
      return 'Boss';
    case 'planner':
      return 'Planner';
    case 'implementer':
      return 'Implementer';
    case 'ui_bot':
      return 'UI Bot';
    case 'verifier':
      return 'Verifier';
    case 'custom':
      return role.name;
  }
}

export function formatRunnerLabel(runner: SynodRunnerKind): string {
  switch (runner) {
    case 'codex_cli':
      return 'codex_cli';
    case 'claude_cli':
      return 'claude_cli';
    case 'manual_handoff':
      return 'manual_handoff';
    case 'browser_handoff':
      return 'Browser (Clipboard)';
  }
}

export function formatStepStatusLabel(status: SynodStepStatus): string {
  switch (status.state) {
    case 'pending':
      return 'Pending';
    case 'ready':
      return 'Ready';
    case 'running':
      return 'Running';
    case 'needs_verification':
      return 'Needs verification';
    case 'needs_approval':
      return 'Needs approval';
    case 'approved':
      return 'Approved';
    case 'stale':
      return 'Stale';
    case 'blocked':
      return 'Blocked';
    case 'failed':
      return 'Failed';
  }
}

export function formatShortTimestamp(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return iso;
  }
  const hh = String(date.getHours()).padStart(2, '0');
  const mm = String(date.getMinutes()).padStart(2, '0');
  const ss = String(date.getSeconds()).padStart(2, '0');
  return `${hh}:${mm}:${ss}`;
}

export function verificationResult(run: SynodWorkflowRun | null, step: SynodStepNode | null): boolean | null {
  if (!run || !step || ['pending', 'ready', 'running', 'stale'].includes(step.status.state)) return null;
  const check = run.turns.findLast(turn => turn.verifier_log != null
    && turn.verifier_log === step.last_verifier_log
    && (turn.step_id === step.id || run.steps.some(node => node.id === turn.step_id
      && node.role.kind === 'verifier' && node.depends_on.includes(step.id))));
  if (check?.passed != null) return check.passed;
  if (step.last_verifier_exit_code !== null) return step.last_verifier_exit_code === 0 && step.status.state !== 'failed';
  return null;
}

export function getActionAvailability(
  run: SynodWorkflowRun | null,
  selectedStep: SynodStepNode | null,
  isStreaming: boolean,
): StepActionAvailability {
  if (!run) {
    return {
      canRunBatch: false,
      canRunSelectedStep: false,
      canApproveSelectedStep: false,
      canFixSelectedStep: false,
      canCancelStream: isStreaming,
    };
  }

  const hasReady = run.steps.some((s) => s.status.state === 'ready');
  const canApproveSelectedStep =
    !isStreaming && selectedStep?.status.state === 'needs_approval';
  const canRunSelectedStep =
    !isStreaming && selectedStep?.status.state === 'ready';
  const canFixSelectedStep =
    !isStreaming &&
    selectedStep !== null &&
    selectedStep.status.state !== 'pending' &&
    selectedStep.status.state !== 'running' &&
    selectedStep.status.state !== 'blocked' &&
    selectedStep.depends_on.every(id => {
      const parent = run.steps.find(node => node.id === id);
      return parent?.status.state === 'approved' || (selectedStep.role.kind === 'verifier' && parent?.status.state === 'needs_verification');
    }) &&
    selectedStep.retry_count < selectedStep.max_retries;

  return {
    canRunBatch: !isStreaming && hasReady,
    canRunSelectedStep,
    canApproveSelectedStep,
    canFixSelectedStep,
    canCancelStream: isStreaming,
  };
}

/**
 * Applies an incoming `EngineEvent` optimistically onto the active `SynodWorkflowRun`
 * so the DAG reflects live `Running`, `StepFinished`, and `StepFailed` transitions
 * before the final SQLite snapshot reload arrives.
 */
export function applyEngineEventToRun(
  run: SynodWorkflowRun | null,
  event: EngineEvent,
): SynodWorkflowRun | null {
  if (!run || run.id !== event.run_id) {
    return run;
  }

  // Log-only events do not change the graph or the persisted step snapshot.
  if (event.type === 'runner_chunk' || event.type === 'verify_shell_started' || event.type === 'verify_shell_finished') return run;

  const steps = run.steps.map((step) => {
    if (step.id !== event.step_id) {
      return step;
    }

    switch (event.type) {
      case 'step_started':
        return {
          ...step,
          status: { state: 'running' as const },
          last_verifier_exit_code:null, last_verifier_log:null, last_diff:null, last_output:null, last_snapshot:null,
          revision: event.revision,
        };
      case 'step_finished':
        return {
          ...step,
          status: event.status,
          revision: event.revision,
          retry_count: event.retries,
          last_output: event.output_preview,
        };
      case 'step_failed':
        return {
          ...step,
          status: { state: 'failed' as const, reason: event.error },
        };
    }
  });

  return {
    ...run,
    steps,
    updated_at: event.timestamp,
  };
}

export function engineEventToLogEntry(
  event: EngineEvent,
  seq: number,
): StreamLogEntry {
  const base = {
    id: `${event.timestamp}-${event.step_id}-${seq}`,
    timestamp: formatShortTimestamp(event.timestamp),
    stepId: event.step_id,
  };

  switch (event.type) {
    case 'step_started':
      return {
        ...base,
        kind: 'info',
        label: 'start',
        text: `Started ${formatRoleLabel(event.role)} via ${event.runner} (rev ${event.revision})`,
      };
    case 'runner_chunk':
      return {
        ...base,
        kind: event.stream === 'stderr' ? 'stderr' : 'stdout',
        label: event.stream,
        text: event.text,
      };
    case 'verify_shell_started':
      return {
        ...base,
        kind: 'shell',
        label: 'shell',
        text: `Running check: ${event.command}`,
      };
    case 'verify_shell_finished':
      return {
        ...base,
        kind: event.exit_code === 0 ? 'success' : 'error',
        label: `exit ${event.exit_code}`,
        text: event.output.trim() || `Command exited with status ${event.exit_code}`,
      };
    case 'step_finished':
      return {
        ...base,
        kind: 'success',
        label: 'done',
        text: `Finished as ${formatStepStatusLabel(event.status)}${event.output_preview ? `: ${event.output_preview}` : ''}`,
      };
    case 'step_failed':
      return {
        ...base,
        kind: 'error',
        label: 'failed',
        text: event.error,
      };
  }
}

export type SynodDefaultRunner = 'claude' | 'codex' | 'clipboard';

export interface SynodWorkspaceDefaults {
  defaultRepoPath: string;
  defaultPlanRunner: SynodDefaultRunner;
  defaultImplementRunner: SynodDefaultRunner;
  defaultVerifyRunner: SynodDefaultRunner;
  defaultMaxConcurrency: number;
  defaultVerifyCommand: string;
}

export const DEFAULT_WORKSPACE_DEFAULTS: SynodWorkspaceDefaults = {
  defaultRepoPath: '',
  defaultPlanRunner: 'claude',
  defaultImplementRunner: 'codex',
  defaultVerifyRunner: 'claude',
  defaultMaxConcurrency: 2,
  defaultVerifyCommand: '',
};

function normalizeDefaultRunner(
  raw: string | undefined,
  fallback: SynodDefaultRunner,
): SynodDefaultRunner {
  if (!raw) return fallback;
  const trimmed = raw.trim().toLowerCase();
  if (trimmed === 'clipboard' || trimmed === 'browser_handoff') return 'clipboard';
  if (trimmed === 'claude' || trimmed === 'claude_cli') return 'claude';
  if (trimmed === 'codex' || trimmed === 'codex_cli') return 'codex';
  return fallback;
}

export function parseWorkspaceDefaults(
  config: Record<string, string>,
): SynodWorkspaceDefaults {
  const parsedConcurrency = Number.parseInt(
    config.default_max_concurrency ?? '',
    10,
  );
  const clampedConcurrency =
    Number.isFinite(parsedConcurrency) &&
    parsedConcurrency >= 1 &&
    parsedConcurrency <= 4
      ? parsedConcurrency
      : DEFAULT_WORKSPACE_DEFAULTS.defaultMaxConcurrency;

  return {
    defaultRepoPath: config.default_repo_path?.trim() ?? '',
    defaultPlanRunner: normalizeDefaultRunner(
      config.default_plan_runner,
      DEFAULT_WORKSPACE_DEFAULTS.defaultPlanRunner,
    ),
    defaultImplementRunner: normalizeDefaultRunner(
      config.default_implement_runner,
      DEFAULT_WORKSPACE_DEFAULTS.defaultImplementRunner,
    ),
    defaultVerifyRunner: normalizeDefaultRunner(
      config.default_verify_runner,
      DEFAULT_WORKSPACE_DEFAULTS.defaultVerifyRunner,
    ),
    defaultMaxConcurrency: clampedConcurrency,
    defaultVerifyCommand:
      config.default_verify_command !== undefined
        ? config.default_verify_command
        : DEFAULT_WORKSPACE_DEFAULTS.defaultVerifyCommand,
  };
}

export function workspaceDefaultsToConfig(
  defaults: SynodWorkspaceDefaults,
): Record<string, string> {
  const clamped = Math.min(
    4,
    Math.max(1, Math.round(defaults.defaultMaxConcurrency || 2)),
  );
  return {
    default_repo_path: defaults.defaultRepoPath.trim(),
    default_plan_runner: defaults.defaultPlanRunner,
    default_implement_runner: defaults.defaultImplementRunner,
    default_verify_runner: defaults.defaultVerifyRunner,
    default_max_concurrency: String(clamped),
    default_verify_command: defaults.defaultVerifyCommand.trim(),
  };
}
