import React, { useEffect, useRef, useState } from 'react';
import { Terminal as XTerm } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import '@xterm/xterm/css/xterm.css';
import { Terminal as TerminalIcon, X, Plus } from 'lucide-react';
import './Terminal.css';

interface TerminalPanelProps {
  onClose: () => void;
}

interface TermTab {
  id: string;
  xterm: XTerm;
  fitAddon: FitAddon;
}

export function TerminalPanel({ onClose }: TerminalPanelProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const [tabs, setTabs] = useState<TermTab[]>([]);
  const [activeTabId, setActiveTabId] = useState<string | null>(null);

  const getThemeColors = () => {
    const style = getComputedStyle(document.documentElement);
    return {
      background: 'transparent',
      foreground: style.getPropertyValue('--text-main').trim() || '#FFFFFF',
      cursor: style.getPropertyValue('--accent-color').trim() || '#00CC00',
      cursorAccent: style.getPropertyValue('--bg-deep').trim() || '#000000',
      selectionBackground: 'rgba(100, 100, 100, 0.3)',
    };
  };

  const createTab = () => {
    if (!window.electronAPI) return;

    const id = Date.now().toString();
    
    const term = new XTerm({
      theme: getThemeColors(),
      fontFamily: '"Press Start 2P", "Courier New", monospace',
      fontSize: 12,
      cursorBlink: true,
      convertEol: true,
      allowTransparency: true
    });
    
    const fitAddon = new FitAddon();
    term.loadAddon(fitAddon);

    // Relay user input to node-pty
    term.onData(data => {
      window.electronAPI.writeTerminal(id, data);
    });

    term.onResize(size => {
      window.electronAPI.resizeTerminal(id, size.cols, size.rows);
    });

    setTabs(prev => [...prev, { id, xterm: term, fitAddon }]);
    setActiveTabId(id);

    window.electronAPI.createTerminal(id);
  };

  // Listen to pty output
  useEffect(() => {
    if (!window.electronAPI) return;
    window.electronAPI.onTerminalData((id, data) => {
      setTabs(prev => {
        const tab = prev.find(t => t.id === id);
        if (tab) {
          tab.xterm.write(data);
        }
        return prev;
      });
    });
    return () => {
      window.electronAPI.offTerminalData();
    };
  }, []);

  // Initialize first tab
  useEffect(() => {
    if (tabs.length === 0) {
      createTab();
    }
  }, []);

  // Mount active tab
  useEffect(() => {
    if (!containerRef.current || !activeTabId) return;
    
    const tab = tabs.find(t => t.id === activeTabId);
    if (!tab) return;

    containerRef.current.innerHTML = '';
    tab.xterm.open(containerRef.current);
    tab.fitAddon.fit();
    tab.xterm.focus();

  }, [activeTabId, tabs]);

  // Handle Resize
  useEffect(() => {
    const handleResize = () => {
      if (activeTabId) {
        const tab = tabs.find(t => t.id === activeTabId);
        if (tab) tab.fitAddon.fit();
      }
    };
    window.addEventListener('resize', handleResize);
    return () => window.removeEventListener('resize', handleResize);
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

  return (
    <div className="terminal-panel animate-fade-in">
      <div className="terminal-header">
        <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
          <TerminalIcon size={14} />
          <span>LOCAL_TERM</span>
        </div>
        <button className="icon-btn" onClick={onClose}><X size={14} /></button>
      </div>
      
      <div className="terminal-tab-bar">
        {tabs.map((tab, idx) => (
          <button 
            key={tab.id} 
            className={`terminal-tab ${activeTabId === tab.id ? 'active' : ''}`}
            onClick={() => setActiveTabId(tab.id)}
          >
            <span>SHELL_{idx + 1}</span>
            <div className="terminal-tab-close" onClick={(e) => closeTab(e, tab.id)}>
              <X size={12} />
            </div>
          </button>
        ))}
        <button className="terminal-tab-new" onClick={createTab} title="New Tab">
          <Plus size={14} />
        </button>
      </div>

      <div className="terminal-container" ref={containerRef}></div>
    </div>
  );
}
