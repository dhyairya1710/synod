import { AgentEditor } from './AgentEditor';
import { useEffect, useState } from 'react';
import type { NativeRun, ProjectAPI, ProjectFile, Roles } from '@synod/shared/contracts/native';
import { ActionButton } from '@synod/ui/components/Controls';
import { projectMessage } from '../adapters/webProject';
import type { WorkflowSession } from './workflowSession';

export function Handoff({ run }: { run: NativeRun }) {
  if (!run.team) return null;
  return <div className="boss-handoff">
    <p>Boss AI · {run.team.boss} · {run.team.provider}</p>
    {run.plan && <>
      {run.advice?.map((opinion, index) => <details key={index}>
        <summary>{opinion.peer ? 'Council review' : 'Advice'} · {opinion.name} · {opinion.model}</summary>
        <p className="boss-plan">{opinion.text}</p>
      </details>)}
      <h3>Boss plan</h3>
      <p className="boss-plan">{run.plan}</p>
      <p>Implementer · {run.team.implementer} · {run.team.provider}</p>
      {run.instructions !== undefined ? <details open={run.status === 'planned'}>
        <summary>AGENTS.md instructions</summary><pre>{run.instructions}</pre>
      </details> : <p>No project instructions included.</p>}
    </>}
  </div>;
}

