import { useCallback, useState } from 'react';
import { taskMessage } from '../adapters/webTasks';
import type { Config, Discovery, Runner, Task, TaskAPI } from '../adapters/webTasks';

const signIn = {
  'codex-api':taskMessage('agent_api_key'), codex:'Run codex login.', claude:'Run claude auth login.', agy:'Run agy login.',
  opencode:'Run opencode auth login.', local:'Check the local server key.',
};

// Only a fresh result from a single-provider task can attest to that provider.
// Saved journals and locally constructed plans are never proof of a current login.
export function taskCheck(task:Task) {
  const c = task.config;
  if (!task.calls || c.profile !== 'efficient' || c.planner !== c.runner ||
      (c.plannerModel && c.plannerModel !== c.model)) return;
  if (['review','answered','planned'].includes(task.status)) return 'verified';
  if (task.status === 'failed' && /^(agent_|provider_|timeout|invalid_response|invalid_agent_path)/.test(task.error)) return task.error;
}

export function useRunnerChecks(api:TaskAPI | undefined, config:Config | undefined, local:string) {
  const [pending,setPending] = useState<Runner>();
  const [results,setResults] = useState<Partial<Record<Runner,{model:string; status:string}>>>({});
  const completed = useCallback((task:Task) => {
    const result = taskCheck(task);
    if (!result) return;
    const {runner,model} = task.config;
    setResults(old => ({...old,[runner]:{model,status:result}}));
  },[]);
  function model(id:Runner) {
    if (config?.runner === id && config.model) return config.model;
    return id === 'local' && !local.startsWith('@') ? local : '';
  }
  function status(id:Runner, selected = model(id)) {
    const last = results[id];
    return last?.model === selected ? last.status : undefined;
  }
  async function test(id:Runner) {
    if (!api?.probe || pending) return;
    setPending(id);
    const selected = model(id);
    const result = await api.probe(id,selected).catch(() => 'unverified');
    setResults(old => ({...old,[id]:{model:selected,status:result}}));
    setPending(undefined);
  }
  return {pending, model, status, completed, test:api?.probe && test, clear:() => setResults({})};
}
export type RunnerChecks = ReturnType<typeof useRunnerChecks>;

export function finding(id: Runner, info?: Discovery, check?: string) {
  const state = info?.states[id];
  const native = id === 'codex-api' ? 'codex' : id;
  const variable = 'SYNOD_' + native.toUpperCase() + '_EXE';
  const binary = native + (info?.windows ? '.exe' : '');
  const needed = (detail:string) => ({ label:'Setup needed', detail });
  if (!state) return {label:'Availability unverified', detail:'Discovery has not completed.'};
  if (state === 'invalid_path') return needed('Invalid ' + variable + '. Set it to the absolute path of an existing ' + binary + ' and restart Synod.');
  if (state === 'shim') return needed('Only a script shim was found. Set ' + variable + ' to the native ' + binary + ' and restart Synod.');
  if (state === 'missing') return needed('Install ' + binary + ' on PATH or set ' + variable + ' and restart Synod.');
  if (state === 'unsupported') return needed('Local tasks require a loopback server at /v1/chat/completions.');
  return runnerResult(id,check);
}

export function runnerResult(id:Runner, check?:string) {
  const needed = (detail:string) => ({ label:'Setup needed', detail });
  if (check && ['agent_api_key','agent_isolation','agent_broker_model','agent_broker_network','check_unavailable'].includes(check)) return needed(taskMessage(check));
  if (check === 'agent_scratch_home') return {label:'Unavailable', detail:taskMessage(check)};
  if (id === 'codex-api' && check === 'agent_version') return needed('This restricted path requires Codex CLI 0.177.4.');
  if (check === 'agent_offline_probe') return needed('Codex failed its offline Windows check. Verify the native executable and AppContainer support, then retry.');
  if (check === 'agent_version_timeout' || check === 'timeout') {
    const detail = check === 'agent_version_timeout'
      ? 'Version check timed out. Run ' + (id === 'codex-api' ? 'codex' : id) + ' --version in PowerShell, then retry. Sign-in was not tested.'
      : taskMessage(check);
    return { label:'Availability unverified', detail };
  }
  if (check && ['agent_version', 'agent_launch', 'agent_unavailable', 'invalid_agent_path', 'agent_shim',
    'agent_version_invalid', 'agent_version_failed'].includes(check)) return needed(taskMessage(check));
  if (check === 'agent_tool') return needed('This runner attempted a tool call. Only text proposals are accepted.');
  if (check === 'verified') return {label:'Ready', detail:'Provider returned the expected reply this session.'};
  if (check === 'agent_login' || check === 'provider_authentication') return needed(signIn[id] + ' Then test again.');
  if (check === 'agent_quota' || check === 'provider_rate_limited') return needed('Usage limit reached. Wait for a reset or connect another provider. ' + (id === 'opencode' ? signIn[id] : ''));
  if (check === 'agent_model' || check === 'provider_rejected') return needed('Model rejected. Check the CLI default or change the model ID in Task settings.');
  if (check || id === 'local') return {label:'Availability unverified', detail:check
    ? 'No valid test reply. Check the provider and model, then retry.' : 'Test a local model to verify generation.'};
  return {label:'Detected', detail:'Sign-in and generation unverified.'};
}
