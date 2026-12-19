import { finding } from './runnerStatus';
import { useEffect, useState, type ReactNode } from 'react';
import type { RunnerChecks } from './runnerStatus';
import { runners, type Discovery, type Runner } from '../adapters/webTasks';
import type { WebChat } from './webRuntime';

export interface TaskSetup {
  checks: RunnerChecks;
  project?: string;
  launch?(): void;
  roles?: ReactNode;
  refresh(): void;
}

export function AgentSetup({chat, setup}: {chat:WebChat; setup:TaskSetup}) {
  const [info,setInfo] = useState<Discovery>();
  const [error,setError] = useState(false);
  const [revision,refresh] = useState(0);
  const {pending, status, model, test, clear} = setup.checks;
  const [roles,showRoles] = useState(false);
  const discover = chat.tasks?.discover;
  useEffect(() => {
    let live = true;
    if (!discover) { setError(true); return; }
    void discover().then(data => { if (live) setInfo(data); }, () => { if (live) setError(true); });
    return () => { live = false; };
  },[discover,revision]);
  return <section className="agent-setup" aria-label="Coding agents">
    <p>CLI runners work in project tasks only. Choose an available agent in <strong>Open project → New task → Coding agent</strong>.</p>
    <div className="web-model-actions">
      {setup.launch && <button type="button" className="synod-button synod-primary" onClick={setup.launch}>{setup.project ? 'New task' : 'Open project'}</button>}
      {discover && <button type="button" className="synod-button" disabled={!!pending} onClick={() => {
        setError(false); clear(); setInfo(undefined); refresh(n => n+1); setup.refresh();
      }}>Refresh discovery</button>}
    </div>
    {setup.project && <p>Project · {setup.project}</p>}
    {setup.roles && <>
      <button className="synod-button" type="button" aria-expanded={roles} onClick={() => showRoles(!roles)}>Project roles · Single file</button>
      {roles && <><p>Saved for this project. For repository tasks use Task settings → Custom to assign a planner, implementer and reviewer.</p>{setup.roles}</>}
    </>}
    <p>Tests send a fixed prompt and may use paid tokens. Synod includes no files or chat history. Test-only agents cannot receive project tasks until Synod can restrict their tools.</p>
    {error ? <p role="alert">Could not verify runners. Reconnect and refresh discovery.</p> :
      !info ? <p role="status">Looking for native executables…</p> :
      (Object.keys(runners) as Runner[]).map(id => {
        const result = finding(id,info,status(id));
        const enabled = test && ['unverified','detected'].includes(info.states[id]);
        const restricted = info.project ? !info.project.includes(id) : id !== 'local' && (id !== 'codex' || !info.windows);
        const missing = id === 'local' && !model(id);
        return <div className="agent-line" key={id}>
          <div>
            <strong>{runners[id]}</strong>
            <span role="status" data-verified={result.label === 'Ready' && pending !== id}>
              {pending === id ? 'Checking…' : restricted ? 'Test only · ' + result.label : result.label}
            </span>
          </div>
          {enabled && !missing && <button type="button" className="task-link" disabled={!!pending}
            aria-label={'Test ' + runners[id]} onClick={() => void test(id)}>Test</button>}
          <p>{enabled && missing ? 'Choose a local chat model or enter a model ID in Task settings.' :
            <>{enabled && <>{model(id) || 'Default model'} · </>}{result.detail}</>}</p>
        </div>;
      })}

    {info?.windows && <details><summary>Windows CLI setup</summary>
      <p>PowerShell may resolve a .ps1, .cmd or .bat launcher. Synod needs the native .exe. Use <code>Get-Command codex -All</code> to inspect matches. If only a shim appears, locate the native binary in the package or install the native CLI.</p>
      <p>Set the matching variable to a trusted absolute path, then launch Synod from that same PowerShell window. Replace the example path.</p>
      <code>{"$env:SYNOD_CODEX_EXE = 'C:\\Tools\\codex.exe'"}</code>
      <p>SYNOD_CLAUDE_EXE → claude.exe<br/>SYNOD_AGY_EXE → agy.exe<br/>SYNOD_OPENCODE_EXE → opencode.exe</p>
    </details>}
  </section>;
}
