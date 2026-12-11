import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { MouseEvent as ReactMouseEvent } from 'react';
import { SettingsModal } from './components/SettingsModal';
import { SynodOrchestrator } from './components/SynodOrchestrator';
import { parseWorkspaceDefaults } from './utils/synodOrchestrator';
import './App.css';

const TerminalPanel = lazy(() =>
  import('./components/Terminal').then((module) => ({
    default: module.TerminalPanel,
  })),
);

const CONFIG_STORAGE_KEY = 'synod_workspace_config';

function readLocalConfig(): Record<string, string> {
  try {
    const raw = localStorage.getItem(CONFIG_STORAGE_KEY);
    if (!raw) return {};
    const parsed: unknown = JSON.parse(raw);
    if (parsed && typeof parsed === 'object') {
      return parsed as Record<string, string>;
    }
  } catch {
    // Ignore corrupt local preview storage
  }
  return {};
}

interface ToastItem {
  id: string;
  msg: string;
  type: 'error' | 'success' | 'info';
}

function App() {
  const [showSettings, setShowSettings] = useState(false);
  const [showTerminal, setShowTerminal] = useState(false);
  const [config, setConfig] = useState<Record<string, string>>(() =>
    window.electronAPI ? {} : readLocalConfig(),
  );
  const [isConfigLoaded, setIsConfigLoaded] = useState(() => !window.electronAPI);
  const [activeRepoPath, setActiveRepoPath] = useState('');
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const configRef = useRef(config);
  configRef.current = config;
  const toastTimers = useRef<Set<ReturnType<typeof setTimeout>>>(new Set());

  const [terminalWidth, setTerminalWidth] = useState(() => {
    const saved = localStorage.getItem('synod_terminal_width');
    const parsed = saved ? Number.parseInt(saved, 10) : 500;
    return Number.isFinite(parsed) && parsed >= 300 ? parsed : 500;
  });

  const addToast = useCallback((
    msg: string,
    type: 'error' | 'success' | 'info' = 'info',
  ) => {
    const id = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    setToasts((prev) => [...prev, { id, msg, type }]);
    const timer = setTimeout(() => {
      toastTimers.current.delete(timer);
      setToasts((prev) => prev.filter((item) => item.id !== id));
    }, 4000);
    toastTimers.current.add(timer);
  }, []);

  useEffect(() => {
    const timers = toastTimers.current;
    return () => {
      for (const timer of timers) clearTimeout(timer);
      timers.clear();
    };
  }, []);

  useEffect(() => {
    const handleGlobalError = (event: Event) => {
      const detail = (event as CustomEvent<{ message?: string }>).detail;
      if (detail?.message) {
        addToast(detail.message, 'error');
      }
    };
    window.addEventListener('app-error', handleGlobalError);
    return () => window.removeEventListener('app-error', handleGlobalError);
  }, [addToast]);

  useEffect(() => {
    if (!window.electronAPI) return;
    window.electronAPI
      .getConfig()
      .then((cfg) => {
        if (cfg) {
          setConfig(cfg);
          const zoom = cfg.zoom ? Number.parseInt(cfg.zoom, 10) : NaN;
          if (Number.isFinite(zoom) && zoom >= 50 && zoom <= 200) {
            document.documentElement.style.fontSize = `${16 * (zoom / 100)}px`;
          }
        }
        setIsConfigLoaded(true);
      })
      .catch((err) => {
        console.error('Failed to load config:', err);
        setIsConfigLoaded(true);
      });
  }, []);

  const updateConfig = useCallback((updates: Record<string, string>) => {
    const nextConfig = { ...configRef.current, ...updates };
    configRef.current = nextConfig;
    if (window.electronAPI) {
      if (!isConfigLoaded) return;
      void window.electronAPI.saveConfig(nextConfig).then(saved => {
        if (saved) setConfig(nextConfig);
        else addToast('Could not save workspace defaults.', 'error');
      }).catch(err => addToast(String(err), 'error'));
    } else {
      setConfig(nextConfig);
      try {
        localStorage.setItem(CONFIG_STORAGE_KEY, JSON.stringify(nextConfig));
      } catch {
        addToast('Browser storage is unavailable. Defaults apply to this session.', 'error');
      }
    }
  }, [isConfigLoaded, addToast]);

  const handleTerminalResizeMouseDown = (event: ReactMouseEvent) => {
    event.preventDefault();
    const startX = event.clientX;
    const startWidth = terminalWidth;
    document.body.style.userSelect = 'none';

    const onMouseMove = (moveEvent: MouseEvent) => {
      const deltaX = moveEvent.clientX - startX;
      const newWidth = Math.max(
        300,
        Math.min(window.innerWidth - 400, startWidth - deltaX),
      );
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

  const defaults = useMemo(() => parseWorkspaceDefaults(config), [config]);
  const terminalCwd = activeRepoPath || defaults.defaultRepoPath || undefined;

  return (
    <div className="app-root">
      {toasts.length > 0 && (
        <div className="app-toast-stack" role="status" aria-live="polite">
          {toasts.map((toast) => (
            <div key={toast.id} className={`app-toast is-${toast.type}`}>
              <span>{toast.msg}</span>
            </div>
          ))}
        </div>
      )}

      {showSettings && (
        <SettingsModal
          config={config}
          updateConfig={updateConfig}
          onClose={() => setShowSettings(false)}
        />
      )}

      <div className="app-workspace">
        <div className="app-orchestrator-pane">
          <SynodOrchestrator
            active={!showSettings}
            sidebarOpen
            defaults={defaults}
            onRepoChange={setActiveRepoPath}
            onSettings={isConfigLoaded ? () => setShowSettings(true) : undefined}
            onTerminal={() => setShowTerminal((value) => !value)}
          />
        </div>

        {showTerminal && (
          <>
            <div
              className="terminal-resizer"
              onMouseDown={handleTerminalResizeMouseDown}
            />
            <div
              className="app-terminal-pane"
              style={{ width: `${terminalWidth}px` }}
            >
              <Suspense
                fallback={
                  <div className="workspace-loading" role="status">
                    Opening terminal…
                  </div>
                }
              >
                <TerminalPanel
                  onClose={() => setShowTerminal(false)}
                  cwd={terminalCwd}
                />
              </Suspense>
            </div>
          </>
        )}
      </div>
    </div>
  );
}

export default App;
