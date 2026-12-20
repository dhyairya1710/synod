import { check, projectMessage, relative, response, type ProjectTransport } from './webProject';

export const runners = { codex: 'Codex', 'codex-api': 'Codex · Restricted API', claude: 'Claude Code', agy: 'Antigravity', opencode: 'OpenCode', local: 'Local model' };
export const modes = { guided: 'Guided', ask: 'Ask', autonomous: 'Autonomous', custom: 'Custom' };
export const profiles = { efficient: 'Efficient', balanced: 'Balanced', council: 'Council', custom: 'Custom' };
export const checks = {
  node: 'node --test --test-isolation=none --permission --allow-fs-read=. --preserve-symlinks --preserve-symlinks-main --test-reporter=tap',
  npm: 'npm ci --ignore-scripts --no-audit --no-fund && npm test',
  cargo: 'cargo test --workspace --locked',
  python: 'python -m unittest discover',
};
export const stages = {
  running: 'In progress', planned: 'Plan ready', answered: 'Plan complete',
  review: 'Ready for your review', blocked: 'Needs attention', published: 'Branch created',
  cancelled: 'Cancelled', failed: 'Task failed', rejected: 'Rejected', interrupted: 'Interrupted',
};
export type Runner = keyof typeof runners;
const findings = ['detected','unverified','missing','invalid_path','shim','unsupported'] as const;
export type Discovery = { project?: Runner[]; states: Record<Runner, typeof findings[number]>; windows: boolean };
export function parseDiscovery(raw: unknown): Discovery {
  const {states, windows, project} = response(raw);
  check(record(states) && typeof windows === 'boolean' &&
    Object.keys(runners).every(id => findings.some(value => value === states[id])));
  check(project === undefined || (Array.isArray(project) && project.every(id => known(runners,id))));
  return {states: states as Discovery['states'], windows, ...(project && {project:project as Runner[]})};
}
export interface Config {
  runner: Runner; planner: Runner; reviewer: Runner;
  model: string; plannerModel?: string; reviewerModel?: string;
  mode: keyof typeof modes; profile: keyof typeof profiles; check: keyof typeof checks;
  retries: number; budget: number; window: number; pins: string[]; limitToPins?: boolean;
}
export interface Summary { id: string; goal: string; status: keyof typeof stages }
export interface Task extends Summary {
  version: number; config: Config; base: string; plan: string; paths: string[]; tree: string;
  diff: string; exit: number | null; log: string; events: string[]; branch: string;
  error: string; feedback: string; calls: number; estimated: number; last_input: number;
  reported: number; cached: number; charged?: number; last_reported_input?: number; reported_calls?: number; reported_input?: number; reported_output?: number;
}
export interface Library { history: Summary[]; agents: Runner[]; git: boolean; isolatedNode?: boolean }
type Mutation = { action: 'start'; goal: string; config: Config }
  | { action: 'cancel' | 'get'; id: string }
  | { action: 'approve' | 'reject'; id: string; version: number }
  | { action: 'revise'; id: string; version: number; feedback: string }
  | { action: 'publish'; id: string; version: number; tree: string };
const record = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value);
const known = (index: object, key: unknown) => typeof key === 'string' && Object.hasOwn(index, key);
const natural = (n: unknown) => typeof n === 'number' && Number.isSafeInteger(n) && n >= 0;
const strings = (value: unknown): value is string[] =>
  Array.isArray(value) && value.every(item => typeof item === 'string');
const hash = (value: unknown) => typeof value === 'string' && /^(?:[a-f\d]{40}|[a-f\d]{64})?$/.test(value);

function summary(raw: unknown): asserts raw is Summary {
  check(record(raw) && typeof raw.id === 'string' && /^[\da-f-]{36}$/.test(raw.id) &&
    typeof raw.goal === 'string' && raw.goal.length <= 8000 && known(stages, raw.status));
}

export function currentStep(t:Pick<Task,'status'|'events'>) {
  if (t.status !== 'running') return stages[t.status];
  const event = t.events.at(-1) ?? '';
  if (event.startsWith('Reading committed')) return 'Reading committed paths';
  if (event.startsWith('Running approved checks')) return 'Running approved checks';
  if (event.startsWith('plan ·')) return 'Boss is planning';
  // A repair reuses the implementation step after the host invalidates the failed tree.
  if (event.startsWith('Repairing the implementation') ||
      (event.startsWith('implement ·') && t.events.at(-2)?.startsWith('Repairing the implementation'))) {
    return 'Repairing a failed check';
  }
  if (event.startsWith('implement ·')) return 'Preparing edits';
  if (event.startsWith('review ·')) return 'Reviewing changes';
  return stages.running;
}

