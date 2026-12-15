import { parseAgentOutput } from './output';
import type { EngineEvent, SynodStepNode, SynodWorkflowRun } from '../types/workflow';

export function currentStep(run: SynodWorkflowRun) {
  for (const state of ['running', 'needs_approval', 'ready', 'failed', 'blocked', 'needs_verification']) {
    const match = run.steps.find((step) => step.status.state === state);
    if (match) return match;
  }
  return run.steps.find((step) => step.role.kind === 'implementer') ?? run.steps.at(-1);
}

export function canSteer(run: SynodWorkflowRun, step: SynodStepNode) {
  return (
    !['pending', 'running'].includes(step.status.state) &&
    step.depends_on.every((id) => {
      const status = run.steps.find((node) => node.id === id)?.status.state;
      return status === 'approved' || (step.role.kind === 'verifier' && status === 'needs_verification');
    })
  );
}

export function statusText(step: SynodStepNode) {
  switch (step.status.state) {
    case 'running':
      if (step.role.kind === 'planner') return 'Planning';
      if (step.role.kind === 'verifier') return 'Checking';
      return 'Building';
    case 'needs_verification':
      return 'Awaiting checks';
    case 'needs_approval':
      return 'Ready for your review';
    case 'approved':
      return 'Done';
    case 'ready':
      return 'Ready to start';
    case 'stale':
      return 'Needs an update';
    case 'pending':
      return 'Up next';
    default:
      return 'Needs attention';
  }
}

export function fileCount(diff: string) {
  return (
    diff.match(/^diff --(?:git|cc|combined) /gm)?.length ?? diff.match(/^--- .+\r?\n\+\+\+ /gm)?.length ?? 0
  );
}

export function folderName(path: string) {
  return path.split(/[\\/]/).filter(Boolean).at(-1) || path || 'Choose folder';
}

export function hasGitSnapshot(snapshot: string | null) {
  if (!snapshot) return false;
  try {
    const data: unknown = JSON.parse(snapshot);
    return !!data && typeof data === 'object' && 'is_git_repo' in data && data.is_git_repo === true;
  } catch {
    return false;
  }
}

const prose = new WeakMap<EngineEvent, string>();

export function readableAnswer(text: string) {
  return parseAgentOutput(text)
    .answer.replace(/(?:\\n|\n)VERDICT:\s*(PASS|APPROVE[D]?|YES)\s*$/i, '')
    .trim();
}

function chunkText(event: EngineEvent) {
  if (event.type !== 'runner_chunk' || event.stream !== 'stdout') return '';
  const cached = prose.get(event);
  if (cached !== undefined) return cached;
  const result = readableAnswer(event.text);
  prose.set(event, result);
  return result;
}

export function liveText(events: EngineEvent[], id: string) {
  const lines: string[] = [];
  for (let i = events.length - 1; i >= 0 && lines.length < 6; i--) {
    const event = events[i];
    if (event.step_id !== id) continue;
    if (event.type === 'step_started') break;
    const text = event.type === 'verify_shell_started' ? 'Checking the changes…' : chunkText(event);
    if (text) lines.push(text);
  }
  return lines.reverse().join('\n\n').slice(-3000);
}

export function simpleEvent(event: EngineEvent) {
  switch (event.type) {
    case 'runner_chunk':
      return { title: 'Update', detail: chunkText(event) };
    case 'step_started':
      return { title: 'Started', detail: 'Working on this step.' };
    case 'verify_shell_started':
      return { title: 'Checking', detail: 'Running the workspace check.' };
    case 'verify_shell_finished':
      return { title: 'Checks', detail: event.exit_code === 0 ? 'Checks passed.' : 'A check failed.' };
    case 'step_finished':
      return {
        title: 'Finished',
        detail:
          event.status.state === 'needs_approval' ? 'Ready for your review.' : 'See Output for the result.',
      };
    case 'step_failed':
      return { title: 'Needs attention', detail: 'Open Output to review the error.' };
  }
}
