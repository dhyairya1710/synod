import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  CircleDot,
  Clock,
  FolderOpen,
  GitBranch,
  Lock,
  Play,
  Plus,
  RefreshCw,
  RotateCcw,
  ShieldAlert,
  Square,
  Terminal as TerminalIcon,
  Wrench,
  X,
} from 'lucide-react';
import type {
  SynodCliRunner,
  SynodRunSummary,
  SynodStepNode,
  SynodStepStatus,
  SynodWorkflowRun,
} from '../types';
import {
  applyEngineEventToRun,
  engineEventToLogEntry,
  formatRoleLabel,
  formatRunnerLabel,
  formatShortTimestamp,
  formatStepStatusLabel,
  getActionAvailability,
  type StreamLogEntry,
} from '../utils/synodOrchestrator';
import './SynodOrchestrator.css';

/**
 * Interaction Thesis:
 * Selecting a past run or DAG step transitions the detail/log inspector via a 150ms
 * 2D crossfade (`opacity` + `translateY(4px)`) while locking the runs rail, step list,
 * and action bar in fixed Fitts-optimal zones; live NDJSON chunks stream incrementally
 * without shifting geometry.
 */

type InspectorTab = 'stream' | 'output' | 'diff' | 'verifier';

interface SynodOrchestratorProps {
  sidebarOpen?: boolean;
  defaultRepoPath?: string;
}

function StepStatusBadge({ status }: { status: SynodStepStatus }) {
  const label = formatStepStatusLabel(status);

  let color = 'var(--synod-text-secondary)';
  let bg = 'rgba(255, 255, 255, 0.05)';
  let border = 'var(--synod-border)';
  let pulse = false;
  let icon: React.ReactNode = <Clock className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />;

  switch (status.state) {
    case 'ready':
      color = 'var(--synod-accent)';
      bg = 'var(--synod-accent-soft)';
      border = 'var(--synod-accent-border)';
      icon = <CircleDot className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />;
      break;
    case 'running':
      color = 'var(--synod-accent)';
      bg = 'var(--synod-accent-soft)';
      border = 'var(--synod-accent-border)';
      pulse = true;
      icon = <Play className="w-3.5 h-3.5 shrink-0 synod-running-pulse" aria-hidden="true" />;
      break;
    case 'needs_verification':
    case 'needs_approval':
      color = 'var(--synod-warn)';
      bg = 'var(--synod-warn-soft)';
      border = 'rgba(226, 184, 107, 0.34)';
      icon = <ShieldAlert className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />;
      break;
    case 'approved':
      color = 'var(--synod-ok)';
      bg = 'var(--synod-ok-soft)';
      border = 'rgba(122, 158, 120, 0.34)';
      icon = <CheckCircle2 className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />;
      break;
    case 'failed':
      color = 'var(--synod-err)';
      bg = 'var(--synod-err-soft)';
      border = 'rgba(217, 119, 87, 0.38)';
      icon = <AlertTriangle className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />;
      break;
    case 'blocked':
      color = 'var(--synod-err)';
      bg = 'var(--synod-err-soft)';
      border = 'rgba(217, 119, 87, 0.38)';
      icon = <Lock className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />;
      break;
    case 'stale':
      color = 'var(--synod-warn)';
      bg = 'rgba(255, 255, 255, 0.04)';
      border = 'var(--synod-border-strong)';
      icon = <RotateCcw className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />;
      break;
    case 'pending':
      break;
  }

  return (
    <span
      className={`inline-flex items-center gap-1.5 px-2 py-0.5 rounded-md text-[11px] font-medium shrink-0 ${pulse ? 'synod-running-pulse' : ''}`}
      style={{ color, background: bg, border: `1px solid ${border}` }}
    >
      {icon}
      <span>{label}</span>
    </span>
  );
}

