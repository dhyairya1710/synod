import type {
  EngineEvent,
  ISynodAPI,
  SynodCliRunner,
  SynodRoleKind,
  SynodRunnerKind,
  SynodStepNode,
  SynodWorkflowRun,
} from '../types';

const VERIFY_COMMAND = 'npx tsc --noEmit && npx vitest run';
const VERIFY_OUTPUT = 'TypeScript: no errors\nTest Files  3 passed (3)\nTests       9 passed (9)\n9/9 tests · 580ms';
const AUDIT_OUTPUT = `Found **2 source files** (\`payload.ts\`, \`routing.ts\`) and **3 test files** in \`src/utils/\`.

- **Payloads look sound.** Roles and content are preserved.
- **Routing is covered.** Selection and fallback tests pass.
- **One cleanup.** Import \`HistoryMessage\` from \`src/types.ts\`.

Ready to review. Public behavior stays the same.`;
const AUDIT_DIFF = `diff --git a/src/utils/payload.ts b/src/utils/payload.ts
--- a/src/utils/payload.ts
+++ b/src/utils/payload.ts
@@ -1,6 +1,4 @@
-type HistoryMessage = {
-  role: string;
-  content: string;
-};
+import type { HistoryMessage } from '../types';
 
 export function buildPayload(history: HistoryMessage[]) {
   return history.map(({ role, content }) => ({ role, content }));`;

function step(
  id: string,
  role: SynodRoleKind,
  runner: SynodRunnerKind,
  overrides: Partial<SynodStepNode> = {},
): SynodStepNode {
  return {
    id, title: id, role, runner,
    model_override: null,
    instructions: '',
    depends_on: [],
    status: { state: 'pending' },
    revision: 1,
    retry_count: 0,
    max_retries: 2,
    verify_command: VERIFY_COMMAND,
    requires_verification: true,
    session_id: null,
    last_snapshot: null,
    last_output: null,
    last_diff: null,
    last_verifier_log: null,
    last_verifier_exit_code: null,
    pending_directive: null,
    ...overrides,
  };
}

function createSeedRuns(): SynodWorkflowRun[] {
  const base = {
    repo_path: '~/Desktop/synod',
    default_runner: 'codex_cli' as const,
    default_model: null,
    max_concurrency: 2,
    turns: [],
    created_at: '2026-11-30T14:10:00.000Z',
    updated_at: '2026-11-30T14:13:45.000Z',
  };
  const complete = (id: string, goal: string, time: string): SynodWorkflowRun => ({
    ...base, id, goal, created_at: time, updated_at: time,
    steps: [
      step('plan', { kind: 'planner' }, 'claude_cli'),
      step('implement', { kind: 'implementer' }, 'codex_cli', { depends_on: ['plan'] }),
      step('verify', { kind: 'verifier' }, 'claude_cli', { depends_on: ['implement'] }),
    ].map((node) => ({
      ...node,
      status: { state: 'approved' },
      last_output: node.id === 'plan'
        ? `Reviewed the scope for **${goal}** and prepared an implementation plan.`
        : node.id === 'implement'
          ? `Completed **${goal}**. The change preserves the existing public behavior and passed verification.`
          : 'Reviewed the implementation and confirmed the TypeScript and test checks pass.',
      last_verifier_exit_code: 0,
      last_verifier_log: VERIFY_OUTPUT,
    })),
  });
  return [
    {
      ...base, id: 'preview-audit', goal: 'Audit electron/ and src/utils/ in parallel',
      steps: [
        step('audit_electron', { kind: 'planner' }, 'claude_cli', {
          status: { state: 'failed', reason: 'Claude CLI exited with code 1. Re-run this step to retry the audit.' },
          last_output: 'The Electron audit stopped before producing a complete report. The CLI exited with code 1. Re-run this step or queue a fix with additional instructions.',
          last_verifier_log: 'Verification did not run because the agent process exited with code 1.',
        }),
        step('audit_utils', { kind: 'planner' }, 'codex_cli', {
          status: { state: 'needs_approval' },
          last_output: AUDIT_OUTPUT,
          last_diff: AUDIT_DIFF,
          last_verifier_exit_code: 0,
          last_verifier_log: VERIFY_OUTPUT,
        }),
        step('implement', { kind: 'implementer' }, 'codex_cli', {
          depends_on: ['audit_electron', 'audit_utils'],
          instructions: 'Apply the approved audit recommendations without changing public behavior.',
        }),
        step('verify', { kind: 'verifier' }, 'claude_cli', {
          depends_on: ['implement'],
          instructions: 'Review the implementation and run the verification gate.',
        }),
      ],
    },
    complete('preview-history-type', 'Extract shared HistoryMessage type', '2026-11-30T13:32:00.000Z'),
    complete('preview-dead-stub', 'Remove dead executeCloudTool stub', '2026-11-30T12:15:00.000Z'),
  ];
}

