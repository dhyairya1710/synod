import type { NativeRun, NativeTask, WorkflowsAPI } from '@synod/shared/contracts/native';
import { projectMessage } from '../adapters/webProject';

interface Snapshot {
  history: NativeRun[];
  current?: NativeRun;
  problem: string;
  busy: '' | 'loading' | 'starting' | 'cancelling' | 'deciding' | 'verifying';
  draft: string;
}

// Keep one observer per tab. Only explicit actions below can create or start
// a workflow. Remounting the IDE and recovering streams are read-only.
export function workflowSession(api: WorkflowsAPI) {
  let state: Snapshot = { history: [], problem: '', busy: 'loading', draft: '' };
  const listeners = new Set<() => void>();
  let generation = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;

  function update(change: Partial<Snapshot>) {
    state = { ...state, ...change };
    for (const listener of listeners) listener();
  }
  function reset() {
    clearTimeout(timer);
    return ++generation;
  }
  function publish(run: NativeRun) {
    const history = state.history.some(r => r.id === run.id)
      ? state.history.map(r => r.id === run.id ? run : r)
      : [run, ...state.history].slice(0, 50);
    update({ current: run, history });
  }
  function watch(run: NativeRun, epoch: number) {
    if (epoch !== generation || run.status !== 'running') return;
    void api.events(run.id, next => {
      if (epoch !== generation) return;
      publish(next);
      if (state.problem) update({ problem: '' });
    }).catch(() => {
      if (epoch !== generation || state.current?.status !== 'running') return;
      update({ problem: 'Execution stream interrupted. Checking saved status…' });
      timer = setTimeout(() => { if (epoch === generation) void refresh(run.id); }, 1500);
    });
  }
  async function refresh(id?: string, notice = '') {
    const epoch = reset();
    update({ busy: 'loading', problem: notice });
    try {
      const history = await api.list();
      if (epoch !== generation) return;
      const selected = history.find(r => r.status === 'running') ?? history.find(r => r.id === id)
        ?? (!state.draft && history[0] && ['planned', 'review', 'applied', 'recovery', 'interrupted', 'verification_failed'].includes(history[0].status) ? history[0] : undefined);
      const current = selected && await api.get(selected.id);
      if (epoch !== generation) return;
      update({ history, current, busy: '' });
      if (current) {
        publish(current);
        watch(current, epoch);
      }
    } catch (error) {
      if (epoch === generation) update({ busy: '', problem: projectMessage(error) });
    }
  }
  async function mutate(busy: 'starting' | 'cancelling' | 'deciding' | 'verifying', operation: () => Promise<NativeRun>) {
    if (state.busy || !listeners.size) return;
    const epoch = reset();
    update({ busy, problem: '' });
    try {
      const run = await operation();
      if (epoch !== generation) return;
      publish(run);
      update({ busy: '', draft: '' });
      watch(run, epoch);
    } catch (error) {
      // A lost acknowledgement may hide successful execution. Reconcile by
      // identity. Never replay creation, start, or cancellation.
      if (epoch === generation) await refresh(state.current?.id, projectMessage(error));
    }
  }

  return {
    getSnapshot: () => state,
    roles: api.roles,
    saveRoles: api.saveRoles,
    delegate(run: NativeRun) {
      if (state.current === run && run.status === 'planned') return mutate('starting', () => api.delegate(run));
    },
    proposal: api.proposal,
    canApply: api.canApply,
    decide(run: NativeRun, digest: string, action: 'approve' | 'reject') {
      if (state.current?.id === run.id) return mutate('deciding', () => api.decide(run, digest, action));
    },
    verify(run: NativeRun) {
      if (state.current?.id === run.id) return mutate('verifying', () => api.verify(run.id));
    },
    subscribe(listener: () => void) {
      listeners.add(listener);
      if (listeners.size === 1) {
        const epoch = reset();
        queueMicrotask(() => { if (epoch === generation) void refresh(state.current?.id); });
      }
      return () => { listeners.delete(listener); if (!listeners.size) reset(); };
    },
    draft(text: string) { update({ draft: text }); },
    compose(seed?: string) {
      if (state.current?.status === 'running' || (state.busy && state.busy !== 'loading')) return;
      update({ current: undefined, draft: seed ?? state.draft, problem: '' });
    },
    refresh(id?: string) {
      if (!state.busy) return refresh(id ?? state.current?.id);
    },
    start(input: NativeTask) {
      if (state.current) return;
      return mutate('starting', async () => {
        const epoch = generation;
        const created = await api.create(input);
        if (epoch !== generation) return created;
        publish(created);
        return api.start(created.id);
      });
    },
    cancel() {
      const run = state.current;
      if (run?.status === 'running') return mutate('cancelling', () => api.cancel(run.id));
    },
  };
}

export type WorkflowSession = ReturnType<typeof workflowSession>;
