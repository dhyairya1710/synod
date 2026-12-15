import { useEffect, useEffectEvent, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import { Compass, PanelLeft, Search, Settings, ShieldCheck, SquarePen, X } from 'lucide-react';
import { ChatWorkspace } from '@synod/ui/chat/ChatWorkspace';
import { ActionButton, InputField } from '@synod/ui/components/Controls';
import { CONVERSATION_LIMITS } from '@synod/shared/conversation/validation';
import { useWorkspaceMode } from '@synod/ui/workspace/useWorkspaceMode';
import { WorkspaceShell, Wordmark } from '@synod/ui/workspace/WorkspaceShell';
import {
  groupConversationsByRecency, isConversationFailed, isConversationStreaming,
} from '@synod/shared/conversation/state';
import { chatSession } from './chatSession';
import { chatError, validModel } from '../adapters/webConversation';
import type { WebChat } from './webRuntime';
import './BrowserWorkspace.css';

function ModelDialog({ chat, selected, save, close }: {
  chat: WebChat;
  selected: string;
  save(model: string): Promise<void>;
  close(): void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const [value, setValue] = useState(selected);
  const [provider, setProvider] = useState(chat.provider);
  const [problem, setProblem] = useState('');
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    const dialog = ref.current!;
    let live = true;
    dialog.showModal();
    queueMicrotask(() => {
      if (live) void chat.inspect().then(info => { if (live) setProvider(info); },
        () => { if (live) setProblem('Could not refresh provider status.'); });
    });
    return () => { live = false; dialog.close(); };
  }, [chat]);

  async function submit() {
    if (saving) return;
    if (value.trim() && !validModel(value.trim())) {
      setProblem('Enter a named model ID, such as qwen2.5-coder:14b.');
      return;
    }
    setSaving(true);
    try {
      await save(value.trim());
      close();
    } catch (error) {
      setProblem(chatError(error).message);
      setSaving(false);
    }
  }
  return (
    <dialog className="synod-dialog web-model" aria-labelledby="model-heading" closedby="any"
      ref={ref} onCancel={close} onClose={event => { if (!event.currentTarget.open) close(); }}>
      <form onSubmit={event => { event.preventDefault(); void submit(); }}>
        <header className="dialog-heading">
          <h2 id="model-heading">Conversation settings</h2>
          <ActionButton type="button" className="synod-icon-button" aria-label="Close settings" onClick={close}>
            <X size={17} />
          </ActionButton>
        </header>
        <label htmlFor="browser-model">Model ID</label>
        <InputField id="browser-model" value={value} autoComplete="off" spellCheck={false}
          placeholder="qwen2.5-coder:14b" maxLength={120} onChange={event => setValue(event.target.value)} />
        <p>{chat.preferences ? 'Saved on this computer across Synod launches.' : 'Used in this tab only.'} Leave blank to clear.</p>
        <dl>
          <div><dt>Provider</dt><dd>{!provider.valid ? 'Invalid configuration' :
            provider.configured ? 'Configured on host' : 'Default local server'}</dd></div>
          <div><dt>Connection</dt><dd>{{ unknown: 'Unverified', reachable: 'Server responded',
            unreachable: 'Unreachable' }[provider.reachability]}</dd></div>
          <div><dt>Provider response</dt><dd>{provider.streamRequested ? 'Streaming requested' : 'Single response'}</dd></div>
        </dl>
        <p>Run a compatible model locally on port 11434 or set <code>SYNOD_CHAT_URL</code> to a
          chat completions endpoint. Use HTTPS or loopback HTTP.</p>
        <p>If your provider needs a key, set <code>SYNOD_CHAT_KEY</code> on the host.
          Restart Synod after changing the environment.</p>
        {problem && <p role="alert" className="dialog-error">{problem}</p>}
        <ActionButton className="synod-button synod-primary dialog-done" disabled={saving}>Save model</ActionButton>
      </form>
    </dialog>
  );
}

