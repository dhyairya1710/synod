import { useCallback, useRef, useState } from 'react';
import { taskMessage } from '../adapters/webTasks';
import type { Config, Discovery, Runner, Task, TaskAPI, ProbeResult } from '../adapters/webTasks';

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
  const [live,setLive] = useState(false);
  const [since,start] = useState(0);
  const [stopping,setStopping] = useState(false);
  const active = useRef<{cancelled:boolean} | undefined>(undefined);
  type Report = ProbeResult & { model:string };
  const [results,setResults] = useState<Partial<Record<Runner,Report>>>({});
  const completed = useCallback((task:Task) => {
    const result = taskCheck(task);
    if (!result) return;
    const {runner,model} = task.config;
    setResults(old => ({...old,[runner]:{model,status:result,requests:null}}));
  },[]);
  function model(id:Runner) {
    if (config?.runner === id && config.model) return config.model;
    return id === 'local' && !local.startsWith('@') ? local : '';
  }
  function status(id:Runner, selected = model(id)) {
    const last = results[id];
    return last?.model === selected ? last.status : undefined;
  }
  async function test(id:Runner, send = true, selected = model(id)) {
    const probe = send ? api?.probe : api?.eligibility;
    if (!probe || active.current) return;
    const operation = {cancelled:false};
    active.current = operation;
    setPending(id); start(Date.now()); setLive(send);
    try {
      const result = await probe(id,selected).catch(() => ({status:'unverified',requests:send ? null:0}));
      if (operation.cancelled) result.status = 'cancelled';
      setResults(old => ({...old,[id]:{...result,model:selected}}));
      return result;
    } finally {
      active.current = undefined;
      setPending(undefined); setStopping(false);
    }
  }
  async function cancel() {
    const job = active.current;
    if (!api?.cancelProbe || !job || job.cancelled) return;
    job.cancelled = true;
    setStopping(true);
    const stopped = await api.cancelProbe().catch(() => false);
    if (!stopped && active.current === job) {
      job.cancelled = false;
      setStopping(false);
    }
  }
  return {pending, live, since, stopping, cancel:api?.cancelProbe && cancel, model, status,
    report:(id:Runner) => results[id]?.model===model(id) ? results[id]:undefined,
    completed, test:api?.probe && test, quick:!!api?.eligibility, clear:() => setResults({})};
}
export function blocked(check?:string) {
  return !!check && ['agent_version','agent_version_failed','agent_version_invalid','agent_version_timeout','agent_launch',
    'invalid_agent_path','agent_unavailable','agent_shim','agent_restricted','agent_offline_probe','agent_api_key',
    'agent_scratch_home','agent_isolation','agent_login','provider_authentication','agent_broker_model','agent_model','agent_blocked'].includes(check);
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
  if (info?.project && !info.project.includes(id) && id !== 'local') return {label:'Unavailable', detail:'Project policy does not allow this agent on this host.'};
  if (state === 'unsupported') return needed('Local tasks require a loopback server at /v1/chat/completions.');
  return runnerResult(id,check);
}

export function runnerResult(id:Runner, check?:string) {
  const needed = (detail:string) => ({ label:'Setup needed', detail });
  if (check && ['agent_api_key','agent_isolation','agent_broker_model','agent_broker_network','check_unavailable'].includes(check)) return needed(taskMessage(check));
  if (check === 'eligible') return {label:'Eligible',detail:'Local checks passed. A provider reply has not been verified.'};
  if (check === 'cancelled') return {label:'Cancelled',detail:'Test stopped. Run it again to verify a reply.'};
  if (check === 'agent_unavailable') return needed(taskMessage(check));
  if (check === 'agent_version' && (id==='claude' || id==='agy' || id==='opencode')) {
    return needed('Unsupported CLI version. This adapter requires ' + {claude:'2.1.353',agy:'1.6.1',opencode:'2.6.4'}[id] + '.');
  }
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
