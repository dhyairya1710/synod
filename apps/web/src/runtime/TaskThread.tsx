import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import { ArrowUp, ChevronLeft, ChevronRight, CircleCheck, Copy, FileDiff, GitBranch, ListChecks, Maximize2, Minimize2, Square, X } from 'lucide-react';
import { SynodMark } from '@synod/ui/components/SynodMark';
import { Assignment } from './TaskComposer';
import { checks, profiles, runners, stages, taskMessage, type Task } from '../adapters/webTasks';
import type { TaskCommand } from './useProjectTasks';

const tabs = ['Plan','Activity','Changes','Usage'] as const;
type Tab = typeof tabs[number];
const count = (n: number) => n.toLocaleString('en-US');
const perPage = 150;

const usage = (t:Task) => Math.max(t.charged ?? 0, t.estimated, t.reported);
const inputTokens = (t:Task) => t.last_reported_input || t.last_input;
const localPlan = (c:Task['config']) => c.mode === 'custom' && c.limitToPins && c.profile === 'efficient';

function currentStep(t:Task) {
  if (t.status !== 'running') return stages[t.status];
  const event = t.events.at(-1) ?? '';
  if (event.startsWith('Reading committed')) return 'Reading committed paths';
  if (event.startsWith('Running approved checks')) return 'Running approved checks';
  if (event.startsWith('plan ·')) return 'Boss is planning';
  if (event.startsWith('implement ·')) return 'Preparing edits';
  if (event.startsWith('repair ·')) return 'Repairing a failed check';
  if (event.startsWith('review ·')) return 'Reviewing changes';
  return stages.running;
}

function requestSummary(t:Task) {
  const locallyBlocked = t.calls===1 && !t.reported_calls && t.events.some(e=>e.endsWith(' provider=none'));
  if (locallyBlocked || !t.calls) return '0 provider requests';
  return t.calls + (t.calls === 1 ? ' attempt' : ' attempts');
}

function Usage({task:t}: {task:Task}) {
  return <div className="task-usage">
    <h3>Last request</h3>
    <p>{t.last_reported_input ? 'Agent-reported input' : 'Estimated message size'} against your context setting</p>
    <progress aria-label="Request context" max={t.config.window} value={inputTokens(t)} />
    <p>{!t.last_reported_input && '~'}{count(inputTokens(t))} of {count(t.config.window)} tokens</p>
    <h3>Whole task</h3>
    <progress aria-label="Task budget used" max={t.config.budget} value={usage(t)} />
    <p>{count(usage(t))} of {count(t.config.budget)} tokens counted</p>
    <dl>
      <dt>Synod message estimate</dt><dd>~{count(t.estimated)}</dd>
      <dt>Runner attempts</dt><dd>{t.calls}</dd>
      <dt>Requests with usage data</dt><dd>{t.reported_calls ?? 0}</dd>
      <dt>Reported input</dt><dd>{t.reported_calls ? count(t.reported_input ?? 0) : 'Unknown'}</dd>
      <dt>Reported output</dt><dd>{t.reported_calls ? count(t.reported_output ?? 0) : 'Unknown'}</dd>
      <dt>Cached input</dt><dd>{t.cached ? count(t.cached) : 'None reported'}</dd>
    </dl>
    <p>Each request counts the higher of the estimate and reported usage, including cached input. Checks use prior overhead for the same model. They cannot limit external charges.</p>
    <h3>Agents</h3>
    <p>{profiles[t.config.profile]} · Up to {t.config.retries} automatic repairs</p>
    <dl>
      <dt>Planner</dt><dd>{localPlan(t.config) ? 'Pinned paths' : runners[t.config.planner]} {!localPlan(t.config) && t.config.plannerModel}</dd>
      <dt>Implementer</dt><dd>{runners[t.config.runner]} {t.config.model}</dd>
      {t.config.profile !== 'efficient' && <><dt>Reviewer</dt><dd>{runners[t.config.reviewer]} {t.config.reviewerModel}</dd></>}
    </dl>
  </div>;
}

type FileHeader = { name:string; added:number; removed:number };

