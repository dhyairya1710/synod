import { useLayoutEffect, useRef, useState } from 'react';
import { ArrowUp, ChevronDown, FlaskConical, ShieldCheck, SlidersHorizontal, X } from 'lucide-react';
import { SynodMark } from '@synod/ui/components/SynodMark';
import { blocked, runnerResult, type RunnerChecks } from './runnerStatus';
import { defaults, validateConfig } from '../adapters/webTasks';
import { modes, profiles, runners, type Config, type Library, type Runner } from '../adapters/webTasks';

const descriptions = {
  efficient: 'One agent plans and edits. Synod runs your selected check.',
  balanced: 'An additional model request reviews the diff after the check passes.',
  council: 'Adds advice before editing and a model review after the check passes.',
  custom: 'Choose a planner, implementer and reviewer independently.',
};
const testNames = { node: 'Node tests', npm: 'npm tests', cargo: 'Cargo tests', python: 'Python tests' };

function Picker<K extends string>({ label, options, value, onChange, available }: {
  label: string; options: Record<K,string>; value: K; onChange(v: K): void; available?: K[];
}) {
  return <select aria-label={label} value={value} onChange={e => onChange(e.target.value as K)}>
    {Object.entries<string>(options).map(([key,name]) => {
      const missing = available && !available.includes(key as K);
      return <option value={key} disabled={missing} key={key}>{name}{missing && ' · unavailable'}</option>;
    })}
  </select>;
}

