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

  it('restores running steps on cancellation and emits no later events', async () => {
    vi.useFakeTimers();
    const api = createSynodPreviewApi();
    const events = vi.fn();
    const ended = vi.fn();
    api.onEvent(events);
    api.onStreamEnd(ended);
    const { streamId } = await api.startRun({ runId: 'preview-audit' });
    await vi.advanceTimersByTimeAsync(1600);
    expect(events).toHaveBeenCalledTimes(3);
    expect(await api.cancelRun(streamId)).toBe(true);
    await vi.advanceTimersByTimeAsync(5000);
    expect(events).toHaveBeenCalledTimes(3);
    expect(ended).toHaveBeenCalledExactlyOnceWith({ streamId, exitCode: null, error: 'Cancelled by user' });
    const restored = (await api.getStatus('preview-audit')).steps[0];
    expect(restored.status.state).toBe('failed');
    expect(restored.retry_count).toBe(0);
    expect(await api.cancelRun(streamId)).toBe(false);
  });

  it('invalidates all descendant approvals when a completed step is fixed', async () => {
    const api = createSynodPreviewApi();
    const revised = await api.fixStep('plan', 'Check the shared type import.', 'preview-history-type');
    expect(revised.steps.map((node) => node.status.state)).toEqual(['ready', 'pending', 'pending']);
    expect(revised.steps[0].pending_directive).toBe('Check the shared type import.');
    expect(revised.steps[0].revision).toBe(2);
    expect(revised.steps.every((node) => node.last_verifier_exit_code === null)).toBe(true);
    expect(revised.steps.every((node) => node.last_output === null)).toBe(true);
    await expect(api.approveStep('implement', revised.id)).rejects.toThrow('Only a completed step');
  });

  it('enforces retries, input validation and running-state guards', async () => {
    vi.useFakeTimers();
    const api = createSynodPreviewApi();
    await expect(api.fixStep('audit_utils', ' ', 'preview-audit')).rejects.toThrow('Describe what to fix');
    await api.fixStep('audit_utils', 'First change', 'preview-audit');
    await api.fixStep('audit_utils', 'Second change', 'preview-audit');
    await expect(api.fixStep('audit_utils', 'Third change', 'preview-audit')).rejects.toThrow('retry limit');
    const { streamId } = await api.startRun({ runId: 'preview-audit', step: 'audit_utils' });
    await expect(api.fixStep('audit_utils', 'More changes', 'preview-audit')).rejects.toThrow('active batch');
    await expect(api.startRun({ runId: 'preview-audit' })).rejects.toThrow('active batch');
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
