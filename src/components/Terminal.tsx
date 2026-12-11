import React, { useEffect, useEffectEvent, useRef, useState } from 'react';
import { Terminal as XTerm } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import '@xterm/xterm/css/xterm.css';
import { Trash2, Copy } from 'lucide-react';
import './Terminal.css';

interface TerminalPanelProps {
  onClose: () => void;
  onToggleDock?: () => void;
  cwd?: string;
}

interface TermTab {
  id: string;
  name: string;
  xterm: XTerm;
  fitAddon: FitAddon;
}

export function TerminalPanel({ onClose, onToggleDock, cwd }: TerminalPanelProps) {
  const [tabs, setTabs] = useState<TermTab[]>([]);
  const [activeTabId, setActiveTabId] = useState<string | null>(null);
  const [renamingTabId, setRenamingTabId] = useState<string | null>(null);
  const [renameValue, setRenameValue] = useState('');

  const getThemeColors = () => {
    const style = getComputedStyle(document.documentElement);
    return {
      background: 'transparent',
      foreground: style.getPropertyValue('--synod-text').trim() || '#f3f4f6',
      cursor: style.getPropertyValue('--synod-accent').trim() || '#f5c990',
      cursorAccent: style.getPropertyValue('--synod-canvas').trim() || '#090a0d',
      selectionBackground: 'rgba(245, 201, 144, 0.22)',
    };
  };

  const tabsRef = useRef<TermTab[]>(tabs);
  const activeTabIdRef = useRef<string | null>(activeTabId);
  activeTabIdRef.current = activeTabId;

  const createTab = () => {
    if (!window.electronAPI) return;

    const id = crypto.randomUUID();

    const term = new XTerm({
      theme: getThemeColors(),
      fontFamily: "'JetBrains Mono', monospace",
      fontSize: 12,
      lineHeight: 1.2,
      cursorBlink: true,
      convertEol: true,
      allowTransparency: true
    });

    const fitAddon = new FitAddon();
    term.loadAddon(fitAddon);

    // Relay user input to node-pty
    term.onData(data => {
      window.electronAPI!.writeTerminal(id, data);
    });

    term.onResize(size => {
      window.electronAPI!.resizeTerminal(id, size.cols, size.rows);
    });

    tabsRef.current = [...tabsRef.current, { id, name: `Shell ${tabsRef.current.length + 1}`, xterm: term, fitAddon }];
    setTabs(tabsRef.current);
    setActiveTabId(id);

    window.electronAPI.createTerminal(id, cwd);
  };


  // Listen to pty output
  useEffect(() => {
    if (!window.electronAPI) return;
    return window.electronAPI.onTerminalData((id, data) => {
      const tab = tabsRef.current.find(t => t.id === id);
      if (tab) {
        tab.xterm.write(data);
      }
    });
  }, []);

  const openInitialTab = useEffectEvent(createTab);

  // Initialize first tab
  useEffect(() => {
    openInitialTab();
    return () => {
      for (const tab of tabsRef.current) {
        window.electronAPI?.killTerminal(tab.id);
        tab.xterm.dispose();
      }
      tabsRef.current = [];
    };
  }, []);

  // Handle Resize
  useEffect(() => {
    const handleResize = () => {
      const currentId = activeTabIdRef.current;
      if (currentId) {
        const tab = tabsRef.current.find(t => t.id === currentId);
        if (tab) tab.fitAddon.fit();
      }
    };
    window.addEventListener('resize', handleResize);

    const handleRunInTerminal = (e: Event) => {
      const customEvent = e as CustomEvent<string>;
      const code = customEvent.detail;
      const currentId = activeTabIdRef.current;
      if (currentId && window.electronAPI) {
        window.electronAPI.writeTerminal(currentId, code + '\n');
      }
    };
    window.addEventListener('run-in-terminal', handleRunInTerminal);

    return () => {
      window.removeEventListener('resize', handleResize);
      window.removeEventListener('run-in-terminal', handleRunInTerminal);
    };
  }, []);

  // Handle Theme Changes dynamically
  useEffect(() => {
    const observer = new MutationObserver(() => {
      const newTheme = getThemeColors();
      tabsRef.current.forEach(t => { t.xterm.options.theme = newTheme; });
    });
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ['style'] });
    return () => observer.disconnect();
  }, []);

  const closeTab = (e: React.MouseEvent, id: string) => {
    e.stopPropagation();
    if (window.electronAPI) {
      window.electronAPI.killTerminal(id);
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

  return (
    <div className="terminal-panel flex flex-col h-full overflow-hidden">
      <div className="flex items-center justify-between px-3 py-2 border-b border-[var(--synod-border)] bg-[var(--synod-surface-elevated)] shrink-0">
        <div className="flex items-center gap-2 min-w-0">
          <span className="w-1.5 h-1.5 rounded-full shrink-0" style={{ background: 'var(--synod-ok)' }} aria-hidden="true" />
          <span className="text-[11px] font-medium truncate" style={{ fontFamily: 'var(--font-mono)', color: 'var(--synod-text-secondary)' }}>
            Terminal{cwd ? ` · ${cwd.split(/[/\\]/).pop()}` : ''}
          </span>
        </div>
        <div className="flex gap-1 items-center shrink-0">
          <button type="button" onClick={handleCopyAll} aria-label="Copy terminal output" className="flex items-center gap-1 text-[11px] min-h-[28px] px-2 py-1 rounded-full transition-colors hover:bg-white/10" style={{ color: 'var(--synod-text-secondary)' }} title="Copy all">
            <Copy size={12} aria-hidden="true" />
            <span>Copy</span>
          </button>
          <button type="button" onClick={handleClear} aria-label="Clear terminal" className="flex items-center gap-1 text-[11px] min-h-[28px] px-2 py-1 rounded-full transition-colors hover:bg-white/10" style={{ color: 'var(--synod-text-secondary)' }} title="Clear terminal">
            <Trash2 size={12} aria-hidden="true" />
            <span>Clear</span>
          </button>
          {onToggleDock && (
            <button type="button" onClick={onToggleDock} aria-label="Toggle dock" className="text-[11px] min-h-[28px] px-2 py-1 rounded-full transition-colors hover:bg-white/10" style={{ color: 'var(--synod-text-secondary)' }} title="Toggle dock">
              Dock
            </button>
          )}
          <button type="button" onClick={onClose} aria-label="Close terminal" className="w-7 h-7 flex items-center justify-center rounded-full transition-colors hover:bg-white/10 text-sm" style={{ color: 'var(--synod-text-secondary)' }} title="Close terminal">×</button>
        </div>
      </div>

      <div className="flex items-center gap-1 px-2 py-1.5 shrink-0 border-b border-[var(--synod-border)] overflow-x-auto" style={{ background: 'var(--synod-surface-elevated)' }}>
        {tabs.map((tab) => (
          <div key={tab.id} className="flex items-center group">
            {renamingTabId === tab.id ? (
              <input
                autoFocus
                aria-label="Rename terminal tab"
                className="px-2.5 py-1 rounded-full text-[11px] font-medium outline-none"
                style={{ fontFamily: 'var(--font-mono)', background: 'var(--synod-surface-hover)', color: 'var(--synod-text)', width: '96px' }}
                value={renameValue}
                onChange={e => setRenameValue(e.target.value)}
                onBlur={handleRenameSave}
                onKeyDown={e => e.key === 'Enter' && handleRenameSave()}
              />
            ) : (
              <button
                type="button"
                onDoubleClick={() => { setRenamingTabId(tab.id); setRenameValue(tab.name); }}
                className="px-2.5 py-1 min-h-[28px] rounded-full text-[11px] font-medium transition-colors"
                style={{
                  fontFamily: 'var(--font-mono)',
                  background: activeTabId === tab.id ? 'var(--synod-segment-active)' : 'transparent',
                  color: activeTabId === tab.id ? 'var(--synod-text)' : 'var(--synod-text-secondary)',
                }}
                onClick={() => setActiveTabId(tab.id)}
              >
                {tab.name}
              </button>
            )}
            <button
              type="button"
              aria-label={`Close ${tab.name}`}
              onClick={(e) => closeTab(e, tab.id)}
              className="w-6 h-6 flex items-center justify-center rounded-full text-xs opacity-60 hover:opacity-100 hover:bg-white/10 transition-opacity"
              style={{ color: 'var(--synod-text-secondary)' }}
            >×</button>
          </div>
        ))}
        <button
          type="button"
          onClick={createTab}
          aria-label="New terminal tab"
          className="w-7 h-7 flex items-center justify-center rounded-full text-xs transition-colors hover:bg-white/[0.06]"
          style={{ color: 'var(--synod-text-secondary)' }}
          title="New tab"
        >
          +
        </button>
      </div>

      <div className="flex-1 p-2 relative overflow-hidden" style={{ background: 'var(--synod-surface)' }}>
        {tabs.map(tab => (
          <TerminalInstance key={tab.id} tab={tab} isActive={tab.id === activeTabId} />
        ))}
      </div>
    </div>
  );
}

function TerminalInstance({ tab, isActive }: { tab: TermTab; isActive: boolean }) {
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (ref.current && !ref.current.hasChildNodes()) {
      tab.xterm.open(ref.current);
    }
  }, [tab]);

  useEffect(() => {
    if (isActive) {
      const timer = setTimeout(() => {
        tab.fitAddon.fit();
        tab.xterm.refresh(0, tab.xterm.rows - 1);
        tab.xterm.focus();
      }, 30);
      return () => clearTimeout(timer);
    }
  }, [isActive, tab]);

  return (
    <div
      ref={ref}
      style={{ display: isActive ? 'block' : 'none', width: '100%', height: '100%', overflow: 'hidden' }}
    />
  );
}