/** Seeded events describe the preview only; no command in this adapter is executed. */
export function getPreviewEvents(runId: string): EngineEvent[] {
  if (runId !== 'preview-audit') return [];
  let second = 0;
  const base = (stepId: string) => ({
    run_id: runId, step_id: stepId,
    timestamp: new Date(Date.parse('2026-11-30T14:13:20.000Z') + second++ * 1000).toISOString(),
  });
  const chunk = (stepId: string, text: string): EngineEvent => ({ ...base(stepId), type: 'runner_chunk', stream: 'stdout', text });
  return [
    { ...base('audit_electron'), type: 'step_started', role: { kind: 'planner' }, runner: 'claude_cli', revision: 1 },
    { ...base('audit_utils'), type: 'step_started', role: { kind: 'planner' }, runner: 'codex_cli', revision: 1 },
    chunk('audit_electron', 'Inspecting the Electron main process and preload bridge.'),
    chunk('audit_utils', 'Inspecting source and test files in src/utils/.'),
    chunk('audit_utils', JSON.stringify({
      type: 'item.completed', duration_ms: 10,
      item: {
        type: 'command_execution', command: 'rg --files src/utils', exit_code: 0,
        aggregated_output: 'src/utils/payload.ts\nsrc/utils/routing.ts\nsrc/utils/payload.test.ts\nsrc/utils/routing.test.ts\nsrc/utils/validation.test.ts',
      },
    })),
    chunk('audit_utils', 'Found 2 source files and 3 test files.'),
    chunk('audit_electron', 'Checking process lifecycle and IPC registrations.'),
    { ...base('audit_electron'), type: 'runner_chunk', stream: 'stderr', text: 'Claude CLI exited with code 1.' },
    { ...base('audit_electron'), type: 'step_failed', error: 'CLI exited with code 1. Retry the Electron audit.' },
    chunk('audit_utils', 'Payload and routing behavior are covered by the existing tests.'),
    chunk('audit_utils', 'Prepared a small shared-type cleanup for review.'),
    { ...base('audit_utils'), type: 'verify_shell_started', command: VERIFY_COMMAND },
    { ...base('audit_utils'), type: 'verify_shell_finished', command: VERIFY_COMMAND, exit_code: 0, output: VERIFY_OUTPUT },
    chunk('audit_utils', AUDIT_OUTPUT),
    { ...base('audit_utils'), type: 'step_finished', status: { state: 'needs_approval' }, revision: 1, retries: 0, output_preview: 'Audit complete. Ready for your review.' },
  ];
}

function runnerKind(runner: SynodCliRunner | undefined): SynodRunnerKind {
  if (runner === 'clipboard' || runner === 'browser_handoff') return 'browser_handoff';
  if (runner === 'claude' || runner === 'claude_cli') return 'claude_cli';
  if (runner === 'manual' || runner === 'manual_handoff') return 'manual_handoff';
  return 'codex_cli';
}

