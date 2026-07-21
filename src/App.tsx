import React, { useEffect, useState } from 'react';
import { WorkerPool } from './components/WorkerPool';
import { TaskIntake } from './components/TaskIntake';
import { ModelPicker } from './components/ModelPicker';
import { BootSequence } from './components/BootSequence';
import { SettingsModal, applyTheme } from './components/SettingsModal';
import { TerminalPanel } from './components/Terminal';
import type { Tool, Thread, Message } from './types';
import { Smartphone, Settings, MessageSquarePlus, History, Menu, X, Terminal } from 'lucide-react';
import { TitleBar } from './components/TitleBar';
import './App.css'; 

function App() {
  const [isBooting, setIsBooting] = useState(true);
  const [showSettings, setShowSettings] = useState(false);
  const [showTerminal, setShowTerminal] = useState(false);
  
  const [isSidebarOpen, setIsSidebarOpen] = useState(() => {
    const saved = localStorage.getItem('synod_sidebar');
    return saved !== null ? saved === 'true' : true;
  });

  const [tools, setTools] = useState<Tool[]>([]);
  const [config, setConfig] = useState<Record<string, string>>({});
  
  const [threads, setThreads] = useState<Thread[]>([]);
  const [activeThreadId, setActiveThreadId] = useState<string | null>(() => {
    return localStorage.getItem('synod_active_thread');
  });

  useEffect(() => {
    if (activeThreadId) {
      localStorage.setItem('synod_active_thread', activeThreadId);
    } else {
      localStorage.removeItem('synod_active_thread');
    }
  }, [activeThreadId]);

  useEffect(() => {
    localStorage.setItem('synod_sidebar', String(isSidebarOpen));
  }, [isSidebarOpen]);

  useEffect(() => {
    if (window.electronAPI) {
      window.electronAPI.getConfig().then(cfg => {
        if (cfg) {
          setConfig(cfg);
          if (cfg.theme) applyTheme(cfg.theme);
          if (cfg.zoom) document.documentElement.style.fontSize = `${16 * (parseInt(cfg.zoom) / 100)}px`;
          if (cfg.tools) {
            try {
              setTools(JSON.parse(cfg.tools));
            } catch (e) {
              console.error('Failed to parse tools config:', e);
            }
          }
        }
      });
      window.electronAPI.getThreads().then(data => {
        if (data && data.length > 0) {
          setThreads(data);
          const saved = localStorage.getItem('synod_active_thread');
          if (saved && data.some(t => t.id === saved)) {
            setActiveThreadId(saved);
          } else {
            setActiveThreadId(data[0].id);
          }
        }
      });
    }
  }, []);

  useEffect(() => {
    if (config.theme) applyTheme(config.theme);
    if (config.zoom) document.documentElement.style.fontSize = `${16 * (parseInt(config.zoom) / 100)}px`;
  }, [config.theme, config.zoom]);

  const updateConfig = async (keyOrUpdates: string | Record<string, string>, value?: string) => {
    setConfig(prevConfig => {
      let newConfig = { ...prevConfig };
      const updates: Record<string, string> = typeof keyOrUpdates === 'string' 
        ? { [keyOrUpdates]: value! } 
        : keyOrUpdates;
        
      newConfig = { ...newConfig, ...updates };

      if (window.electronAPI) {
        window.electronAPI.saveConfig(newConfig).catch(console.error);
      }
      
      Object.entries(updates).forEach(([key, val]) => {
        if (key.endsWith('_key') && val.trim()) {
          const toolId = key.replace('_key', '');
          const tool = tools.find(t => t.id === toolId);
          if (tool && tool.requiresKey) {
            validateCloudKey(tool, val, newConfig).then(isValid => {
              setTools(prevTools => prevTools.map(t => 
                t.id === tool.id ? { ...t, status: isValid ? 'connected' : 'disconnected' } : t
              ));
            });
          }
        }
      });
      
      return newConfig;
    });
  };

  const validateCloudKey = async (tool: Tool, key: string, currentConfig: Record<string, string>): Promise<boolean> => {
    try {
      if (tool.id === 'gemini') {
        const url = `${tool.command}/v1beta/models/gemini-1.5-flash?key=${key}`;
        const res = await fetch(url, { method: 'GET' });
        return res.ok;
      } else {
        const url = `${tool.command}/models`;
        const res = await fetch(url, {
          method: 'GET',
          headers: { 'Authorization': `Bearer ${key}` }
        });
        return res.ok;
      }
    } catch {
      return false;
    }
  };

  const checkTools = async (toolsToCheck: Tool[]) => {
    let scannedPaths: Record<string, string> = {};
    if (window.electronAPI) {
      try {
        scannedPaths = await window.electronAPI.scanTools();
      } catch {}
    }

    const updatedTools = await Promise.all(
      toolsToCheck.map(async (tool) => {
        try {
          if (tool.requiresKey) {
            const hasKey = !!config[`${tool.id}_key`];
            return { ...tool, status: hasKey ? 'connected' : 'disconnected' } as Tool;
          }
          
          if (!window.electronAPI) {
            return { ...tool, status: 'disconnected' } as Tool;
          }

          const actualCommand = scannedPaths[tool.id] || tool.command;
          const isConnected = await window.electronAPI.checkTool(actualCommand, tool.isHttp);
          return { ...tool, command: actualCommand, status: isConnected ? 'connected' : 'disconnected' } as Tool;
        } catch {
          return { ...tool, status: 'disconnected' } as Tool;
        }
      })
    );
    
    setTools(prev => {
      const map = new Map(prev.map(t => [t.id, t]));
      updatedTools.forEach(t => map.set(t.id, t));
      return Array.from(map.values());
    });
  };

  useEffect(() => {
    checkTools(tools);
  }, [config]); 

  const handleUpdateMessages = (updater: (prev: Message[]) => Message[]) => {
    setThreads(prev => {
      let currentThread = prev.find(t => t.id === activeThreadId);
      let newThreads = [...prev];
      
      if (!currentThread) {
        const newId = Date.now().toString();
        currentThread = { id: newId, title: 'New Chat', messages: [], createdAt: Date.now() };
        newThreads = [currentThread, ...newThreads];
        setTimeout(() => setActiveThreadId(newId), 0);
      }
      
      const newMessages = updater(currentThread.messages);
      const updatedThread = { 
        ...currentThread, 
        messages: newMessages,
        title: newMessages.length > 0 && currentThread.title === 'New Chat' 
          ? newMessages[0].content.slice(0, 20) + (newMessages[0].content.length > 20 ? '...' : '')
          : currentThread.title
      };
      
      newThreads = newThreads.map(t => t.id === updatedThread.id ? updatedThread : t);
      
      if (window.electronAPI) {
        window.electronAPI.saveThreads(newThreads).catch(console.error);
      }
      
      return newThreads;
    });
  };

  if (isBooting) {
    return <BootSequence onComplete={() => setIsBooting(false)} />;
  }

  const activeThread = threads.find(t => t.id === activeThreadId);
  const activeMessages = activeThread ? activeThread.messages : [];

  return (
    <div className="app-shell animate-fade-in">
      <TitleBar />
      <div className="app-content">
        <header className="app-header">
          <div className="header-brand" style={{ display: 'flex', alignItems: 'center', gap: '1rem' }}>
          <button 
            className="phase2-stub" 
            style={{ padding: '0.5rem', border: 'none' }}
            onClick={() => setIsSidebarOpen(!isSidebarOpen)}
          >
            <Menu size={24} />
          </button>
          <h1>SYNOD</h1>
        </div>
        <div className="header-actions" style={{ display: 'flex', gap: '1rem', alignItems: 'center' }}>
          <button className="phase2-stub" title="Local Terminal" onClick={() => setShowTerminal(!showTerminal)}>
            <Terminal size={16} />
            <span>[ TERM ]</span>
          </button>
          <button className="phase2-stub" title="System Configuration" onClick={() => setShowSettings(true)}>
            <Settings size={16} />
            <span>[ SETTINGS ]</span>
          </button>
        </div>
      </header>

      <main className="app-main">
        {isSidebarOpen && (
          <aside className="chat-sidebar glass-panel">
            <button className="phase2-stub new-chat-btn" onClick={() => setActiveThreadId(null)}>
              <MessageSquarePlus size={16} />
              <span>[ NEW CHAT ]</span>
            </button>
            <div className="sidebar-history-list">
              {threads.length === 0 ? (
                <div className="intake-hints" style={{ padding: '0.5rem', textAlign: 'center' }}>NO HISTORY</div>
              ) : (
                threads.map(t => (
                  <button 
                    key={t.id} 
                    className={`phase2-stub sidebar-thread-btn ${activeThreadId === t.id ? 'active' : ''}`} 
                    onClick={() => setActiveThreadId(t.id)}
                  >
                    <span className="thread-title">{t.title}</span>
                  </button>
                ))
              )}
            </div>
          </aside>
        )}

        <section className="orchestration-layer">
          <ModelPicker tools={tools} config={config} updateConfig={updateConfig} />
          {showTerminal && <TerminalPanel onClose={() => setShowTerminal(false)} />}
          <TaskIntake 
            tools={tools} 
            config={config} 
            messages={activeMessages} 
            onUpdateMessages={handleUpdateMessages} 
          />
        </section>
      </main>

      {showSettings && (
        <SettingsModal 
          config={config} 
          updateConfig={updateConfig} 
          onClose={() => setShowSettings(false)} 
          tools={tools}
          setTools={setTools}
          checkTools={checkTools}
        />
      )}
      </div>
    </div>
  );
}

export default App;