function Options({ initial, agents, apply, close }: {
  initial: Config; agents: Runner[]; apply(next: Config): void; close(): void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [value, set] = useState(initial);
  const [pins, setPins] = useState(initial.pins.join('\n'));
  useLayoutEffect(() => {
    const el = dialog.current!;
    el.showModal();
    return () => el.close();
  }, []);
  const paths = [...new Set(pins.split('\n').map(p => p.trim().replaceAll('\\','/')).filter(Boolean))];
  const next = { ...value, pins: paths, ...(value.profile !== 'custom' && {
    planner:value.runner, reviewer:value.runner, plannerModel:'', reviewerModel:'',
  }) };
  const problem = validateConfig(next, agents);
  function role(key: 'planner' | 'reviewer' | 'runner', label: string, field: 'plannerModel' | 'reviewerModel' | 'model') {
    return <div className="task-fields">
      <label>{label}<Picker label={label} value={value[key]} available={agents} options={runners}
        onChange={agent => set(key === 'runner' && value.profile !== 'custom'
          ? { ...value, runner: agent, planner: agent, reviewer: agent, model: '' }
          : { ...value, [key]: agent, [field]: '' })} /></label>
      <label>Model ID<input aria-label={label + ' model'} maxLength={120} value={value[field] ?? ''}
        placeholder={value[key] === 'local' ? 'Required' : 'Agent default'}
        onChange={e => set({ ...value, [field]: e.target.value.trim() })} /></label>
    </div>;
  }
  return <dialog className="synod-dialog task-settings" aria-label="Task settings" closedby="any"
    ref={dialog} onClose={() => { if (!dialog.current?.open) close(); }}>
    <form onSubmit={e => { e.preventDefault(); if (!problem) { apply(next); close(); } }}>
      <div className="dialog-heading"><h2>Task settings</h2>
        <button type="button" className="synod-icon-button" aria-label="Close settings" onClick={close}><X size={17}/></button>
      </div>
      <label>Execution profile<Picker label="Execution profile" options={profiles} value={value.profile}
        onChange={profile => set({ ...value, profile })}/></label>
      <p>{descriptions[value.profile]} {value.profile !== 'custom' && 'Choose Custom to assign each task role.'}</p>
      <p>Only Codex · Restricted API confines the coding CLI in a Windows AppContainer. Other native CLIs run with your Windows account’s file and network access. Assigned providers receive task context. Roles stay in this session and in each task’s history. Single-file roles are saved separately per project.</p>
      {value.profile === 'custom' && role('planner','Planner','plannerModel')}
      {role('runner',value.profile === 'custom' ? 'Implementer' : 'Primary agent','model')}
      {value.profile === 'custom' && role('reviewer','Reviewer','reviewerModel')}
      <div className="task-fields">
        <label>Context per request<input type="number" required min="8192" max="2000000" value={value.window || ''}
          onChange={e => set({ ...value,window:Number(e.target.value) })}/></label>
        <label>Task token budget<input type="number" required min="2048" max="2000000" value={value.budget || ''}
          onChange={e => set({ ...value,budget:Number(e.target.value) })}/></label>
      </div>
      <p>Synod estimates usage before each request. Agents may use additional tokens.</p>
      {[value.runner,value.planner,value.reviewer].includes('agy') && <p>Antigravity adds a large instruction prefix. The Windows walkthrough used 65,536 tokens per request and a 240,000 token task budget.</p>}
      {value.runner === 'opencode' && <p>Tested with synod-local and model ID synod/qwen2.5-coder:1.5b. For compact, flat JSON files this model can update one existing value per file. Other edits are unverified.</p>}
      <label>Automatic repairs<select value={value.retries} onChange={e => set({ ...value,retries:Number(e.target.value) })}>
        {[0,1,2,3].map(n => <option key={n} value={n}>{n || 'Off'}</option>)}</select></label>
      <label>Pin paths to the plan<textarea rows={2} value={pins} onChange={e => setPins(e.target.value)}
        placeholder="One relative path per line, up to eight" /></label>
      {value.mode === 'custom' && <label className="task-lock">
        <input type="checkbox" checked={!!value.limitToPins} onChange={e => set({ ...value,limitToPins:e.target.checked })}/>
        Restrict discovery and edits to pinned paths
      </label>}
      {problem && <p role="alert">{problem}</p>}
      <button type="submit" className="synod-button synod-primary" disabled={!!problem}>Save settings</button>
    </form>
  </dialog>;
}

export function Assignment({config:c}:{config:Config}) {
  return <div className="boss-assignment" aria-label="Task roles" role="group">
    <span>Boss · Planner <b>{c.mode==='custom' && c.limitToPins && c.profile==='efficient' ? 'Pinned scope' : runners[c.planner]}</b></span>
    {c.mode!=='ask' && <>
      <span>Implementer <b>{runners[c.runner]}</b></span>
      <span>Reviewer <b>{c.profile==='efficient' ? 'You' : runners[c.reviewer] + ' + you'}</b></span>
    </>}
  </div>;
}

export function TaskComposer({ library, draft, change, settings, save, busy, start, retry, select, back, setup, readiness, swapDraft }: {
  swapDraft?():void;
  readiness: Pick<RunnerChecks, 'model' | 'status'>;
  setup?(): void;
  library: Library; draft: string; change(text: string): void;
  settings?: Config; save(c: Config): void; busy: boolean;
  start(c: Config): void; retry(): void; select(id:string):void; back():void;
}) {
  const [options,configure] = useState(false);
  const { agents, git, history } = library;
  const initial = defaults(agents);
  const saved = settings ?? {...initial, model:initial.runner === 'local' ? readiness.model('local') : ''};
  // Never silently replace a saved runner or switch an old check to another command.
  const c: Config = saved.mode === 'autonomous' ? {...saved, mode:'guided'} : saved;
  const names = {...runners};
  const status = (id:Runner) => readiness.status(id,id===c.runner ? c.model : undefined);
  const eligible = agents.filter(id => !blocked(status(id)));
  // The model editor must stay usable after the provider rejects a model.
  const configurable = agents.filter(id => eligible.includes(id) || status(id)==='agent_model' || status(id)==='agent_broker_model');
  for (const id of agents) {
    const result = status(id);
    if (id !== 'codex-api' && id !== 'local') names[id] += ' · Trusted';
    names[id] += ' · ' + runnerResult(id,result).label;
    if (id !== 'codex' && id !== 'local') names[id] += ' · Experimental';
  }
  const denied = [c.planner,c.runner,...(c.profile==='efficient'?[]:[c.reviewer])]
    .find(id=>agents.includes(id) && !eligible.includes(id));
  const problem = denied ? runners[denied] + ' · ' + runnerResult(denied,status(denied)).detail :
    !git ? 'Install Git to start a project task.' :
    c.mode !== 'ask' && library.isolatedNode === false ? 'Isolated checks need Windows and Node 24 or newer. Choose Ask for a plan only.' :
    c.mode !== 'ask' && c.check !== 'node' ? 'Choose Node tests. Other checks are paused until they can run in isolation.' : validateConfig(c,agents);
  const bytes = new TextEncoder().encode(draft).length;
  const running = history.find(row => row.status === 'running');
  const valid = !!draft.trim() && !problem && !busy && !running && bytes <= 8000;
  const readOnly = c.mode === 'ask';
  const pinnedPlan = c.mode === 'custom' && c.limitToPins && c.profile === 'efficient';
  return <section className="task-compose">
    <div className="task-welcome">
      <SynodMark/>
      <h1>Plan with Boss AI</h1>
      <p>Review your request and team. Boss starts from the latest local commit and leaves uncommitted changes out.</p>
      <Assignment config={c}/>
      {swapDraft && <button type="button" className="task-link" onClick={swapDraft}>Switch to previous draft</button>}
      <form className="task-input" onSubmit={e => { e.preventDefault(); if (valid) start(c); }}>
        <textarea aria-label="Project task" rows={3} autoFocus value={draft} disabled={busy} onChange={e => change(e.target.value)}
          placeholder="Describe a bug, a feature or a test to add…"
          onKeyDown={e => {
            if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault(); if (!e.repeat && valid) e.currentTarget.form?.requestSubmit();
            }
          }} />
        <div className="task-tools">
          <div className="task-pick agent-pick"><span>Coding agent</span><Picker label="Coding agent" options={names} available={eligible}
            value={c.runner} onChange={runner => save({ ...c, runner, model: runner === 'local' ? readiness.model(runner) : '',
              ...(c.profile !== 'custom' && { planner:runner, reviewer:runner }) })}/><ChevronDown size={13}/></div>
          <div className="task-pick"><ShieldCheck size={15}/><Picker label="Autonomy" options={modes} available={['guided','custom','ask']} value={c.mode}
            onChange={mode => { save({ ...c, mode, limitToPins: false }); if (mode === 'custom') configure(true); }}/><ChevronDown size={13}/></div>
          {!readOnly && <div className="task-pick"><FlaskConical size={15}/><Picker label="Project check" options={testNames} available={['node']}
            value={c.check} onChange={check => save({ ...c, check })}/><ChevronDown size={13}/></div>}
          <button type="button" aria-label="Task settings" title="Configure agents, context and retries"
            className="task-configure" onClick={() => configure(true)}><SlidersHorizontal size={15} />Task settings</button>
          <button className="synod-button synod-primary" disabled={!valid} type="submit">
            Create plan<ArrowUp size={16}/></button>
        </div>
      </form>
      {running ? <button type="button" className="synod-button" onClick={() => select(running.id)}>View running task</button>
        : problem ? <div className="task-warning"><p>{problem}</p>
          <button type="button" onClick={retry}>Refresh</button></div>
        : bytes > 8000 ? <p role="alert">Shorten the goal to 8,000 UTF-8 bytes.</p>
        : <p className="task-explain">{c.limitToPins && <>Restricted to {c.pins.length} pinned {c.pins.length === 1 ? 'path' : 'paths'}. </>}{
          pinnedPlan ? 'Synod plans locally. After approval it shares pinned source and check output with the agent.' :
          <>Shares your goal and {c.limitToPins ? 'pinned' : 'repository'} paths with {runners[c.planner]}. {readOnly ? 'Stops after the plan.' : 'You approve source access and tests before any edits.'}</>}</p>}
      {c.runner === 'codex-api' && <p className="task-explain">Experimental · gpt-5.3-codex uses separate API billing.
        The host sends approved text to OpenAI. A blocked launch stops the task.</p>}
      <div className="task-shortcuts">
        {setup && <button className="task-link" type="button" onClick={setup}>Coding agents &amp; project roles</button>}
      </div>
      <button className="task-link" type="button" onClick={back}>Back to chat</button>
    </div>
    {options && <Options initial={c} agents={configurable} close={() => configure(false)} apply={save}/>}
  </section>;
}
