import { agentId, handoff } from '../utils/agents';
import config from '../../../boss/plugins.json';
import template from '../../../boss/templates/AGENTS.md?raw';
import master from '../../../boss/SYSTEM_PROMPT.md?raw';

export type Routes = typeof config.models;
export const routes = config.models;
export const pluginPolicy = config.plugins;
export function requireCapability(role: 'PLAN' | 'BUILD' | 'VERIFY', plugin: keyof typeof config.plugins) {
  if (!config.roles[role].includes(plugin) || !config.plugins[plugin].enabled)
    throw Error('Disabled capability ' + plugin + ' for ' + role);
}
export const labels: Record<keyof Routes, string> = {
  triage_grill: 'Interview',
  plan: 'Plan',
  build: 'Build',
  verify: 'Verify',
  compactor: 'Compactor',
};
export type Brief = {
  goal: string;
  repo: string;
  stack: string;
  acceptance: string;
  edge: string;
  reads: string[];
  writes: string[];
  ui: boolean;
  models: Routes;
};
export type Stage =
  | 'WAIT_APPROVAL'
  | 'PLAN'
  | 'BUILD'
  | 'REVIEW'
  | 'RECOVERY'
  | 'VERIFY'
  | 'ACCEPT'
  | 'DONE'
  | 'BLOCKED'
  | 'CANCELLED';
export type Files = Record<string, string | null>;
export type Session = {
  id: string;
  digest: string;
  boundary: string;
  brief: Brief;
  stage: Stage;
  updated: string;
  version: number;
  plan: string;
  summary: string;
  report: string;
  repairs: number;
  evidence: string;
  proposal: Files;
  originals?: Files;
  priorBoundaryHash?: string;
  newPaths?: string[];
  checks?: string[];
  recovery?: Record<string, 'written' | 'pending' | 'conflict'>;
  backupName?: string;
  previousReport?: string;
  restored?: boolean;
  snapshot: string;
  changed: string[];
  usage?: number;
  log?: string;
};
export type Row = Pick<Session, 'id' | 'stage' | 'updated'> & { goal: string };
export type Request =
  | { action: 'ask'; goal: string; models: Routes; reply?: string }
  | { action: 'lock'; brief: Brief }
  | { action: 'open'; id: string }
  | {
      action: 'approve' | 'run' | 'apply' | 'accept' | 'cancel' | 'restore' | 'undoLock';
      id: string;
      digest: string;
      version: number;
      reply?: string;
    };
export type Answer = { questions?: string[]; greeting?: string; session?: Session; prompt?: string };
export type BossAPI = {
  request(input: Request): Promise<Answer>;
  list(): Promise<Row[]>;
  stop(): Promise<void>;
};
export const greeting = (goal: string) =>
  /^(?:hi+|hey+|hello+|yo|thanks|thank you|good (?:morning|evening|afternoon)|how are you|namaste)(?: there| synod| boss)?[\s!.,?👋]*$/iu.test(
    goal.trim(),
  );
export const uiGoal = (goal: string) =>
  /\b(ui|ux|website|app|interface|page|css|button|screen|panel|design|layout|frontend|dashboard)\b/i.test(
    goal,
  );
