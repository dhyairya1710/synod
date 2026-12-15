import { useRuntime } from '@synod/shared/contracts/useRuntime';
import { ActionButton, InputField } from '../components/Controls';
import React, { useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from 'react';
import { Terminal as XTerm } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import '@xterm/xterm/css/xterm.css';
import { Trash2, Copy, Plus, X, Terminal as TerminalIcon } from 'lucide-react';
import './Terminal.css';

interface TerminalPanelProps {
  onClose: () => void;
  visible: boolean;
  cwd?: string;
}

interface TermTab {
  id: string;
  name: string;
  initialCwd: string;
  xterm: XTerm;
  fitAddon: FitAddon;
}

export function TerminalPanel({ onClose, visible, cwd }: TerminalPanelProps) {
  const { terminal } = useRuntime();
  const [tabs, setTabs] = useState<TermTab[]>([]);
  const [activeTabId, setActiveTabId] = useState<string | null>(null);
  const [renamingTabId, setRenamingTabId] = useState<string | null>(null);
  const [renameValue, setRenameValue] = useState('');

  const getThemeColors = () => {
    const style = getComputedStyle(document.documentElement);
    const white=style.getPropertyValue('--synod-text').trim();
    const muted=style.getPropertyValue('--synod-text-muted').trim();
    return {
      black:'#000000',brightBlack:muted,red:muted,green:white,yellow:white,blue:muted,magenta:white,cyan:muted,white,
      brightRed:white,brightGreen:white,brightYellow:white,brightBlue:white,brightMagenta:white,brightCyan:white,brightWhite:white,
      background: style.getPropertyValue('--synod-surface').trim(),
      foreground: style.getPropertyValue('--synod-text').trim(),
      cursor: style.getPropertyValue('--synod-text').trim(),
      cursorAccent: style.getPropertyValue('--synod-canvas').trim(),
      selectionBackground: style.getPropertyValue('--synod-line').trim(),
    };
  };

  const tabsRef = useRef<TermTab[]>(tabs);


  const createTab = () => {
    if (!terminal) return;

    const id = crypto.randomUUID();

    const term = new XTerm({
      theme: getThemeColors(),
      fontFamily: getComputedStyle(document.documentElement).getPropertyValue('--font-mono').trim(),
      fontSize: 12,
      lineHeight: 1.35,
      cursorBlink: false,
      convertEol: true,
      minimumContrastRatio: 4.5
    });

    const fitAddon = new FitAddon();
    term.loadAddon(fitAddon);

    // Relay input to the active terminal session
    term.onData(data => {
      terminal.write(id, data);
    });

    term.onResize(size => {
      terminal.resize(id, size.cols, size.rows);
    });

    tabsRef.current = [...tabsRef.current, { id, initialCwd: cwd || "~", name: `Shell ${tabsRef.current.length + 1}`, xterm: term, fitAddon }];
    setTabs(tabsRef.current);
    setActiveTabId(id);

    terminal.create(id, cwd);
  };


  // Listen to pty output
  useEffect(() => {
    if (!terminal) return;
    return terminal.subscribe((id, data) => {
      const tab = tabsRef.current.find(t => t.id === id);
      if (tab) {
        tab.xterm.write(data);
      }
    });
  }, [terminal]);

  const openInitialTab = useEffectEvent(createTab);

  // Initialize first tab
  useEffect(() => {
    openInitialTab();
    return () => {
      for (const tab of tabsRef.current) {
        terminal?.kill(tab.id);
        tab.xterm.dispose();
      }
      tabsRef.current = [];
    };
  }, [terminal]);

  const closeTab = (e: React.MouseEvent, id: string) => {
    e.stopPropagation();
    if (terminal) {
      terminal.kill(id);
    }

    const closing = tabsRef.current.find(t => t.id === id);
    tabsRef.current = tabsRef.current.filter(tab => tab.id !== id);
    setTabs(tabsRef.current);
    if (activeTabId === id) setActiveTabId(tabsRef.current.at(-1)?.id ?? null);
    if (closing) closing.xterm.dispose();
  };

  const handleClear = () => {
    if (activeTabId) {
      const tab = tabsRef.current.find(t => t.id === activeTabId);
      if (tab) {
        tab.xterm.clear();
      }
    }
  };

  const handleCopyAll = () => {
    if (activeTabId) {
      const tab = tabsRef.current.find(t => t.id === activeTabId);
      if (tab) {
        tab.xterm.selectAll();
        const selectedText = tab.xterm.getSelection();
        if (selectedText) {
          void navigator.clipboard.writeText(selectedText).catch(err => window.dispatchEvent(new CustomEvent('app-error', {detail: {message: String(err)}})));
        }
        tab.xterm.clearSelection();
      }
    }
  };

  const handleRenameSave = () => {
    if (renamingTabId && renameValue.trim()) {
      tabsRef.current = tabsRef.current.map(t => t.id === renamingTabId ? { ...t, name: renameValue.trim() } : t);
      setTabs(tabsRef.current);
    }
    setRenamingTabId(null);
  };

  const launchPath = tabs.find(tab=>tab.id === activeTabId)?.initialCwd;
  return (
    <section className="terminal-panel synod-island" aria-label="Terminal drawer">
      <header className="terminal-heading">
        <div><h2><TerminalIcon size={17} />Terminal</h2>{launchPath && <p title={launchPath}>Started in {launchPath}</p>}</div>
        <div className="terminal-actions">
          <ActionButton type="button" className="synod-icon-button" onClick={handleCopyAll} disabled={!activeTabId} aria-label="Copy terminal output" title="Copy output"><Copy size={15} /></ActionButton>
          <ActionButton type="button" className="synod-icon-button" onClick={handleClear} disabled={!activeTabId} aria-label="Clear terminal" title="Clear terminal"><Trash2 size={15} /></ActionButton>
          <ActionButton type="button" className="synod-icon-button" onClick={onClose} aria-label="Close terminal" title="Close terminal"><X size={16} /></ActionButton>
        </div>
      </header>
      <div className="terminal-tabs" aria-label="Terminal sessions">
        {tabs.map(tab => <div key={tab.id} className="terminal-tab" data-active={activeTabId === tab.id}>
          {renamingTabId === tab.id ? <InputField autoFocus aria-label="Rename terminal tab" value={renameValue} onChange={event => setRenameValue(event.target.value)}
            onBlur={handleRenameSave} onKeyDown={event => { if (event.key === 'Enter') handleRenameSave(); if (event.key === 'Escape') setRenamingTabId(null); }} />
            : <ActionButton type="button" onDoubleClick={() => { setRenamingTabId(tab.id); setRenameValue(tab.name); }}
                onClick={() => setActiveTabId(tab.id)} aria-pressed={activeTabId === tab.id}>{tab.name}</ActionButton>}
          <ActionButton type="button" aria-label={`Close ${tab.name}`} onClick={event => closeTab(event, tab.id)}><X size={12} /></ActionButton>
        </div>)}
        <ActionButton type="button" className="synod-icon-button" onClick={createTab} aria-label="New terminal tab" title="New tab"><Plus size={15} /></ActionButton>
      </div>
      <div className="terminal-content">
        {tabs.map(tab => <TerminalInstance key={tab.id} tab={tab} isActive={visible && tab.id === activeTabId} />)}
        {!tabs.length && <ActionButton className="synod-button" onClick={createTab}><Plus size={14} />Open shell</ActionButton>}
      </div>
    </section>
  );
}

function TerminalInstance({ tab, isActive }: { tab: TermTab; isActive: boolean }) {
  const ref = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    if (ref.current && !ref.current.hasChildNodes()) {
      tab.xterm.open(ref.current);
    }
  }, [tab]);

  useLayoutEffect(() => {
    if (isActive) {
      tab.fitAddon.fit();
      tab.xterm.refresh(0, tab.xterm.rows - 1);
      tab.xterm.focus();
      const observer = new ResizeObserver(() => tab.fitAddon.fit());
      if (ref.current) observer.observe(ref.current);
      return () => observer.disconnect();
    }
  }, [isActive, tab]);

  return (
    <div
      ref={ref}
      style={{ display: isActive ? 'block' : 'none', width: '100%', height: '100%', overflow: 'hidden' }}
    />
  );
}