export function BossComposer({ runs, project, file, busy, draft, rolesOnly }: {
  rolesOnly?: boolean;
  runs: WorkflowSession; project: ProjectAPI; file?: ProjectFile; busy: boolean; draft: string;
}) {
  const [roles, setRoles] = useState<Roles>();
  const [boss, setBoss] = useState('');
  const [implementer, setImplementer] = useState('');
  const [guide, setGuide] = useState<ProjectFile>();
  const [notice, setNotice] = useState('');
  const [pending, setPending] = useState(true);
  const [refresh, setRefresh] = useState(0);

  const [source, setSource] = useState<'codex' | 'local'>();
  useEffect(() => {
    let live = true;
    void runs.roles(source === 'codex' ? 'codex' : undefined).then(async result => {
      if (live && !source && result.saved?.provider === 'codex') return runs.roles('codex');
      return result;
    }).then(result => {
      if (!live) return;
      setRoles(result);
      const saved = result.saved;
      const same = saved?.provider === result.provider;
      setBoss(same && saved && result.models.includes(saved.boss) ? saved.boss : '');
      setImplementer(same && saved && result.models.includes(saved.implementer) ? saved.implementer : '');
    }, error => { if (live) setNotice(projectMessage(error)); })
      .finally(() => { if (live) setPending(false); });
    return () => { live = false; };
  }, [runs, refresh, source]);

  const hosted = roles?.provider === 'codex' || (!roles && source === 'codex');
  const saved = roles?.saved;
  const ready = saved && roles.provider === saved.provider && boss && implementer &&
    saved.boss === boss && saved.implementer === implementer && roles.models.includes(boss) &&
    roles.models.includes(implementer) && !saved.agents?.some(a => a.enabled && !roles.models.includes(a.model));
  const selected = saved?.agents?.filter(a => a.enabled) ?? [];
  const locked = busy || pending;
  const rule = file?.path.split('/').pop()?.toLowerCase() === 'agents.md';
  const runAction = async (action: () => Promise<void>) => {
    setPending(true);
    setNotice('');
    try { await action(); } catch (err) { setNotice(projectMessage(err)); }
    finally { setPending(false); }
  };
  const pick = (role: string, value: string, change: (id: string) => void) =>
    <label>{role}<select aria-label={role} disabled={locked} value={value} onChange={e => change(e.target.value)}>
      <option value="">Choose model</option>
      {roles?.models.map(id => <option key={id} value={id}>{hosted ? id.slice(7) : id}</option>)}
    </select></label>;
  return <form className="native-task boss-composer" onSubmit={event => {
    event.preventDefault();
    if (!rolesOnly && file && ready && saved && draft.trim() && !locked) void runs.start({
      path: file.path, revision: file.revision, task: draft.trim(), team: saved,
      model: rule ? boss : implementer, guidance: rule ? undefined : guide?.revision,
    });
  }}>
    <section className="boss-heading">
      <strong>Boss AI</strong>
      <span role="status">{pending ? 'Checking…' : ready ? 'Ready' : roles?.models.length ? 'Detected' : 'Setup needed'}</span>
      <label>Team provider <select aria-label="Team provider" value={hosted ? 'codex' : 'local'}
        disabled={locked} onChange={e => {
          setPending(true); setRoles(undefined); setNotice(''); setBoss(''); setImplementer('');
          setSource(e.target.value === 'codex' ? 'codex' : 'local');
        }}>
        <option value="local">Local server</option>
        <option value="codex">OpenAI Codex</option>
      </select></label>
      {!hosted && <span>{roles?.provider}</span>}
      <ActionButton type="button" className="synod-button" disabled={locked} onClick={() => {
        setPending(true); setNotice(''); setRoles(undefined); setRefresh(n => n + 1);
      }}>Check roles</ActionButton>
    </section>
    {hosted && <p>Hosted by OpenAI through Codex CLI. Starting work sends your request, file, selected guidance and enabled skills to OpenAI. Account limits apply.</p>}
    {!pending && !roles?.models.length && <p>{hosted ? 'Install Codex CLI and run codex login, then check roles.' :
      'Start a local model server with a model listed at /v1/models, then check roles. Chat setup is separate.'}</p>}
    {saved && !ready && <p>Saved roles · {saved.boss} and {saved.implementer} on {saved.provider}. Choose available models and save. In Manage agents, replace or disable unavailable specialists.</p>}
    <section className="boss-picks">
      {pick('Boss', boss, setBoss)}
      {pick('Implementer', implementer, setImplementer)}
      {!ready && <ActionButton type="button" className="synod-button" disabled={locked || !boss || !implementer}
        onClick={() => void runAction(async () => {
          if (roles?.provider) setRoles(await runs.saveRoles({ boss, implementer, provider: roles.provider, agents: saved?.agents }));
        })}>Save roles</ActionButton>}
    </section>
    {roles?.provider && <AgentEditor roles={roles} boss={boss} implementer={implementer}
      disabled={locked || !boss || !implementer} save={async team => setRoles(await runs.saveRoles(team))} />}
    {notice && <p role="alert">{notice}</p>}
    {!rolesOnly && <>
    {file && !rule && <section className="boss-guide">
      <ActionButton type="button" className="synod-button" disabled={locked}
        onClick={() => guide ? setGuide(undefined) : void runAction(async () => setGuide(await project.read('AGENTS.md')))}>
        {guide ? 'Remove instructions' : 'Include AGENTS.md'}</ActionButton>
      {guide && <details open><summary>Project guidance · grants no permissions</summary><pre>{guide.text}</pre></details>}
    </section>}
    <textarea aria-label="Development task" rows={2} maxLength={2000}
      placeholder={rule ? 'What convention should Boss add?' : 'Ask Boss AI for a change…'} value={draft}
      disabled={locked} onChange={e => runs.draft(e.target.value)} />
    <div>
      <p>{file ? <>Send <b>{file.path}</b>{guide && !rule ? ', AGENTS.md' : ''} and your request to Boss{!rule && selected.length > 0 ? ' and ' + selected.map(a => a.name).join(', ') : ''}.
        {rule ? ' Review one new rule before saving.' : ' Review the plan before delegation.'}</> :
        'Select a file. Ready means the provider lists the selected models. A local server can forward requests.'}</p>
      <ActionButton type="submit" className="synod-button synod-primary" disabled={locked || !ready || !file || !draft.trim()}>
        {rule ? 'Propose rule' : 'Ask Boss AI'}
      </ActionButton>
    </div>
    </>}
  </form>;
}
