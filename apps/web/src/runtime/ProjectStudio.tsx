import { useEffect, useState, useSyncExternalStore } from 'react';
import { ChevronUp, FileText, Folder, RefreshCw } from 'lucide-react';
import { BossComposer, Handoff } from './BossComposer';
import { NativeReview } from './NativeReview';
import type { WorkflowSession } from './workflowSession';
import type { NativeRun, ProjectAPI, ProjectFile, ProjectInfo, ProjectListing } from '@synod/shared/contracts/native';
import { ActionButton } from '@synod/ui/components/Controls';
import { projectMessage } from '../adapters/webProject';
import './ProjectStudio.css';

type Result<T> = { data: T; error?: never } | { data?: never; error: string };

interface Props {
  project: ProjectAPI;
  active: boolean;
  runs?: WorkflowSession;
}
const subscribe = () => () => {};
const empty = () => undefined;
const labels: Record<NativeRun['status'], string> = {
  planned: 'Plan ready for approval', created: 'Not started', running: 'Generating proposal', cancelled: 'Cancelled',
  failed: 'Execution failed', interrupted: 'Interrupted', review: 'Ready for your review',
  rejected: 'Proposal rejected', applied: 'Applied · Verify changes', conflict: 'External edit detected',
  verification_failed: 'Verification failed', verified: 'File verification passed', recovery: 'Inspect interrupted write',
};