export function SynodOrchestrator({
  sidebarOpen = true,
  defaultRepoPath = '',
}: SynodOrchestratorProps) {
  const synodApi = window.electronAPI?.synod;

  const [runs, setRuns] = useState<SynodRunSummary[]>([]);
  const [runsLoading, setRunsLoading] = useState(false);
  const [runFilter, setRunFilter] = useState('');

  const [activeRun, setActiveRun] = useState<SynodWorkflowRun | null>(null);
  const [selectedStepId, setSelectedStepId] = useState<string | null>(null);
  const [activeTab, setActiveTab] = useState<InspectorTab>('stream');

  const [activeStreamId, setActiveStreamId] = useState<string | null>(null);
  const [streamLogs, setStreamLogs] = useState<StreamLogEntry[]>([]);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [errorBanner, setErrorBanner] = useState<string | null>(null);

  // Inline Init panel state
  const [showInitPanel, setShowInitPanel] = useState(false);
  const [initGoal, setInitGoal] = useState('');
  const [initRepo, setInitRepo] = useState(defaultRepoPath);
  const [initRunner, setInitRunner] = useState<SynodCliRunner>('codex');
  const [initPlanRunner, setInitPlanRunner] = useState<SynodCliRunner | ''>('');
  const [initImplRunner, setInitImplRunner] = useState<SynodCliRunner | ''>('');
  const [initVerifyRunner, setInitVerifyRunner] = useState<SynodCliRunner | ''>('');
  const [initVerifyCmd, setInitVerifyCmd] = useState('');
  const [initConcurrency, setInitConcurrency] = useState(1);

  // Inline Fix form state
  const [showFixForm, setShowFixForm] = useState(false);
  const [fixReason, setFixReason] = useState('');
  const [autoChain, setAutoChain] = useState(false);

  const activeStreamIdRef = useRef<string | null>(null);
  const activeRunIdRef = useRef<string | null>(null);
  const logSeqRef = useRef(0);
  const logBottomRef = useRef<HTMLDivElement | null>(null);
  const initGoalInputRef = useRef<HTMLInputElement | null>(null);
  const fixReasonInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    activeStreamIdRef.current = activeStreamId;
  }, [activeStreamId]);

  useEffect(() => {
    activeRunIdRef.current = activeRun?.id ?? null;
  }, [activeRun?.id]);

  const loadRunStatus = useCallback(
    async (runId?: string) => {
      if (!synodApi) return;
      try {
        const status = await synodApi.getStatus(runId);
        setActiveRun(status);
        setSelectedStepId((prev) => {
          if (prev && status.steps.some((s) => s.id === prev)) {
            return prev;
          }
          const ready = status.steps.find(
            (s) =>
              s.status.state === 'running' ||
              s.status.state === 'needs_approval' ||
              s.status.state === 'ready' ||
              s.status.state === 'failed',
          );
          return ready?.id ?? status.steps[0]?.id ?? null;
        });
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        if (!msg.includes('no workflow runs found')) {
          setErrorBanner(`Failed to load workflow status: ${msg}`);
        }
      }
    },
    [synodApi],
  );

  const refreshRuns = useCallback(
    async (selectFirstIfEmpty = false) => {
      if (!synodApi) return;
      setRunsLoading(true);
      try {
        const list = await synodApi.listRuns(30);
        setRuns(list);
        if (selectFirstIfEmpty && !activeRunIdRef.current && list.length > 0) {
          await loadRunStatus(list[0].id);
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        setErrorBanner(`Failed to list workflow runs: ${msg}`);
      } finally {
        setRunsLoading(false);
      }
    },
    [synodApi, loadRunStatus],
  );

  // Initial load
  useEffect(() => {
    if (synodApi) {
      void refreshRuns(true);
    }
  }, [synodApi, refreshRuns]);

  // Real-time NDJSON stream subscriptions with explicit cleanup
  useEffect(() => {
    if (!synodApi) return;

    const unsubEvent = synodApi.onEvent(({ streamId, event }) => {
      if (activeStreamIdRef.current && streamId !== activeStreamIdRef.current) {
        return;
      }
      logSeqRef.current += 1;
      const entry = engineEventToLogEntry(event, logSeqRef.current);
      setStreamLogs((prev) => [...prev.slice(-999), entry]);
      setActiveRun((prev) => applyEngineEventToRun(prev, event));
      if (event.type === 'step_started') {
        setSelectedStepId(event.step_id);
      }
    });

    const unsubEnd = synodApi.onStreamEnd(({ streamId, exitCode, error }) => {
      if (activeStreamIdRef.current && streamId !== activeStreamIdRef.current) {
        return;
      }
      setActiveStreamId(null);
      if (error && error !== 'Cancelled by user') {
        setErrorBanner(
          `Run stopped (${exitCode ?? 'signal'}): ${error}. Inspect the live stream or step output and request a fix if needed.`,
        );
      }
      const currentId = activeRunIdRef.current ?? undefined;
      void loadRunStatus(currentId);
      void refreshRuns(false);
    });

    return () => {
      unsubEvent();
      unsubEnd();
    };
  }, [synodApi, loadRunStatus, refreshRuns]);

  useEffect(() => {
    if (activeTab === 'stream') {
      logBottomRef.current?.scrollIntoView({ block: 'end' });
    }
  }, [streamLogs.length, activeTab]);

  // Keyboard shortcuts: Ctrl/Cmd+K for Init, Escape to dismiss inline forms
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setShowInitPanel((prev) => {
          const next = !prev;
          if (next) {
            setTimeout(() => initGoalInputRef.current?.focus(), 20);
          }
          return next;
        });
      } else if (e.key === 'Escape') {
        if (showFixForm) {
          setShowFixForm(false);
          setFixReason('');
        } else if (showInitPanel) {
          setShowInitPanel(false);
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [showFixForm, showInitPanel]);

  const filteredRuns = useMemo(() => {
    const q = runFilter.trim().toLowerCase();
    if (!q) return runs;
    return runs.filter(
      (r) =>
        r.goal.toLowerCase().includes(q) ||
        r.id.toLowerCase().includes(q) ||
        r.default_runner.toLowerCase().includes(q),
    );
  }, [runs, runFilter]);

  const selectedStep: SynodStepNode | null = useMemo(() => {
    if (!activeRun || activeRun.steps.length === 0) return null;
    return (
      activeRun.steps.find((s) => s.id === selectedStepId) ??
      activeRun.steps[0]
    );
  }, [activeRun, selectedStepId]);

  const availability = useMemo(
    () => getActionAvailability(activeRun, selectedStep, activeStreamId !== null),
    [activeRun, selectedStep, activeStreamId],
  );

  const handleBrowseRepo = async () => {
    if (!window.electronAPI?.openProjectFolder) return;
    const picked = await window.electronAPI.openProjectFolder();
    if (picked) {
      setInitRepo(picked);
    }
  };

  const handleInitSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!synodApi) return;
    const trimmedGoal = initGoal.trim();
    if (!trimmedGoal) {
      setErrorBanner('Enter a workflow goal before initializing a run.');
      initGoalInputRef.current?.focus();
      return;
    }

    setBusyAction('init');
    setErrorBanner(null);
    try {
      const created = await synodApi.initRun({
        goal: trimmedGoal,
        repo: initRepo.trim() || undefined,
        runner: initRunner,
        planRunner: initPlanRunner || undefined,
        implementRunner: initImplRunner || undefined,
        verifyRunner: initVerifyRunner || undefined,
        verifyCmd: initVerifyCmd.trim() || undefined,
        maxConcurrency: initConcurrency,
      });
      setActiveRun(created);
      setSelectedStepId(created.steps[0]?.id ?? null);
      setStreamLogs([]);
      setShowInitPanel(false);
      setInitGoal('');
      await refreshRuns(false);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setErrorBanner(`Initialization failed: ${msg}`);
    } finally {
      setBusyAction(null);
    }
  };

  const handleStartRun = async (stepId?: string) => {
    if (!synodApi || !activeRun) return;
    setErrorBanner(null);
    setActiveTab('stream');
    setStreamLogs([]);
    try {
      const { streamId } = await synodApi.startRun({
        runId: activeRun.id,
        step: stepId,
        auto: stepId ? false : autoChain,
        cwd: activeRun.repo_path,
      });
      setActiveStreamId(streamId);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setErrorBanner(`Failed to start execution: ${msg}`);
    }
  };

  const handleCancelRun = async () => {
    if (!synodApi || !activeStreamId) return;
    setBusyAction('cancel');
    try {
      await synodApi.cancelRun(activeStreamId);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setErrorBanner(`Failed to cancel active stream: ${msg}`);
    } finally {
      setBusyAction(null);
    }
  };

  const handleApproveStep = async () => {
    if (!synodApi || !activeRun || !selectedStep) return;
    setBusyAction('approve');
    setErrorBanner(null);
    try {
      const updated = await synodApi.approveStep(selectedStep.id, activeRun.id);
      setActiveRun(updated);
      await refreshRuns(false);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setErrorBanner(`Failed to approve "${selectedStep.id}": ${msg}`);
    } finally {
      setBusyAction(null);
    }
  };

  const handleOpenFixForm = () => {
    setShowFixForm(true);
    setTimeout(() => fixReasonInputRef.current?.focus(), 20);
  };

  const handleSubmitFix = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!synodApi || !activeRun || !selectedStep) return;
    const reason = fixReason.trim();
    if (!reason) {
      setErrorBanner('Enter a concise fix reason before queuing a retry.');
      fixReasonInputRef.current?.focus();
      return;
    }
    setBusyAction('fix');
    setErrorBanner(null);
    try {
      const updated = await synodApi.fixStep(selectedStep.id, reason, activeRun.id);
      setActiveRun(updated);
      setShowFixForm(false);
      setFixReason('');
      await refreshRuns(false);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setErrorBanner(`Failed to queue fix on "${selectedStep.id}": ${msg}`);
    } finally {
      setBusyAction(null);
    }
  };

  if (!synodApi) {
    return (
      <div className="synod-shell flex-1 flex items-center justify-center p-8">
        <div className="synod-panel rounded-lg p-6 max-w-md text-center">
          <h2 className="text-sm font-semibold mb-2">Desktop IPC bridge unavailable</h2>
          <p className="text-xs leading-relaxed" style={{ color: 'var(--synod-text-secondary)' }}>
            Launch Synod through Electron to connect the Rust workflow engine. Browser preview mode
            does not expose <code className="font-mono">window.electronAPI.synod</code>.
          </p>
        </div>
      </div>
    );
  }

  return (
    <div className="synod-shell flex flex-1 min-h-0 overflow-hidden">
      {/* Left Sidebar: Past Runs */}
      {sidebarOpen && (
        <aside className="synod-rail flex flex-col shrink-0 min-h-0" aria-label="Workflow runs">
          <div
            className="flex items-center justify-between gap-2 px-3 py-2.5 shrink-0"
            style={{ borderBottom: '1px solid var(--synod-border)' }}
          >
            <button
              type="button"
              className="synod-btn synod-btn-primary flex-1"
              onClick={() => {
                setShowInitPanel(true);
                setTimeout(() => initGoalInputRef.current?.focus(), 20);
              }}
            >
              <Plus className="w-3.5 h-3.5" aria-hidden="true" />
              <span>Initialize run</span>
              <kbd className="ml-auto text-[10px] opacity-75 font-mono">Ctrl+K</kbd>
            </button>
            <button
              type="button"
              className="synod-btn px-2"
              aria-label="Refresh runs"
              title="Refresh workflow runs"
              onClick={() => void refreshRuns(false)}
              disabled={runsLoading}
            >
              <RefreshCw
                className={`w-3.5 h-3.5 ${runsLoading ? 'synod-running-pulse' : ''}`}
                aria-hidden="true"
              />
            </button>
          </div>

          <div className="px-3 pt-2.5 pb-2 shrink-0">
            <input
              type="text"
              value={runFilter}
              onChange={(e) => setRunFilter(e.target.value)}
              placeholder="Filter runs…"
              aria-label="Filter workflow runs"
              autoComplete="off"
              spellCheck={false}
              className="synod-input w-full"
            />
          </div>

          <div className="flex-1 overflow-y-auto px-2 pb-3 flex flex-col gap-1">
            {filteredRuns.length === 0 ? (
              <div className="px-2 py-6 text-center">
                <p className="text-xs mb-3" style={{ color: 'var(--synod-text-secondary)' }}>
                  {runs.length === 0
                    ? 'No workflow runs yet.'
                    : 'No runs match the current filter.'}
                </p>
                {runs.length === 0 && (
                  <button
                    type="button"
                    className="synod-btn"
                    onClick={() => {
                      setShowInitPanel(true);
                      setTimeout(() => initGoalInputRef.current?.focus(), 20);
                    }}
                  >
                    Initialize first run
                  </button>
                )}
              </div>
            ) : (
              filteredRuns.map((r) => {
                const isActive = activeRun?.id === r.id;
                const progressText =
                  r.total_steps > 0 && r.approved_steps === r.total_steps
                    ? `${r.approved_steps}/${r.total_steps} approved`
                    : r.active_status
                      ? `${r.approved_steps}/${r.total_steps} ${r.active_status}`
                      : `${r.approved_steps}/${r.total_steps}`;
                return (
                  <button
                    key={r.id}
                    type="button"
                    data-active={isActive}
                    className="synod-run-item flex flex-col gap-1 min-w-0"
                    onClick={() => {
                      setErrorBanner(null);
                      setShowFixForm(false);
                      void loadRunStatus(r.id);
                    }}
                    title={r.goal}
                  >
                    <div className="flex items-center justify-between gap-2 w-full min-w-0">
                      <span className="text-xs font-medium truncate">{r.goal}</span>
                      <span
                        className="text-[10px] font-mono synod-tabular shrink-0"
                        style={{ color: 'var(--synod-text-muted)' }}
                      >
                        {r.id.slice(0, 8)}
                      </span>
                    </div>
                    <div
                      className="flex items-center justify-between gap-2 w-full min-w-0 text-[11px] synod-tabular"
                      style={{ color: 'var(--synod-text-secondary)' }}
                    >
                      <span className="truncate">{progressText}</span>
                      <span className="font-mono shrink-0" style={{ color: 'var(--synod-text-muted)' }}>
                        {r.default_runner}
                      </span>
                    </div>
                    <div
                      className="text-[10px] synod-tabular font-mono"
                      style={{ color: 'var(--synod-text-muted)' }}
                    >
                      Updated {formatShortTimestamp(r.updated_at)}
                    </div>
                  </button>
                );
              })
            )}
          </div>
        </aside>
      )}

      {/* Main Orchestrator Workspace */}
      <main className="flex-1 flex flex-col min-w-0 min-h-0 overflow-hidden">
        {/* Fixed Low-Travel Action Bar */}
        <header className="synod-action-bar px-4 py-2.5 flex items-center justify-between gap-4 shrink-0">
          <div className="min-w-0 flex-1">
            {activeRun ? (
              <div className="flex flex-col gap-0.5 min-w-0">
                <div className="flex items-center gap-2 min-w-0">
                  <h1
                    className="text-sm font-semibold truncate"
                    style={{ textWrap: 'balance' }}
                    title={activeRun.goal}
                  >
                    {activeRun.goal}
                  </h1>
                  <span
                    className="text-[11px] font-mono synod-tabular shrink-0 px-1.5 py-0.5 rounded"
                    style={{
                      color: 'var(--synod-text-secondary)',
                      background: 'rgba(255,255,255,0.04)',
                      border: '1px solid var(--synod-border)',
                    }}
                    title={`Run ID: ${activeRun.id}`}
                  >
                    {activeRun.id.slice(0, 8)}
                  </span>
                </div>
                <div
                  className="flex items-center gap-3 text-[11px] min-w-0 synod-tabular"
                  style={{ color: 'var(--synod-text-secondary)' }}
                >
                  <span className="font-mono truncate" title={activeRun.repo_path}>
                    {activeRun.repo_path}
                  </span>
                  <span className="shrink-0 font-mono">{activeRun.default_runner}</span>
                  <span className="shrink-0">Concurrency {activeRun.max_concurrency}</span>
                </div>
              </div>
            ) : (
              <div className="flex flex-col gap-0.5">
                <h1 className="text-sm font-semibold">Synod Orchestrator</h1>
                <p className="text-xs" style={{ color: 'var(--synod-text-secondary)' }}>
                  Select a run or initialize a workflow to inspect steps and stream execution.
                </p>
              </div>
            )}
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <label
              className="inline-flex items-center gap-1.5 text-xs px-2 cursor-pointer select-none"
              style={{ color: 'var(--synod-text-secondary)' }}
              title="Automatically continue to subsequent ready batches"
            >
              <input
                type="checkbox"
                checked={autoChain}
                onChange={(e) => setAutoChain(e.target.checked)}
                disabled={activeStreamId !== null}
              />
              <span>Auto batch</span>
            </label>

            <button
              type="button"
              className="synod-btn synod-btn-primary"
              disabled={!availability.canRunBatch || busyAction !== null}
              onClick={() => void handleStartRun()}
            >
              <Play className="w-3.5 h-3.5" aria-hidden="true" />
              <span>Run ready</span>
            </button>

            <button
              type="button"
              className="synod-btn"
              disabled={!availability.canApproveSelectedStep || busyAction !== null}
              onClick={() => void handleApproveStep()}
            >
              <Check className="w-3.5 h-3.5" aria-hidden="true" />
              <span>{busyAction === 'approve' ? 'Approving…' : 'Approve'}</span>
            </button>

            <button
              type="button"
              className="synod-btn"
              disabled={!availability.canFixSelectedStep || busyAction !== null}
              onClick={handleOpenFixForm}
            >
              <Wrench className="w-3.5 h-3.5" aria-hidden="true" />
              <span>Fix</span>
            </button>

            <button
              type="button"
              className="synod-btn synod-btn-danger"
              disabled={!availability.canCancelStream || busyAction === 'cancel'}
              onClick={() => void handleCancelRun()}
            >
              <Square className="w-3.5 h-3.5" aria-hidden="true" />
              <span>{busyAction === 'cancel' ? 'Cancelling…' : 'Cancel'}</span>
            </button>
          </div>
        </header>

        {/* Actionable Error Alert */}
        {errorBanner && (
          <div
            role="alert"
            className="mx-4 mt-3 px-3 py-2 rounded-lg flex items-center justify-between gap-3 text-xs synod-panel-enter"
            style={{
              background: 'var(--synod-err-soft)',
              border: '1px solid rgba(217, 119, 87, 0.4)',
              color: 'var(--synod-text)',
            }}
          >
            <div className="flex items-center gap-2 min-w-0">
              <AlertTriangle
                className="w-4 h-4 shrink-0"
                style={{ color: 'var(--synod-err)' }}
                aria-hidden="true"
              />
              <span className="break-words min-w-0">{errorBanner}</span>
            </div>
            <button
              type="button"
              className="synod-btn px-2 min-h-[28px]"
              aria-label="Dismiss error"
              onClick={() => setErrorBanner(null)}
            >
              <X className="w-3.5 h-3.5" aria-hidden="true" />
            </button>
          </div>
        )}

        {/* Inline Initialize Run Panel */}
        {showInitPanel && (
          <form
            onSubmit={(e) => void handleInitSubmit(e)}
            className="mx-4 mt-3 p-3.5 rounded-lg synod-panel synod-panel-enter flex flex-col gap-3 shrink-0"
          >
            <div className="flex items-center justify-between gap-2">
              <h2 className="text-xs font-semibold">Initialize workflow run</h2>
              <button
                type="button"
                className="synod-btn px-2 min-h-[28px]"
                aria-label="Close initialize form"
                onClick={() => setShowInitPanel(false)}
              >
                <X className="w-3.5 h-3.5" aria-hidden="true" />
              </button>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              <div className="flex flex-col gap-1">
                <label
                  htmlFor="synod-init-goal"
                  className="text-[11px]"
                  style={{ color: 'var(--synod-text-secondary)' }}
                >
                  Workflow goal
                </label>
                <input
                  id="synod-init-goal"
                  ref={initGoalInputRef}
                  type="text"
                  value={initGoal}
                  onChange={(e) => setInitGoal(e.target.value)}
                  placeholder="Implement feature X with tests…"
                  autoComplete="off"
                  className="synod-input w-full"
                />
              </div>

              <div className="flex flex-col gap-1">
                <label
                  htmlFor="synod-init-repo"
                  className="text-[11px]"
                  style={{ color: 'var(--synod-text-secondary)' }}
                >
                  Repository path
                </label>
                <div className="flex items-center gap-2">
                  <input
                    id="synod-init-repo"
                    type="text"
                    value={initRepo}
                    onChange={(e) => setInitRepo(e.target.value)}
                    placeholder="/path/to/repo…"
                    autoComplete="off"
                    spellCheck={false}
                    className="synod-input flex-1 min-w-0 font-mono"
                  />
                  <button type="button" className="synod-btn shrink-0" onClick={() => void handleBrowseRepo()}>
                    <FolderOpen className="w-3.5 h-3.5" aria-hidden="true" />
                    <span>Browse</span>
                  </button>
                </div>
              </div>
            </div>

            <div className="grid grid-cols-2 md:grid-cols-6 gap-2.5">
              <div className="flex flex-col gap-1">
                <label
                  htmlFor="synod-init-runner"
                  className="text-[11px]"
                  style={{ color: 'var(--synod-text-secondary)' }}
                >
                  Default runner
                </label>
                <select
                  id="synod-init-runner"
                  value={initRunner}
                  onChange={(e) => setInitRunner(e.target.value as SynodCliRunner)}
                  className="synod-input"
                >
                  <option value="codex">codex</option>
                  <option value="claude">claude</option>
                  <option value="manual">manual</option>
                </select>
              </div>

              <div className="flex flex-col gap-1">
                <label
                  htmlFor="synod-init-plan-runner"
                  className="text-[11px]"
                  style={{ color: 'var(--synod-text-secondary)' }}
                >
                  Plan runner
                </label>
                <select
                  id="synod-init-plan-runner"
                  value={initPlanRunner}
                  onChange={(e) => setInitPlanRunner(e.target.value as SynodCliRunner | '')}
                  className="synod-input"
                >
                  <option value="">Default</option>
                  <option value="codex">codex</option>
                  <option value="claude">claude</option>
                  <option value="manual">manual</option>
                </select>
              </div>

              <div className="flex flex-col gap-1">
                <label
                  htmlFor="synod-init-impl-runner"
                  className="text-[11px]"
                  style={{ color: 'var(--synod-text-secondary)' }}
                >
                  Implement runner
                </label>
                <select
                  id="synod-init-impl-runner"
                  value={initImplRunner}
                  onChange={(e) => setInitImplRunner(e.target.value as SynodCliRunner | '')}
                  className="synod-input"
                >
                  <option value="">Default</option>
                  <option value="codex">codex</option>
                  <option value="claude">claude</option>
                  <option value="manual">manual</option>
                </select>
              </div>

              <div className="flex flex-col gap-1">
                <label
                  htmlFor="synod-init-verify-runner"
                  className="text-[11px]"
                  style={{ color: 'var(--synod-text-secondary)' }}
                >
                  Verify runner
                </label>
                <select
                  id="synod-init-verify-runner"
                  value={initVerifyRunner}
                  onChange={(e) => setInitVerifyRunner(e.target.value as SynodCliRunner | '')}
                  className="synod-input"
                >
                  <option value="">Default</option>
                  <option value="codex">codex</option>
                  <option value="claude">claude</option>
                  <option value="manual">manual</option>
                </select>
              </div>

              <div className="flex flex-col gap-1">
                <label
                  htmlFor="synod-init-verify-cmd"
                  className="text-[11px]"
                  style={{ color: 'var(--synod-text-secondary)' }}
                >
                  Verify command
                </label>
                <input
                  id="synod-init-verify-cmd"
                  type="text"
                  value={initVerifyCmd}
                  onChange={(e) => setInitVerifyCmd(e.target.value)}
                  placeholder="npm test…"
                  autoComplete="off"
                  spellCheck={false}
                  className="synod-input font-mono"
                />
              </div>

              <div className="flex flex-col gap-1">
                <label
                  htmlFor="synod-init-concurrency"
                  className="text-[11px]"
                  style={{ color: 'var(--synod-text-secondary)' }}
                >
                  Max concurrency
                </label>
                <input
                  id="synod-init-concurrency"
                  type="number"
                  min={1}
                  max={8}
                  value={initConcurrency}
                  onChange={(e) => setInitConcurrency(Math.max(1, Number(e.target.value) || 1))}
                  className="synod-input synod-tabular"
                />
              </div>
            </div>

            <div className="flex items-center justify-end gap-2">
              <button
                type="button"
                className="synod-btn"
                onClick={() => setShowInitPanel(false)}
              >
                Cancel
              </button>
              <button
                type="submit"
                className="synod-btn synod-btn-primary"
                disabled={busyAction === 'init'}
              >
                <span>{busyAction === 'init' ? 'Initializing…' : 'Create run'}</span>
              </button>
            </div>
          </form>
        )}

        {/* Workspace Body: DAG Steps + Live Inspector */}
        {!activeRun ? (
          <div className="flex-1 flex flex-col items-center justify-center p-8 text-center">
            <GitBranch
              className="w-7 h-7 mb-3"
              style={{ color: 'var(--synod-text-muted)' }}
              aria-hidden="true"
            />
            <h2 className="text-sm font-semibold mb-1.5">No workflow run selected</h2>
            <p className="text-xs max-w-md mb-4" style={{ color: 'var(--synod-text-secondary)' }}>
              Choose a run from the left rail or initialize a new Plan, Implement, and Verify DAG
              with Codex or Claude runners.
            </p>
            <button
              type="button"
              className="synod-btn synod-btn-primary"
              onClick={() => {
                setShowInitPanel(true);
                setTimeout(() => initGoalInputRef.current?.focus(), 20);
              }}
            >
              <Plus className="w-3.5 h-3.5" aria-hidden="true" />
              <span>Initialize workflow run</span>
            </button>
          </div>
        ) : (
          <div className="flex-1 grid grid-cols-1 lg:grid-cols-12 min-h-0 overflow-hidden">
            {/* DAG Steps Column */}
            <section
              aria-label="Workflow DAG steps"
              className="lg:col-span-5 flex flex-col min-h-0 overflow-y-auto p-4 gap-2.5"
              style={{ borderRight: '1px solid var(--synod-border)' }}
            >
              <div className="flex items-center justify-between gap-2 mb-0.5">
                <h2 className="text-xs font-semibold" style={{ color: 'var(--synod-text-secondary)' }}>
                  Workflow steps ({activeRun.steps.length})
                </h2>
                {selectedStep && availability.canRunSelectedStep && (
                  <button
                    type="button"
                    className="synod-btn min-h-[28px] text-[11px]"
                    onClick={() => void handleStartRun(selectedStep.id)}
                  >
                    <Play className="w-3 h-3" aria-hidden="true" />
                    <span>Run {selectedStep.id}</span>
                  </button>
                )}
              </div>

              {activeRun.steps.map((step) => {
                const isSelected = selectedStep?.id === step.id;
                const depsLabel =
                  step.depends_on.length > 0 ? step.depends_on.join(', ') : 'root';
                return (
                  <button
                    key={step.id}
                    type="button"
                    data-selected={isSelected}
                    className="synod-step-row flex flex-col gap-2 min-w-0"
                    onClick={() => {
                      setSelectedStepId(step.id);
                      setShowFixForm(false);
                    }}
                  >
                    <div className="flex items-center justify-between gap-2 w-full min-w-0">
                      <div className="flex items-center gap-2 min-w-0">
                        <span className="text-xs font-semibold font-mono truncate">
                          {step.id}
                        </span>
                        <span
                          className="text-[11px] truncate"
                          style={{ color: 'var(--synod-text-secondary)' }}
                        >
                          {formatRoleLabel(step.role)}
                        </span>
                      </div>
                      <StepStatusBadge status={step.status} />
                    </div>

                    <div
                      className="grid grid-cols-3 gap-2 w-full text-[11px] synod-tabular"
                      style={{ color: 'var(--synod-text-secondary)' }}
                    >
                      <span className="font-mono truncate" title={`Runner: ${step.runner}`}>
                        {formatRunnerLabel(step.runner)}
                      </span>
                      <span>
                        rev {step.revision} / retries {step.retry_count}/{step.max_retries}
                      </span>
                      <span
                        className="text-right font-mono truncate"
                        title={`Dependencies: ${depsLabel}`}
                      >
                        deps: {depsLabel}
                      </span>
                    </div>

                    {step.status.state === 'failed' && (
                      <p
                        className="text-[11px] truncate w-full"
                        style={{ color: 'var(--synod-err)' }}
                        title={step.status.reason}
                      >
                        {step.status.reason}
                      </p>
                    )}
                  </button>
                );
              })}

              {/* Inline Fix Form */}
              {showFixForm && selectedStep && (
                <form
                  onSubmit={(e) => void handleSubmitFix(e)}
                  className="synod-panel synod-panel-enter rounded-lg p-3 mt-1 flex flex-col gap-2"
                >
                  <label
                    htmlFor="synod-fix-reason"
                    className="text-xs font-medium"
                  >
                    Request fix for <span className="font-mono">{selectedStep.id}</span>
                  </label>
                  <input
                    id="synod-fix-reason"
                    ref={fixReasonInputRef}
                    type="text"
                    value={fixReason}
                    onChange={(e) => setFixReason(e.target.value)}
                    placeholder="Describe what failed or needs fixing…"
                    autoComplete="off"
                    className="synod-input w-full"
                  />
                  <div className="flex items-center justify-end gap-2">
                    <button
                      type="button"
                      className="synod-btn min-h-[28px]"
                      onClick={() => {
                        setShowFixForm(false);
                        setFixReason('');
                      }}
                    >
                      Cancel
                    </button>
                    <button
                      type="submit"
                      className="synod-btn synod-btn-primary min-h-[28px]"
                      disabled={busyAction === 'fix'}
                    >
                      <span>{busyAction === 'fix' ? 'Queuing…' : 'Queue fix'}</span>
                    </button>
                  </div>
                </form>
              )}
            </section>

            {/* Right Inspector & Live Stream */}
            <section
              aria-label="Step inspector and live stream"
              className="lg:col-span-7 flex flex-col min-h-0 overflow-hidden"
            >
              <div
                className="flex items-center justify-between gap-2 px-4 py-2 shrink-0"
                style={{ borderBottom: '1px solid var(--synod-border)' }}
              >
                <div className="flex items-center gap-1" role="tablist" aria-label="Inspector views">
                  {(
                    [
                      { id: 'stream', label: 'Live stream' },
                      { id: 'output', label: 'Output' },
                      { id: 'diff', label: 'Git diff' },
                      { id: 'verifier', label: 'Verifier log' },
                    ] as const
                  ).map((tab) => (
                    <button
                      key={tab.id}
                      type="button"
                      role="tab"
                      aria-selected={activeTab === tab.id}
                      className="synod-tab"
                      onClick={() => setActiveTab(tab.id)}
                    >
                      {tab.label}
                    </button>
                  ))}
                </div>

                {selectedStep && (
                  <span
                    className="text-[11px] font-mono synod-tabular truncate"
                    style={{ color: 'var(--synod-text-secondary)' }}
                  >
                    {selectedStep.id} (rev {selectedStep.revision})
                  </span>
                )}
              </div>

              <div
                key={`${activeTab}-${selectedStep?.id ?? 'none'}`}
                className="flex-1 overflow-y-auto p-4 synod-enter font-mono text-xs leading-relaxed"
                aria-live={activeTab === 'stream' ? 'polite' : 'off'}
              >
                {activeTab === 'stream' && (
                  <div className="flex flex-col gap-1">
                    {streamLogs.length === 0 ? (
                      <div className="py-10 text-center font-sans">
                        <TerminalIcon
                          className="w-5 h-5 mx-auto mb-2"
                          style={{ color: 'var(--synod-text-muted)' }}
                          aria-hidden="true"
                        />
                        <p className="text-xs" style={{ color: 'var(--synod-text-secondary)' }}>
                          {activeStreamId
                            ? 'Waiting for engine output…'
                            : 'Click Run ready to stream live NDJSON events from the Rust engine.'}
                        </p>
                      </div>
                    ) : (
                      streamLogs.map((entry) => (
                        <div
                          key={entry.id}
                          className="flex items-start gap-2 py-0.5 border-b border-transparent"
                        >
                          <span
                            className="shrink-0 synod-tabular"
                            style={{ color: 'var(--synod-text-muted)' }}
                          >
                            {entry.timestamp}
                          </span>
                          <span
                            className="shrink-0 px-1.5 rounded text-[10px]"
                            style={{
                              background: 'rgba(255,255,255,0.05)',
                              color:
                                entry.kind === 'error' || entry.kind === 'stderr'
                                  ? 'var(--synod-err)'
                                  : entry.kind === 'success'
                                    ? 'var(--synod-ok)'
                                    : entry.kind === 'shell' || entry.kind === 'info'
                                      ? 'var(--synod-accent)'
                                      : 'var(--synod-text-secondary)',
                            }}
                          >
                            {entry.stepId}:{entry.label}
                          </span>
                          <span
                            className="min-w-0 break-words whitespace-pre-wrap"
                            style={{
                              color:
                                entry.kind === 'error'
                                  ? 'var(--synod-err)'
                                  : entry.kind === 'stderr'
                                    ? 'var(--synod-warn)'
                                    : 'var(--synod-text)',
                            }}
                          >
                            {entry.text}
                          </span>
                        </div>
                      ))
                    )}
                    <div ref={logBottomRef} />
                  </div>
                )}

                {activeTab === 'output' && (
                  <pre className="whitespace-pre-wrap break-words m-0">
                    {selectedStep?.last_output?.trim()
                      ? selectedStep.last_output
                      : 'No output recorded for this step yet.'}
                  </pre>
                )}

                {activeTab === 'diff' && (
                  <pre className="whitespace-pre-wrap break-words m-0">
                    {selectedStep?.last_diff?.trim()
                      ? selectedStep.last_diff
                      : 'No git diff recorded for this step.'}
                  </pre>
                )}

                {activeTab === 'verifier' && (
                  <div className="flex flex-col gap-3">
                    {selectedStep?.last_verifier_exit_code !== null &&
                      selectedStep?.last_verifier_exit_code !== undefined && (
                        <div
                          className="px-3 py-2 rounded-md synod-tabular"
                          style={{
                            background: 'var(--synod-surface)',
                            border: '1px solid var(--synod-border)',
                          }}
                        >
                          Shell exit code: {selectedStep.last_verifier_exit_code}
                        </div>
                      )}
                    <pre className="whitespace-pre-wrap break-words m-0">
                      {selectedStep?.last_verifier_log?.trim()
                        ? selectedStep.last_verifier_log
                        : 'No verification log recorded for this step.'}
                    </pre>
                  </div>
                )}
              </div>
            </section>
          </div>
        )}
      </main>
    </div>
  );
}