export function questions(goal: string) {
  const bug = /\b(fix|broken|bug|error|crash)\b/i.test(goal);
  return [
    bug
      ? 'Which stack and steps reproduce the issue?'
      : 'Which stack and existing conventions should I follow?',
    bug ? 'What should happen after the fix?' : 'What result would convince you this works?',
    uiGoal(goal)
      ? 'Which screen sizes and interaction states matter most?'
      : 'Which edge cases or compatibility constraints should I protect?',
    'Which files may I read or change?',
    'Which stage models and checks should I use?',
  ];
}
export function validateRoutes(models: Routes) {
  if (!models || Object.keys(models).length !== 5) throw Error('Choose five routes.');
  for (const key of Object.keys(routes) as (keyof Routes)[]) {
    const value = models[key];
    if (
      typeof value !== 'string' ||
      (!agentId(value) && !/^[\w./:-]{1,120}$/.test(value)) ||
      (key === 'compactor' && handoff(value)) ||
      (value === 'local' && !['triage_grill', 'compactor'].includes(key)) ||
      (value === 'manual' && ['triage_grill', 'compactor'].includes(key))
    )
      throw Error('Invalid model for ' + labels[key]);
  }
}
export function validateBrief(b: Brief) {
  validateRoutes(b.models);
  if (
    typeof b.ui !== 'boolean' ||
    greeting(b.goal) ||
    [b.goal, b.repo, b.stack, b.acceptance, b.edge].some(
      (s) => typeof s !== 'string' || !s.trim() || s.length > 16000 || s.includes('\0'),
    )
  )
    throw Error('Complete the brief and select a workspace.');
  if (![b.reads, b.writes].every((a) => Array.isArray(a) && a.length <= 24))
    throw Error('Use at most 24 files per list.');
  const paths = [...new Set([...b.reads, ...b.writes])];
  if (new Set(paths.map((p) => p.toLowerCase())).size !== paths.length)
    throw Error('Keep path casing consistent.');
  for (const p of paths) {
    if (
      typeof p !== 'string' ||
      p.length > 240 ||
      p
        .split('/')
        .some(
          (part) =>
            !/^[\w-][\w. -]*$/.test(part) ||
            /[. ]$/.test(part) ||
            /^(?:agents\.md|skill\.md|plugins\.json|state\.md|plan\.md|node_modules|con|aux|prn|nul|com\d|lpt\d|credentials|secrets?|id_rsa)(?:\.|$)/i.test(
              part,
            ) ||
            /\.(pem|key|pfx)$/i.test(part),
        )
    )
      throw Error('Use exact relative file paths with forward slashes. Invalid path ' + p);
  }
}
export function boundary(id: string, b: Brief) {
  validateBrief(b);
  if (b.reads.length + b.writes.length)
    for (const role of ['PLAN', 'BUILD', 'VERIFY'] as const) requireCapability(role, 'workspace.read');
  if (b.writes.length) requireCapability('BUILD', 'workspace.patch');
  requireCapability('VERIFY', 'checks.run');
  const roles = Object.fromEntries(
    Object.entries(config.roles).map(([role, tools]) => [
      role,
      tools.filter(
        (t) =>
          config.plugins[t as keyof typeof config.plugins]?.enabled &&
          (t === 'workspace.patch'
            ? b.writes.length
            : t === 'workspace.read'
              ? b.reads.length + b.writes.length
              : true),
      ),
    ]),
  );
  const policy = {
    id,
    ...b,
    reads: [...new Set([...b.reads, ...b.writes])],
    roles,
    plugins: [...new Set(Object.values(roles).flat())],
    skills: b.ui ? config.skills : [],
    checks: [
      'File integrity',
      'JSON syntax where applicable',
      'Evidence for acceptance criteria',
      'User review',
    ],
    repair_limit: 2,
  };
  const encode = (s: unknown) =>
    JSON.stringify(s, null, 2).replaceAll(String.fromCharCode(96), '\\u0060').replaceAll('<', '\\u003c');
  const fields: Record<string, string> = {
    task_id: id,
    decision_record: '    ' + encode(b.goal),
    policy_json: encode(policy),
  };
  return template.replace(/\{\{(\w+)\}\}/g, (_, key: string) => fields[key]);
}

export type Model = (route: string, system: string, input: string) => Promise<string>;
export const parseJSON = (raw: string) => {
  try {
    return JSON.parse(
      raw
        .trim()
        .replace(/^```(?:json)?\s*/i, '')
        .replace(/\s*```$/, ''),
    );
  } catch {
    throw Error('Expected a JSON response. Check the requested format and try again.');
  }
};
export async function interview(goal: string, models: Routes, model: Model, reply?: string): Promise<Answer> {
  if (typeof goal !== 'string' || !goal.trim() || goal.length > 16000)
    throw Error('Enter a goal of up to 16,000 characters.');
  if (greeting(goal)) return { greeting: 'Hello! What would you like to work on?' };
  validateRoutes(models);
  const items = questions(goal);
  if (models.triage_grill !== 'local') {
    const instructions =
      master +
      '\nGRILL_ME only. Return only a JSON array of three tailored questions, in order about stack, acceptance and edge cases. The host asks about permissions and model choices.';
    const input = JSON.stringify({ goal });
    const manual = handoff(models.triage_grill);
    if (manual && !reply) return { prompt: instructions + '\n' + input };
    if (reply !== undefined && (!manual || typeof reply !== 'string' || reply.length > 16000))
      throw Error('Invalid interview reply.');
    const result: unknown = parseJSON(
      manual ? reply! : await model(models.triage_grill, instructions, input),
    );
    if (
      !Array.isArray(result) ||
      result.length !== 3 ||
      result.some((v) => typeof v !== 'string' || !v.trim() || v.length > 300)
    )
      throw Error('The interview model must return three questions.');
    items.splice(0, 3, ...result);
  }
  return { questions: items };
}
export const instructions = {
  PLAN: 'Return an ordered plan as plain text. Include exact files, dependencies and acceptance checks. Do not edit.',
  BUILD:
    'Return only JSON {"summary":"what changed","files":{"relative/path":"entire replacement text"}}. Only listed writable paths. No deletions. For read-only work put the deliverable in summary and return empty files.',
  VERIFY:
    'Independently review the supplied artifacts and acceptance criteria. Return only JSON {"status":"pass","evidence":"specific findings covering each criterion"}. Other statuses are fail or blocked. Mark missing evidence blocked. Never invent test results.',
};
export const promptPrefix = master;
export const limits = config.context;
export const skillIndex = config.skills;