export function ProjectStudio({ project, active, runs }: Props) {
  const state = useSyncExternalStore(runs?.subscribe ?? subscribe, runs?.getSnapshot ?? empty, empty);
  const current = state?.current;
  const running = current?.status === 'running';
  const [inspect, setInspect] = useState('');
  const [folder, setFolder] = useState('');
  const [path, setPath] = useState('');
  const [refresh, setRefresh] = useState(0);
  const [listing, setListing] = useState<Result<ProjectInfo & ProjectListing>>();
  const [file, setFile] = useState<Result<ProjectFile>>();

  // Never inspect files while only chatting. Ignore completions after a
  // navigation or refresh, even when the user returns to the same path.
  useEffect(() => {
    if (!active) return;
    let live = true;
    queueMicrotask(() => {
      if (!live) return;
      setListing(undefined);
      void Promise.all([project.info(), project.list(folder)]).then(([info, items]) => {
        if (live) setListing({ data: { ...info, ...items } });
      }, reason => { if (live) setListing({ error: projectMessage(reason) }); });
    });
    return () => { live = false; };
  }, [active, project, folder, refresh]);

  useEffect(() => {
    if (!active || !path) return;
    let live = true;
    queueMicrotask(() => {
      if (!live) return;
      setFile(undefined);
      void project.read(path).then(data => { if (live) setFile({ data }); },
        reason => { if (live) setFile({ error: projectMessage(reason) }); });
    });
    return () => { live = false; };
  }, [active, project, path, refresh]);

  function navigate(directory: string) {
    setFolder(directory);
    setListing(undefined);
    setPath('');
    setFile(undefined);
  }
  const data = listing?.data;
  return (
    <section className="project-studio" aria-label="Authorized workspace">
      <header className="studio-taskbar">
        <Folder size={16} />
        <span className="truncated" title={folder}>{data?.name ?? 'Workspace'}{folder && '/' + folder}</span>
        {state && runs && <>
          <select aria-label="Workflow history" value={current?.id ?? ''} disabled={running || !!state.busy}
            onChange={e => e.target.value ? void runs.refresh(e.target.value) : runs.compose()}>
            <option value="">New workflow</option>
            {state.history.map(run => <option key={run.id} value={run.id}>{labels[run.status]} · {run.task.slice(0, 80)}</option>)}
          </select>
          {current && !running && <ActionButton className="synod-button" disabled={!!state.busy}
            onClick={() => { setInspect(''); runs.compose(); setRefresh(n => n + 1); }}>New workflow</ActionButton>}
        </>}
        <ActionButton className="synod-icon-button" aria-label="Refresh files" onClick={() => setRefresh(n => n + 1)}>
          <RefreshCw size={15} />
        </ActionButton>
      </header>
      {state?.problem && <div className="studio-taskbar" role="alert">{state.problem}
        <ActionButton className="synod-button" disabled={!!state.busy} onClick={() => void runs?.refresh()}>Refresh status</ActionButton>
      </div>}
      {current && (['review', 'recovery', 'conflict'].includes(current.status) || inspect === current.id) && runs ?
        <NativeReview key={current.id} run={current} runs={runs} busy={!!state?.busy} close={() => setInspect('')} /> :
        current && runs ? <section className="native-progress" aria-label="Workflow progress">
        <p>{current.path} · {current.model}</p>
        <h2>{current.task}</h2>
        <Handoff run={current} />
        {current.status === 'planned' && <section>
          <p>Start the Implementer with this plan, your task, the selected file and the instructions shown above. File changes still require your approval.</p>
          <ActionButton className="synod-button synod-primary" disabled={!!state?.busy}
            onClick={() => void runs.delegate(current)}>Start Implementer</ActionButton>
        </section>}
        <ol>{current.events.map((message, i) => <li key={i}>{message}</li>)}</ol>
        <strong role="status">{running && current.team ? current.plan ? 'Implementer working' : 'Boss AI working' : labels[current.status]}</strong>
        {current.error && <p role="alert">{projectMessage({ code: current.error })}</p>}
        {['applied', 'verified', 'verification_failed'].includes(current.status) && <>
          <p>Verification compares the file with the approved bytes and parses JSON files. It does not run project tests.</p>
          <ActionButton className="synod-button synod-primary" disabled={!!state?.busy}
            onClick={() => void runs.verify(current)}>{current.status === 'applied' ? 'Verify changes' : 'Verify again'}</ActionButton>
        </>}
        {['applied', 'rejected', 'verified', 'verification_failed'].includes(current.status) &&
          <ActionButton className="synod-button" onClick={() => setInspect(current.id)}>View saved proposal</ActionButton>}
        {running && <ActionButton className="synod-button" disabled={!!state?.busy}
          onClick={() => void runs.cancel()}>Cancel workflow</ActionButton>}
      </section> : <div className="project-browser">
        <nav aria-label="Project files">
          <form className="project-jump" onSubmit={event => {
            event.preventDefault();
            const input = new FormData(event.currentTarget).get('path');
            if (typeof input !== 'string' || !input.trim()) return;
            const next = input.trim().replaceAll('\\', '/');
            setFile(undefined);
            setPath(next);
            setRefresh(n => n + 1);
          }}>
            <input aria-label="Project-relative file path" name="path" maxLength={1024}
              placeholder="src/file.ts" autoComplete="off" />
            <button className="synod-button">Open</button>
          </form>
          {folder && <ActionButton className="rail-item" onClick={() => navigate(folder.split('/').slice(0, -1).join('/'))}>
            <ChevronUp size={15} />Parent folder
          </ActionButton>}
          {!listing && <p role="status">Loading files…</p>}
          {listing?.error && <p role="alert">{listing.error}</p>}
          {data?.entries.map(entry => {
            const target = folder ? folder + '/' + entry.name : entry.name;
            return (
              <ActionButton key={entry.name} className="rail-item" title={entry.name}
                aria-current={path === target || undefined} onClick={() => {
                  if (entry.directory) navigate(target);
                  else if (path !== target) { setFile(undefined); setPath(target); }
                }}>
                {entry.directory ? <Folder size={15} /> : <FileText size={15} />}
                <span className="truncated">{entry.name}</span>
              </ActionButton>
            );
          })}
          {data && !data.entries.length && <p>No accessible items.</p>}
          {data?.truncated && <p>Only part of this folder is shown.</p>}
        </nav>
        <section className="project-preview" aria-label="File preview">
          {!path ? <div className="studio-start">
            <FileText size={28} />
            <h1>Choose a file for Boss AI</h1>
            <p>Choose a UTF-8 text file up to 32 KiB. Opening a file keeps its contents local.</p>
          </div> : <>
            <header className="studio-taskbar">
              <span className="truncated" title={path}>{path}</span>Read only
            </header>
            {!file && <p role="status">Reading file…</p>}
            {file?.error && <p role="alert">{file.error}</p>}
            {file?.data && (file.data.text
              ? <pre key={file.data.revision} tabIndex={0}>{file.data.text}</pre> : <p>Empty file</p>)}
          </>}
        </section>
      </div>}
      {active && !current && runs && state && <BossComposer key={path}
        runs={runs} project={project} file={file?.data} busy={!!state.busy} draft={state.draft} />}

    </section>
  );
}
