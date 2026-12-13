import { expect, it } from 'vitest';
import { createSynodPreviewApi } from './synodPreview';
import { canSteer, currentStep, fileCount, folderName, liveText, simpleEvent, statusText } from './flow';
import type { EngineEvent } from '../types';

it('targets reviewable work, keeping dependent steps locked', async () => {
  const api = createSynodPreviewApi();
  const task = await api.getStatus('preview-audit');
  expect(currentStep(task)?.id).toBe('audit_utils');
  expect(statusText(task.steps[1])).toBe('Ready for your review');
  expect(canSteer(task, task.steps[2])).toBe(false);
  expect(canSteer(task, task.steps[1])).toBe(true);
  expect(fileCount(task.steps[1].last_diff!)).toBe(1);
  expect(folderName('C:\\Users\\me\\repo\\')).toBe('repo');
  expect(folderName('~/work/repo/')).toBe('repo');
});

const base = { step_id: 'plan', run_id: 'run', timestamp: '2026-01-01T00:00:00Z' };
const chunk = (text: string): EngineEvent => ({ ...base, type: 'runner_chunk', stream: 'stdout', text });
const start: EngineEvent = {
  ...base,
  type: 'step_started',
  revision: 5,
  role: { kind: 'planner' },
  runner: 'codex_cli',
};

it('keeps the newest readable lines after the start event leaves the buffer', () => {
  const events = Array.from({ length: 1000 }, (_, i) => chunk('line ' + i));
  expect(liveText(events, 'plan')).toContain('line 999');
  expect(liveText(events, 'plan')).not.toContain('line 980');
  expect(liveText([...events, start, chunk('new')], 'plan')).toBe('new');
});

it('keeps transport metadata, shell checks and tool commands out of Simple', () => {
  for (const event of [
    start,
    chunk('{"type":"tool_use","input":{"command":"npm test"}}'),
    { ...base, type: 'verify_shell_started' as const, command: 'npm test' },
  ]) {
    expect(JSON.stringify(simpleEvent(event))).not.toMatch(/npm test|codex|revision/i);
  }
});
