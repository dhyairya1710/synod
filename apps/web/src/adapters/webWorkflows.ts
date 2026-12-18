import type { ReviewSource } from '@synod/shared/workflows/reviewModel';
import type { NativeRun, NativeTask, Team, Roles, Proposal, WorkflowsAPI } from '@synod/shared/contracts/native';
import { isConversationUuid as uuid, isSafeNonBlankText } from '@synod/shared/conversation/validation';
import { validModel } from './webConversation';
import { check, relative, response } from './webProject';

export interface WorkflowTransport {
  roles(provider?: 'codex'): Promise<unknown>;
  saveRoles(team: Team): Promise<unknown>;
  delegate(id: string, plan: string): Promise<unknown>;
  approve(id: string, revision: string, digest: string): Promise<unknown>;
  reject(id: string, revision: string, digest: string): Promise<unknown>;
  verify(id: string): Promise<unknown>;
  proposal(id: string): Promise<unknown>;
  list(): Promise<unknown>;
  create(input: NativeTask): Promise<unknown>;
  get(id: string): Promise<unknown>;
  start(id: string): Promise<unknown>;
  cancel(id: string): Promise<unknown>;
  events(id: string, receive: (run: unknown) => void): Promise<void>;
}

function parseTeam(value: unknown): Team {
  check(value && typeof value === 'object');
  const { boss, implementer, provider } = value as Partial<Team>;
  check(validModel(boss) && validModel(implementer) && typeof provider === 'string' &&
    (provider === 'codex' || /^https?:\/\/(127\.0\.0\.1|\[::1\])(:\d{1,5})?$/.test(provider)));
  const { agents } = value as Partial<Team>;
  if (agents != null) {
    check(Array.isArray(agents) && agents.length <= 8);
    for (const agent of agents) {
      check(agent && isSafeNonBlankText(agent.name, 64) && validModel(agent.model) &&
        typeof agent.enabled === 'boolean' && typeof agent.guidance === 'string' &&
        agent.guidance.length <= 16384 && Array.isArray(agent.skills) &&
        agent.skills.every((s: unknown) => typeof s === 'string' && s.length <= 40));
    }
  }
  return { boss, implementer, provider, agents: agents?.length ? agents : undefined };
}

function parseRoles(raw: unknown): Roles {
  const { saved, models, provider, status } = response(raw);
  check(typeof status === 'string' && (provider === null || typeof provider === 'string') &&
    Array.isArray(models) && models.length <= 100 && models.every(m => validModel(m)));
  return { provider, status, models, saved: saved === null ? null : parseTeam(saved) };
}

function taskFields({ task, path, revision, model }: Partial<Record<keyof NativeTask, unknown>>): NativeTask {
  check(isSafeNonBlankText(task, 2000) && typeof path === 'string' && relative(path) &&
    typeof revision === 'string' && /^[a-f0-9]{64}$/.test(revision) && validModel(model));
  return { task, path, revision, model };
}

function run(raw: unknown, expected?: string): NativeRun {
  const data = response(raw);
  const { id, status, events, error } = data;
  check(uuid(id) && (!expected || id === expected));
  check(status === 'planned' || status === 'created' || status === 'running' || status === 'cancelled' ||
    status === 'failed' || status === 'interrupted' || status === 'review' || status === 'applied' ||
    status === 'conflict' || status === 'rejected' || status === 'recovery' ||
    status === 'verified' || status === 'verification_failed');
  check(error === null || (typeof error === 'string' && /^[a-z_]{1,40}$/.test(error)));
  check(Array.isArray(events) && events.length <= 16 && events.every(message => isSafeNonBlankText(message, 512)));
  const team = data.team == null ? undefined : parseTeam(data.team);
  const plan = data.plan ?? undefined;
  const instructions = data.instructions ?? undefined;
  check(plan === undefined || isSafeNonBlankText(plan, 2000));
  check(status !== 'planned' || (team && plan));
  check(instructions === undefined || (typeof instructions === 'string' && instructions.length <= 32768));
  const advice = data.advice ?? [];
  check(Array.isArray(advice) && advice.length <= 16 && advice.every(a =>
    a && typeof a.name === 'string' && validModel(a.model) && typeof a.peer === 'boolean' &&
    typeof a.text === 'string' && a.text.length <= 4096));
  return { ...taskFields(data), team, advice, plan, instructions, id, status, error, events: [...events] };
}

