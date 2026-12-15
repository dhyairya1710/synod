import { createHash, randomUUID } from 'node:crypto';
import * as fs from 'node:fs/promises';
import path from 'node:path';
import { handoff } from '@synod/shared/utils/agents';
import { terminalDirectory } from './validation';
import {
  pluginPolicy,
  boundary,
  instructions,
  interview,
  parseJSON,
  promptPrefix,
  skillIndex,
  validateBrief,
} from '@synod/shared/workflows/boss';
import type { Answer, Files, Model, Request, Row, Session } from '@synod/shared/workflows/boss';
import { fitContext, provider, receipt } from './bossMemory';

const hash = (data: unknown) => createHash('sha256').update(JSON.stringify(data)).digest('hex');
const marker = '<!-- SYNOD managed boundary ';
const missing = (error: unknown) => (error as NodeJS.ErrnoException).code === 'ENOENT';
const date = () => new Date().toISOString();
const short = (text: unknown) => typeof text === 'string' && text.trim() && text.length <= 16000;
const validateID = (id: string) => {
  if (!/^[a-f0-9-]{36}$/.test(id)) throw Error('Invalid task ID.');
};
const binding = () => [
  promptPrefix,
  pluginPolicy,
  instructions,
  process.env.SYNOD_CHAT_URL || 'loopback',
  skillIndex,
  process.env.SYNOD_CONTEXT_TOKENS,
];
const signature = (s: Session) => hash([s.boundary, boundary(s.id, s.brief), binding()]);
async function filePath(root: string, relative: string): Promise<string | null> {
  let current = root;
  for (const name of relative.split('/')) {
    current = path.join(current, name);
    const info = await fs.lstat(current).catch((e) => {
      if (missing(e)) return null;
      throw e;
    });
    if (!info) {
      if (current !== path.join(root, relative))
        throw Error('Choose a file in an existing folder. Missing ' + current);
      return null;
    }
    if (info.isSymbolicLink() || (await fs.realpath(current)) !== current)
      throw Error('Linked or aliased path denied. ' + relative);
    if (current !== path.join(root, relative)) {
      if (!info.isDirectory()) throw Error('Expected a directory.');
    } else if (!info.isFile() || info.nlink !== 1 || info.size > 512000)
      throw Error('Use regular text files up to 512 KB. ' + relative);
  }
  return current;
}
async function inspect(root: string, relative: string) {
  const current = await filePath(root, relative);
  if (current === null) return null;
  const data = await fs.readFile(current);
  if (data.includes(0) || !Buffer.from(data.toString()).equals(data))
    throw Error('Only UTF-8 text is supported.');
  return data.toString();
}
async function replace(file: string, text: string) {
  const tmp = file + '.' + randomUUID() + '.tmp';
  try {
    const mode = await fs.stat(file).then(
      (s) => s.mode & 0o777,
      () => 0o600,
    );
    await fs.writeFile(tmp, text, { flag: 'wx', mode, flush: true });
    await fs.rename(tmp, file);
  } finally {
    await fs.rm(tmp, { force: true });
  }
}
async function readScope(s: Session) {
  const files: Files = Object.create(null);
  for (const name of new Set([...s.brief.reads, ...s.brief.writes])) {
    files[name] = await inspect(s.brief.repo, name);
    if (files[name] === null && !s.brief.writes.includes(name)) throw Error('Missing input ' + name);
  }
  return files;
}
function checks(files: Files) {
  const failures: string[] = [];
  for (const [name, body] of Object.entries(files)) {
    if (!body?.trim()) failures.push(name + ' is empty or missing');
    else if (name.endsWith('.json'))
      try {
        JSON.parse(body);
      } catch {
        failures.push(name + ' contains invalid JSON');
      }
  }
  return failures;
}

