import { finding } from './runnerStatus';
import { useEffect, useState, type ReactNode } from 'react';
import type { ModelCheck } from '../adapters/webConversation';
import { runners, type Discovery, type Runner } from '../adapters/webTasks';
import type { WebChat } from './webRuntime';

export interface TaskSetup {
  project?: string;
  launch?(): void;
  roles?: ReactNode;
  refresh(): void;
}

export function AgentSetup({chat, setup}: {chat:WebChat; setup:TaskSetup}) {
  const [info,setInfo] = useState<Discovery>();
  const [error,setError] = useState(false);
  const [revision,refresh] = useState(0);
  const [pending,setPending] = useState<Runner>();
  const [checks,setChecks] = useState<Partial<Record<Runner,ModelCheck>>>({});
  const [roles,showRoles] = useState(false);
  const discover = chat.tasks?.discover;
  useEffect(() => {
    let live = true;
    if (!discover) { setError(true); return; }
    void discover().then(data => { if (live) setInfo(data); }, () => { if (live) setError(true); });
    return () => { live = false; };
  },[discover,revision]);
  const check = chat.preferences?.check;
  async function probe(id:Runner) {
    if (!check || pending) return;
    setPending(id);
    try {
      const result = await check(id === 'codex' ? '@codex' : '');
      setChecks(old => ({...old,[id]:result}));
    } catch {
      setChecks(old => ({...old,[id]:{status:'unreachable',models:[]}}));
    } finally { setPending(undefined); }
  }
  return <section className="agent-setup" aria-label="Coding agents">
    <p>Choose a runner in <strong>Open project → New task → Coding agent</strong>. CLI runners are for project tasks only. Chat uses a separate server or Codex model.</p>
    <div className="web-model-actions">
      {setup.launch && <button type="button" className="synod-button synod-primary" onClick={setup.launch}>{setup.project ? 'New task' : 'Open project'}</button>}
      {discover && <button type="button" className="synod-button" disabled={!!pending} onClick={() => {
        setError(false); setChecks({}); setInfo(undefined); refresh(n => n+1); setup.refresh();
      }}>Refresh discovery</button>}
    </div>
    {setup.project && <p>Project · {setup.project}</p>}
    {setup.roles && <>
      <button className="synod-button" type="button" aria-expanded={roles} onClick={() => showRoles(!roles)}>Project roles · Single file</button>
      {roles && <><p>Saved for this project. For repository tasks use Task settings → Custom to assign a planner, implementer and reviewer.</p>{setup.roles}</>}
    </>}
    {error ? <p role="alert">Could not verify runners. Reconnect and refresh discovery.</p> :
      !info ? <p role="status">Looking for native executables…</p> :
      (Object.keys(runners) as Runner[]).map(id => {
        const result = finding(id,info,checks[id]);
        return <div className="agent-line" key={id}>
          <div><strong>{runners[id]}</strong><span role="status">{pending === id ? 'Checking…' : result.label}</span></div>
          <p>{result.detail}</p>
          {check && (id === 'codex' || id === 'local') && ['unverified','detected'].includes(info.states[id]) &&
            <button type="button" className="task-link" disabled={!!pending} onClick={() => void probe(id)}>Check {id === 'local' ? 'local model' : runners[id]}</button>}
        </div>;
      })}
    <p>Checks request account or model metadata only. No prompt or project files are sent.</p>
    {info?.windows && <details><summary>Windows CLI setup</summary>
      <p>PowerShell may resolve a .ps1, .cmd or .bat launcher. Synod needs the native .exe. Use <code>Get-Command codex -All</code> to inspect matches. If only a shim appears, locate the native binary in the package or install the native CLI.</p>
      <p>Set the matching variable to a trusted absolute path, then launch Synod from that same PowerShell window. Replace the example path.</p>
      <code>{"$env:SYNOD_CODEX_EXE = 'C:\\Tools\\codex.exe'"}</code>
      <p>SYNOD_CLAUDE_EXE → claude.exe<br/>SYNOD_AGY_EXE → agy.exe<br/>SYNOD_OPENCODE_EXE → opencode.exe</p>
    </details>}
  </section>;
}
