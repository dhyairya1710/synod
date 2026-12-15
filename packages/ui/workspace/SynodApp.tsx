import { useRuntime } from '@synod/shared/contracts/useRuntime';
import { changeView } from '@synod/shared/utils/transition';
import { ActionButton } from '../components/Controls';
import { FirstRun } from './FirstRun';
import { persistRoutes, readRoutes, readSetup, recordSetup, type SetupStep } from '@synod/shared/utils/setup';
import type { Routes } from '@synod/shared/workflows/boss';
import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import type { MouseEvent as ReactMouseEvent } from 'react';
import { Maximize2, Minus, X } from 'lucide-react';
import { SettingsModal } from './SettingsModal';
import { SynodOrchestrator } from './SynodOrchestrator';
import { parseWorkspaceDefaults } from '@synod/shared/workflows/orchestrator';
import './SynodApp.css';

const TerminalPanel = lazy(() =>
  import('./Terminal').then((module) => ({
    default: module.TerminalPanel,
  })),
);

interface ToastItem {
  id: string;
  msg: string;
  type: 'error' | 'success' | 'info';
}

function App() {
  const runtime = useRuntime();
  const { controls } = runtime;
  const preview = runtime.kind === 'demo';
  const [setup, setSetup] = useState<SetupStep | null>(() => {
    const step = readSetup(preview);
    return step === 'welcome' ? null : step;
  });
  const [workspaceMounted, setWorkspaceMounted] = useState(!setup);
  const [models, setModels] = useState(() => readRoutes(preview));
  const [showSettings, setShowSettings] = useState(false);
  const [terminal, setTerminal] = useState<'closed' | 'open' | 'hidden'>('closed');
  const terminalPane = useRef<HTMLDivElement>(null);
  const terminalButton = useRef<HTMLElement | null>(null);
  const [config, setConfig] = useState<Record<string, string>>({});
  const [isConfigLoaded, setIsConfigLoaded] = useState(false);
  const [activeRepoPath, setActiveRepoPath] = useState('');
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const [configError, setConfigError] = useState(false);
  const [maxWidth, setMaxWidth] = useState(() => Math.max(300, window.innerWidth - 24));
  const toastTimers = useRef<Set<ReturnType<typeof setTimeout>>>(new Set());

  useEffect(() => {
    const root = document.documentElement;
    const pointer = () => {
      root.dataset.input = 'pointer';
    };
    const keyboard = () => {
      root.dataset.input = 'keyboard';
    };
    window.addEventListener('pointerdown', pointer, true);
    window.addEventListener('keydown', keyboard, true);
    return () => {
      window.removeEventListener('pointerdown', pointer, true);
      window.removeEventListener('keydown', keyboard, true);
      delete root.dataset.input;
    };
  }, []);

  useLayoutEffect(() => {
    if (terminal === 'open' && !terminalPane.current?.contains(document.activeElement)) {
      terminalPane.current?.focus({ preventScroll: true });
    }
  }, [terminal]);

  function dismissTerminal(next: 'hidden' | 'closed') {
    setTerminal(next);
    const opener = terminalButton.current;
    (opener && opener !== document.body && opener.getClientRects().length
      ? opener
      : document.querySelector<HTMLElement>('.top-terminal')
    )?.focus({ preventScroll: true });
  }

  const [terminalWidth, setTerminalWidth] = useState(() => {
    let saved;
    try {
      saved = localStorage.getItem('synod_terminal_width');
    } catch {
      return 500;
    }
    const parsed = saved ? Number.parseInt(saved, 10) : 500;
    return Number.isFinite(parsed) && parsed >= 300 ? parsed : 500;
  });

  const addToast = useCallback((msg: string, type: 'error' | 'success' | 'info' = 'info') => {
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

  useEffect(() => runtime.config.load((values) => {
    setConfig(values);
    setIsConfigLoaded(true);
  }, () => setConfigError(true)), [runtime]);

  const updateConfig = async (updates: Record<string, string>) => {
    if (!isConfigLoaded) throw Error('Workspace defaults unavailable.');
    if (await runtime.config.save(updates) === 'session')
      addToast('Storage unavailable. Defaults apply to this session.', 'error');
    setConfig((prev) => ({ ...prev, ...updates }));
  };

  useEffect(() => {
    const resize = () => setMaxWidth(Math.max(300, window.innerWidth - 24));
    window.addEventListener('resize', resize);
    return () => window.removeEventListener('resize', resize);
  }, []);
  function saveWidth(width: number) {
    try {
      localStorage.setItem('synod_terminal_width', String(width));
    } catch {
      /* Session only */
    }
  }
  const width = Math.min(terminalWidth, maxWidth);
  const handleTerminalResizeMouseDown = (event: ReactMouseEvent) => {
    event.preventDefault();
    const startX = event.clientX;
    const startWidth = event.currentTarget.parentElement?.getBoundingClientRect().width ?? terminalWidth;
    let finalWidth = startWidth;
    document.body.style.userSelect = 'none';

    const onMouseMove = (moveEvent: MouseEvent) => {
      const deltaX = moveEvent.clientX - startX;
      const newWidth = Math.max(300, Math.min(window.innerWidth - 24, startWidth - deltaX));
      finalWidth = newWidth;
      setTerminalWidth(newWidth);
    };

    const onMouseUp = () => {
      saveWidth(finalWidth);
      window.removeEventListener('blur', onMouseUp);
      document.body.style.userSelect = '';
      document.removeEventListener('mousemove', onMouseMove);
      document.removeEventListener('mouseup', onMouseUp);
    };

    window.addEventListener('blur', onMouseUp);
    document.addEventListener('mousemove', onMouseMove);
    document.addEventListener('mouseup', onMouseUp);
  };

  const defaults = useMemo(() => parseWorkspaceDefaults(config), [config]);
  function toggleTerminal() {
    if (terminal === 'open') {
      dismissTerminal('hidden');
      return;
    }
    terminalButton.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setTerminal('open');
  }
  const terminalShortcut = useEffectEvent((event: KeyboardEvent) => {
    if (setup || !runtime.terminal) return;
    if (
      !(event.ctrlKey || event.metaKey) ||
      event.code !== 'Backquote' ||
      event.altKey ||
      event.isComposing ||
      document.querySelector('dialog[open]')
    )
      return;
    event.preventDefault();
    event.stopPropagation();
    if (!event.repeat) toggleTerminal();
  });
  useEffect(() => {
    window.addEventListener('keydown', terminalShortcut, true);
    return () => window.removeEventListener('keydown', terminalShortcut, true);
  }, []);
  const windowControls = controls && (
    <div className="window-controls">
      {[
        { name: 'Minimize', Icon: Minus, invoke: controls.minimize },
        { name: 'Maximize', Icon: Maximize2, invoke: controls.maximize },
        { name: 'Close', Icon: X, invoke: controls.close },
      ].map(({ name, Icon, invoke }) => (
        <ActionButton
          key={name}
          type="button"
          className="synod-icon-button"
          aria-label={name + ' window'}
          title={name}
          disabled={!invoke}
          onClick={() => void invoke().catch((err) => addToast(String(err), 'error'))}
        >
          <Icon size={14} />
        </ActionButton>
      ))}
    </div>
  );
  function changeModels(value: Routes) {
    if (!persistRoutes(value, preview)) addToast('Model choices will last for this session.', 'info');
    setModels(value);
  }
  const focusWorkspace = useRef(false);
  const onWorkspaceReady = useCallback(() => {
    if (!focusWorkspace.current) return;
    focusWorkspace.current = false;
    if (document.activeElement !== document.body) return;
    const workspace = document.querySelector('.app-workspace');
    const target =
      workspace?.querySelector<HTMLElement>('.composer textarea:enabled') ??
      workspace?.querySelector<HTMLElement>(
        '.boss-panel :is(input, textarea, button):enabled, .repo-chip:enabled',
      ) ??
      workspace?.querySelector<HTMLElement>('.new-task:enabled');
    target?.focus({ preventScroll: true });
  }, []);
  function moveSetup(next: SetupStep | 'finished' | 'skipped') {
    const saved = recordSetup(preview, next);
    if (next === 'finished' || next === 'skipped') {
      if (!saved) addToast('Storage unavailable. Setup will appear again next time.', 'info');
      setWorkspaceMounted(true);
      setSetup(null);
      focusWorkspace.current = true;
    } else setSetup(next);
  }

  const terminalCwd = activeRepoPath || defaults.defaultRepoPath || undefined;

  return (
    <div
      className="app-root"
      data-native={Boolean(controls)}
      onKeyDown={(event) => {
        if (
          setup ||
          terminal !== 'open' ||
          event.key !== 'Escape' ||
          event.defaultPrevented ||
          event.nativeEvent.isComposing
        )
          return;
        const target = event.target as HTMLElement;
        if (
          target.closest('dialog, .step-editor, .app-terminal-pane, input, textarea, select') ||
          target.isContentEditable
        )
          return;
        event.preventDefault();
        dismissTerminal('hidden');
      }}
    >
      {preview && setup && <div className="demo-indicator">Demo · Simulated tasks · No project access</div>}
      {configError && (
        <div role="alert" className="synod-error-banner">
          Defaults are locked. Check your keyring and synod-config.json, then reload. Saving is disabled.
        </div>
      )}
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
          onSetup={() => {
            changeView(() => {
              setShowSettings(false);
              moveSetup('welcome');
            });
          }}
        />
      )}

      {setup && (
        <FirstRun
          step={setup}
          move={moveSetup}
          preview={preview}
          controls={windowControls}
          locked={configError}
          ready={isConfigLoaded}
          folder={defaults.defaultRepoPath}
          models={models}
          saveFolder={(path) => updateConfig({ default_repo_path: path })}
          saveModels={changeModels}
        />
      )}
      <div className="app-workspace" hidden={!!setup}>
        <div className="app-orchestrator-pane">
          {workspaceMounted && (
            <SynodOrchestrator
              onWorkspaceReady={onWorkspaceReady}
              active={!showSettings && !setup}
              defaultsReady={isConfigLoaded || configError}
              onSettings={() => setShowSettings(true)}
              settingsReady={isConfigLoaded}
              terminalOpen={terminal === 'open'}
              onTerminal={toggleTerminal}
              windowControls={windowControls}
              models={models}
              onModels={changeModels}
              defaults={defaults}
              chatModelConfig={config.chat_model}
              onSaveChatModel={(model) => updateConfig({ chat_model: model })}
              onRepoChange={setActiveRepoPath}
            />
          )}
        </div>

        {runtime.terminal && terminal !== 'closed' && (
          <div
            ref={terminalPane}
            tabIndex={-1}
            className="app-terminal-pane"
            id="workspace-terminal"
            hidden={terminal === 'hidden'}
            onKeyDownCapture={(event) => {
              if (
                event.key !== 'Escape' ||
                event.nativeEvent.isComposing ||
                (event.target as Element).closest('.terminal-tab input, .xterm')
              )
                return;
              event.preventDefault();
              event.stopPropagation();
              dismissTerminal('hidden');
            }}
            style={{ width }}
          >
            <div
              className="terminal-resizer"
              role="separator"
              aria-label="Terminal width"
              aria-orientation="vertical"
              aria-valuemin={300}
              aria-valuemax={maxWidth}
              aria-valuenow={width}
              tabIndex={0}
              onMouseDown={handleTerminalResizeMouseDown}
              onKeyDown={(event) => {
                const next = { ArrowLeft: width + 24, ArrowRight: width - 24, Home: 300, End: maxWidth }[
                  event.key
                ];
                if (next === undefined) return;
                event.preventDefault();
                const bounded = Math.min(maxWidth, Math.max(300, next));
                setTerminalWidth(bounded);
                saveWidth(bounded);
              }}
            />
            <Suspense
              fallback={
                <div className="workspace-loading" role="status">
                  Opening terminal…
                </div>
              }
            >
              <TerminalPanel
                visible={terminal === 'open'}
                onClose={() => dismissTerminal('closed')}
                cwd={terminalCwd}
              />
            </Suspense>
          </div>
        )}
      </div>
    </div>
  );
}

export default App;
