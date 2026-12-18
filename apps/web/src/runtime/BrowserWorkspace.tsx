import { useEffect, useEffectEvent, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import { PanelLeft, Search, Settings, SquarePen, X } from 'lucide-react';
import { ChatWorkspace } from '@synod/ui/chat/ChatWorkspace';
import { ActionButton, InputField } from '@synod/ui/components/Controls';
import { CONVERSATION_LIMITS } from '@synod/shared/conversation/validation';
import { useWorkspaceMode } from '@synod/ui/workspace/useWorkspaceMode';
import { WorkspaceShell, Wordmark } from '@synod/ui/workspace/WorkspaceShell';
import {
  groupConversationsByRecency, isConversationFailed, isConversationStreaming,
} from '@synod/shared/conversation/state';
import { workflowSession } from './workflowSession';
import type { ProjectAPI, WorkflowsAPI } from '@synod/shared/contracts/native';
import { ProjectStudio } from './ProjectStudio';
import { chatSession } from './chatSession';
import { validModel } from '../adapters/webConversation';
import { ConnectionStatus, ModelDialog } from './ModelSetup';
import type { WebChat } from './webRuntime';
import './BrowserWorkspace.css';

export function BrowserWorkspace({ chat, online, children, project, workflows }: {
  project?: ProjectAPI;
  workflows?: WorkflowsAPI;
  chat: WebChat;
  online: boolean;
  children?: ReactNode;
}) {
  const [runs] = useState(() => workflows && workflowSession(workflows));
  const [session] = useState(() => chatSession(chat));
  const state = useSyncExternalStore(session.subscribe, session.getSnapshot, session.getSnapshot);
  const { active, data, model } = state;
  const [query, setQuery] = useState('');
  const view = useWorkspaceMode('web');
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
  const [settings, setSettings] = useState(false);
  const [removing, setRemoving] = useState('');
  const input = useRef<HTMLTextAreaElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const mobile = useRef<HTMLDialogElement>(null);
  const confirm = useRef<HTMLDialogElement>(null);
  const wasOnline = useRef(online);
  const openSettings = () => { mobile.current?.close(); setSettings(true); };

  useEffect(() => {
    if (online && !wasOnline.current) session.reconnect();
    wasOnline.current = online;
  }, [online, session]);
  useEffect(() => {
    const resize = () => setNarrow(window.innerWidth < 960);
    window.addEventListener('resize', resize);
    return () => window.removeEventListener('resize', resize);
  }, []);

  function choose(id: string | null) {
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

  const groups = groupConversationsByRecency(data.summaries.filter(item =>
    item.title.toLowerCase().includes(query.trim().toLowerCase())));
  const rail = (
    <aside className="task-rail grain" aria-label="Chat sidebar">
      <header className="rail-brand" hidden={!narrow}>
        <Wordmark />
        <ActionButton className="synod-icon-button" aria-label="Hide sidebar"
          onClick={() => narrow ? mobile.current?.close() : setSidebar(false)}><PanelLeft size={18} /></ActionButton>
      </header>
      <ActionButton className="rail-item new-task" aria-keyshortcuts="Alt+Shift+N" onClick={() => choose(null)}>
        <SquarePen size={17} />New chat<kbd>Alt Shift N</kbd>
      </ActionButton>
      <label className="rail-item search-tasks">
        <Search size={17} />
        <InputField ref={search} type="search" aria-label="Search conversations" placeholder="Search history"
          value={query} onChange={e => setQuery(e.target.value)} />

      </label>
      <nav aria-label="Conversation history">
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
                  aria-current={item.id === active || undefined} disabled={!!data.deletingIds[item.id]}
                  onClick={() => choose(item.id)}>
                  <span className="truncated">{item.title}</span>
                  {(running || failed) && <small>{running ? 'Streaming' : 'Failed'}</small>}
                </ActionButton>
              );
            })}
          </div>
        ))}
        {!groups.length && !state.historyError && <p>{state.initializing ? 'Loading history…'
          : query ? 'No matching conversations' : model ? 'Send your first message to save a chat here.'
          : 'Connect a model, then send a message to start your history.'}</p>}
      </nav>
      <footer>
        <ActionButton className="rail-item" onClick={openSettings}>
          <Settings size={17} />Conversation settings
        </ActionButton>
      </footer>
    </aside>
  );
  const thread = active ? data.threads[active] : null;
  const configured = model.startsWith('@codex/') || chat.provider.valid;
  const ready = configured && validModel(model);
  const reason = !configured ? 'Sending is disabled. Fix your provider in Advanced setup.'
    : 'Sending is disabled until you set up a chat model.';
  const streaming = isConversationStreaming(data, active);

  return (
    <div className="app-root browser-chat">
      <WorkspaceShell view={view} compact={narrow || !sidebar} browserShortcuts
        toggleRail={() => narrow ? showSidebar() : setSidebar(!sidebar)}
        navigation={<>
        {narrow ? <dialog className="rail-overlay" aria-label="Conversations" ref={mobile} closedby="any">{rail}</dialog>
          : <div className="rail-slot" data-open={sidebar} inert={!sidebar}>{rail}</div>}
        </>}
        status={<ConnectionStatus model={model} open={openSettings}
          status={configured ? state.modelStatus : 'configuration'} />}
        files={project ? () => view.change('ide') : undefined}
        search={() => showSidebar(true)} settings={openSettings} newChat={() => choose(null)}
        streaming={streaming} stop={() => void session.stop()}
        commands={[
          { label: 'Chat label', run: editLabel },
          ...data.summaries.map(item => ({ label: item.title, detail: 'Chat', run: () => choose(item.id) })),
        ]}
        notice={<>
          {state.notice && <div className="synod-error-banner" role="alert">{state.notice}
            <ActionButton className="synod-icon-button" aria-label="Dismiss notification" onClick={session.clearNotice}>
              <X size={16} />
            </ActionButton>
          </div>}
        </>}
        chat={state.initializing ? <div className="workspace-loading" role="status">Loading conversations…</div> :
            <ChatWorkspace
              conversation={thread} preview={false}
              draft={state.drafts[active ?? ''] ?? ''} onDraftChange={session.draft} inputRef={input}
              repoPath={label} onEditLabel={editLabel}
              providerStatus={{ available: ready, model, reason }}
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
        {project ? <ProjectStudio project={project} active={view.mode === 'ide'} runs={runs}
          /> : null}
      </WorkspaceShell>
      <dialog className="synod-dialog web-label" closedby="any" ref={labelDialog} aria-label="Chat label">
        <form method="dialog" onSubmit={() => setLabel(labelDraft.trim())}>
          <div className="dialog-heading">
            <h2>Chat label</h2>
            <ActionButton type="button" className="synod-icon-button" aria-label="Close label editor"
              onClick={() => labelDialog.current?.close()}><X size={16}/></ActionButton>
          </div>
          <p>Label new chats in this tab. A label grants no project access. For Boss AI, start Synod with <code>synod ui --workspace "C:\Projects\example"</code> using your project folder.</p>
          <InputField aria-label="Chat label" maxLength={CONVERSATION_LIMITS.maxWorkspaceChars}
            value={labelDraft} onChange={event => setLabelDraft(event.target.value)} placeholder="Optional label" />
          <ActionButton className="synod-button synod-primary dialog-done">Save label</ActionButton>
        </form>
      </dialog>
      {settings && <ModelDialog selected={model} chat={chat} checked={session.checked} save={session.saveModel}
        close={saved => {
          setSettings(false);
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