export function parseTask(value: unknown, id?: string): Task {
  summary(value);
  check(record(value) && (!id || value.id === id) && natural(value.version) &&
    strings(value.paths) && value.paths.every(relative) && strings(value.events) &&
    hash(value.base) && hash(value.tree) && (value.exit === null || Number.isSafeInteger(value.exit)) &&
    ['plan','diff','log','branch','error','feedback'].every(k => typeof value[k] === 'string') &&
    ['calls','estimated','last_input','reported','cached'].every(k => natural(value[k])) &&
    ['reported_input','reported_output','reported_calls','charged','last_reported_input'].every(k => value[k] === undefined || natural(value[k])));
  const c = value.config;
  check(record(c) && [c.runner,c.planner,c.reviewer].every(r => known(runners,r)) &&
    known(modes,c.mode) && known(profiles,c.profile) && known(checks,c.check) &&
    typeof c.model === 'string' && strings(c.pins) && [c.retries,c.budget,c.window].every(natural) &&
    Number(c.window) > 0 && Number(c.budget) > 0);
  if (value.status === 'review') check(!!value.tree && !!value.base && !!value.diff && value.exit === 0);
  return value as unknown as Task;
}

export type OpeningStatus = 'idle' | 'choosing' | 'opening' | 'ready' | 'cancelled' | 'timeout' | 'denied' | 'busy' | 'launch_failed';
const openingStatuses: readonly OpeningStatus[] = ['idle', 'choosing', 'opening', 'ready', 'cancelled', 'timeout', 'denied', 'busy', 'launch_failed'];
export type ProbeResult = { status: string; runnerVersion?: string; requests: number | null; stage?: string; elapsedMs?: number };
export function probeResult(raw: unknown): ProbeResult {
  const { status, runnerVersion, requests, stage, elapsedMs } = response(raw);
  check(typeof status === 'string' && /^[a-z_]{1,64}$/.test(status));
  return {
    status,
    runnerVersion: typeof runnerVersion === 'string' && /^\d+\.\d+\.\d+$/.test(runnerVersion) ? runnerVersion : undefined,
    requests: typeof requests === 'number' && natural(requests) ? requests : null,
    stage: typeof stage === 'string' && /^[a-z_]{1,32}$/.test(stage) ? stage : undefined,
    elapsedMs: typeof elapsedMs === 'number' && natural(elapsedMs) ? elapsedMs : undefined,
  };
}
export function webTasks(wire?: ProjectTransport) {
  if (!wire?.tasks) return;
  const tasks = wire.tasks;
  return {
    opening: wire.opening ? async (): Promise<OpeningStatus> => {
      const { status } = response(await wire.opening!());
      check(typeof status === 'string' && openingStatuses.some(item => item === status));
      return status as OpeningStatus;
    } : undefined,
    canConfirm: !!wire.confirm,
    probe: wire.probe ? async (runner: Runner, model: string) => probeResult(await wire.probe!(runner,model)) : undefined,
    eligibility: wire.eligibility ? async (runner: Runner, model: string) => probeResult(await wire.eligibility!(runner,model)) : undefined,
    cancelProbe: wire.cancelProbe ? async () => response(await wire.cancelProbe!()).cancelled === true : undefined,
    discover: wire.agents ? async () => parseDiscovery(await wire.agents!()) : undefined,
    async list(): Promise<Library> {
      const { history, agents, git, isolatedNode } = response(await tasks());
      check(Array.isArray(history) && strings(agents) && agents.every(a => known(runners,a)) && typeof git === 'boolean');
      history.forEach(summary);
      return { history, agents: agents as Runner[], git, isolatedNode: isolatedNode === true };
    },
    async request(input: Mutation) {
      return parseTask(response(await tasks(input)).task, 'id' in input ? input.id : undefined);
    },
  };
}
export type TaskAPI = NonNullable<ReturnType<typeof webTasks>>;