export function webWorkflows(wire?: WorkflowTransport, canApply = false): WorkflowsAPI | undefined {
  if (!wire || (['roles', 'saveRoles', 'delegate', 'create', 'start', 'list', 'get', 'cancel', 'events', 'proposal', 'verify', 'approve', 'reject'] as const)
    .some(key => typeof wire[key] !== 'function')) return;
  const byId = async (method: 'get' | 'start' | 'cancel' | 'verify', id: string) => {
    check(uuid(id));
    return run(await wire[method](id), id);
  };
  return {
    canApply,
    async roles(provider) { return parseRoles(await wire.roles(provider)); },
    async saveRoles(team) { return parseRoles(await wire.saveRoles(parseTeam(team))); },
    async delegate(current) {
      check(uuid(current.id) && current.status === 'planned' && current.plan && current.team);
      return run(await wire.delegate(current.id, current.plan), current.id);
    },
    async decide(current, digest, action) {
      check(current.status === 'review' && uuid(current.id) && /^[a-f0-9]{64}$/.test(digest));
      check(action === 'reject' || (action === 'approve' && canApply));
      return run(await wire[action](current.id, current.revision, digest), current.id);
    },
    verify: id => byId('verify', id),
    async proposal(current) {
      check(uuid(current.id));
      const { id, path, revision, before, after, digest } = response(await wire.proposal(current.id));
      check(id === current.id && path === current.path && revision === current.revision);
      const bytes = new TextEncoder();
      check(typeof before === 'string' && typeof after === 'string' && before !== after &&
        !before.includes('\0') && !after.includes('\0') && after.trim() &&
        bytes.encode(before).length <= 32768 && bytes.encode(after).length <= 32768 &&
        typeof digest === 'string' && /^[a-f0-9]{64}$/.test(digest));
      const hash = async (text: string) =>
        Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes.encode(text))),
          b => b.toString(16).padStart(2, '0')).join('');
      check(await hash(before) === revision && await hash(after) === digest);
      return { before, after, digest };
    },
    async list() {
      const { runs } = response(await wire.list());
      check(Array.isArray(runs) && runs.length <= 50);
      const items = runs.map(item => run(item));
      check(new Set(items.map(item => item.id)).size === items.length);
      return items;
    },
    async create(input) {
      const fields = taskFields(input);
      fields.team = parseTeam(input.team);
      if (input.guidance) {
        check(/^[a-f0-9]{64}$/.test(input.guidance));
        fields.guidance = input.guidance;
      }
      const created = run(await wire.create(fields));
      // The next request starts model work. Bind it to exactly what the user selected.
      check(created.status === 'created' && created.task === fields.task && created.path === fields.path &&
        created.revision === fields.revision && created.model === fields.model &&
        JSON.stringify(created.team) === JSON.stringify(fields.team));
      if (fields.guidance) {
        check(typeof created.instructions === 'string');
        const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(created.instructions));
        check(Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, '0')).join('') === fields.guidance);
      } else check(created.instructions === undefined);
      return created;
    },
    get: id => byId('get', id),
    start: id => byId('start', id),
    cancel: id => byId('cancel', id),
    async events(id, receive) {
      check(uuid(id));
      let finished = false;
      await wire.events(id, raw => {
        check(!finished);
        const next = run(raw, id);
        finished = next.status !== 'running';
        receive(next);
      });
      check(finished, 'interrupted');
    },
  };
}

export function reviewSource(run: NativeRun, edit: Proposal): ReviewSource {
  return {
    reviewNotice: run.status === 'conflict' ? 'External edit detected' :
      run.status === 'recovery' ? 'Inspect interrupted write' : run.status !== 'review' ? 'Saved proposal' : undefined,
    id: run.id, version: 1, stage: 'REVIEW', summary: run.task,
    brief: { reads: [run.path], writes: [run.path], acceptance: run.task },
    originals: { [run.path]: edit.before }, proposal: { [run.path]: edit.after },
    changed: [], report: '', evidence: edit.digest,
  };
}
