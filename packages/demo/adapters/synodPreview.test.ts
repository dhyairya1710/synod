import { afterEach, describe, expect, it, vi } from 'vitest';
import { createSynodPreviewApi, getPreviewEvents } from './synodPreview';

afterEach(() => { vi.useRealTimers(); });

describe('browser preview workflow', () => {
  it.each(['clipboard', 'browser_handoff'] as const)('normalizes %s runners and accepts auto run options', async (runner) => {
    vi.useFakeTimers();
    const api = createSynodPreviewApi();
    const run = await api.initRun({ goal: 'Review via browser', runner, planRunner: runner, implementRunner: runner, verifyRunner: runner });
    expect(run.default_runner).toBe('browser_handoff');
    expect(run.steps.map((node) => node.runner)).toEqual(['browser_handoff', 'browser_handoff', 'browser_handoff']);
    const { streamId } = await api.startRun({ runId: run.id, auto: true, maxTurns: 6 });
    expect((await api.getStatus(run.id)).steps[0].status.state).toBe('running');
    await api.cancelRun(streamId);
  });

  it('provides isolated snapshots and accurate approval counts', async () => {
    const api = createSynodPreviewApi();
    const runs = await api.listRuns();
    expect(runs.map((run) => run.approved_steps)).toEqual([0, 3, 3]);
    expect(getPreviewEvents(runs[0].id)).toHaveLength(15);
    const snapshot = await api.getStatus(runs[0].id);
    snapshot.steps[0].status = { state: 'approved' };
    expect((await api.getStatus(runs[0].id)).steps[0].status.state).toBe('failed');
  });

  it('keeps dependent steps pending until every parent is approved', async () => {
    vi.useFakeTimers();
    const api = createSynodPreviewApi();
    await api.approveStep('audit_utils', 'preview-audit');
    expect((await api.getStatus('preview-audit')).steps[2].status.state).toBe('pending');
    await expect(api.startRun({ runId: 'preview-audit', step: 'implement' })).rejects.toThrow('No steps are ready');
    await expect(api.startRun({ runId: 'preview-audit' })).rejects.toThrow('No steps');
    await api.fixStep('audit_electron','Retry','preview-audit');
    await api.startRun({ runId: 'preview-audit' });
    await vi.advanceTimersByTimeAsync(4000);
    const beforeApproval = await api.getStatus('preview-audit');
    expect(beforeApproval.steps[0].status.state).toBe('needs_approval');
    expect(beforeApproval.steps[0].retry_count).toBe(1);
    expect(beforeApproval.steps[2].status.state).toBe('pending');
    const approved = await api.approveStep('audit_electron', 'preview-audit');
    expect(approved.steps[2].status.state).toBe('ready');
    expect(approved.steps[3].status.state).toBe('pending');
  });

  it('fails running steps on cancellation and emits no later events', async () => {
    vi.useFakeTimers();
    const api = createSynodPreviewApi();
    const events = vi.fn();
    const ended = vi.fn();
    api.onEvent(events);
    api.onStreamEnd(ended);
    await api.fixStep('audit_electron','Retry','preview-audit');
    const { streamId } = await api.startRun({ runId: 'preview-audit' });
    await vi.advanceTimersByTimeAsync(1600);
    expect(events).toHaveBeenCalledTimes(3);
    expect(await api.cancelRun(streamId)).toBe(true);
    await vi.advanceTimersByTimeAsync(5000);
    expect(events).toHaveBeenCalledTimes(4);
    expect(events.mock.calls.at(-1)?.[0].event.type).toBe('step_failed');
    expect(ended).toHaveBeenCalledExactlyOnceWith({ streamId, exitCode: null, error: 'Cancelled by user' });
    const restored = (await api.getStatus('preview-audit')).steps[0];
    expect(restored.status.state).toBe('failed');
    expect(restored.retry_count).toBe(1);
    expect(await api.cancelRun(streamId)).toBe(false);
  });

  it('invalidates all descendant approvals when a completed step is fixed', async () => {
    const api = createSynodPreviewApi();
    const revised = await api.fixStep('plan', 'Check the shared type import.', 'preview-history-type');
    expect(revised.steps.map((node) => node.status.state)).toEqual(['ready', 'stale', 'stale']);
    expect(revised.steps[0].pending_directive).toBe('Check the shared type import.');
    expect(revised.steps[0].revision).toBe(2);
    expect(revised.steps[0].last_output).toBeTruthy();
    await expect(api.approveStep('implement', revised.id)).rejects.toThrow('Only a completed step');
  });

  it('enforces retries, input validation and running-state guards', async () => {
    vi.useFakeTimers();
    const api = createSynodPreviewApi();
    await expect(api.fixStep('audit_utils', ' ', 'preview-audit')).rejects.toThrow('Describe what to fix');
    await api.fixStep('audit_utils', 'First change', 'preview-audit');
    await api.fixStep('audit_utils', 'Second change', 'preview-audit');
    await expect(api.fixStep('audit_utils', 'Third change', 'preview-audit')).rejects.toThrow('retry limit');
    expect((await api.getStatus('preview-audit')).steps[1].status.state).toBe('blocked');
    const run = await api.initRun({goal:'test'});
    const { streamId } = await api.startRun({ runId: run.id });
    await expect(api.fixStep('plan', 'More changes', run.id)).rejects.toThrow('active batch');
    await expect(api.startRun({ runId: run.id })).rejects.toThrow('active batch');
    await api.cancelRun(streamId);
  });

  it('creates a new workflow with selected runners and honors event cleanup', async () => {
    vi.useFakeTimers();
    const api = createSynodPreviewApi();
    await expect(api.initRun({ goal: ' ' })).rejects.toThrow('Enter a goal');
    const run = await api.initRun({ goal: 'Review lifecycle', repo: '/tmp/example', runner: 'codex', planRunner: 'claude', maxConcurrency: 2, maxRetries: 1 });
    expect(run.steps.map((node) => node.status.state)).toEqual(['ready', 'pending', 'pending']);
    expect(run.steps[0].runner).toBe('claude_cli');
    expect(run.steps[1].runner).toBe('codex_cli');
    const listener = vi.fn();
    const off = api.onEvent(listener);
    await api.startRun({ runId: run.id });
    off();
    await vi.advanceTimersByTimeAsync(4000);
    expect(listener).not.toHaveBeenCalled();
    expect((await api.getStatus(run.id)).steps[0].status.state).toBe('needs_approval');
    expect((await api.listRuns())[0].id).toBe(run.id);
  });
});

