import { expect, it } from 'vitest';
import { canSteer, currentStep, fileCount, folderName, liveText, simpleEvent, statusText } from './flow';
import type { EngineEvent, SynodWorkflowRun } from '../types/workflow';

const sampleRun: SynodWorkflowRun = {
  id: 'run-flow-1',
  goal: 'Audit workspace flow',
  repo_path: '/tmp/repo',
  default_runner: 'codex_cli',
  default_model: null,
  max_concurrency: 1,
  created_at: '2026-01-01T00:00:00Z',
  updated_at: '2026-01-01T00:00:00Z',
  turns: [],
  steps: [
    {
      id: 'audit_electron',
      title: 'Audit Electron',
      role: { kind: 'planner' },
      runner: 'codex_cli',
      model_override: null,
      instructions: 'Inspect Electron',
      depends_on: [],
      status: { state: 'failed', reason: 'Retry needed' },
      revision: 1,
      retry_count: 0,
      max_retries: 2,
      verify_command: null,
      requires_verification: false,
      session_id: null,
      last_snapshot: null,
      last_output: null,
      last_diff: null,
      last_verifier_log: null,
      last_verifier_exit_code: null,
      pending_directive: null,
    },
    {
      id: 'audit_utils',
      title: 'Audit Utils',
      role: { kind: 'implementer' },
      runner: 'codex_cli',
      model_override: null,
      instructions: 'Inspect utils',
      depends_on: [],
      status: { state: 'needs_approval' },
      revision: 1,
      retry_count: 0,
      max_retries: 2,
      verify_command: null,
      requires_verification: true,
      session_id: null,
      last_snapshot: null,
      last_output: null,
      last_diff: 'diff --git a/src/flow.ts b/src/flow.ts\n--- a/src/flow.ts\n+++ b/src/flow.ts\n@@ -1 +1 @@\n-a\n+b\n',
      last_verifier_log: null,
      last_verifier_exit_code: null,
      pending_directive: null,
    },
    {
      id: 'implement',
      title: 'Implement',
      role: { kind: 'implementer' },
      runner: 'codex_cli',
      model_override: null,
      instructions: 'Implement changes',
      depends_on: ['audit_electron', 'audit_utils'],
      status: { state: 'pending' },
      revision: 1,
      retry_count: 0,
      max_retries: 2,
      verify_command: null,
      requires_verification: true,
      session_id: null,
      last_snapshot: null,
      last_output: null,
      last_diff: null,
      last_verifier_log: null,
      last_verifier_exit_code: null,
      pending_directive: null,
    },
  ],
};

it('targets reviewable work, keeping dependent steps locked', () => {
  expect(currentStep(sampleRun)?.id).toBe('audit_utils');
  expect(statusText(sampleRun.steps[1])).toBe('Ready for your review');
  expect(canSteer(sampleRun, sampleRun.steps[2])).toBe(false);
  expect(canSteer(sampleRun, sampleRun.steps[1])).toBe(true);
  expect(fileCount(sampleRun.steps[1].last_diff!)).toBe(1);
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