/** An isolated, in-memory ISynodAPI for the browser's interactive example workspace. */
export function createSynodPreviewApi(): ISynodAPI {
  const runs = createSeedRuns();
  const eventListeners = new Set<Parameters<ISynodAPI['onEvent']>[0]>();
  const endListeners = new Set<Parameters<ISynodAPI['onStreamEnd']>[0]>();
  const streams = new Map<string, { runId: string; timers: ReturnType<typeof setTimeout>[]; before: SynodStepNode[] }>();
  let sequence = 0;

  const now = () => new Date().toISOString();
  const copy = <T,>(value: T): T => structuredClone(value);
  const findRun = (id?: string) => {
    const run = id ? runs.find((item) => item.id === id) : runs[0];
    if (!run) throw new Error('Run not found. Select another run or create a new one.');
    return run;
  };
  const findStep = (run: SynodWorkflowRun, id: string) => {
    const node = run.steps.find((item) => item.id === id);
    if (!node) throw new Error(`Step "${id}" was not found in this run.`);
    return node;
  };
  const assertIdle = (run: SynodWorkflowRun) => {
    if ([...streams.values()].some((stream) => stream.runId === run.id)) {
      throw new Error('Wait for the active batch to finish or cancel it first.');
    }
  };
  const depsApproved = (run: SynodWorkflowRun, node: SynodStepNode) =>
    node.depends_on.every((id) => run.steps.some((item) => item.id === id && item.status.state === 'approved'));
  const releaseReady = (run: SynodWorkflowRun) => {
    for (const node of run.steps) {
      if ((node.status.state === 'pending' || node.status.state === 'stale') && depsApproved(run, node)) {
        node.status = { state: 'ready' };
      }
    }
  };
  const clearArtifacts = (node: SynodStepNode) => {
    node.last_output = null;
    node.last_diff = null;
    node.last_verifier_log = null;
    node.last_verifier_exit_code = null;
  };
  const emit = (streamId: string, event: EngineEvent) => {
    for (const listener of eventListeners) listener({ streamId, event: copy(event) });
  };
  const finish = (streamId: string, exitCode: number | null, error?: string) => {
    streams.delete(streamId);
    for (const listener of endListeners) listener({ streamId, exitCode, ...(error ? { error } : {}) });
  };

  return {
    async listRuns(limit = 30) {
      return runs.slice(0, limit).map((run) => ({
        id: run.id, goal: run.goal, repo_path: run.repo_path,
        default_runner: run.default_runner, max_concurrency: run.max_concurrency,
        total_steps: run.steps.length,
        approved_steps: run.steps.filter((node) => node.status.state === 'approved').length,
        active_status: ['running', 'needs_approval', 'failed', 'ready', 'pending'].find((state) => run.steps.some((node) => node.status.state === state)) ?? null,
        created_at: run.created_at, updated_at: run.updated_at,
      }));
    },
    async getStatus(runId) { return copy(findRun(runId)); },
    async initRun(options) {
      if (!options.goal.trim()) throw new Error('Enter a goal for the new run.');
      const runner = runnerKind(options.runner);
      const run: SynodWorkflowRun = {
        id: `preview-${Date.now()}-${++sequence}`,
        goal: options.goal.trim(),
        repo_path: options.repo?.trim() || '~/Desktop/synod',
        default_runner: runner,
        default_model: options.model || null,
        max_concurrency: Math.max(1, Math.min(8, options.maxConcurrency || 2)),
        created_at: now(), updated_at: now(), turns: [],
        steps: [
          step('plan', { kind: 'planner' }, runnerKind(options.planRunner || options.runner), { status: { state: 'ready' }, instructions: options.planInstructions || '' }),
          step('implement', { kind: 'implementer' }, runnerKind(options.implementRunner || options.runner), { depends_on: ['plan'], instructions: options.implementInstructions || '' }),
          step('verify', { kind: 'verifier' }, runnerKind(options.verifyRunner || options.runner), { depends_on: ['implement'], instructions: options.verifyInstructions || '' }),
        ].map((node) => ({ ...node, verify_command: options.verifyCmd || VERIFY_COMMAND, max_retries: options.maxRetries ?? 2 })),
      };
      runs.unshift(run);
      return copy(run);
    },
    async approveStep(stepId, runId) {
      const run = findRun(runId);
      assertIdle(run);
      const node = findStep(run, stepId);
      if (node.status.state !== 'needs_approval') throw new Error('Only a completed step awaiting approval can be approved.');
      if (!depsApproved(run, node)) throw new Error('Approve this step’s dependencies first.');
      if (node.requires_verification && node.last_verifier_exit_code !== 0) throw new Error('The verification gate must pass before approval.');
      node.status = { state: 'approved' };
      releaseReady(run);
      run.updated_at = now();
      return copy(run);
    },
    async fixStep(stepId, reason, runId) {
      const run = findRun(runId);
      assertIdle(run);
      const node = findStep(run, stepId);
      if (!reason.trim()) throw new Error('Describe what to fix before queuing a retry.');
      if (node.status.state === 'pending' || node.status.state === 'blocked') throw new Error('Complete this step’s dependencies before requesting a fix.');
      if (node.retry_count >= node.max_retries) throw new Error('This step has reached its retry limit. Create a new run to continue.');
      node.retry_count += 1;
      node.revision += 1;
      node.pending_directive = reason.trim();
      node.status = { state: depsApproved(run, node) ? 'ready' : 'pending' };
      clearArtifacts(node);
      const invalid = new Set([node.id]);
      let changed = true;
      while (changed) {
        changed = false;
        for (const child of run.steps) {
          if (!invalid.has(child.id) && child.depends_on.some((id) => invalid.has(id))) {
            invalid.add(child.id);
            child.status = { state: 'pending' };
            clearArtifacts(child);
            changed = true;
          }
        }
      }
      run.updated_at = now();
      return copy(run);
    },
    async startRun(options) {
      const run = findRun(options.runId);
      assertIdle(run);
      releaseReady(run);
      const eligible = (node: SynodStepNode) => depsApproved(run, node) && (
        node.status.state === 'ready' || (node.status.state === 'failed' && node.retry_count < node.max_retries)
      );
      const candidates = options.step
        ? [findStep(run, options.step)].filter(eligible)
        : run.steps.filter(eligible).slice(0, run.max_concurrency);
      if (!candidates.length) throw new Error('No steps are ready. Approve completed dependencies or queue a fix first.');
      const streamId = `preview-stream-${++sequence}`;
      const stream = { runId: run.id, timers: [] as ReturnType<typeof setTimeout>[], before: copy(candidates) };
      streams.set(streamId, stream);
      const schedule = (delay: number, action: () => void) => {
        stream.timers.push(setTimeout(() => { if (streams.has(streamId)) action(); }, delay));
      };
      for (const node of candidates) {
        if (node.status.state === 'failed') {
          node.retry_count += 1;
          node.revision += 1;
        }
        node.status = { state: 'running' };
        clearArtifacts(node);
        const eventBase = () => ({ run_id: run.id, step_id: node.id, timestamp: now() });
        schedule(30, () => emit(streamId, { ...eventBase(), type: 'step_started', role: node.role, runner: node.runner, revision: node.revision }));
        schedule(600, () => emit(streamId, { ...eventBase(), type: 'runner_chunk', stream: 'stdout', text: node.pending_directive ? `Applying your feedback: ${node.pending_directive}` : `Reviewing the workspace for ${node.id}.` }));
        schedule(1400, () => emit(streamId, { ...eventBase(), type: 'runner_chunk', stream: 'stdout', text: 'Workspace review complete. Preparing the result and running checks.' }));
        schedule(2300, () => emit(streamId, { ...eventBase(), type: 'verify_shell_started', command: node.verify_command || VERIFY_COMMAND }));
        schedule(3000, () => {
          node.last_verifier_log = VERIFY_OUTPUT;
          node.last_verifier_exit_code = 0;
          emit(streamId, { ...eventBase(), type: 'verify_shell_finished', command: node.verify_command || VERIFY_COMMAND, exit_code: 0, output: VERIFY_OUTPUT });
        });
        schedule(3500, () => {
          node.status = { state: 'needs_approval' };
          node.last_output = node.id === 'audit_utils' ? AUDIT_OUTPUT
            : node.id === 'audit_electron' ? 'Reviewed the Electron main process and preload bridge.\n\n- IPC handlers are registered consistently.\n- Window lifecycle cleanup is in place.\n- The previous CLI failure was resolved on retry.\n\nThe audit is complete and ready for approval.'
              : `Completed **${node.id}** for this preview run.\n\nThe simulated verification gate passed. Review the result and approve this step to release its dependents.`;
          node.last_diff = node.id === 'audit_utils' || node.id === 'implement' ? AUDIT_DIFF : null;
          node.pending_directive = null;
          run.updated_at = now();
          emit(streamId, { ...eventBase(), type: 'runner_chunk', stream: 'stdout', text: node.last_output });
          emit(streamId, { ...eventBase(), type: 'step_finished', status: node.status, revision: node.revision, retries: node.retry_count, output_preview: node.last_output });
        });
      }
      schedule(3600, () => finish(streamId, 0));
      run.updated_at = now();
      return { streamId };
    },
    async cancelRun(streamId) {
      const stream = streams.get(streamId);
      if (!stream) return false;
      for (const timer of stream.timers) clearTimeout(timer);
      const run = findRun(stream.runId);
      for (const before of stream.before) {
        const index = run.steps.findIndex((node) => node.id === before.id);
        if (run.steps[index]?.status.state === 'running') run.steps[index] = copy(before);
      }
      run.updated_at = now();
      finish(streamId, null, 'Cancelled by user');
      return true;
    },
    onEvent(callback) { eventListeners.add(callback); return () => { eventListeners.delete(callback); }; },
    onStreamEnd(callback) { endListeners.add(callback); return () => { endListeners.delete(callback); }; },
  };
}