it('preserves the verifier gate, status priority, turn log and auto budget',async () => {
  vi.useFakeTimers();
  const api = createSynodPreviewApi();
  expect((await api.listRuns())[0].active_status).toBe('audit_electron: failed');
  const end = vi.fn();
  api.onStreamEnd(end);
  const run = await api.initRun({goal:'review', verifyCmd:'test'});
  expect(run.steps.map(node => node.verify_command)).toEqual([null,null,'test']);
  await api.startRun({runId:run.id,auto:true,maxTurns:2});
  await vi.runAllTimersAsync();
  const saved = await api.getStatus(run.id);
  expect(saved.steps.map(s=>s.status.state)).toEqual(['approved','needs_verification','ready']);
  expect(saved.turns).toHaveLength(2);
  expect(end.mock.calls[0][0].exitCode).toBe(1);
  await expect(api.approveStep('implement',run.id)).rejects.toThrow();
  await api.startRun({runId:run.id,auto:true});
  await vi.runAllTimersAsync();
  expect((await api.getStatus(run.id)).steps.every(n=>n.status.state==='approved')).toBe(true);
});

it('revokes prior verification on reviewer retry and steers without spending retries',async ()=>{
  const api = createSynodPreviewApi();
  const revised = await api.fixStep('verify','repeat review','preview-history-type');
  expect(revised.steps.map(s=>s.status.state)).toEqual(['approved','needs_verification','ready']);
  const steered = await api.steerStep('implement','adjust',revised.id);
  expect(steered.steps[1].retry_count).toBe(0);
  expect(steered.steps[1].revision).toBe(2);
  expect(steered.steps[2].status.state).toBe('stale');
});