const messages: Record<string,string> = {
  git_required: 'Install Git and reopen Synod to run a project task.',
  git_root_required: 'Open the root folder of a Git repository to run this task.',
  commit_required: 'Commit a starting revision before running a task.',
  git_failed: 'Git could not read or prepare this revision. Check repository access and try again.',
  linked_files_unsupported: 'This repository contains links or submodules. Choose a project with regular files.',
  agent_login: 'Sign in to the CLI in PowerShell, then test it in Setup → Coding agents.',
  agent_model: 'The provider rejected the model. Check the CLI default or set a supported model ID in Task settings.',
  agent_quota: 'The provider reported a usage limit. Wait for it to reset or change the model or provider.',
  agent_failed: 'The agent could not complete its request. Check its sign-in and model settings.',
  invalid_agent_path: 'Invalid coding agent executable path. Open Setup → Coding agents for the required filename and restart Synod.',
  agent_shim: 'Only a script shim was found. Open Setup → Coding agents to configure the native executable.',
  agent_unavailable: 'The selected agent is unavailable. Check the installation or choose another agent.',
  check_unavailable: 'Install Node 24 or newer to run isolated tests.',
  agent_tool: 'The agent attempted a tool call. Synod accepts text proposals only.',
  agent_restricted: 'This agent cannot run a repository task under the current restrictions. Choose an available coding agent.',
  agent_scratch_home: 'Windows denied access to the isolated Codex home. Restricted Codex is unavailable on this host. Use a supported Windows host. No API key was read and no trusted fallback ran.',
  agent_isolation: 'Restricted Codex stopped. Check Windows AppContainer support, Node 24+ and Codex 0.177.4. No trusted fallback ran.',
  agent_api_key: 'Add or update the Synod/OpenAI generic credential in Windows Credential Manager with an OpenAI API key. Then test again. ChatGPT sign-in is separate.',
  agent_broker_network: 'The restricted provider request failed. Check access to api.openai.com and retry.',
  agent_broker_model: 'Restricted Codex requires API access to gpt-5.3-codex. Check the project’s model permissions.',
  agent_isolated_roles: 'Restricted Codex requires Guided mode, Efficient execution and the same restricted agent for every role. Use gpt-5.3-codex or leave model IDs blank.',
  agent_offline_probe: 'Codex failed its offline Windows check. Verify the native executable and AppContainer support in Setup → Coding agents.',
  agent_launch: 'Windows could not start the CLI. Check the executable path and launch permissions, then test again.',
  agent_version_timeout: 'The CLI version check timed out. Run the CLI with --version in PowerShell, then retry in Setup → Coding agents.',
  agent_version_invalid: 'The CLI returned an unreadable version. Check --version in PowerShell and use the native executable.',
  agent_version_failed: 'The CLI version command exited unsuccessfully. Run it with --version in PowerShell to check the installation.',
  agent_version: 'Unsupported CLI version. See Setup → Coding agents for the tested version.',
  timeout: 'The request timed out. Check the provider connection and try again.',
  isolation_unavailable: 'This task requires a supported Windows sandbox. Start a new Guided task with Node 24 or newer, or choose Ask for a plan only.',
  check_failed: 'The test process could not finish. Check its dependencies and runtime.',
  check_package_boundary: 'Node could not read a package manifest inside the sandbox. Commit a package.json at the project root with the correct module type and start a new task.',
  no_tests: 'The check found no tests. Choose a command that exercises the change.',
  budget_limit: 'Task budget reached. Start a new task with more tokens or a smaller scope.',
  context_limit: 'This context exceeds the limit. Remove pinned paths or increase the context window.',
  invalid_edits: 'The agent returned edits Synod could not validate. Try a more specific goal.',
  ambiguous_edit: 'The proposed change did not match a unique section of the file.',
  outside_plan: 'The agent proposed changes outside the approved paths.',
  diff_too_large: 'The diff exceeds the review limit. Try a smaller change.',
  branch_conflict: 'Could not safely create the branch. Check local branches before retrying.',
  candidate_changed: 'Files changed during verification. This result cannot be published.',
  stale_revision: 'The project or task revision changed. Reload the task and check the current Git base.',
  invalid_input: 'Check the goal, selected agents, token limits and pinned paths.',
  selection_cancelled: 'No folder selected.',
  selection_timeout: 'The Windows folder dialog timed out. Choose again or enter the folder in the Windows prompt.',
  selection_failed: 'Windows could not start the folder dialog. Try the alternate Windows prompt.',
  workspace_unavailable: 'Synod could not read this folder. Check folder permissions or choose a different local folder.',
  workspace_busy: 'Another operation has this project open. Finish it or close the other Synod session, then retry.',
  interrupted: 'Synod stopped before the task completed. Inspect the last known activity before starting again.',
};
export function taskMessage(error: unknown) {
  const key = typeof error === 'string' ? error : record(error) ? error.code : '';
  return typeof key === 'string' && Object.hasOwn(messages,key) ? messages[key] : projectMessage({code:key});
}

export function defaults(agents: Runner[]): Config {
  const runner = agents[0] ?? 'local';
  return { runner, planner: runner, reviewer: runner, model: '',
    check: 'node', retries: 2, profile: 'efficient', mode: 'guided', pins: [], budget: 120000, window: 32000 };
}

export function validateConfig(c: Config, agents: Runner[]) {
  if (!agents.length) return 'Install a supported CLI or start a local model server, then refresh.';
  const assigned = [c.planner,c.runner,c.reviewer];
  if (assigned.includes('codex-api') && (assigned.some(id => id !== 'codex-api') ||
    c.mode !== 'guided' || c.profile !== 'efficient' ||
    [c.model,c.plannerModel,c.reviewerModel].some(id => id && id !== 'gpt-5.3-codex'))) {
    return taskMessage('agent_isolated_roles');
  }
  const roles: [Runner,string?][] = [[c.planner,c.plannerModel]];
  if (c.mode !== 'ask') {
    roles.push([c.runner,c.model]);
    if (c.profile !== 'efficient') roles.push([c.reviewer,c.reviewerModel]);
  }
  if (roles.some(([id]) => !agents.includes(id))) return 'Choose an available agent in Task settings.';
  if (roles.some(([id,model]) => id === 'local' && !(model || (id === c.runner && c.model)))) {
    return 'Enter a local model ID in Task settings.';
  }
  if (c.limitToPins && !c.pins.length) return 'Pin at least one path to restrict the scope.';
  if (c.pins.length > 8 || !c.pins.every(relative)) return 'Enter up to eight project-relative paths.';
  if (!Number.isInteger(c.window) || c.window < 8192 || c.window > 2000000 ||
    !Number.isInteger(c.budget) || c.budget < 2048 || c.budget > 2000000) return 'Check your context and task token limits.';
  return '';
}
