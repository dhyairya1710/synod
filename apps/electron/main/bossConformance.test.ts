import { createHash } from 'node:crypto';
import * as fs from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expect, it, vi } from 'vitest';
import { BossHost } from './boss';
import { fitContext } from './bossMemory';
import { boundary, instructions, pluginPolicy, promptPrefix, skillIndex, validateBrief } from '@synod/shared/workflows/boss';
import type { Answer, Brief, Files, Request, Session, Stage } from '@synod/shared/workflows/boss';

// Only intercept the external rename boundary. Always perform the real rename first.
vi.mock('node:fs/promises', async (original) => {
  const actual = await original<typeof fs>();
  return { ...actual, rename: vi.fn(actual.rename) };
});

const errors = {
  interview: /Complete the interview/, path: /Invalid path/, missing: /Missing read-only file/,
  approval: /Approve the boundary first/, stale: /Stale request/, closed: /Task closed/,
  presence: /created or removed/, json: /Expected a JSON response/, scope: /unapproved change/,
  drift: /Files changed outside/, interrupted: /AbortError/, conflict: /Source conflict/,
  recover: /Resolve the interrupted apply/, unavailable: /Action unavailable in this stage/,
};
type Texts = Record<string, string>;
type Step = {
  action: Request['action'] | 'stop';
  goal?: string; override?: Partial<Brief>; digest?: string; requestVersion?: number;
  reply?: string; restart?: boolean; interrupt?: string; external?: Texts; staleEvidence?: boolean;
  call?: { route: string; output: string };
  greeting?: string; questions?: string[]; prompt?: string;
  error?: keyof typeof errors; stage?: Stage; version?: number; events?: string[];
  writes?: Texts; session?: Partial<Session>;
};
type Scenario = { id: string; workspace: Texts; brief: Brief; steps: Step[] };

function read(file: string) {
  expect(file).toMatch(/^[a-z-]+\.json$/);
  return JSON.parse(readFileSync(new URL('../../../tests/fixtures/boss-v1/' + file, import.meta.url), 'utf8'));
}
const manifest = read('manifest.json');
expect(manifest.schema).toBe('boss-v1');
expect(manifest.files).toBeInstanceOf(Array);
expect(manifest.files.length).toBeGreaterThan(0);
const scenarios: Scenario[] = manifest.files.flatMap((file: string) => {
  const cases = read(file);
  expect(cases).toBeInstanceOf(Array);
  expect(cases.length).toBeGreaterThan(0);
  return cases;
});
expect(new Set(scenarios.map(s => s.id)).size).toBe(scenarios.length);

function checkFiles(files: Texts) {
  expect(files).toBeTypeOf('object');
  expect(Array.isArray(files)).toBe(false);
  for (const [name, text] of Object.entries(files)) {
    expect(name).toMatch(/^[a-zA-Z0-9_-]+(?:\.[a-zA-Z0-9_-]+)*$/);
    expect(text).toBeTypeOf('string');
  }
}
function validate(s: Scenario) {
  expect(s.id).toMatch(/^[a-z][a-z0-9-]+$/);
  checkFiles(s.workspace);
  expect(s.brief.repo).toBe('$repo');
  validateBrief(s.brief);
  expect(s.steps).toBeInstanceOf(Array);
  expect(s.steps.length).toBeGreaterThan(0);
  const fields = 'action goal override digest requestVersion reply restart interrupt external call greeting questions prompt error stage version events writes session staleEvidence'.split(' ');
  for (const step of s.steps) {
    expect(Object.keys(step).filter(k => !fields.includes(k))).toEqual([]);
    for (const key of ['goal','digest','reply','interrupt','greeting','prompt'] as const)
      if (key in step) expect(step[key]).toBeTypeOf('string');
    for (const key of ['restart','staleEvidence'] as const)
      if (key in step) expect(step[key]).toBeTypeOf('boolean');
    if (step.questions) expect(step.questions).toEqual(Array(5).fill(expect.any(String)));
    if (step.requestVersion !== undefined) expect(Number.isSafeInteger(step.requestVersion)).toBe(true);
    if (step.staleEvidence) expect(step.action).toBe('accept');
    if (step.interrupt) expect(step.error).toBe('interrupted');
    expect(['ask','lock','open','approve','run','apply','accept','cancel','restore','undoLock','stop']).toContain(step.action);
    if (step.error !== undefined) expect(Object.keys(errors)).toContain(step.error);
    if (step.override) {
      expect(step.action).toBe('lock');
      expect(Object.keys(step.override).every(k => ['models','reads','writes'].includes(k))).toBe(true);
    }
    if (step.call) expect(step.call).toEqual({route: expect.any(String), output: expect.any(String)});
    if (step.stage || !['ask','stop'].includes(step.action) && !(step.action === 'lock' && step.error)) {
      expect(step.stage).toMatch(/^(WAIT_APPROVAL|PLAN|BUILD|REVIEW|RECOVERY|VERIFY|ACCEPT|DONE|BLOCKED|CANCELLED)$/);
      expect(Number.isSafeInteger(step.version) && step.version! > 0).toBe(true);
      expect(step.events).toBeInstanceOf(Array);
    }
    checkFiles(step.external ?? {});
    checkFiles(step.writes ?? {});
  }
}

