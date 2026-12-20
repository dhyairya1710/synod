import { useEffect, useEffectEvent, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import { FolderOpen, GitBranch, PanelLeft, Plus, Search, ListChecks, SquarePen, X } from 'lucide-react';
import { ChatWorkspace } from '@synod/ui/chat/ChatWorkspace';
import { ActionButton, InputField } from '@synod/ui/components/Controls';
import { CONVERSATION_LIMITS } from '@synod/shared/conversation/validation';
import { useWorkspaceMode } from '@synod/ui/workspace/useWorkspaceMode';
import { WorkspaceShell } from '@synod/ui/workspace/WorkspaceShell';
import {
  groupConversationsByRecency, isConversationFailed, isConversationStreaming,
} from '@synod/shared/conversation/state';
import { workflowSession } from './workflowSession';
import type { ProjectAPI, WorkflowsAPI } from '@synod/shared/contracts/native';
import { BossComposer } from './BossComposer';
import { ProjectStudio } from './ProjectStudio';
import { chatSession } from './chatSession';
import { validModel } from '../adapters/webConversation';
import { ConnectionStatus, ModelDialog } from './ModelSetup';
import type { WebChat } from './webRuntime';
import { SynodMark } from '@synod/ui/components/SynodMark';
import { useRunnerChecks } from './runnerStatus';
import { TaskComposer } from './TaskComposer';
import { TaskThread } from './TaskThread';
import { useProjectTasks } from './useProjectTasks';
import { defaults, stages, type Config, type Runner } from '../adapters/webTasks';
import './BrowserWorkspace.css';
import './Tasks.css';

const noFiles = () => () => {};
const noSnapshot = () => undefined;

export function BrowserWorkspace({ chat, online, children, project, workflows }: {
  project?: ProjectAPI;
  workflows?: WorkflowsAPI;
  chat: WebChat;
  online: boolean;
  children?: ReactNode;
}) {
  const [config, saveConfig] = useState<Config>();
  const [session] = useState(() => chatSession(chat));
  const state = useSyncExternalStore(session.subscribe, session.getSnapshot, session.getSnapshot);
  const { active, data, model } = state;
  const checks = useRunnerChecks(chat.tasks, config, model);
  const tasks = useProjectTasks(chat, online, project, checks.completed);
  const fileAPI = tasks.grant?.workflows ?? workflows;
  const runs = useMemo(() => fileAPI && workflowSession(fileAPI), [fileAPI]);
  const reviews = useRef<HTMLDialogElement>(null);
  const [review,setReview] = useState({id:'', revision:0});
  const files = useSyncExternalStore(runs?.subscribe ?? noFiles, runs?.getSnapshot ?? noSnapshot, noSnapshot);
  const [drafts, setDrafts] = useState<Record<string,string>>({});
  const draft = drafts[tasks.selected ?? ''] ?? '';
  function change(value: string) {
    setDrafts(old => ({ ...old, [tasks.selected ?? '']:value }));
  }
  const [query, setQuery] = useState('');
  const view = useWorkspaceMode('web', false);
  const [sidebar, setSidebar] = useState(() => {
    try { return localStorage.getItem('synod.web.sidebar') !== 'closed'; } catch { return true; }
  });
  useEffect(() => {
    try { localStorage.setItem('synod.web.sidebar', sidebar ? 'open' : 'closed'); } catch { /* Session only. */ }
  }, [sidebar]);
  const [narrow, setNarrow] = useState(() => window.innerWidth < 960);
  const labelDialog = useRef<HTMLDialogElement>(null);
  const [label, setLabel] = useState('');
  const [labelDraft, setLabelDraft] = useState('');
  function editLabel() {
    setLabelDraft(label);
    labelDialog.current?.showModal();
    labelDialog.current?.querySelector('input')?.focus();
  }
  const [settings, setSettings] = useState<'chat' | 'agents'>();
  const [removing, setRemoving] = useState('');
  const input = useRef<HTMLTextAreaElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const mobile = useRef<HTMLDialogElement>(null);
  const confirm = useRef<HTMLDialogElement>(null);
  const wasOnline = useRef(online);
  const openSettings = () => { mobile.current?.close(); setSettings(tasks.selected !== undefined ? 'agents' : 'chat'); };

  useEffect(() => {
    if (online && !wasOnline.current) session.reconnect();
    wasOnline.current = online;
  }, [online, session]);
  useEffect(() => {
    const resize = () => setNarrow(window.innerWidth < 960);
    window.addEventListener('resize', resize);
    return () => window.removeEventListener('resize', resize);
  }, []);

  function reviewCentre() {
    mobile.current?.close();
    reviews.current?.showModal();
  }
  function showTask(id: string, changes = false) {
    setReview(old => ({id:changes ? id : '', revision:changes ? old.revision+1 : old.revision}));
    mobile.current?.close();
    setQuery('');
    view.change('chat');
    tasks.select(id);
  }
  const assignment = useRef(0);
  const handoff = useRef<string | undefined>(undefined);
  const [alternateDraft,setAlternateDraft] = useState('');
  async function newTask(seed?: string, alternate = false) {
    mobile.current?.close();
    handoff.current = seed;
    if (!tasks.active && !await tasks.pick(alternate)) return;
    if (seed) {
      const prior = drafts[''];
      if (prior && prior !== seed) setAlternateDraft(prior);
      setDrafts(old => ({ ...old, '': seed }));
    }
    showTask('');
  }
  function choose(id: string | null) {
    tasks.select();
    mobile.current?.close();
    view.change('chat');
    setQuery('');
    void session.select(id).then(() => input.current?.focus());
  }
  function showSidebar(focusSearch = false) {
    if (narrow) mobile.current?.showModal();
    else setSidebar(true);
    if (focusSearch) requestAnimationFrame(() => search.current?.focus());
  }
  const shortcut = useEffectEvent((event: KeyboardEvent) => {
    if (event.ctrlKey || event.metaKey || event.isComposing || event.defaultPrevented || !event.altKey ||
        !event.shiftKey || event.code !== 'KeyN' || document.querySelector('dialog[open]')) return;
    event.preventDefault();
    if (event.repeat) return;
    choose(null);
  });
  useEffect(() => {
    if (children) return;
    window.addEventListener('keydown', shortcut);
    return () => window.removeEventListener('keydown', shortcut);
  }, [children]);

  if (children) return children;

  const brand = <span className="synod-brand"><SynodMark/>Synod</span>;
  const projectName = tasks.name || 'Project';
  const taskEnabled = !!chat.tasks && (!!tasks.active || !!chat.openProject);
  const taskLabel = tasks.phase === 'choosing' ? 'Choose a folder…' : tasks.phase === 'opening' ? 'Opening folder…'
    : tasks.phase === 'loading' ? 'Loading tasks…' : tasks.active ? 'New task' : 'Open project';
  const matches = tasks.library?.history.filter(item => item.goal.toLowerCase().includes(query.trim().toLowerCase())) ?? [];
  const groups = groupConversationsByRecency(data.summaries.filter(item =>
    item.title.toLowerCase().includes(query.trim().toLowerCase())));
  const proposals = tasks.library?.history.filter(t => t.status === 'review' || t.status === 'blocked') ?? [];
  const fileReviews = files?.history.filter(r => ['review','recovery','conflict'].includes(r.status)) ?? [];
  const rail = (
    <aside className="task-rail grain" aria-label="Chat sidebar">
      <header className="rail-brand" hidden={!narrow}>
        {brand}
        <ActionButton className="synod-icon-button" aria-label="Hide sidebar"
          onClick={() => narrow ? mobile.current?.close() : setSidebar(false)}><PanelLeft size={18} /></ActionButton>
      </header>
      {taskEnabled && <ActionButton className="rail-item launch-task" disabled={tasks.picking || tasks.busy}
        onClick={() => void newTask()}>{tasks.active ? <Plus size={17}/> : <FolderOpen size={17}/>}{taskLabel}</ActionButton>}
      <ActionButton className="rail-item new-task" aria-keyshortcuts="Alt+Shift+N" onClick={() => choose(null)}>
        <SquarePen size={17} />New chat<kbd>Alt Shift N</kbd>
      </ActionButton>
      <label className="rail-item search-tasks">
        <Search size={17} />
        <InputField ref={search} type="search" aria-label="Search conversations" placeholder="Search history"
          value={query} onChange={e => setQuery(e.target.value)} />

      </label>
      <nav aria-label="Conversation history">
        {tasks.active && <>
          <h2 className="truncated" title={projectName}>{projectName}</h2>
          {matches.map(row => <ActionButton key={row.id} className="run-row task-row"
            disabled={tasks.busy} onClick={() => showTask(row.id)} title={row.goal + ' · ' + stages[row.status]}
            aria-current={tasks.selected === row.id || undefined}>
            <span className="truncated">{row.goal}</span>
            <small data-stage={row.status}>{stages[row.status]}</small>
          </ActionButton>)}
          {!matches.length && <p>{query ? 'No matching tasks' : 'No tasks yet'}</p>}
        </>}
        <h2>Conversations</h2>
        {state.historyError && <p role="alert">{state.historyError}
          <ActionButton className="synod-button" onClick={() => void session.history()}>Retry history</ActionButton>
        </p>}
        {groups.map(group => (
          <div key={group.label} className="rail-recency-group">
            <div className="rail-recency-label">{group.label}</div>
            {group.items.map(item => {
              const running = isConversationStreaming(data, item.id);
              const failed = isConversationFailed(data, item.id);
              return (
                <ActionButton key={item.id} className="run-row" title={item.title}
                  aria-current={tasks.selected === undefined && item.id === active || undefined} disabled={!!data.deletingIds[item.id]}
                  onClick={() => choose(item.id)}>
                  <span className="truncated">{item.title}</span>
                  {(running || failed) && <small>{running ? 'Streaming' : 'Failed'}</small>}
                </ActionButton>
              );
            })}
          </div>
        ))}
        {!groups.length && !state.historyError && <p>{state.initializing ? 'Loading history…'
          : query ? 'No matching conversations' : 'No chats yet'}</p>}
      </nav>
      {tasks.active && <footer>
        <ActionButton className="rail-item" aria-label="Review Centre" onClick={reviewCentre} aria-haspopup="dialog">
          <ListChecks size={17} />Review Centre
          {!!(proposals.length + fileReviews.length) && <small>{proposals.length + fileReviews.length}</small>}
        </ActionButton>
      </footer>}
    </aside>
  );
  const thread = active ? data.threads[active] : null;
  const chatDraft = state.drafts[active ?? '']?.trim();
  const message = chatDraft || thread?.messages.findLast(m => m.role==='user')?.content;
  function closeSetup() {
    assignment.current++;
    setSettings(undefined);
  }
  async function assign(runner:Runner) {
    const request = ++assignment.current;
    const model = checks.model(runner);
    if (checks.quick && !['eligible','verified'].includes(checks.status(runner) ?? '')) {
      const result = await checks.test?.(runner,false,model);
      if (request !== assignment.current || result?.status !== 'eligible') return;
    }
    const previous = config ?? defaults([runner]);
    const keepRoles = previous.profile === 'custom';
    saveConfig({...previous, runner, model, ...(keepRoles ? {} : {
      planner:runner,reviewer:runner,plannerModel:'',reviewerModel:''
    })});
    setSettings(undefined);
    if (tasks.selected !== '') await newTask(message);
  }
  const configured = model.startsWith('@codex/') || chat.provider.valid;
  const ready = configured && validModel(model);
  const reason = !configured ? 'Sending is disabled. Fix your provider in Advanced setup.'
    : 'Sending is disabled until you set up a chat model.';
  const streaming = isConversationStreaming(data, active);
  const taskView = tasks.selected !== undefined;
  const current = tasks.task;
  const body = current ? <TaskThread key={current.id + review.revision} changes={review.id === current.id} task={current} busy={tasks.busy} act={tasks.act}
      draft={draft} change={change} fresh={() => void newTask()} />
    : tasks.selected === '' && tasks.library ? <TaskComposer library={tasks.library} readiness={checks}
      swapDraft={alternateDraft ? () => { change(alternateDraft); setAlternateDraft(draft); } : undefined}
      draft={draft} change={change} settings={config} save={saveConfig} back={() => tasks.select()}
      setup={() => setSettings('agents')} retry={tasks.retry} select={showTask} busy={tasks.busy}
      start={c => void tasks.act({action:'start',goal:draft.trim(),config:c}).then(value => { if(value) change(''); })} />
    : <div className="workspace-loading" role="status">{tasks.error ? 'Task unavailable' : 'Opening project…'}</div>;

  return (
    <div className="app-root browser-chat">
      <WorkspaceShell view={view} brand={brand} compact={narrow || !sidebar} browserShortcuts
        toggleRail={() => narrow ? showSidebar() : setSidebar(!sidebar)}
        navigation={<>
        {narrow ? <dialog className="rail-overlay" aria-label="Conversations" ref={mobile} closedby="any">{rail}</dialog>
          : <div className="rail-slot" data-open={sidebar} inert={!sidebar}>{rail}</div>}
        </>}
        tools={tasks.active && <span className="task-project" title={projectName}>
          <FolderOpen size={15}/><span className="truncated">{projectName}</span></span>}
        status={taskView ? <ActionButton className="web-model-status" onClick={openSettings} aria-haspopup="dialog">
          <b>Setup</b><span>Coding agents</span></ActionButton> : <ConnectionStatus model={model} open={openSettings}
          status={configured ? state.modelStatus : 'configuration'} />}
        review={tasks.active ? reviewCentre : undefined}
        search={() => showSidebar(true)} settings={openSettings} newChat={() => choose(null)}
        streaming={streaming} stop={() => void session.stop()}
        commands={[
          ...(taskEnabled ? [{ label: taskLabel, run: () => void newTask() }] : []),
          { label: 'Chat label', run: editLabel },
          ...matches.map(item => ({ label: item.goal, detail: 'Task', run: () => showTask(item.id) })),
          ...data.summaries.map(item => ({ label: item.title, detail: 'Chat', run: () => choose(item.id) })),
        ]}
        notice={<>
          {tasks.phase && <div className="task-notice" role="status">{
            tasks.phase==='choosing' ? tasks.fallback ? 'Enter a project folder in the Windows prompt and confirm access.' :
            'Choose a project in the Windows dialog. If it is behind this window, use Alt+Tab. Esc cancels.' :
            tasks.phase==='opening' ? 'Opening the selected folder…' : 'Folder authorized. Loading project tasks…'
          }</div>}
          {tasks.error && <div className="task-notice" role="alert">
            <span>{tasks.error}</span>
            {tasks.active && <button className="task-link" onClick={tasks.retry}>Refresh</button>}
            {!tasks.active && <>
              <button className="task-link" onClick={() => void newTask(handoff.current)}>Retry</button>
              {chat.tasks?.canConfirm && <button className="task-link" onClick={() => void newTask(handoff.current,true)}>Enter folder path</button>}
              <details><summary>PowerShell recovery</summary><code>synod ui --workspace "path"</code></details>
            </>}
            <ActionButton className="synod-icon-button" aria-label="Dismiss project alert" onClick={tasks.dismiss}><X size={16}/></ActionButton>
          </div>}
          {state.notice && <div className="synod-error-banner" role="alert">{state.notice}
            <ActionButton className="synod-icon-button" aria-label="Dismiss notification" onClick={session.clearNotice}>
              <X size={16} />
            </ActionButton>
          </div>}
        </>}
        chat={taskView ? body : state.initializing ? <div className="workspace-loading" role="status">Loading conversations…</div> :
            <ChatWorkspace
              conversation={thread} preview={false}
              draft={state.drafts[active ?? ''] ?? ''} onDraftChange={session.draft} inputRef={input}
              repoPath={label} onEditLabel={editLabel}
              providerStatus={{ available: ready, model, reason }}
              projectAction={taskEnabled && <button type="button" className="chat-project" disabled={tasks.busy || tasks.picking || streaming || state.creating}
                title={message ? 'Review your message as a project task before planning' : 'Prepare a project task with Boss AI'}
                onClick={() => void newTask(message)}>
                {tasks.active ? <GitBranch size={15}/> : <FolderOpen size={15}/>}
                {tasks.active ? 'Boss AI' : 'Boss AI · Open project'}
              </button>}
              onStartWorkflow={runs && (seed => { runs.compose(seed); view.change('ide'); })}
              onOpenSettings={openSettings}
              isStreaming={streaming} isCreating={!active && state.creating}
              isDeleting={!!active && !!data.deletingIds[active]}
              pendingSubmission={active ? data.pendingByConversation[active] : undefined}
              conversationError={active ? data.errorsByConversation[active] : undefined}
              onSend={text => void session.send(text, false, label || undefined)}
              onRetry={() => void session.retry(false)} onRetryNewRequest={() => void session.retry(true)}
              onRegenerate={text => void session.send(text, true)} onStop={() => void session.stop()}
              onRename={session.rename}
              onDelete={async id => { setRemoving(id); confirm.current?.showModal(); }}
              onDismissError={session.dismiss}
            />}>
        {tasks.active ? <ProjectStudio project={tasks.active} active={view.mode === 'ide'} runs={runs}
          /> : null}
      </WorkspaceShell>
      <dialog className="synod-dialog review-queue" ref={reviews} aria-labelledby="review-title" closedby="any">
        <div className="dialog-heading">
          <h2 id="review-title">Review Centre</h2>
          <ActionButton className="synod-icon-button" aria-label="Close reviews" onClick={() => reviews.current?.close()}><X size={16}/></ActionButton>
        </div>
        {tasks.error || files?.problem ? <p role="alert">Some reviews could not be loaded. Check the project connection.</p>
          : !tasks.library || files?.busy === 'loading' ? <p role="status">Loading reviews…</p>
          : !proposals.length && !fileReviews.length && <p>No project changes are waiting for review.</p>}
        {proposals.map(t => <ActionButton className="run-row" key={t.id} disabled={tasks.busy}
          onClick={() => { reviews.current?.close(); showTask(t.id,true); }}>
          <span className="truncated">{t.goal}</span><small>Project task · {stages[t.status]}</small>
        </ActionButton>)}
        {fileReviews.map(r => <ActionButton className="run-row" key={r.id}
          disabled={!!files?.busy || files?.current?.status === 'running'}
          onClick={() => { reviews.current?.close(); void runs?.refresh(r.id); view.change('ide'); }}>
          <span className="truncated">{r.task}</span><small>Single file · {r.path} · {r.status}</small>
        </ActionButton>)}
      </dialog>
      <dialog className="synod-dialog web-label" closedby="any" ref={labelDialog} aria-label="Chat label">
        <form method="dialog" onSubmit={() => setLabel(labelDraft.trim())}>
          <div className="dialog-heading">
            <h2>Chat label</h2>
            <ActionButton type="button" className="synod-icon-button" aria-label="Close label editor"
              onClick={() => labelDialog.current?.close()}><X size={16}/></ActionButton>
          </div>
          <p>Label new chats in this tab. A label grants no project access. Use Open project to authorize a folder for coding tasks.</p>
          <InputField aria-label="Chat label" maxLength={CONVERSATION_LIMITS.maxWorkspaceChars}
            value={labelDraft} onChange={event => setLabelDraft(event.target.value)} placeholder="Optional label" />
          <ActionButton className="synod-button synod-primary dialog-done">Save label</ActionButton>
        </form>
      </dialog>
      {settings && <ModelDialog startAgents={settings === 'agents'} setup={{
          checks,
          assigned:config?.runner, available:tasks.library?.agents,
          assign: taskEnabled && !tasks.busy && !tasks.picking ? id => void assign(id) : undefined,
          project: tasks.active ? projectName : undefined,
          launch: taskEnabled && !tasks.busy && !tasks.picking ? () => {
            closeSetup();
            void newTask(message);
          } : undefined,
          refresh: tasks.retry,
          roles: tasks.active && runs && <BossComposer rolesOnly runs={runs} project={tasks.active}
            busy={tasks.busy || !!tasks.running} draft="" />,
        }} selected={model} chat={chat} checked={session.checked} save={session.saveModel}
        close={saved => {
          closeSetup();
          if (saved) requestAnimationFrame(() => input.current?.focus());
        }} />}
      <dialog ref={confirm} className="synod-dialog web-delete" closedby="any" aria-labelledby="delete-heading">
        <form method="dialog">
          <div className="dialog-heading"><div>
            <h2 id="delete-heading">Delete conversation?</h2>
            <p>This removes the saved messages and stops any active reply. This cannot be undone.</p>
          </div></div>
          <ActionButton className="synod-button" autoFocus>Cancel</ActionButton>
          <ActionButton className="synod-button" onClick={() => void session.remove(removing)}>Delete</ActionButton>
        </form>
      </dialog>
    </div>
  );
}