export function BrowserWorkspace({ chat, online, children, openDemo }: {
  chat: WebChat;
  online: boolean;
  children?: ReactNode;
  openDemo(): void;
}) {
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
  const workspaceDialog = useRef<HTMLDialogElement>(null);
  const [workspace, setWorkspace] = useState('');
  const [workspaceDraft, setWorkspaceDraft] = useState('');
  function chooseWorkspace() {
    setWorkspaceDraft(workspace);
    workspaceDialog.current?.showModal();
  }
  const [settings, setSettings] = useState(false);
  const [removing, setRemoving] = useState('');
  const input = useRef<HTMLTextAreaElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const mobile = useRef<HTMLDialogElement>(null);
  const confirm = useRef<HTMLDialogElement>(null);
  const wasOnline = useRef(online);
  const modifier = navigator.platform.startsWith('Mac') ? '⌘' : 'Ctrl';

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
    if (!(event.ctrlKey || event.metaKey) || event.isComposing || event.altKey ||
        event.shiftKey || document.querySelector('dialog[open]')) return;
    const key = event.key.toLowerCase();
    if (key !== 'n') return;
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
      <ActionButton className="rail-item new-task" onClick={() => choose(null)}>
        <SquarePen size={17} />New chat<kbd>{modifier} N</kbd>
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
          : query ? 'No matching conversations' : 'No conversations yet'}</p>}
      </nav>
      <footer>
        <ActionButton className="rail-item" onClick={() => { mobile.current?.close(); openDemo(); }}>
          <Compass size={17} />Open demo<small>Simulated</small>
        </ActionButton>
        <ActionButton className="rail-item" onClick={() => { mobile.current?.close(); setSettings(true); }}>
          <Settings size={17} />Conversation settings
        </ActionButton>
      </footer>
    </aside>
  );
  const thread = active ? data.threads[active] : null;
  const ready = chat.provider.valid && validModel(model);
  const reason = !chat.provider.valid ? 'Fix SYNOD_CHAT_URL or SYNOD_CHAT_KEY on the host and restart Synod.'
    : chat.provider.configured ? 'Enter a model ID supported by your configured provider.'
    : 'No custom endpoint is set. Use a model served locally on port 11434 or configure SYNOD_CHAT_URL.';
  const streaming = isConversationStreaming(data, active);

  return (
    <div className="app-root browser-chat">
      <WorkspaceShell view={view} compact={narrow || !sidebar}
        toggleRail={() => narrow ? showSidebar() : setSidebar(!sidebar)}
        navigation={<>
        {narrow ? <dialog className="rail-overlay" aria-label="Conversations" ref={mobile} closedby="any">{rail}</dialog>
          : <div className="rail-slot" data-open={sidebar} inert={!sidebar}>{rail}</div>}
        </>}
        repo={workspace} chooseFolder={chooseWorkspace}
        status={<><ShieldCheck size={15}/>Connected · Chat only</>}
        search={() => showSidebar(true)} settings={() => setSettings(true)} newChat={() => choose(null)}
        streaming={streaming} stop={() => void session.stop()}
        commands={[
          { label: 'Choose workspace', run: chooseWorkspace },
          { label: 'Open demo', detail: 'Simulated', run: openDemo },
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
              repoPath={workspace} onChooseFolder={chooseWorkspace}
              providerStatus={{ available: ready, model, reason }}
              onSaveChatModel={session.saveModel} onOpenSettings={() => setSettings(true)}
              isStreaming={streaming} isCreating={!active && state.creating}
              isDeleting={!!active && !!data.deletingIds[active]}
              pendingSubmission={active ? data.pendingByConversation[active] : undefined}
              conversationError={active ? data.errorsByConversation[active] : undefined}
              onSend={text => void session.send(text, false, workspace || undefined)}
              onRetry={() => void session.retry(false)} onRetryNewRequest={() => void session.retry(true)}
              onRegenerate={text => void session.send(text, true)} onStop={() => void session.stop()}
              onRename={session.rename}
              onDelete={async id => { setRemoving(id); confirm.current?.showModal(); }}
              onDismissError={session.dismiss}
            />}>
        <section className="studio-start">
          <ShieldCheck size={28} />
          <h1>Chat-only session</h1>
          <p>This server supports conversations. Open Synod desktop for workspace files, workflows and review.</p>
          <div>
            <ActionButton className="synod-button synod-primary" onClick={() => view.change('chat')}>Back to chat</ActionButton>
            <ActionButton className="synod-button" onClick={openDemo}>Open simulated demo</ActionButton>
          </div>
        </section>
      </WorkspaceShell>
      <dialog className="synod-dialog web-workspace" closedby="any" ref={workspaceDialog} aria-label="Workspace label">
        <form method="dialog" onSubmit={() => setWorkspace(workspaceDraft.trim())}>
          <div className="dialog-heading">
            <h2>Workspace label</h2>
            <ActionButton type="button" className="synod-icon-button" aria-label="Close workspace"
              onClick={() => workspaceDialog.current?.close()}><X size={16}/></ActionButton>
          </div>
          <p>Label new chats on this server. This leaves existing conversations unchanged and grants no file access.</p>
          <InputField aria-label="New chat workspace" maxLength={CONVERSATION_LIMITS.maxWorkspaceChars}
            value={workspaceDraft} onChange={event => setWorkspaceDraft(event.target.value)} placeholder="No workspace" />
          <ActionButton className="synod-button synod-primary dialog-done">Save label</ActionButton>
        </form>
      </dialog>
      {settings && <ModelDialog selected={model} chat={chat} save={session.saveModel} close={() => setSettings(false)} />}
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
