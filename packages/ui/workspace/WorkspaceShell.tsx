import { useEffect, useEffectEvent, useRef, useState, type ReactNode } from 'react';
import {
  ChevronDown, CodeXml, Files, Folder, History, ListChecks, MessageSquare,
  PanelLeft, PanelRight, Search, Settings, SquarePen, Workflow, X,
} from 'lucide-react';
import { shortcutScope } from '@synod/shared/utils/workspaceKeyboard';
import { folderName } from '@synod/shared/workflows/flow';
import { ActionButton } from '../components/Controls';

import { ChatSurface, type useWorkspaceMode } from './useWorkspaceMode';

type Command = { label: string; run(): void; detail?: string; disabled?: boolean };

// Each row encodes five dots. Keep the wordmark independent of installed fonts.
const glyphs = [
  [15,16,16,14,1,1,30], [17,17,10,4,4,4,4], [17,25,25,21,19,19,17],
  [14,17,17,17,17,17,14], [30,17,17,17,17,17,30],
];
const dots = glyphs.flatMap((rows, letter) => rows.flatMap((bits, y) =>
  [0,1,2,3,4].map(x => bits & (16 >> x)
    ? <circle key={letter * 35 + y * 5 + x} cx={2 + letter * 28 + x * 4} cy={2 + y * 4} r="1.64" /> : null)));

export function Wordmark() {
  return <svg className="wordmark" role="img" aria-label="Synod" viewBox="0 0 146 28" fill="currentColor">
    {dots}<circle cx="142" cy="25" r="3" fill="var(--synod-red)" />
  </svg>;
}

type Props = {
  view: ReturnType<typeof useWorkspaceMode>;
  active?: boolean;
  compact: boolean;
  toggleRail(): void;
  navigation: ReactNode;
  newChat(): void;
  search(): void;
  settings(): void;
  settingsDisabled?: boolean;
  browserShortcuts?: boolean;
  commands: Command[];
  repo?: string;
  chooseFolder?: () => void;
  review?: () => void;
  workflows?: () => void;
  files?: () => void;
  status: ReactNode;
  tools?: ReactNode;
  controls?: ReactNode;
  brand?: ReactNode;
  notice?: ReactNode;
  streaming: boolean;
  stop(): void;
  chat: ReactNode;
  children?: ReactNode;
};