const hash = (data: unknown) => createHash('sha256').update(JSON.stringify(data)).digest('hex');
it('matches the frozen boundary and binding for LF assets and a symbolic repository', () => {
  const vector = manifest.boundary;
  const sample = scenarios.find(s => s.id === vector.scenario)!;
  const generated = boundary(vector.id, sample.brief).replaceAll('\r\n', '\n');
  const installed = sample.workspace['AGENTS.md'] + '\n<!-- SYNOD managed boundary ' + vector.id + ' -->\n' + generated;
  expect(hash(generated)).toBe(vector.generatedHash);
  const binding = [promptPrefix.replaceAll('\r\n', '\n'), pluginPolicy, instructions, 'loopback', skillIndex, null];
  expect(hash([installed, generated, binding])).toBe(vector.digest);
});

it('matches the ordered JSON and UTF-8 SHA-256 vectors', () => {
  expect(manifest.vectors.length).toBeGreaterThan(0);
  for (const v of manifest.vectors) {
    expect(JSON.stringify(v.input)).toBe(v.serialized);
    expect(hash(v.input)).toBe(v.sha256);
  }
});

const m = manifest.memory;
it(m.id, async () => {
  const old = 'x'.repeat(m.olderCount);
  const provider = vi.fn(async () => JSON.stringify(m.summary));
  const result = await fitContext(m.prefix, [old, ...m.recent], m.capacity, provider, m.route);
  expect(provider.mock.calls).toEqual(m.chunks.map((size: number) => [m.route, expect.any(String), 'x'.repeat(size)]));
  expect(result).toEqual({ history: m.history, usage: m.usage });
  await expect(fitContext(old, m.recent, m.capacity, provider, m.route)).rejects.toThrow('Locked context');
  expect(provider).toHaveBeenCalledTimes(m.chunks.length);
});

async function tree(dir: string): Promise<Texts> {
  const names = await fs.readdir(dir).catch(e => {
    if (e.code === 'ENOENT') return [];
    throw e;
  });
  return Object.fromEntries(await Promise.all(names.map(async name =>
    [name, await fs.readFile(path.join(dir, name), 'utf8')])));
}

function request(step: Step, brief: Brief, current?: Session): Request {
  const { action } = step;
  if (action === 'ask') return { action, goal: step.goal ?? brief.goal, models: brief.models };
  if (action === 'lock') return { action, brief: { ...brief, ...step.override } };
  if (!current || action === 'stop') throw Error('Invalid scenario sequence');
  if (action === 'open') return { action, id: current.id };
  return { action, id: current.id, digest: step.digest ?? current.digest,
    version: step.requestVersion ?? current.version, reply: step.reply };
}