function diffRows(diff:string) {
  const lines = diff.replace(/\n$/, '').split('\n');
  const rows: (FileHeader | string)[] = [];
  let file: FileHeader | undefined;
  for (let i=0; i<lines.length; i++) {
    const line = lines[i];
    if (line.startsWith('diff --git ')) {
      // Collapse only standard Git headers. Preserve mode changes and unfamiliar formats verbatim.
      file = undefined;
      const mode = lines[i+1]?.match(/^(new|deleted) file mode /);
      const start = i + (mode ? 2 : 1);
      const before = lines[start+1], after = lines[start+2];
      if (lines[start]?.startsWith('index ') && before?.startsWith('--- ') && after?.startsWith('+++ ')) {
        const path = (after === '+++ /dev/null' ? before : after).slice(4).replace(/^[ab]\//,'').trimEnd();
        file = { name:path, added:0, removed:0 };
        rows.push(file);
        if (mode) rows.push(lines[i+1]);
        i = start+2;
        continue;
      }
    }
    if (file && line[0] === '+') file.added++;
    if (file && line[0] === '-') file.removed++;
    rows.push(line);
  }
  return rows;
}

export function TaskDiff({ diff, page, move }: { diff:string; page:number; move(next:number):void }) {
  const rows = useMemo(() => diffRows(diff),[diff]);
  const [copy,setCopy] = useState('Copy patch');
  async function copyPatch() {
    try {
      await navigator.clipboard.writeText(diff);
      setCopy('Copied');
    } catch {
      setCopy('Clipboard blocked');
    }
  }
  if (!diff) return <p>No proposed changes yet.</p>;
  const pages = Math.ceil(rows.length / perPage);
  const index = Math.min(page,pages-1);
  return <>
    <div className="task-pages">
      <button type="button" className="task-link" onClick={() => void copyPatch()} aria-live="polite"><Copy size={14}/>{copy}</button>
      {pages > 1 && <>
      <button type="button" className="synod-icon-button" aria-label="Previous page" disabled={!index} onClick={() => move(index-1)}><ChevronLeft size={16}/></button>
      <span>{index+1} / {pages}</span>
      <button type="button" className="synod-icon-button" aria-label="Next page" disabled={index+1===pages} onClick={() => move(index+1)}><ChevronRight size={16}/></button>
      </>}
    </div>
    <pre className="task-diff" aria-label="Proposed Git diff" tabIndex={0}>{rows.slice(index*perPage,(index+1)*perPage).map((line,i) =>
      typeof line === 'string'
        ? <span key={i} data-kind={line.startsWith('diff --git') || line.startsWith('@@') ? 'header' : line[0]}>{line}{'\n'}</span>
        : <span className="task-file" key={i}><FileDiff size={15}/>{line.name}<b>+{line.added}</b><b>−{line.removed}</b></span>)}</pre>
  </>;
}

function StageInfo({ task:t, tab, page, move }: {task: Task;tab:Tab;page:number;move(next:number):void}) {
  if (tab === 'Changes') return <TaskDiff diff={t.diff} page={page} move={move} />;
  if (tab === 'Usage') return <Usage task={t} />;
  if (tab === 'Plan') return <>
    <h3>{runners[t.config.planner]} · Plan</h3>
    <p>{t.plan || 'No plan yet.'}</p>
    {t.base && <><h3>Base commit</h3><code>{t.base}</code></>}
    <h3>Proposed scope</h3>
    <ul>{t.paths.map(p => <li key={p}><code>{p}</code></li>)}</ul>
    {t.config.mode !== 'ask' && <><h3>Project check</h3><code>{checks[t.config.check]}</code></>}
  </>;
  return <>
    <h3>Activity</h3><ol>{t.events.map((event,i) => <li key={i}>{event}</li>)}</ol>
    {t.exit != null && <><h3>Check result · Exit {t.exit}</h3><code>{checks[t.config.check]}</code></>}
    {t.tree && <><h3>Candidate tree</h3><code>{t.tree}</code></>}
    {t.log && <pre className="task-log" tabIndex={0}>{t.log}</pre>}
  </>;
}

export function TaskThread({ task:t, busy, act, draft, change, fresh, changes }: {
  changes?: boolean;
  task:Task; busy:boolean; act(command: TaskCommand):Promise<Task | undefined>;
  draft:string; change(value:string):void; fresh():void;
}) {
  const [tab,show] = useState<Tab | undefined>(changes ? 'Changes' : undefined);
  const [wide,expand] = useState(false);
  const [narrow,resize] = useState(() => typeof window !== 'undefined' && window.innerWidth < 1120);
  const modal = useRef<HTMLDialogElement>(null);
  const [pages, setPages] = useState<Record<string,number>>({});
  const page = pages[t.tree] ?? 0;
  const openModal = !!tab && (narrow || wide);
  const stop = () => void act({ action:'cancel', id:t.id });
  const active = t.status === 'running';
  const planned = t.status === 'planned';
  const ready = t.status === 'review';
  const revisable = ready || t.status === 'blocked';
  const target = {id:t.id, version:t.version};
  const context = Math.ceil(inputTokens(t) / t.config.window * 100);
  useLayoutEffect(() => {
    const onResize = () => resize(window.innerWidth < 1120);
    window.addEventListener('resize',onResize);
    return () => window.removeEventListener('resize',onResize);
  }, []);
  useLayoutEffect(() => {
    if (!openModal) return;
    const el = modal.current!;
    el.showModal();
    return () => el.close();
  }, [openModal]);
  useLayoutEffect(() => {
    if (!tab || openModal) return;
    const onEscape = (e:KeyboardEvent) => {
      if (e.key === 'Escape' && !document.querySelector('dialog[open]')) show(undefined);
    };
    window.addEventListener('keydown',onEscape);
    return () => window.removeEventListener('keydown',onEscape);
  }, [openModal,tab]);

  const panel = tab && <>
    <div className="task-tabs">
      {tabs.map(item => <button type="button" key={item} aria-pressed={tab===item} onClick={() => show(item)}>{item}</button>)}
      {!narrow && <button type="button" aria-label={wide?'Collapse panel':'Expand panel'} className="synod-icon-button" onClick={() => expand(!wide)}>
        {wide ? <Minimize2 size={15}/> : <Maximize2 size={15}/>}
      </button>}
      <button className="synod-icon-button" type="button" aria-label="Close panel" onClick={() => { show(undefined); expand(false); }}><X size={17}/></button>
    </div>
    <div className="task-detail" key={tab+page+t.tree}>
      <StageInfo task={t} tab={tab} page={page} move={next => setPages({ ...pages,[t.tree]:next })}/>
    </div>
    {openModal && active && <button type="button" className="synod-button" disabled={busy} onClick={stop}>Stop task</button>}
  </>;

  return <section className="task-thread" aria-label="Project task">
    <div className="task-reader">
      <div className="task-scroll">
        <div className="task-stream">
          <div className="task-user">{t.goal}</div>
          <div className="task-agent"><SynodMark/>Boss AI</div>
          <Assignment config={t.config}/>
          <h2 role="status">{currentStep(t)}</h2>
          {active && !t.events.at(-1)?.startsWith('runner=') && <p>{t.events.at(-1) ?? 'Preparing the project…'}</p>}
          {t.error && <p role="alert">{taskMessage(t.error)}</p>}
          {t.plan && <p>{t.plan}</p>}
          {t.paths.length>0 && <ul className="task-paths">{t.paths.map(path => <li key={path}><code>{path}</code></li>)}</ul>}
          {t.feedback && <div className="task-user">{t.feedback}</div>}
          {t.exit !== null && <button className="task-evidence" type="button" onClick={() => show('Activity')}>
            {t.exit===0 ? <CircleCheck size={16}/> : <ListChecks size={16}/>}
            <code>{checks[t.config.check]}</code><span>Exit {t.exit}</span>
          </button>}
          {ready && <p>Review this exact revision before creating a local branch. Your checkout stays on its current branch.</p>}
          {t.status === 'blocked' && <p>Automatic repairs stopped. Inspect the activity and suggest a correction.</p>}
          {planned && <div className="task-consent">
            <h3>Approve access and run checks</h3>
            <p>Your agents receive the selected source and check output. Tests can read the whole committed snapshot, including files outside the plan.</p>
            <code>{checks[t.config.check]}</code>
            <p>Node runs in a Windows AppContainer with read access to the candidate and no child processes. Trust the installed CLI with your login and provider access.</p>
          </div>}
          {t.branch && <p>Local branch <code>{t.branch}</code> is ready. Your working files are unchanged.</p>}
          <div className="task-actions">
            {tabs.map(item => <button type="button" key={item} className="task-link" aria-expanded={item===tab}
              onClick={() => show(item===tab ? undefined : item)}>{item === 'Changes' && <FileDiff size={15}/>}{item}</button>)}
          </div>
        </div>
      </div>
      <div className="task-foot">
        <div className="task-decisions">
          {active && <button type="button" disabled={busy} className="synod-button" onClick={stop}><Square size={13}/>Stop task</button>}
          {(planned || revisable) && <button type="button" className="synod-button" disabled={busy}
            onClick={() => void act({action:'reject',...target})}>{planned ? 'Reject plan' : 'Reject changes'}</button>}
          {planned && <button type="button" className="synod-button synod-primary" disabled={busy}
            onClick={() => void act({action:'approve',...target})}>Approve plan and run</button>}
          {ready && <button type="button" className="synod-button synod-primary" disabled={busy}
            onClick={() => void act({action:'publish',...target,tree:t.tree})}><GitBranch size={15}/>Create local branch</button>}
          {!active && !planned && !revisable && <button type="button" onClick={fresh} className="synod-button">New project task</button>}
        </div>
        {revisable && <form className="task-input task-revise" onSubmit={e=>{
          e.preventDefault();
          if (!busy && draft.trim()) void act({action:'revise', ...target, feedback:draft.trim()}).then(value => { if(value) change(''); });
        }}>
          <textarea aria-label="Revision instructions" rows={2} disabled={busy} placeholder="Tell the implementer what to revise…" value={draft}
            onChange={e => change(e.target.value)}
            onKeyDown={e => {
              if (e.key==='Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault(); if (!e.repeat) e.currentTarget.form?.requestSubmit();
              }
            }}/>
          <button type="submit" disabled={busy || !draft.trim()} aria-label="Request revision and rerun checks"
            className="synod-button synod-primary"><ArrowUp size={17}/></button>
        </form>}
        <button type="button" className="task-link" onClick={() => show('Usage')}>Input {!t.last_reported_input && '~'}{context}% · {requestSummary(t)} · {!t.reported_calls && '~'}{count(usage(t))} tokens</button>
      </div>
    </div>
    {panel && (openModal ? <dialog ref={modal} className="task-sheet task-modal" aria-label="Task details" closedby="any"
      onClose={() => { if (modal.current && !modal.current.open) { show(undefined); expand(false); } }}>{panel}</dialog>
      : <aside className="task-sheet" aria-label="Task details">{panel}</aside>)}
  </section>;
}