export function WorkspaceShell({
  view: { mode, change }, active = true, compact, toggleRail, navigation, newChat,
  search, settings, settingsDisabled, browserShortcuts, commands, repo, chooseFolder, review, files, workflows,
  status, tools, controls, brand, notice, streaming, stop, chat, children,
}: Props) {
  const hasIde = children != null;
  const ide = hasIde && mode === 'ide';
  const [panel, setPanel] = useState(false);
  const [query, setQuery] = useState('');
  const [index, setIndex] = useState(0);
  const content = useRef<HTMLDivElement>(null);
  const [overlay, setOverlay] = useState(false);
  useEffect(() => {
    if (!content.current || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(([entry]) => setOverlay(entry.contentRect.width < 980));
    observer.observe(content.current);
    return () => observer.disconnect();
  }, []);
  const palette = useRef<HTMLDialogElement>(null);
  const toggle = useRef<HTMLButtonElement>(null);
  const close = useRef<HTMLButtonElement>(null);
  const bar = useRef<HTMLElement>(null);
  const shortcut = browserShortcuts ? 'Alt Shift K' : navigator.platform.startsWith('Mac') ? '⌘ K' : 'Ctrl K';
  const actions: Command[] = [
    { label: 'New chat', run: newChat },
    { label: 'Search history', run: search },
    { label: ide ? 'Switch to Chat' : brand ? 'Files' : 'Switch to IDE', detail: 'Alt Shift M', run: switchMode, disabled: !hasIde },
    ...(review ? [{ label: 'Review Centre', run: review }] : []),
    ...(files ? [{ label: 'Files', run: files }] : []),
    { label: brand ? 'Setup' : 'Settings', run: settings, disabled: settingsDisabled },
    ...commands,
  ].filter(item => !item.disabled && item.label.toLowerCase().includes(query.trim().toLowerCase()));
  const selected = Math.min(index, actions.length - 1);

  function switchMode() {
    change(ide ? 'chat' : 'ide');
    requestAnimationFrame(() => bar.current?.querySelector<HTMLButtonElement>(brand ? 'button:not([hidden])' : '[aria-pressed=true]')?.focus());
  }
  function openCommands() {
    if (palette.current) {
      const list = palette.current.querySelector('[role=listbox]');
      if (list) list.scrollTop = 0;
    }
    setQuery('');
    setIndex(0);
    palette.current?.showModal();
  }
  function execute(command?: Command) {
    if (!command) return;
    palette.current?.close();
    command.run();
  }
  function showPanel(next: boolean) {
    setPanel(next);
    requestAnimationFrame(() => (next ? close : toggle).current?.focus());
  }
  const shortcutHandler = useEffectEvent((e: KeyboardEvent) => {
    if (!active || e.defaultPrevented || e.isComposing || e.repeat || shortcutScope(e.target) === 'terminal' ||
        document.querySelector('dialog[open]')) return;
    const altShift = e.altKey && e.shiftKey && !e.metaKey && !e.ctrlKey;
    if (hasIde && altShift && e.code === 'KeyM') {
      e.preventDefault();
      switchMode();
    } else if (browserShortcuts ? altShift && e.code === 'KeyK'
      : (e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'k') {
      e.preventDefault();
      openCommands();
    } else if (e.key === 'Escape' && ide && panel && !document.querySelector('.workspace-body[data-sheet=true]')) {
      e.preventDefault();
      showPanel(false);
    }
  });
  useEffect(() => {
    window.addEventListener('keydown', shortcutHandler);
    return () => window.removeEventListener('keydown', shortcutHandler);
  }, []);

  return (
    <div className="studio" data-mode={ide ? 'ide' : 'chat'} data-panel={ide && panel}>
      <header className="window-bar">
        <ActionButton className="synod-icon-button open-sidebar" aria-label={compact ? 'Show sidebar' : 'Hide sidebar'}
          aria-expanded={!compact} onClick={toggleRail}><PanelLeft size={17} /></ActionButton>
        {brand ?? <Wordmark />}
        {chooseFolder && <ActionButton className="repo-chip" onClick={chooseFolder}
          aria-label={repo ? 'Workspace ' + repo : 'Choose workspace'} title={repo || 'Choose workspace'}>
          <Folder size={15}/><span className="truncated">{repo ? folderName(repo) : 'Workspace'}</span><ChevronDown size={13}/>
        </ActionButton>}
        <div className="studio-status">{status}</div>
        <div className="studio-spacer" />
        {ide && streaming && !panel && <ActionButton className="studio-stop" aria-label="Stop response" onClick={stop}>Stop</ActionButton>}
        {tools}
        <ActionButton className="studio-command" onClick={openCommands} aria-label="Command palette"
          aria-keyshortcuts={browserShortcuts ? 'Alt+Shift+K' : undefined}
          title={'Command palette (' + shortcut + ')'}><Search size={15}/><kbd>{shortcut}</kbd></ActionButton>
        {ide && <ActionButton className="synod-icon-button" ref={toggle} aria-expanded={panel}
          aria-label={panel ? 'Hide conversation panel' : 'Show conversation panel'}
          onClick={() => showPanel(!panel)}><PanelRight size={16}/></ActionButton>}
        {hasIde && <nav className="mode-switch" aria-label="Workspace mode" aria-keyshortcuts="Alt+Shift+M" ref={bar}>
          <ActionButton hidden={!!brand && !ide} aria-pressed={!ide} onClick={() => change('chat')} title="Chat (Alt Shift M)">
            <MessageSquare size={14}/>Chat</ActionButton>
          <ActionButton hidden={!!brand && ide} aria-pressed={ide} onClick={() => change('ide')} title={brand ? 'Files (Alt Shift M)' : 'IDE (Alt Shift M)'}>
            <CodeXml size={16}/>{brand ? 'Files' : 'IDE'}</ActionButton>
        </nav>}
        {controls}
      </header>
      <div className="workbench">
        {navigation}
        {compact && <nav className="mini-rail" aria-label="Quick access">
          <ActionButton aria-label="New chat" onClick={newChat}><SquarePen/></ActionButton>
          <ActionButton aria-label="Search history" onClick={search}><Search/></ActionButton>
          <ActionButton aria-label="Conversation history" onClick={toggleRail}><History/></ActionButton>
          {workflows && <ActionButton aria-label="Workflows" onClick={workflows}><Workflow/></ActionButton>}
          {review && <ActionButton aria-label="Review Centre" onClick={review}><ListChecks/></ActionButton>}
          {files && <ActionButton aria-label="Files" onClick={files}><Files/></ActionButton>}
          {!brand && <ActionButton aria-label="Settings" disabled={settingsDisabled} onClick={settings}><Settings/></ActionButton>}
        </nav>}
        <main className="workspace-center">
          {notice}
          <div className="studio-content" ref={content}>
            <div className="studio-ide" hidden={!ide} inert={ide && panel && overlay}>{children}</div>
            {ide && panel && <button className="panel-scrim" aria-label="Dismiss panel" onClick={() => showPanel(false)}/>}
            <div key="chat" className="studio-chat" hidden={ide && !panel}>
              <div hidden={!ide} className="panel-head">Conversation
                <ActionButton ref={close} className="synod-icon-button" aria-label="Close conversation panel"
                  onClick={() => showPanel(false)}><X size={16}/></ActionButton>
              </div>
              <ChatSurface.Provider value={!ide ? 'chat' : panel ? 'panel' : 'hidden'}>{chat}</ChatSurface.Provider>
            </div>
          </div>
        </main>
      </div>
      <dialog ref={palette} className="synod-dialog studio-palette" closedby="any" aria-label="Command palette">
        <label><Search size={18}/><input autoFocus placeholder="Search commands and history…" aria-label="Search commands"
          role="combobox" aria-expanded="true" aria-controls="studio-options" aria-autocomplete="list"
          aria-activedescendant={selected >= 0 ? 'cmd-' + selected : undefined}
          value={query} onChange={e => { setQuery(e.target.value); setIndex(0); }}
          onKeyDown={e => {
            if (e.nativeEvent.isComposing) return;
            if (e.key === 'Enter') { e.preventDefault(); execute(actions[selected]); }
            if (actions.length && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
              e.preventDefault();
              const next = (selected + (e.key === 'ArrowDown' ? 1 : -1) + actions.length) % actions.length;
              setIndex(next);
              document.getElementById('cmd-' + next)?.scrollIntoView({ block: 'nearest' });
            }
          }}/><kbd>Esc</kbd></label>
        <div role="listbox" id="studio-options" aria-label="Commands">
          {actions.map((item, i) => <button type="button" id={'cmd-' + i} key={i} role="option"
            tabIndex={-1} aria-selected={selected === i} onClick={() => execute(item)}>
            <span className="truncated">{item.label}</span><small>{item.detail}</small>
          </button>)}
          {!actions.length && <p>No matches</p>}
        </div>
      </dialog>
    </div>
  );
}
