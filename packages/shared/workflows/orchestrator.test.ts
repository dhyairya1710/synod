import { describe, expect, it } from 'vitest';
import type { EngineEvent, SynodWorkflowRun } from '../types/workflow';
import {
  DEFAULT_WORKSPACE_DEFAULTS,
  applyEngineEventToRun,
  engineEventToLogEntry,
  formatRoleLabel,
  formatRunnerLabel,
  formatStepStatusLabel,
  getActionAvailability,
  parseWorkspaceDefaults,
  workspaceDefaultsToConfig,
  verificationResult,
} from './orchestrator';

function makeRun(): SynodWorkflowRun {
  return {
    id: 'run-1',
    goal: 'Build feature X',
    repo_path: '/tmp/repo',
    default_runner: 'claude_cli',
    default_model: null,
    max_concurrency: 2,
    created_at: '2026-11-30T10:00:00Z',
    updated_at: '2026-11-30T10:00:00Z',
    turns: [],
    steps: [
      {
        id: 'plan',
        title: 'Plan',
        role: { kind: 'planner' },
        runner: 'claude_cli',
        model_override: null,
        instructions: 'Plan it',
        depends_on: [],
        status: { state: 'ready' },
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
        id: 'implement',
        title: 'Implement',
        role: { kind: 'implementer' },
        runner: 'codex_cli',
        model_override: null,
        instructions: 'Implement it',
        depends_on: ['plan'],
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
}

describe('synodOrchestrator helpers', () => {
  it('optimistically updates step state from incoming EngineEvents', () => {
    const base = makeRun();

    const started = applyEngineEventToRun(base, {
      type: 'step_started',
      timestamp: '2026-11-30T10:00:01Z',
      run_id: 'run-1',
      step_id: 'plan',
      role: { kind: 'planner' },
      runner: 'claude_cli',
      revision: 1,
    });
    expect(started?.steps[0].status).toEqual({ state: 'running' });

    const finished = applyEngineEventToRun(started, {
      type: 'step_finished',
      timestamp: '2026-11-30T10:00:02Z',
      run_id: 'run-1',
      step_id: 'plan',
      status: { state: 'needs_approval' },
      revision: 1,
      retries: 0,
      output_preview: 'Plan complete',
    });
    expect(finished?.steps[0].status).toEqual({ state: 'needs_approval' });
    expect(finished?.steps[0].last_output).toBe('Plan complete');

    // Events for another run do not mutate the active run
    const ignored = applyEngineEventToRun(finished, {
      type: 'step_failed',
      timestamp: '2026-11-30T10:00:03Z',
      run_id: 'other-run',
      step_id: 'plan',
      error: 'ignored',
    });
    expect(ignored).toBe(finished);
  });

  it('computes action availability accurately from selection and streaming state', () => {
    const run = makeRun();
    const readyAvail = getActionAvailability(run, run.steps[0], false);
    expect(readyAvail).toEqual({
      canRunBatch: true,
      canRunSelectedStep: true,
      canApproveSelectedStep: false,
      canFixSelectedStep: true,
      canCancelStream: false,
    });

    const streamingAvail = getActionAvailability(run, run.steps[0], true);
    expect(streamingAvail.canRunBatch).toBe(false);
    expect(streamingAvail.canCancelStream).toBe(true);

    run.steps[0].status = { state: 'needs_approval' };
    const approveAvail = getActionAvailability(run, run.steps[0], false);
    expect(approveAvail.canApproveSelectedStep).toBe(true);
    expect(approveAvail.canRunBatch).toBe(false);
  });

  it('formats all EngineEvent variants and status/role labels cleanly', () => {
    const events: EngineEvent[] = [
      {
        type: 'step_started',
        timestamp: '2026-11-30T10:00:00Z',
        run_id: 'run-1',
        step_id: 'plan',
        role: { kind: 'planner' },
        runner: 'claude_cli',
        revision: 1,
      },
      {
        type: 'runner_chunk',
        timestamp: '2026-11-30T10:00:01Z',
        run_id: 'run-1',
        step_id: 'plan',
        stream: 'stderr',
        text: 'warn line',
      },
      {
        type: 'verify_shell_started',
        timestamp: '2026-11-30T10:00:02Z',
        run_id: 'run-1',
        step_id: 'verify',
        command: 'cargo test',
      },
      {
        type: 'verify_shell_finished',
        timestamp: '2026-11-30T10:00:03Z',
        run_id: 'run-1',
        step_id: 'verify',
        command: 'cargo test',
        exit_code: 0,
        output: 'ok',
      },
      {
        type: 'step_finished',
        timestamp: '2026-11-30T10:00:04Z',
        run_id: 'run-1',
        step_id: 'verify',
        status: { state: 'approved' },
        revision: 1,
        retries: 0,
        output_preview: 'Verified',
      },
      {
        type: 'step_failed',
        timestamp: '2026-11-30T10:00:05Z',
        run_id: 'run-1',
        step_id: 'verify',
        error: 'Exit code 1',
      },
    ];

    const entries = events.map((ev, i) => engineEventToLogEntry(ev, i));
    expect(entries.map((e) => e.label)).toEqual([
      'start',
      'stderr',
      'shell',
      'exit 0',
      'done',
      'failed',
    ]);
    expect(formatRoleLabel({ kind: 'ui_bot' })).toBe('UI Bot');
    expect(formatRunnerLabel('browser_handoff')).toBe('Browser (Clipboard)');
    expect(formatStepStatusLabel({ state: 'needs_verification' })).toBe(
      'Needs verification',
    );
  });

  it('runs no shell command in an unconfigured repository', () => {
    expect(parseWorkspaceDefaults({}).defaultVerifyCommand).toBe('');
  });

  it('parses and serializes workspace defaults with safe fallbacks and clamping', () => {
    expect(parseWorkspaceDefaults({})).toEqual(DEFAULT_WORKSPACE_DEFAULTS);

    const serialized = workspaceDefaultsToConfig({
      defaultRepoPath: '  /home/user/repo  ',
      defaultPlanRunner: 'codex',
      defaultImplementRunner: 'claude',
      defaultVerifyRunner: 'codex',
      defaultMaxConcurrency: 9,
      defaultVerifyCommand: '  cargo test  ',
    });
    expect(serialized).toEqual({
      default_repo_path: '/home/user/repo',
      default_plan_runner: 'codex',
      default_implement_runner: 'claude',
      default_verify_runner: 'codex',
      default_max_concurrency: '4',
      default_verify_command: 'cargo test',
    });

    expect(parseWorkspaceDefaults(serialized)).toEqual({
      defaultRepoPath: '/home/user/repo',
      defaultPlanRunner: 'codex',
      defaultImplementRunner: 'claude',
      defaultVerifyRunner: 'codex',
      defaultMaxConcurrency: 4,
      defaultVerifyCommand: 'cargo test',
    });
  });
});

it('uses the persisted reviewer outcome even when the shell passes or no shell was configured', () => {
  const run = makeRun();
  const node = run.steps[1];
  node.status = {state: 'needs_verification'};
  node.last_verifier_exit_code = 0;
  node.last_verifier_log = 'review';
  run.steps.push({...node, id: 'verify', role: {kind: 'verifier'}, depends_on: [node.id]});
  const turn = {
    id: 'turn', run_id: run.id, step_id: 'verify', turn_index: 1, revision: 1,
    role: run.steps[2].role, runner: node.runner, model: null, session_id: null,
    boss_directive: null, prompt: '', output: '', git_snapshot: null, git_diff: null,
    verifier_exit_code: 0, verifier_log: 'review', passed: false, created_at: run.updated_at,
  };
  run.turns.push(turn);
  expect(verificationResult(run, node)).toBe(false);
  turn.passed = true;
  node.last_verifier_exit_code = null;
  expect(verificationResult(run, node)).toBe(true);
  node.status = {state: 'ready'};
  expect(verificationResult(run, node)).toBeNull();
});

it('disables fix availability once retry_count reaches max_retries', () => {
  const run = makeRun();
  const step = {
    ...run.steps[0],
    status: { state: 'failed' as const, reason: 'tests failed' },
    retry_count: 2,
    max_retries: 2,
  };
  expect(getActionAvailability(run, step, false).canFixSelectedStep).toBe(false);
  expect(getActionAvailability(run, { ...step, retry_count: 1 }, false).canFixSelectedStep).toBe(true);
});

it('keeps log chunks out of graph state and displays the latest completed attempt', () => {
  const run = makeRun();
  run.steps[0].last_output = 'previous attempt';
  const base = { run_id: run.id, step_id: run.steps[0].id, timestamp: run.updated_at };
  expect(applyEngineEventToRun(run, { ...base, type: 'runner_chunk', stream: 'stdout', text: 'working' })).toBe(run);
  const finished = applyEngineEventToRun(run, { ...base, type: 'step_finished',
    status: { state: 'needs_approval' }, revision: 2, retries: 1, output_preview: 'current attempt' });
  expect(finished?.steps[0].last_output).toBe('current attempt');
});

it('persists clipboard defaults and rejects a retry with unmet dependencies', () => {
  expect(parseWorkspaceDefaults({default_plan_runner:'clipboard'}).defaultPlanRunner).toBe('clipboard');
  const run = makeRun();
  const step = {...run.steps[1],status:{state:'stale' as const}, depends_on:[run.steps[0].id]};
  run.steps[0].status = {state:'ready'};
  expect(getActionAvailability(run, step, false).canFixSelectedStep).toBe(false);
});
