import type {
  EngineEvent,
  SynodRunnerKind,
  SynodStepNode,
  SynodStepStatus,
  SynodWorkflowRun,
} from '../types';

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
    selectedStep.status.state !== 'blocked';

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

  const steps = run.steps.map((step) => {
    if (step.id !== event.step_id) {
      return step;
    }

    switch (event.type) {
      case 'step_started':
        return {
          ...step,
          status: { state: 'running' as const },
          revision: event.revision,
        };
      case 'step_finished':
        return {
          ...step,
          status: event.status,
          revision: event.revision,
          retry_count: event.retries,
          last_output: step.last_output ?? event.output_preview,
        };
      case 'step_failed':
        return {
          ...step,
          status: { state: 'failed' as const, reason: event.error },
        };
      case 'runner_chunk':
      case 'verify_shell_started':
      case 'verify_shell_finished':
        return step;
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
