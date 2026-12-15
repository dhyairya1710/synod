import type {
  EngineEvent,
  ISynodAPI,
  SynodCliRunner,
  SynodRoleKind,
  SynodRunnerKind,
  SynodStepNode,
  SynodWorkflowRun,
} from '@synod/shared/types/workflow';

const VERIFY_COMMAND = 'npx tsc --noEmit && npx vitest run';
const VERIFY_OUTPUT = 'TypeScript: no errors\nTest Files  3 passed (3)\nTests       9 passed (9)\n9/9 tests · 580ms';
const AUDIT_OUTPUT = `The step inspector renders every changed line at once. Large patches delay tab switches.

- **Limit rendering** to one page at a time.
- **Preserve selection** when switching between steps.
- **Test** a 3,000-line patch with alternating additions and removals.

The proposed change bounds the first render.`;
const AUDIT_DIFF = `diff --git a/src/utils/diff.ts b/src/utils/diff.ts
--- a/src/utils/diff.ts
+++ b/src/utils/diff.ts
@@ -1,3 +1,5 @@
-export function visibleLines(lines: string[]) {
-  return lines;
+const pageSize = 150;
+export function visibleLines(lines: string[], page: number) {
+  const start = page * pageSize;
+  return lines.slice(start, start + pageSize);
 }`;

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
    verify_command: role.kind === 'verifier' ? VERIFY_COMMAND : null,
    requires_verification: role.kind === 'implementer',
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
    complete('preview-history-type', 'Restore inspector scroll position', '2026-11-30T13:32:00.000Z'),
    complete('preview-dead-stub', 'Handle interrupted runs', '2026-11-30T12:15:00.000Z'),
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
        aggregated_output: 'src/utils/diff.ts\nsrc/utils/workflow.ts\nsrc/utils/diff.test.ts\nsrc/utils/workflow.test.ts\nsrc/utils/validation.test.ts',
      },
    })),
    chunk('audit_utils', 'Found 2 source files and 3 test files.'),
    chunk('audit_electron', 'Checking process lifecycle and IPC registrations.'),
    { ...base('audit_electron'), type: 'runner_chunk', stream: 'stderr', text: 'Claude CLI exited with code 1.' },
    { ...base('audit_electron'), type: 'step_failed', error: 'CLI exited with code 1. Retry the Electron audit.' },
    chunk('audit_utils', 'Diff and workflow behavior are covered by the existing tests.'),
    chunk('audit_utils', 'Prepared a small paging change for review.'),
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
  const streams = new Map<string, { runId: string; timers: ReturnType<typeof setTimeout>[]; active: SynodStepNode[] }>();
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
    node.depends_on.every(id => run.steps.some(item => item.id === id && (item.status.state === 'approved' ||
      (node.role.kind === 'verifier' && item.status.state === 'needs_verification'))));
  const touch = (run: SynodWorkflowRun) => {
    run.updated_at = now();
    runs.splice(runs.indexOf(run),1);
    runs.unshift(run);
  };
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

  function revise(stepId:string,reason:string,runId:string|undefined,steer:boolean) {
      const run = findRun(runId);
      assertIdle(run);
      const node = findStep(run, stepId);
      if (!reason.trim()) throw new Error('Describe what to fix before queuing a retry.');
      if (!depsApproved(run,node)) throw Error('Complete this step’s dependencies before requesting a fix.');
      const exhausted = !steer && node.retry_count >= node.max_retries;
      if (exhausted) node.status = {state:'blocked', reason:'Max retries reached'};
      else {
        if (!steer) node.retry_count++;
        else { node.last_diff = null; node.last_snapshot = null; }
        node.revision++;
        node.pending_directive = reason.trim();
        node.status = { state: 'ready' };
      }
      const invalid = new Set([node.id]);
      if (node.role.kind === 'verifier') {
        for (const id of node.depends_on) {
          const parent = findStep(run,id);
          if (parent.requires_verification && parent.status.state === 'approved') {
            parent.status = {state:'needs_verification'};
            parent.last_verifier_exit_code = null;
            parent.last_verifier_log = null;
            invalid.add(id);
          }
        }
      }
      let changed = true;
      while (changed) {
        changed = false;
        for (const child of run.steps) {
          if (!invalid.has(child.id) && child.depends_on.some((id) => invalid.has(id))) {
            invalid.add(child.id);
            if (!['pending','blocked'].includes(child.status.state)) child.status = {state:'stale'};
            changed = true;
          }
        }
      }
      if (node.role.kind === 'verifier') releaseReady(run);
      touch(run);
      if (exhausted) throw Error('This step has reached its retry limit.');
      return copy(run);
  }

  return {
    async listRuns(limit = 20) {
      return runs.slice(0, limit).map((run) => ({
        id: run.id, goal: run.goal, repo_path: run.repo_path,
        default_runner: run.default_runner, max_concurrency: run.max_concurrency,
        total_steps: run.steps.length,
        approved_steps: run.steps.filter((node) => node.status.state === 'approved').length,
        active_status: ['running','blocked','failed','needs_verification','needs_approval','ready','stale']
          .map(state => run.steps.find(node => node.status.state === state))
          .map(node => node && `${node.id}: ${node.status.state}`).find(Boolean) ?? null,
        created_at: run.created_at, updated_at: run.updated_at,
      }));
    },
    async getStatus(runId) { return copy(findRun(runId)); },
    async initRun(options) {
      if (!options.goal.trim()) throw new Error('Enter a goal for the new run.');
      if (options.repo !== undefined && !options.repo.trim()) throw Error('Workspace cannot be blank.');
      if (options.dagFile) throw Error('Open the desktop app to load a DAG file.');
      if (options.maxConcurrency !== undefined && (!Number.isSafeInteger(options.maxConcurrency) || options.maxConcurrency < 1)) throw Error('Invalid concurrency');
      const runner = runnerKind(options.runner);
      const run: SynodWorkflowRun = {
        id: `preview-${Date.now()}-${++sequence}`,
        goal: options.goal.trim(),
        repo_path: options.repo?.trim() || '~/Desktop/synod',
        default_runner: runner,
        default_model: options.model || null,
        max_concurrency: options.maxConcurrency ?? 1,
        created_at: now(), updated_at: now(), turns: [],
        steps: [
          step('plan', { kind: 'planner' }, runnerKind(options.planRunner || options.runner), { status: { state: 'ready' }, instructions: options.planInstructions || '' }),
          step('implement', { kind: 'implementer' }, runnerKind(options.implementRunner || options.runner), { depends_on: ['plan'], instructions: options.implementInstructions || '' }),
          step('verify', { kind: 'verifier' }, runnerKind(options.verifyRunner || options.runner), { depends_on: ['implement'], instructions: options.verifyInstructions || '' }),
        ].map((node) => ({ ...node, verify_command: node.role.kind === 'verifier' ? options.verifyCmd || null : null, max_retries: node.id === 'implement' ? options.maxRetries ?? 2 : 2 })),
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
      node.status = { state: 'approved' };
      releaseReady(run);
      touch(run);
      return copy(run);
    },
    async fixStep(stepId,reason,runId) { return revise(stepId,reason,runId,false); },
    async steerStep(stepId,directive,runId) { return revise(stepId,directive,runId,true); },
    async startRun(options) {
      const run = findRun(options.runId);
      assertIdle(run);
      const auto = options.auto && !options.step;
      const ready = () => (options.step ? [findStep(run,options.step)] : run.steps)
        .filter(node => node.status.state === 'ready' && depsApproved(run,node)).slice(0,run.max_concurrency);
      if (!ready().length) throw Error('No steps are ready. Approve dependencies or queue a fix first.');
      const streamId = `preview-stream-${++sequence}`;
      const stream = {runId:run.id, timers:[] as ReturnType<typeof setTimeout>[], active:ready()};
      streams.set(streamId,stream);
      const schedule = (delay:number, action:()=>void) => {
        stream.timers.push(setTimeout(() => { if (streams.has(streamId)) action(); },delay));
      };
      function batch(remaining:number) {
        if (remaining < 1) return finish(streamId,1,'Automatic execution stopped before completion.');
        stream.active = ready();
        for (const node of stream.active) {
          node.status = {state:'running'};
          clearArtifacts(node);
          const base = () => ({run_id:run.id,step_id:node.id,timestamp:now()});
          const directive = options.directive || node.pending_directive;
          const chunk = (text:string) => emit(streamId,{...base(),type:'runner_chunk',stream:'stdout',text});
          schedule(30,()=>emit(streamId,{...base(),type:'step_started',role:node.role,runner:node.runner,revision:node.revision}));
          schedule(600,()=>chunk(directive ? `Applying your feedback: ${directive}` : `Reviewing the workspace for ${node.id}.`));
          schedule(1400,()=>chunk('Workspace review complete. Preparing the result.'));
          const command = node.verify_command;
          if (command) {
            schedule(2300,()=>emit(streamId,{...base(),type:'verify_shell_started',command}));
            schedule(3000,()=>{
              node.last_verifier_log = VERIFY_OUTPUT;
              node.last_verifier_exit_code = 0;
              emit(streamId,{...base(),type:'verify_shell_finished',command,exit_code:0,output:VERIFY_OUTPUT});
            });
          }
          schedule(3500,()=>{
            const review = node.role.kind === 'verifier';
            node.status = {state:review ? 'approved' : node.requires_verification ? 'needs_verification' : 'needs_approval'};
            node.last_output = review ? 'The sample checks passed.\nVERDICT: PASS'
              : node.id === 'audit_utils' ? AUDIT_OUTPUT
              : node.id === 'plan' ? 'I’ll review the existing behavior, make a focused change, then check the result.'
              : node.id === 'implement' ? 'The example patch shows **150 lines at a time** so large changes are easier to review. Your local files are untouched.'
              : 'The simulated step is complete.';
            if (review) {
              node.last_verifier_log ??= node.last_output;
              for (const id of node.depends_on) {
                const parent = findStep(run,id);
                if (parent.status.state === 'needs_verification' && run.steps.every(s =>
                  s.role.kind !== 'verifier' || !s.depends_on.includes(id) || s.status.state === 'approved')) {
                  parent.status = {state:'needs_approval'};
                  parent.last_verifier_log = node.last_verifier_log;
                  parent.last_verifier_exit_code = node.last_verifier_exit_code;
                }
              }
            }
            node.last_diff = node.id === 'implement' ? AUDIT_DIFF : null;
            node.pending_directive = null;
            run.turns.push({id:crypto.randomUUID(),run_id:run.id,step_id:node.id,turn_index:run.turns.length+1,
              revision:node.revision,role:node.role,runner:node.runner,model:run.default_model,session_id:null,
              boss_directive:directive,prompt:node.instructions,output:node.last_output,git_snapshot:null,git_diff:node.last_diff,
              verifier_exit_code:node.last_verifier_exit_code,verifier_log:node.last_verifier_log,passed:true,created_at:now()});
            releaseReady(run);
            touch(run);
            chunk(node.last_output);
            emit(streamId,{...base(),type:'step_finished',status:node.status,revision:node.revision,retries:node.retry_count,output_preview:node.last_output});
          });
        }
        schedule(3600,()=>{
          if (auto) {
            for (const node of run.steps) if (node.status.state === 'needs_approval') node.status = {state:'approved'};
            releaseReady(run);
            if (ready().length) return batch(remaining-1);
            if (run.steps.some(s=>s.status.state !== 'approved')) return finish(streamId,1,'Automatic execution stopped before completion.');
          }
          finish(streamId,0);
        });
        touch(run);
      }
      batch(auto ? options.maxTurns ?? 6 : 1);
      return {streamId};
    },
    async cancelRun(streamId) {
      const stream = streams.get(streamId);
      if (!stream) return false;
      stream.timers.forEach(timer=>clearTimeout(timer));
      const run = findRun(stream.runId);
      for (const node of stream.active) {
        if (node.status.state !== 'running') continue;
        node.status = {state:'failed',reason:'Execution cancelled'};
        node.pending_directive = null;
        emit(streamId,{run_id:run.id,step_id:node.id,type:'step_failed',error:node.status.reason,timestamp:now()});
      }
      touch(run);
      finish(streamId,null,'Cancelled by user');
      return true;
    },
    onEvent(callback) { eventListeners.add(callback); return () => { eventListeners.delete(callback); }; },
    onStreamEnd(callback) { endListeners.add(callback); return () => { endListeners.delete(callback); }; },
  };
}