export class BossHost {
  root: string;
  private controller?: AbortController;
  private interviewKey?: string;
  private supplied?: Model;
  constructor(root: string, model?: Model) {
    this.root = root;
    this.supplied = model;
  }
  stop() {
    this.controller?.abort();
    this.interviewKey = undefined;
  }
  private async load(id: string): Promise<Session> {
    validateID(id);
    const dir = path.join(this.root, id);
    let data = JSON.parse(
      await fs.readFile(path.join(dir, 'session.json'), 'utf8').catch((e) => {
        if (missing(e)) return 'null';
        throw e;
      }),
    );
    const record = (await fs.readFile(path.join(dir, 'STATE.md'), 'utf8')).trim().split('\n').at(-1);
    const checkpoint = record && JSON.parse(record.slice(2)).checkpoint;
    if (!checkpoint || !data || hash(data) !== checkpoint) {
      // A crash between the journal append and the final rename can leave a staged checkpoint.
      const staged = await fs.readFile(path.join(dir, 'session.pending.json'), 'utf8').catch(() => null);
      if (!staged || hash(JSON.parse(staged)) !== checkpoint)
        throw Error('Task checkpoint mismatch. Inspect the journal before continuing.');
      data = JSON.parse(staged);
    }
    if (data.id !== id) throw Error('Invalid task record.');
    validateBrief(data.brief);
    return data;
  }
  async list(): Promise<Row[]> {
    const entries = await fs.readdir(this.root).catch((e) => {
      if (missing(e)) return [];
      throw e;
    });
    const rows: Row[] = [];
    for (const id of entries) {
      if (!/^[a-f0-9-]{36}$/.test(id)) continue;
      const s = await this.load(id).catch(() => null);
      if (s) rows.push({ id, stage: s.stage, updated: s.updated, goal: s.brief.goal });
    }
    return rows.sort((a, b) => b.updated.localeCompare(a.updated));
  }
  private async save(s: Session, event: string): Promise<Answer> {
    s.version++;
    s.updated = date();
    const dir = path.join(this.root, s.id);
    const row = {
      checkpoint: hash(s),
      seq: s.version,
      time: s.updated,
      event,
      stage: s.stage,
      digest: s.digest,
      revision: s.snapshot,
      changed: s.changed,
      repairs: s.repairs,
      evidence: s.evidence,
      report: s.report,
      log: s.log,
    };
    const pending = path.join(dir, 'session.pending.json');
    await replace(pending, JSON.stringify(s));
    await fs.appendFile(path.join(dir, 'STATE.md'), '- ' + JSON.stringify(row) + '\n', { mode: 0o600 });
    if (event === 'PLAN')
      await fs.appendFile(path.join(dir, 'PLAN.md'), '- ' + JSON.stringify({ ...row, plan: s.plan }) + '\n', {
        mode: 0o600,
      });
    await fs.rename(pending, path.join(dir, 'session.json'));
    return { session: s };
  }
  async request(req: Request): Promise<Answer> {
    if (this.controller) throw Error('Another Boss action is running.');
    const controller = (this.controller = new AbortController());
    try {
      return await this.handle(req, controller.signal);
    } finally {
      this.controller = undefined;
    }
  }
  private async handle(req: Request, signal: AbortSignal): Promise<Answer> {
    const model = this.supplied ?? provider(signal);
    if (req.action === 'ask') {
      this.interviewKey = undefined;
      const result = await interview(req.goal, req.models, model, req.reply);
      signal.throwIfAborted();
      if (result.questions) this.interviewKey = hash([req.goal, req.models]);
      return result;
    }
    if (req.action === 'lock') {
      const b = structuredClone(req.brief);
      validateBrief(b);
      if (hash([b.goal, b.models]) !== this.interviewKey)
        throw Error('Complete the interview for this goal and model selection first.');
      b.repo = terminalDirectory(b.repo);
      if (!path.isAbsolute(b.repo)) throw Error('Choose an absolute workspace path.');
      b.repo = await fs.realpath(b.repo);
      if (
        !(await fs.stat(b.repo)).isDirectory() ||
        b.repo === path.parse(b.repo).root ||
        b.repo.startsWith(this.root)
      )
        throw Error('Choose a project folder.');
      // Validate only metadata here. Source contents stay private until approval.
      const newPaths: string[] = [];
      for (const name of new Set([...b.reads, ...b.writes])) {
        if ((await filePath(b.repo, name)) === null) {
          if (!b.writes.includes(name))
            throw Error('Missing read-only file ' + name + '. Edit the file list and try again.');
          newPaths.push(name);
        }
      }
      const id = randomUUID();
      const dir = path.join(this.root, id);
      const old = await inspect(b.repo, 'AGENTS.md');
      let base = old ?? '';
      const offset = base.lastIndexOf(marker);
      if (offset >= 0) {
        const prior = await this.load(base.slice(offset + marker.length, offset + marker.length + 36));
        if (prior.boundary !== base || prior.brief.repo !== b.repo)
          throw Error('Existing managed instructions were edited. Reconcile AGENTS.md first.');
        base = base.slice(0, offset);
      }
      const text =
        base + (base && !base.endsWith('\n') ? '\n' : '') + marker + id + ' -->\n' + boundary(id, b);
      if (Buffer.byteLength(text) > 512000) throw Error('Boundary too large.');
      await fs.mkdir(dir, { recursive: true, mode: 0o700 });
      if (old !== null)
        await fs.writeFile(path.join(dir, 'AGENTS.backup.md'), old, { flag: 'wx', mode: 0o600 });
      const s: Session = {
        id,
        brief: b,
        boundary: text,
        priorBoundaryHash: old === null ? undefined : hash(old),
        newPaths,
        digest: '',
        stage: 'WAIT_APPROVAL',
        updated: date(),
        version: 0,
        plan: '',
        summary: '',
        report: '',
        evidence: '',
        snapshot: '',
        proposal: {},
        changed: [],
        repairs: 0,
      };
      s.digest = signature(s);
      if ((await inspect(b.repo, 'AGENTS.md')) !== old)
        throw Error('Instructions changed during confirmation.');
      signal.throwIfAborted();
      await this.save(s, 'LOCK');
      await replace(path.join(b.repo, 'AGENTS.md'), text);
      this.interviewKey = undefined;
      return { session: s };
    }
    const s = await this.load(req.id);
    if (req.action === 'open' && s.stage !== 'RECOVERY') return { session: s };
    if (req.action !== 'open' && (req.digest !== s.digest || req.version !== s.version))
      throw Error('Stale request. Reopen this task.');
    if (['DONE', 'CANCELLED', 'BLOCKED'].includes(s.stage)) throw Error('Task closed.');
    if (req.action === 'cancel' && s.stage === 'RECOVERY')
      throw Error('Resolve the interrupted apply first.');
    if (req.action === 'cancel') {
      s.stage = 'CANCELLED';
      return this.save(s, 'CANCEL');
    }
    const dir = path.join(this.root, s.id);
    const root = s.brief.repo;
    const guard = async () => {
      signal.throwIfAborted();
      if (
        signature(s) !== s.digest ||
        (await fs.realpath(root)) !== root ||
        (await inspect(root, 'AGENTS.md')) !== s.boundary
      )
        throw Error('Boundary changed. Create and approve a fresh brief.');
    };
    await guard();
    if (req.action === 'undoLock' && s.stage === 'WAIT_APPROVAL' && s.priorBoundaryHash) {
      const old = await fs.readFile(path.join(dir, 'AGENTS.backup.md'), 'utf8');
      if (hash(old) !== s.priorBoundaryHash) throw Error('The backup has changed.');
      await guard();
      await replace(path.join(root, 'AGENTS.md'), old);
      s.stage = 'CANCELLED';
      s.restored = true;
      return this.save(s, 'RESTORE_BOUNDARY');
    }
    if (req.action === 'approve' && s.stage === 'WAIT_APPROVAL') {
      // Bind the first handoff to the files seen when approval was given.
      const initial = await readScope(s);
      if (
        s.newPaths &&
        s.brief.writes.some((name) => s.newPaths!.includes(name) !== (initial[name] === null))
      )
        throw Error('A file was created or removed since confirmation. Renew the brief.');
      s.snapshot = hash(initial);
      await guard();
      s.stage = 'PLAN';
      return this.save(s, 'APPROVE');
    }
    if (s.stage === 'WAIT_APPROVAL') throw Error('Approve the boundary first.');
    const files = await readScope(s);
    const edited = Object.keys(s.proposal);
    if (s.stage === 'RECOVERY') {
      // Reconstruct progress from disk. A crash can happen between any two renames.
      if (!s.originals || !s.backupName) throw Error('Missing recovery record.');
      const state: NonNullable<Session['recovery']> = Object.create(null);
      for (const name of edited) {
        state[name] =
          files[name] === s.originals[name]
            ? 'pending'
            : files[name] === s.proposal[name]
              ? 'written'
              : 'conflict';
      }
      if (req.action === 'open') return { session: { ...s, recovery: state } };
      if (req.action === 'restore') {
        for (const name of edited) {
          const original = s.originals[name];
          if (state[name] !== 'written' || typeof original !== 'string') continue;
          await guard();
          if ((await inspect(root, name)) !== s.proposal[name])
            throw Error('File changed. Stop and inspect ' + name);
          await replace(path.join(root, name), original);
        }
        const after = await readScope(s);
        s.changed = [
          ...new Set([...s.changed, ...edited.filter((name) => after[name] === s.proposal[name])]),
        ];
        s.recovery = Object.fromEntries(
          edited.map((name) => [
            name,
            after[name] === s.originals![name]
              ? 'pending'
              : after[name] === s.proposal[name]
                ? 'written'
                : 'conflict',
          ]),
        );
        s.stage = 'CANCELLED';
        return this.save(s, 'RESTORE');
      }
      if (
        req.action !== 'apply' ||
        Object.values(state).includes('conflict') ||
        hash({ ...files, ...s.originals }) !== s.snapshot
      )
        throw Error('Source conflict. Preserve other edits and start a new review.');
    } else if (s.snapshot && hash(files) !== s.snapshot) {
      throw Error('Files changed outside this task. Review and renew the boundary.');
    }
    if (req.action === 'open') return { session: s };
    if (req.action === 'apply' && (s.stage === 'REVIEW' || s.stage === 'RECOVERY')) {
      if (edited.some((name) => !s.brief.writes.includes(name))) throw Error('File outside approved scope.');
      if (s.stage === 'REVIEW' && edited.length) {
        s.originals = Object.fromEntries(edited.map((name) => [name, files[name]]));
        s.backupName = randomUUID() + '.before.json';
        await fs.writeFile(path.join(dir, s.backupName), JSON.stringify(s.originals), {
          flag: 'wx',
          mode: 0o600,
          flush: true,
        });
        s.stage = 'RECOVERY';
        await this.save(s, 'APPLY_STARTED');
      }
      for (const name of edited) {
        await guard();
        const text = s.proposal[name];
        const current = await inspect(root, name);
        if (current === text) continue;
        if (typeof text !== 'string' || current !== s.originals?.[name])
          throw Error('File changed. Stop and inspect ' + name);
        await replace(path.join(root, name), text);
      }
      await guard();
      s.snapshot = hash({ ...files, ...s.proposal });
      if (hash(await readScope(s)) !== s.snapshot) throw Error('Write verification failed.');
      s.changed = [...new Set([...s.changed, ...edited])];
      s.proposal = {};
      delete s.originals;
      delete s.backupName;
      s.stage = 'VERIFY';
      s.previousReport = s.report;
      s.report = '';
      s.evidence = '';
      delete s.checks;
      return this.save(s, 'APPLY');
    }
    if (
      req.action === 'accept' &&
      s.stage === 'ACCEPT' &&
      s.report &&
      s.evidence === s.snapshot &&
      !checks(files).length
    ) {
      s.stage = 'DONE';
      return this.save(s, 'ACCEPT');
    }
    if (req.action !== 'run' || !(['PLAN', 'BUILD', 'VERIFY'] as string[]).includes(s.stage))
      throw Error('Action unavailable in this stage.');
    const stage = s.stage as keyof typeof instructions;
    const route = s.brief.models[stage.toLowerCase() as 'plan' | 'build' | 'verify'];
    const skill =
      stage === 'VERIFY' && s.brief.ui
        ? (await import('../../../boss/skills/check-monochrome/SKILL.md?raw')).default
        : '';
    const system = [promptPrefix, s.boundary, skill, 'Current authorized stage ' + stage, instructions[stage]]
      .filter(Boolean)
      .join('\n');
    const failures = stage === 'VERIFY' ? checks(files) : [];
    const current = JSON.stringify({
      revision: s.snapshot,
      files,
      plan: s.plan,
      changed: s.changed,
      findings: stage === 'BUILD' ? [...(s.checks ?? []), s.report].join('\n') : undefined,
      result: stage === 'VERIFY' ? s.summary : undefined,
      hostChecks: stage === 'VERIFY' ? failures : undefined,
    });
    const history = (await fs.readFile(path.join(dir, 'STATE.md'), 'utf8'))
      .trim()
      .split('\n')
      .map((row) => {
        const e = JSON.parse(row.slice(2));
        return JSON.stringify({ seq: e.seq, event: e.event, changed: e.changed, report: e.report });
      });
    const capacity = Number(process.env.SYNOD_CONTEXT_TOKENS || 32768);
    if (!Number.isSafeInteger(capacity) || capacity < 8192) throw Error('Invalid context capacity.');
    const view = await fitContext(
      system + current + '{"history":}\n',
      history,
      capacity,
      model,
      s.brief.models.compactor,
    );
    const input = JSON.stringify({ history: view.history }) + '\n' + current;
    s.usage = view.usage;
    if (handoff(route) && !req.reply) return { session: s, prompt: system + '\n' + input };
    if (!handoff(route) && req.reply !== undefined) throw Error('This route requires a model response.');
    const raw = handoff(route) ? req.reply! : await model(route, system, input);
    await guard();
    if (hash(await readScope(s)) !== s.snapshot) throw Error('Files changed during the stage.');
    s.log = await receipt(dir, raw, stage);
    if (stage === 'PLAN') {
      if (!short(raw)) throw Error('Keep the plan within 16,000 characters.');
      s.plan = raw;
      s.stage = 'BUILD';
    } else if (stage === 'BUILD') {
      const result = parseJSON(raw);
      if (
        !short(result?.summary) ||
        !result.files ||
        typeof result.files !== 'object' ||
        Array.isArray(result.files)
      )
        throw Error('Provide a summary and files object.');
      for (const [file, body] of Object.entries(result.files)) {
        if (
          !s.brief.writes.includes(file) ||
          typeof body !== 'string' ||
          !body.trim() ||
          body.includes('\0') ||
          Buffer.byteLength(body) > 512000
        )
          throw Error('Invalid or unapproved change to ' + file);
      }
      s.proposal = Object.fromEntries(
        Object.entries(result.files as Files).filter(([name, content]) => files[name] !== content),
      );
      s.originals = Object.fromEntries(Object.keys(s.proposal).map((name) => [name, files[name]]));
      s.summary = result.summary;
      s.stage = 'REVIEW';
    } else {
      const result = parseJSON(raw);
      if (!short(result?.evidence) || !['pass', 'fail', 'blocked'].includes(result.status))
        throw Error('Provide verification status and evidence.');
      s.checks = failures;
      s.report = result.evidence;
      s.evidence = s.snapshot;
      if (!failures.length && result.status === 'pass') s.stage = 'ACCEPT';
      else if (s.repairs < 2 && result.status !== 'blocked' && s.brief.writes.length) {
        s.repairs++;
        s.stage = 'BUILD';
      } else s.stage = 'BLOCKED';
    }
    return this.save(s, stage);
  }
}