async function replay(s: Scenario, root: string) {
  const repo = path.join(root, 'project');
  const data = path.join(root, 'data');
  await fs.mkdir(repo);
  const project = { ...s.workspace };
  const brief = { ...s.brief, repo };
  const put = async (files: Texts) => {
    for (const [name, text] of Object.entries(files)) await fs.writeFile(path.join(repo, name), text);
    Object.assign(project, files);
  };
  await put(project);
  let current: Session | undefined;
  let expectedBoundary = '';
  let digest = '';
  let snapshot = '';
  let prior: Texts = {};
  const events: string[] = [];
  const backups: Files[] = [];
  const original = await vi.importActual<typeof fs>('node:fs/promises');
  const provider = vi.fn(async (_route: string, _system: string, _input: string): Promise<string> => {
    throw Error('Unscripted provider');
  });
  let host = new BossHost(data, provider);
  for (const step of s.steps) {
    // Seed a consistent synthetic checkpoint with mismatched evidence. This isolates
    // the acceptance guard from the earlier source-drift and checkpoint guards.
    if (step.staleEvidence) {
      expect(current!.stage).toBe('ACCEPT');
      const dir = path.join(data, current!.id);
      const stale = { ...current!, evidence: hash('obsolete') };
      expect(stale.evidence).not.toBe(stale.snapshot);
      const lines = prior['STATE.md'].trimEnd().split('\n');
      const row = JSON.parse(lines.pop()!.slice(2));
      lines.push('- ' + JSON.stringify({...row, checkpoint: hash(stale), evidence: stale.evidence}));
      await fs.writeFile(path.join(dir, 'STATE.md'), lines.join('\n') + '\n');
      await fs.writeFile(path.join(dir, 'session.json'), JSON.stringify(stale));
      prior = await tree(dir);
    }
    if (step.restart) host = new BossHost(data, provider);
    await put(step.external ?? {});
    provider.mockClear();
    if (step.call) provider.mockResolvedValueOnce(step.call.output);
    const renamed: string[] = [];
    vi.mocked(fs.rename).mockImplementation(async (src, dest) => {
      await original.rename(src, dest);
      if (path.dirname(String(dest)) === repo) {
        const name = path.basename(String(dest));
        renamed.push(name);
        if (name === step.interrupt) host.stop();
      }
    });
    let answer: Answer | undefined;
    if (step.action === 'stop') host.stop();
    else {
      const result = host.request(request(step, brief, current));
      if (step.error === 'interrupted') await expect(result).rejects.toMatchObject({name: 'AbortError'});
      else if (step.error) await expect(result).rejects.toThrow(errors[step.error]);
      else answer = await result;
    }
    expect(provider).toHaveBeenCalledTimes(step.call ? 1 : 0);
    if (step.call) {
      const [route, system, input] = provider.mock.calls[0];
      expect(route).toBe(step.call.route);
      if (step.action === 'ask') expect(JSON.parse(input)).toEqual({goal: brief.goal});
      else {
        expect(system).toContain(expectedBoundary);
        expect(system).toContain('Current authorized stage ' + current!.stage);
        expect(JSON.parse(input.split('\n')[1])).toMatchObject({revision: snapshot, files: scope()});
      }
    }
    if (step.action === 'ask' && !step.error) {
      expect(answer).toStrictEqual(step.greeting ? { greeting: step.greeting } : { questions: step.questions });
    }
    if (step.action === 'lock' && answer) {
      current = answer.session!;
      expect(current.id).toMatch(/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/);
      const old = project['AGENTS.md'];
      const generated = boundary(current.id, brief);
      expectedBoundary = (old ? old + '\n' : '') + '<!-- SYNOD managed boundary ' + current.id + ' -->\n' + generated;
      digest = hash([expectedBoundary, generated, [promptPrefix, pluginPolicy, instructions, 'loopback', skillIndex, null]]);
      expect(current.priorBoundaryHash).toBe(old === undefined ? undefined : hash(old));
      expect(current.newPaths).toEqual(brief.writes.filter(name => !(name in project)));
    }
    if (step.events?.includes('APPLY_STARTED')) {
      const originals = Object.fromEntries(Object.keys(current!.proposal).map(k => [k, project[k] ?? null]));
      expect(current!.originals).toEqual(originals);
      backups.push(originals);
    }
    expect(renamed).toEqual(Object.keys(step.writes ?? {}));
    for (const [name, value] of Object.entries(step.writes ?? {}))
      project[name] = value === '$boundary' ? expectedBoundary : value;
    expect(await tree(repo)).toEqual(project);
    if (!current) {
      expect(await host.list()).toEqual([]);
      expect(await tree(data)).toEqual({});
      continue;
    }
    function scope() {
      return Object.fromEntries([...brief.reads, ...brief.writes].map(name => [name, project[name] ?? null]));
    }
    if (step.events?.some(e => e === 'APPROVE' || e === 'APPLY')) snapshot = hash(scope());
    events.push(...step.events!);
    expect(await fs.readdir(data)).toEqual([current.id]);
    const stored = await tree(path.join(data, current.id));
    if (!step.events!.length) expect(stored).toEqual(prior);
    prior = stored;
    const saved: Session = JSON.parse(stored['session.json']);
    expect(saved).toMatchObject({id: current.id, brief, boundary: expectedBoundary, digest, snapshot,
      stage: step.stage, version: step.version});
    expect(new Date(saved.updated).toISOString()).toBe(saved.updated);
    const rows = stored['STATE.md'].trimEnd().split('\n').map(line => JSON.parse(line.slice(2)));
    expect(rows.map(row => row.event)).toEqual(events);
    expect(rows.map(row => row.seq)).toEqual(events.map((_, i) => i + 1));
    expect(rows.at(-1)).toMatchObject({checkpoint: hash(saved), seq: step.version, stage: step.stage,
      time: saved.updated, digest, revision: snapshot, repairs: saved.repairs, evidence: saved.evidence});
    expect(await host.list()).toEqual([{id: saved.id, updated: saved.updated, goal: brief.goal, stage: step.stage}]);
    const names = ['STATE.md','session.json'];
    if (s.workspace['AGENTS.md'] !== undefined) {
      names.push('AGENTS.backup.md');
      expect(stored['AGENTS.backup.md']).toBe(s.workspace['AGENTS.md']);
    }
    if (events.includes('PLAN')) {
      names.push('PLAN.md');
      expect(JSON.parse(stored['PLAN.md'].trim().slice(2))).toEqual({...rows.find(r => r.event === 'PLAN'), plan: saved.plan});
    }
    const before = Object.keys(stored).filter(name => name.endsWith('.before.json'));
    expect(before.map(name => JSON.parse(stored[name]))).toEqual(expect.arrayContaining(backups));
    expect(before).toHaveLength(backups.length);
    expect(Object.keys(stored).sort()).toEqual([...names,...before].sort());
    if (answer) {
      expect(Object.keys(answer).sort()).toEqual(step.prompt ? ['prompt','session'] : ['session']);
      if (step.prompt) expect(answer.prompt).toContain('Current authorized stage ' + step.prompt);
      const expected = { ...step.session };
      if (expected.evidence === '$snapshot') expected.evidence = snapshot;
      const projected = { ...saved, ...expected };
      if (step.prompt) projected.usage = expect.any(Number);
      expect(JSON.parse(JSON.stringify(answer.session))).toEqual(projected);
    }
    current = saved;
  }
}

for (const scenario of scenarios) {
  it(scenario.id, { timeout: 30000 }, async () => {
    validate(scenario);
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'synod-contract-'));
    try {
      vi.stubEnv('SYNOD_CHAT_URL', undefined);
      vi.stubEnv('SYNOD_CONTEXT_TOKENS', undefined);
      await replay(scenario, await fs.realpath(tmp));
    } finally {
      vi.unstubAllEnvs();
      vi.mocked(fs.rename).mockReset();
      await fs.rm(tmp, { recursive: true, force: true, maxRetries: 3 });
      await expect(fs.stat(tmp)).rejects.toMatchObject({code: 'ENOENT'});
    }
  });
}
