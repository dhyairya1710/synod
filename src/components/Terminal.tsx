import React, { useEffect, useRef, useState } from 'react';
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
      foreground: style.getPropertyValue('--text-main').trim() || '#E8E0D0',
      cursor: style.getPropertyValue('--accent-color').trim() || '#D8AB64',
      cursorAccent: style.getPropertyValue('--bg-deep').trim() || '#16120E',
      selectionBackground: 'rgba(216, 171, 100, 0.25)',
    };
  };

  const createTab = () => {
    if (!window.electronAPI) return;

    const id = Date.now().toString();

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

    setTabs(prev => [...prev, { id, name: `SHELL_${prev.length + 1}`, xterm: term, fitAddon }]);
    setActiveTabId(id);

    window.electronAPI.createTerminal(id, cwd);
  };

  const tabsRef = useRef<TermTab[]>(tabs);
  useEffect(() => { tabsRef.current = tabs; }, [tabs]);

  // Listen to pty output
  useEffect(() => {
    if (!window.electronAPI) return;
    window.electronAPI.onTerminalData((id, data) => {
      const tab = tabsRef.current.find(t => t.id === id);
      if (tab) {
        tab.xterm.write(data);
      }
    });
    return () => {
      window.electronAPI!.offTerminalData();
    };
  }, []);

  // Initialize first tab
  useEffect(() => {
    if (tabs.length === 0) {
      createTab();
    }
  }, []);

  // Handle Resize
  useEffect(() => {
    const handleResize = () => {
      if (activeTabId) {
        const tab = tabs.find(t => t.id === activeTabId);
        if (tab) tab.fitAddon.fit();
      }
    };
    window.addEventListener('resize', handleResize);

    const handleRunInTerminal = (e: Event) => {
      const customEvent = e as CustomEvent<string>;
      const code = customEvent.detail;
      if (activeTabId && window.electronAPI) {
        window.electronAPI.writeTerminal(activeTabId, code + '\n');
      }
    };
    window.addEventListener('run-in-terminal', handleRunInTerminal);

    return () => {
      window.removeEventListener('resize', handleResize);
      window.removeEventListener('run-in-terminal', handleRunInTerminal);
    };
  }, [activeTabId, tabs]);

  // Handle Theme Changes dynamically
  useEffect(() => {
    const observer = new MutationObserver(() => {
      const newTheme = getThemeColors();
      tabs.forEach(t => t.xterm.options.theme = newTheme);
    });
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ['style'] });
    return () => observer.disconnect();
  }, [tabs]);

  const closeTab = (e: React.MouseEvent, id: string) => {
    e.stopPropagation();
    if (window.electronAPI) {
      window.electronAPI.killTerminal(id);
    }

    setTabs(prev => {
      const newTabs = prev.filter(t => t.id !== id);
      if (activeTabId === id) {
        setActiveTabId(newTabs.length > 0 ? newTabs[newTabs.length - 1].id : null);
      }
      return newTabs;
    });

    const tab = tabs.find(t => t.id === id);
    if (tab) tab.xterm.dispose();
  };

  const handleClear = () => {
    if (activeTabId) {
      const tab = tabs.find(t => t.id === activeTabId);
      if (tab) {
        tab.xterm.clear();
      }
    }
  };

  const handleCopyAll = () => {
    if (activeTabId) {
      const tab = tabs.find(t => t.id === activeTabId);
      if (tab) {
        tab.xterm.selectAll();
        const selectedText = tab.xterm.getSelection();
        if (selectedText) {
          navigator.clipboard.writeText(selectedText);
        }
        tab.xterm.clearSelection();
      }
    }
  };

  const handleRenameSave = () => {
    if (renamingTabId && renameValue.trim()) {
      setTabs(prev => prev.map(t => t.id === renamingTabId ? { ...t, name: renameValue.trim() } : t));
    }
    setRenamingTabId(null);
  };

  return (
    <div className="terminal-panel flex flex-col h-full bg-[var(--bg-deep)] overflow-hidden border-l border-[var(--border-glass)]">
      <div className="flex items-center justify-between px-3 py-2.5 border-b border-[var(--border-glass)] bg-[var(--bg-elevated)] shrink-0">
        <div className="flex items-center gap-2">
          <span style={{ color: 'var(--success-color)', fontSize: 11 }}>▶</span>
          <span className="text-[9px] font-semibold tracking-[0.11em]" style={{ fontFamily: 'var(--font-mono)', color: 'var(--text-dim)' }}>
            LOCAL_TERM {cwd ? `(${cwd.split(/[/\\]/).pop()})` : ''}
          </span>
        </div>
        <div className="flex gap-2 items-center">
          <button onClick={handleCopyAll} className="flex items-center gap-1 text-[9px] px-2 py-1 rounded transition-colors hover:bg-white/10" style={{ color: 'var(--text-dim)' }} title="Copy All">
            <Copy size={10} />
            <span>COPY</span>
          </button>
          <button onClick={handleClear} className="flex items-center gap-1 text-[9px] px-2 py-1 rounded transition-colors hover:bg-white/10" style={{ color: 'var(--text-dim)' }} title="Clear Terminal">
            <Trash2 size={10} />
            <span>CLEAR</span>
          </button>
          {onToggleDock && (
            <button onClick={onToggleDock} className="text-[9px] px-2 py-1 rounded transition-colors hover:bg-white/10" style={{ color: 'var(--text-dim)' }} title="Toggle Dock">
              DOCK
            </button>
          )}
          <button onClick={onClose} className="w-5 h-5 flex items-center justify-center rounded transition-colors hover:bg-white/10 text-sm" style={{ color: 'var(--text-dim)' }} title="Close Terminal">×</button>
        </div>
      </div>

      <div className="flex items-center gap-1 px-2 py-1.5 shrink-0 border-b border-[var(--border-glass)]" style={{ background: 'var(--bg-elevated)' }}>
        {tabs.map((tab) => (
          <div key={tab.id} className="flex items-center group">
            {renamingTabId === tab.id ? (
              <input
                autoFocus
                className="px-2.5 py-1 rounded-lg text-[9px] font-semibold tracking-[0.07em] outline-none"
                style={{ fontFamily: 'var(--font-mono)', background: 'rgba(255,255,255,0.07)', color: 'var(--text-main)', width: '80px' }}
                value={renameValue}
                onChange={e => setRenameValue(e.target.value)}
                onBlur={handleRenameSave}
                onKeyDown={e => e.key === 'Enter' && handleRenameSave()}
              />
            ) : (
              <button
                onDoubleClick={() => { setRenamingTabId(tab.id); setRenameValue(tab.name); }}
                className={`px-2.5 py-1 rounded-lg text-[9px] font-semibold tracking-[0.07em] transition-colors`}
                style={{
                  fontFamily: 'var(--font-mono)',
                  background: activeTabId === tab.id ? 'rgba(255,255,255,0.07)' : 'transparent',
                  color: activeTabId === tab.id ? 'var(--text-main)' : 'var(--text-dim)',
                }}
                onClick={() => setActiveTabId(tab.id)}
              >
                {tab.name}
              </button>
            )}
            <button
              onClick={(e) => closeTab(e, tab.id)}
              className="w-3 h-3 flex items-center justify-center text-[8px] opacity-0 group-hover:opacity-60 transition-opacity"
              style={{ color: 'var(--text-dim)' }}
            >×</button>
          </div>
        ))}
        <button
          onClick={createTab}
          className="w-5 h-5 flex items-center justify-center rounded text-xs transition-colors hover:bg-white/[0.06]"
          style={{ color: 'var(--text-dim)' }}
          title="New Tab"
        >
          +
        </button>
      </div>

      <div className="flex-1 p-2 relative overflow-hidden" style={{ background: 'var(--bg-elevated)' }}>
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
      setTimeout(() => {
        tab.fitAddon.fit();
        tab.xterm.refresh(0, tab.xterm.rows - 1);
        tab.xterm.focus();
      }, 30);
    }
  }, [isActive, tab]);

  return (
    <div
      ref={ref}
      style={{ display: isActive ? 'block' : 'none', width: '100%', height: '100%', overflow: 'hidden' }}
    />
  );
}
