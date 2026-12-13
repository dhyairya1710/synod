import type { SynodRunnerKind, SynodStepNode } from '../types';

export const modifierKey = (window.electronAPI?.platform === 'darwin' ||
  (!window.electronAPI && navigator.platform.startsWith('Mac'))) ? '⌘' : 'Ctrl';

export const runnerNames: Record<SynodRunnerKind, string> = {
  claude_cli: 'Claude',
  codex_cli: 'Codex',
  browser_handoff: 'Clipboard',
  manual_handoff: 'Manual',
};

export function stepName(step: SynodStepNode) {
  const title = step.title.trim();
  if (title && title !== step.id) return title;
  const words = step.id.replace(/[_-]+/g, ' ');
  return words.charAt(0).toUpperCase() + words.slice(1);
}

export function taskStep(step: SynodStepNode) {
  if (step.id === 'plan') return 'Plan';
  if (step.id === 'implement') return 'Build';
  if (step.id === 'verify') return 'Verify';
  return stepName(step);
}
