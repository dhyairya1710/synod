import { finding } from './runnerStatus';
import { useEffect, useState, type ReactNode } from 'react';
import type { RunnerChecks } from './runnerStatus';
import { runners, type Discovery, type Runner } from '../adapters/webTasks';
import type { WebChat } from './webRuntime';

const tested: Partial<Record<Runner, string>> = {
  'codex-api': 'Codex 0.177.4 · Node 24+ · Guided and Efficient only. The Windows host sends approved text to gpt-5.3-codex. Store a separately billed OpenAI API key as a generic credential named Synod/OpenAI in Windows Credential Manager. ChatGPT login stays separate.',
  claude: '2.1.353 · Safe mode, built-in tools disabled. A gateway reply does not verify Anthropic login.',
  agy: '1.6.1 · Embedded session with deny rules. Allow room for the CLI’s instructions in the context limit.',
  opencode: '2.6.4 · Private server with deny-all tool rules. Set provider/model in Task settings. Only local Qwen JSON tasks tested.',
};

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
    <p>Codex, Claude Code, Antigravity and OpenCode are trusted integrations with your Windows file and network access. Restricted API runs Codex in a Windows AppContainer. Node tests use a separate sandbox.</p>
    <p>Tests send a fixed prompt without project files or chat history and may use paid tokens. Ready confirms a reply for this selection. Experimental adapters require the exact CLI version shown.</p>
    {error ? <p role="alert">Could not verify runners. Reconnect and refresh discovery.</p> :
      !info ? <p role="status">Looking for native executables…</p> :
      (Object.keys(runners) as Runner[]).map(id => {
        const result = finding(id,info,status(id));
        const enabled = test && ['unverified','detected'].includes(info.states[id]);
        const restricted = info.project ? !info.project.includes(id) : id !== 'local' && (id !== 'codex' || !info.windows);
        if (id === 'codex-api' && restricted) return null;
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
            <>{enabled && <>{model(id) || (id === 'codex-api' ? 'gpt-5.3-codex' : 'Default model')} · </>}{result.detail}</>}</p>
          {!restricted && tested[id] && <p>Experimental · {tested[id]}</p>}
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
