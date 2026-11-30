import { lazy, Suspense, useEffect, useState, useRef, useMemo } from 'react';
import { ModelPicker } from './components/ModelPicker';
import { BootSequence } from './components/BootSequence';
import { SettingsModal, applyTheme } from './components/SettingsModal';
import { NoiseLayer, AuraBackground } from './components/Backgrounds';
import type { Tool, Thread, Message } from './types';
import { motion, AnimatePresence, MotionConfig } from 'framer-motion';
import { TitleBar } from './components/TitleBar';
import { SynodOrchestrator } from './components/SynodOrchestrator';
import './App.css';

const TaskIntake = lazy(() => import('./components/TaskIntake').then(module => ({ default: module.TaskIntake })));
const TerminalPanel = lazy(() => import('./components/Terminal').then(module => ({ default: module.TerminalPanel })));

function App() {
  const [isBooting, setIsBooting] = useState(() => localStorage.getItem('synod_show_boot') === 'true');
  const [workspaceMode, setWorkspaceMode] = useState<'orchestrator' | 'chat'>('orchestrator');
  const [showSettings, setShowSettings] = useState(false);
  const [showTerminal, setShowTerminal] = useState(false);

  const [isSidebarOpen, setIsSidebarOpen] = useState(() => {
    const saved = localStorage.getItem('synod_sidebar');
    return saved !== null ? saved === 'true' : true;
  });

  const [tools, setTools] = useState<Tool[]>([]);
  const [config, setConfig] = useState<Record<string, string>>({});
  const [isConfigLoaded, setIsConfigLoaded] = useState(false);
  
  const [threads, setThreads] = useState<Thread[]>([]);
  const [isThreadsLoaded, setIsThreadsLoaded] = useState(false);
  const [activeThreadId, setActiveThreadId] = useState<string | null>(() => {
    return localStorage.getItem('synod_active_thread');
  });
  const [threadSearch, setThreadSearch] = useState('');
  const [editingThreadId, setEditingThreadId] = useState<string | null>(null);
  const [editingTitleValue, setEditingTitleValue] = useState('');
  const [toasts, setToasts] = useState<{ id: string, msg: string, type: 'error' | 'success' | 'info' }[]>([]);

  const addToast = (msg: string, type: 'error' | 'success' | 'info' = 'info') => {
    const id = Date.now().toString();
    setToasts(prev => [...prev, { id, msg, type }]);
    setTimeout(() => {
      setToasts(prev => prev.filter(t => t.id !== id));
    }, 4000);
  };

  useEffect(() => {
    const handleGlobalError = (e: any) => {
      if (e.detail?.message) {
        addToast(e.detail.message, 'error');
      }
    };
    window.addEventListener('app-error', handleGlobalError);
    return () => window.removeEventListener('app-error', handleGlobalError);
  }, []);

  const [terminalWidth, setTerminalWidth] = useState(() => {
    const saved = localStorage.getItem('synod_terminal_width');
    return saved ? parseInt(saved) : 500;
  });

  const handleTerminalResizeMouseDown = (e: React.MouseEvent) => {
    e.preventDefault();
    const startX = e.clientX;
    const startWidth = terminalWidth;
    document.body.style.userSelect = 'none';

    const onMouseMove = (moveEvent: MouseEvent) => {
      const deltaX = moveEvent.clientX - startX;
      const newWidth = Math.max(300, Math.min(window.innerWidth - 400, startWidth - deltaX));
      setTerminalWidth(newWidth);
      localStorage.setItem('synod_terminal_width', String(newWidth));
      window.dispatchEvent(new Event('resize'));
    };

    const onMouseUp = () => {
      document.body.style.userSelect = '';
      document.removeEventListener('mousemove', onMouseMove);
      document.removeEventListener('mouseup', onMouseUp);
    };

    document.addEventListener('mousemove', onMouseMove);
    document.addEventListener('mouseup', onMouseUp);
  };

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
        setIsConfigLoaded(true);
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
        setIsThreadsLoaded(true);
      });
    } else {
      setIsConfigLoaded(true);
      setIsThreadsLoaded(true);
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

      if (window.electronAPI && isConfigLoaded) {
        window.electronAPI.saveConfig(newConfig).catch(console.error);
      }
      
      Object.entries(updates).forEach(([key, val]) => {
        if (key.endsWith('_key') && val.trim()) {
          const toolId = key.replace('_key', '');
          const tool = tools.find(t => t.id === toolId);
          if (tool && tool.requiresKey) {
            validateCloudKey(tool, val).then(isValid => {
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

  const validateCloudKey = async (tool: Tool, key: string): Promise<boolean> => {
    try {
      if (tool.id === 'gemini') {
        const url = `${tool.command}/v1beta/models/gemini-1.5-flash`;
        const res = await fetch(url, {
          method: 'GET',
          headers: { 'x-goog-api-key': key }
        });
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
    if (isConfigLoaded) {
      checkTools(tools);
    }
  }, [isConfigLoaded]);

  const saveTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);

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

      if (window.electronAPI && isThreadsLoaded) {
        if (saveTimeoutRef.current) {
          clearTimeout(saveTimeoutRef.current);
        }
        saveTimeoutRef.current = setTimeout(() => {
          window.electronAPI!.saveThreads(newThreads).catch(console.error);
        }, 500);
      }

      return newThreads;
    });
  };

  const handleChooseProjectFolder = async () => {
    if (!window.electronAPI || !activeThreadId) return;
    try {
      const folderPath = await window.electronAPI.openProjectFolder();
      if (folderPath) {
        setThreads(prev => {
          const updated = prev.map(t => t.id === activeThreadId ? { ...t, projectPath: folderPath } : t);
          if (isThreadsLoaded) {
            window.electronAPI.saveThreads(updated).catch(console.error);
          }
          return updated;
        });
      }
    } catch (e) {
      console.error('Failed to open project folder:', e);
    }
  };

  const filteredThreads = useMemo(() => {
    if (!threadSearch) return threads;
    const q = threadSearch.toLowerCase();
    return threads.filter(t => t.title.toLowerCase().includes(q) || t.messages.some(m => m.content.toLowerCase().includes(q)));
  }, [threads, threadSearch]);

  if (isBooting) {
    return <BootSequence onComplete={() => setIsBooting(false)} />;
  }

  const activeThread = threads.find(t => t.id === activeThreadId);
  const activeMessages = activeThread ? activeThread.messages : [];

  return (
    <MotionConfig reducedMotion="user"><div className="flex flex-col h-screen overflow-hidden" style={{ background: workspaceMode === 'orchestrator' ? 'var(--synod-canvas)' : 'var(--bg-deep)' }}>
      {workspaceMode === 'chat' && <><NoiseLayer /><AuraBackground /></>}

      <div className="fixed top-4 right-4 z-[9999] flex flex-col gap-2 pointer-events-none">
        <AnimatePresence>
          {toasts.map(toast => (
            <motion.div
              key={toast.id}
              initial={{ opacity: 0, x: 20, scale: 0.9 }}
              animate={{ opacity: 1, x: 0, scale: 1 }}
              exit={{ opacity: 0, scale: 0.9 }}
              className="px-4 py-3 rounded-2xl flex items-center gap-3 pointer-events-auto"
              style={{
                background: 'var(--bg-glass)',
                border: `1px solid ${toast.type === 'error' ? 'var(--error-color)' : toast.type === 'success' ? 'var(--success-color)' : 'var(--border-glass)'}`,
                boxShadow: '0 8px 32px rgba(0,0,0,0.3)',
                backdropFilter: 'blur(16px)'
              }}
            >
              <span style={{ color: toast.type === 'error' ? 'var(--error-color)' : toast.type === 'success' ? 'var(--success-color)' : 'var(--text-main)', fontSize: '1.2rem' }}>
                {toast.type === 'error' ? '⚠️' : toast.type === 'success' ? '✓' : 'ℹ️'}
              </span>
              <span className="text-[11px] font-medium leading-snug" style={{ color: 'var(--text-main)' }}>
                {toast.msg}
              </span>
            </motion.div>
          ))}
        </AnimatePresence>
      </div>

      <AnimatePresence>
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
      </AnimatePresence>

      <div className="relative z-10 flex flex-col h-screen overflow-hidden">
        {workspaceMode === 'chat' && <TitleBar
          sidebarOpen={isSidebarOpen}
          workspaceMode={workspaceMode}
          onWorkspaceModeChange={setWorkspaceMode}
          onSidebarToggle={() => setIsSidebarOpen(s => !s)}
          termOpen={showTerminal}
          onTerm={() => setShowTerminal(!showTerminal)}
          onSettings={() => setShowSettings(true)}
        />}

        <div className="flex flex-1 overflow-hidden">
          <div className={workspaceMode === 'orchestrator' ? 'flex flex-1 min-w-0 min-h-0' : 'hidden'} inert={workspaceMode !== 'orchestrator'}>
            <SynodOrchestrator
              active={workspaceMode === 'orchestrator' && !showSettings}
              sidebarOpen
              defaultRepoPath={activeThread?.projectPath}
              onSettings={() => setShowSettings(true)}
              onChat={() => setWorkspaceMode('chat')}
              onTerminal={() => setShowTerminal(value => !value)}
            />
          </div>
          {workspaceMode === 'chat' && (
            <>
              <AnimatePresence initial={false}>
                {isSidebarOpen && (
              <motion.aside
                initial={{ width: 0, opacity: 0 }}
                animate={{ width: 216, opacity: 1 }}
                exit={{ width: 0, opacity: 0 }}
                transition={{ type: 'spring', stiffness: 300, damping: 30 }}
                className="flex flex-col gap-3 shrink-0 overflow-y-auto py-3 px-2.5"
                style={{ borderRight: '1px solid var(--border-glass)', background: 'var(--bg-glass)', backdropFilter: 'blur(16px)', overflowX: 'hidden' }}
              >
                <div style={{ width: 196 }}>
                  <button
                    className="flex items-center justify-center gap-1.5 w-full rounded-2xl py-2.5 text-[10px] font-semibold tracking-[0.07em] transition-all hover:scale-[1.02] active:scale-95"
                    style={{
                      background: 'rgba(216,171,100,0.08)',
                      border: `1px solid rgba(216,171,100,0.18)`,
                      color: 'var(--accent-color)',
                    }}
                    onClick={() => setActiveThreadId(null)}
                  >
                    <span style={{ fontSize: 14, lineHeight: 1 }}>+</span> NEW CHAT
                  </button>

                  <div className="flex flex-col gap-0.5 mt-3">
                    <input
                      type="text"
                      placeholder="Search chats..."
                      value={threadSearch}
                      onChange={e => setThreadSearch(e.target.value)}
                      className="px-2.5 py-1.5 rounded-lg text-[10px] w-full outline-none mb-2"
                      style={{ background: 'rgba(255,255,255,0.05)', border: '1px solid var(--border-glass)', color: 'var(--text-main)', fontFamily: 'var(--font-sans)' }}
                    />
                    <div
                      className="flex items-center gap-1.5 px-1.5 py-1.5 text-[8px] font-semibold tracking-[0.13em]"
                      style={{ color: 'var(--text-dim)', borderBottom: `1px solid var(--border-glass)` }}
                    >
                      <span>▸</span> RECENT
                    </div>
                    {filteredThreads.length === 0 ? (
                      <div className="text-[10px] italic p-2" style={{ color: 'var(--text-dim)' }}>No threads found.</div>
                    ) : (
                      filteredThreads.map(t => (
                        <div key={t.id} className="relative group flex items-center mb-0.5">
                          {editingThreadId === t.id ? (
                            <input
                              autoFocus
                              value={editingTitleValue}
                              onChange={e => setEditingTitleValue(e.target.value)}
                              onBlur={() => {
                                if (editingTitleValue.trim()) {
                                  setThreads(prev => {
                                    const next = prev.map(th => th.id === t.id ? { ...th, title: editingTitleValue.trim() } : th);
                                    if (window.electronAPI) window.electronAPI.saveThreads(next).catch(console.error);
                                    return next;
                                  });
                                }
                                setEditingThreadId(null);
                              }}
                              onKeyDown={e => {
                                if (e.key === 'Enter') {
                                  if (editingTitleValue.trim()) {
                                    setThreads(prev => {
                                      const next = prev.map(th => th.id === t.id ? { ...th, title: editingTitleValue.trim() } : th);
                                      if (window.electronAPI) window.electronAPI.saveThreads(next).catch(console.error);
                                      return next;
                                    });
                                  }
                                  setEditingThreadId(null);
                                } else if (e.key === 'Escape') {
                                  setEditingThreadId(null);
                                }
                              }}
                              className="px-2 py-1 rounded.xl text-[11px] w-full outline-none"
                              style={{ background: 'rgba(255,255,255,0.08)', color: 'var(--text-main)', border: '1px solid var(--border-accent)' }}
                            />
                          ) : (
                            <div
                              onClick={() => setActiveThreadId(t.id)}
                              onDoubleClick={() => {
                                setEditingThreadId(t.id);
                                setEditingTitleValue(t.title);
                              }}
                              className="text-left px-2.5 py-2 rounded-xl text-[11px] leading-tight transition-all duration-150 block truncate w-full pr-14 cursor-pointer"
                              style={{
                                background: activeThreadId === t.id ? 'rgba(216,171,100,0.08)' : 'transparent',
                                color: activeThreadId === t.id ? 'var(--text-main)' : 'var(--text-dim)',
                                fontWeight: activeThreadId === t.id ? 600 : 400,
                                border: `1px solid ${activeThreadId === t.id ? 'rgba(216,171,100,0.15)' : 'transparent'}`,
                              }}
                            >
                              <div className="truncate">{t.title}</div>
                              {t.projectPath && (
                                <div className="text-[8px] truncate opacity-60 mt-0.5" style={{ fontFamily: 'var(--font-mono)' }}>
                                  📁 {t.projectPath.split(/[/\\]/).pop()}
                                </div>
                              )}
                            </div>
                          )}

                          <div className="absolute right-1 top-1/2 -translate-y-1/2 opacity-0 group-hover:opacity-100 transition-opacity flex items-center gap-1 bg-[var(--bg-glass)] px-1 py-0.5 rounded-lg border border-[var(--border-glass)]">
                            <button
                              onClick={(e) => {
                                e.stopPropagation();
                                setEditingThreadId(t.id);
                                setEditingTitleValue(t.title);
                              }}
                              className="p-1 text-[9px] hover:text-white"
                              style={{ color: 'var(--text-dim)' }}
                              title="Rename Thread"
                            >
                              ✎
                            </button>
                            <button
                              onClick={async (e) => {
                                e.stopPropagation();
                                if (!window.electronAPI) return;
                                const folderPath = await window.electronAPI.openProjectFolder();
                                if (folderPath) {
                                  setThreads(prev => {
                                    const next = prev.map(th => th.id === t.id ? { ...th, projectPath: folderPath } : th);
                                    if (window.electronAPI) window.electronAPI.saveThreads(next).catch(console.error);
                                    return next;
                                  });
                                }
                              }}
                              className="p-1 text-[9px] hover:text-white"
                              style={{ color: 'var(--text-dim)' }}
                              title="Set Project Folder"
                            >
                              📁
                            </button>
                            <button
                              onClick={(e) => {
                                e.stopPropagation();
                                setThreads(prev => {
                                  const next = prev.filter(th => th.id !== t.id);
                                  if (window.electronAPI) window.electronAPI.saveThreads(next).catch(console.error);
                                  if (activeThreadId === t.id) setActiveThreadId(next.length > 0 ? next[0].id : null);
                                  return next;
                                });
                              }}
                              className="p-1 text-[10px]"
                              style={{ color: 'var(--error-color)' }}
                              title="Delete Chat"
                            >
                              ×
                            </button>
                          </div>
                        </div>
                      ))
                    )}
                  </div>
                </div>
              </motion.aside>
            )}
          </AnimatePresence>

          <div className="flex flex-col flex-1 overflow-hidden relative">
            <ModelPicker tools={tools} config={config} updateConfig={updateConfig} />

            {activeThread && (
              <div className="px-4 py-2 shrink-0">
                <div
                  className="flex items-center justify-between px-3 py-2 rounded-xl"
                  style={{ background: 'rgba(255,255,255,0.03)', border: `1px solid var(--border-glass)` }}
                >
                  <div className="flex items-center gap-2">
                    <span style={{ color: 'var(--success-color)', fontSize: 11 }}>⬡</span>
                    <span className="text-[10px]" style={{ fontFamily: 'var(--font-mono)', color: 'var(--text-dim)' }}>
                      {activeThread.projectPath || 'NO DIRECTORY ASSOCIATED'}
                    </span>
                  </div>
                  <button
                    onClick={handleChooseProjectFolder}
                    className="text-[8px] font-semibold tracking-[0.09em] px-2 py-1 rounded-lg transition-all hover:scale-105"
                    style={{ background: 'rgba(255,255,255,0.05)', color: 'var(--text-dim)', border: `1px solid var(--border-glass)` }}
                  >
                    BROWSE
                  </button>
                </div>
              </div>
            )}

            <Suspense fallback={<div className="workspace-loading" role="status">Opening chat…</div>}><TaskIntake
              tools={tools}
              config={config}
              messages={activeMessages}
              onUpdateMessages={handleUpdateMessages}
              updateConfig={updateConfig}
              projectPath={activeThread?.projectPath}
            /></Suspense>
          </div>
            </>
          )}

          {showTerminal && (
            <>
              <div
                className="terminal-resizer"
                style={{ width: '6px', cursor: 'col-resize', background: 'transparent', transition: 'background 0.2s', zIndex: 10, alignSelf: 'stretch', borderLeft: '1px solid var(--border-glass)' }}
                onMouseDown={handleTerminalResizeMouseDown}
                onMouseEnter={e => (e.currentTarget.style.background = 'var(--accent-glow)')}
                onMouseLeave={e => (e.currentTarget.style.background = 'transparent')}
              />
              <div style={{ width: `${terminalWidth}px`, display: 'flex', flexShrink: 0, minHeight: 0 }}>
                <Suspense fallback={<div className="workspace-loading" role="status">Opening terminal…</div>}><TerminalPanel onClose={() => setShowTerminal(false)} cwd={activeThread?.projectPath} /></Suspense>
              </div>
            </>
          )}
        </div>
      </div>
    </div></MotionConfig>
  );
}

export default App;
