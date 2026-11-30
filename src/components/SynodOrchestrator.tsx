import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { CSSProperties, FormEvent } from 'react';
import { ArrowUpRight, Check, CircleHelp, Command, Folder, GitBranch, GitMerge, Layers3, Maximize2, MessageSquare, Minus, PanelLeftOpen, Play, Plus, Search, Settings2, ShieldCheck, Square, Terminal, Workflow, X } from 'lucide-react';
import type { EngineEvent, SynodCliRunner, SynodRunSummary, SynodStepNode, SynodWorkflowRun } from '../types';
import { applyEngineEventToRun, formatRoleLabel, getActionAvailability } from '../utils/synodOrchestrator';
import { createSynodPreviewApi, getPreviewEvents } from '../utils/synodPreview';
import { StepInspector, StepStatusBadge } from './StepInspector';
import type { InspectorTab } from './StepInspector';
import './SynodOrchestrator.css';

/* Interaction thesis: Selection crossfades the inspector while the rail and workflow stay anchored.
   Only execution pulses; fit, zoom and the inline composer use interruptible transform/opacity motion. */
interface SynodOrchestratorProps {
  active?: boolean;
  sidebarOpen?: boolean;
  defaultRepoPath?: string;
  onSettings?: () => void;
  onChat?: () => void;
  onTerminal?: () => void;
}

function SynodMark() {
  return <svg className="synod-mark" width="30" height="30" viewBox="0 0 30 30" fill="none" aria-hidden="true"><path d="m15 3 11 6.5v11L15 27 4 20.5v-11L15 3Z" stroke="currentColor" strokeWidth="1.5"/><path d="m4 9.5 11 6 11-6M15 15.5V27M9.5 6.2l11 6.3v11" stroke="currentColor" strokeWidth="1.5"/></svg>;
}

function RunnerMark({ runner }: { runner: string }) {
  return runner.startsWith('claude') ? <span className="runner-symbol claude-symbol" aria-hidden="true">✳</span> : <Command className="runner-symbol" size={12} aria-hidden="true" />;
}

interface GraphPosition { x: number; y: number; column: number }
function getGraphLayout(steps: SynodStepNode[]) {
  const levels = new Map<string, number>();
  const visit = (id: string, seen = new Set<string>()): number => {
    if (levels.has(id)) return levels.get(id)!;
    if (seen.has(id)) return 0;
    seen.add(id);
    const step = steps.find(item => item.id === id);
    const depth = step?.depends_on.length ? Math.max(...step.depends_on.map(parent => visit(parent, new Set(seen)))) + 1 : 0;
    levels.set(id, depth);
    return depth;
  };
  steps.forEach(step => visit(step.id));
  const maxDepth = Math.max(0, ...levels.values());
  const columns = Array.from({ length: maxDepth + 1 }, (_, column) => steps.filter(step => levels.get(step.id) === column));
  const maxRows = Math.max(1, ...columns.map(column => column.length));
  const height = Math.max(420, maxRows * 184 + 60);
  const positions = new Map<string, GraphPosition>();
  columns.forEach((column, columnIndex) => column.forEach((step, index) => positions.set(step.id, {
    x: 24 + columnIndex * 282,
    y: height / 2 - (column.length * 184 - 28) / 2 + index * 184,
    column: columnIndex,
  })));
  return { positions, width: 48 + maxDepth * 282 + 220, height, columns };
}

function WorkflowCanvas({ run, selectedId, onSelect, eventsCount, onEvents, streaming }: {
  run: SynodWorkflowRun; selectedId: string | null; onSelect(id: string): void; eventsCount: number; onEvents(): void; streaming: boolean;
}) {
  const viewport = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ width: 700, height: 580 });
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const [dragging, setDragging] = useState(false);
  const dragStart = useRef<{ x: number; y: number; panX: number; panY: number } | null>(null);
  const layout = useMemo(() => getGraphLayout(run.steps), [run.steps]);
  const fitScale = Math.min(1, Math.max(0.2, (size.width - 28) / layout.width), Math.max(0.2, (size.height - 90) / layout.height));
  const scale = fitScale * zoom;
  useEffect(() => {
    const node = viewport.current;
    if (!node) return;
    const observer = new ResizeObserver(([entry]) => setSize({ width: entry.contentRect.width, height: entry.contentRect.height }));
    observer.observe(node);
    return () => observer.disconnect();
  }, []);
  useEffect(() => { setZoom(1); setPan({ x: 0, y: 0 }); }, [run.id]);
  const approved = run.steps.filter(step => step.status.state === 'approved').length;
  return <>
    <div className="workflow-caption"><span><Workflow size={14} />Execution graph <span className="caption-count">{run.steps.length} steps</span></span><span className="graph-mode"><span className={`tiny-dot ${streaming ? 'is-active' : ''}`} />{streaming ? 'Executing' : 'Human in the loop'}</span></div>
    <div className={`workflow-viewport ${dragging ? 'is-dragging' : ''}`} ref={viewport}
      onPointerDown={event => {
        if ((event.target as HTMLElement).closest('button') || event.button !== 0) return;
        dragStart.current = { x: event.clientX, y: event.clientY, panX: pan.x, panY: pan.y };
        event.currentTarget.setPointerCapture(event.pointerId); setDragging(true);
      }}
      onPointerMove={event => { if (dragStart.current) setPan({ x: dragStart.current.panX + event.clientX - dragStart.current.x, y: dragStart.current.panY + event.clientY - dragStart.current.y }); }}
      onPointerUp={() => { dragStart.current = null; setDragging(false); }} onPointerCancel={() => { dragStart.current = null; setDragging(false); }}>
      <div className="workflow-graph" style={{ width: layout.width, height: layout.height, transform: `translate(${pan.x}px, ${pan.y}px) scale(${scale})` }}>
        <svg className="workflow-connections" width={layout.width} height={layout.height} aria-hidden="true">
          {run.steps.flatMap(step => step.depends_on.map(parentId => {
            const from = layout.positions.get(parentId); const to = layout.positions.get(step.id);
            const parent = run.steps.find(item => item.id === parentId);
            if (!from || !to) return null;
            const startX = from.x + 220, startY = from.y + 78, endX = to.x, endY = to.y + 78;
            const d = `M ${startX} ${startY} C ${startX + 34} ${startY}, ${endX - 34} ${endY}, ${endX} ${endY}`;
            const active = parent?.status.state === 'approved';
            return <g key={`${parentId}-${step.id}`} className={active ? 'connection-approved' : parent?.status.state === 'running' ? 'connection-running' : ''}><path d={d} className="connection-path"/><circle cx={startX} cy={startY} r="3" className="connection-port"/><circle cx={endX} cy={endY} r="3" className="connection-port"/></g>;
          }))}
          {streaming && <g className="connection-activity">{run.steps.flatMap(step => step.depends_on.map(parentId => {
            const from = layout.positions.get(parentId); const to = layout.positions.get(step.id);
            const parent = run.steps.find(item => item.id === parentId);
            if (!from || !to || parent?.status.state !== 'running') return null;
            const startX = from.x + 220, startY = from.y + 78, endX = to.x, endY = to.y + 78;
            return <path key={`${parentId}-${step.id}-activity`} d={`M ${startX} ${startY} C ${startX + 34} ${startY}, ${endX - 34} ${endY}, ${endX} ${endY}`} />;
          }))}</g>}
        </svg>
        {layout.columns.map((column, index) => <div key={index} className="graph-column-label" style={{ left: 24 + index * 282, top: 0 }}><span className="graph-phase-number">0{index + 1}</span>{column[0]?.role.kind === 'planner' ? 'Explore' : column[0]?.role.kind === 'implementer' ? 'Implement' : column[0]?.role.kind === 'verifier' ? 'Verify' : 'Execute'}{column.length > 1 && <Layers3 size={12}/>}</div>)}
        {run.steps.map(step => {
          const position = layout.positions.get(step.id)!;
          return <button key={step.id} className={`dag-node ${step.status.state === 'running' ? 'node-running' : ''}`} data-selected={step.id === selectedId} data-status={step.status.state} aria-pressed={step.id === selectedId} aria-label={`${step.id}, ${step.status.state.replaceAll('_', ' ')}`} onClick={() => onSelect(step.id)} style={{ left: position.x, top: position.y }}>
            <div className="dag-node-status"><StepStatusBadge status={step.status} compact/><span className="dag-runner"><RunnerMark runner={step.runner}/>{step.runner.replace('_cli', '').replace('_handoff', '')}</span></div>
            <div className="dag-node-name">{step.id}</div><div className="dag-node-role">{formatRoleLabel(step.role)}<ArrowUpRight size={13}/></div>
            <div className="dag-node-meta"><span>rev {step.revision}</span><span>{step.retry_count}/{step.max_retries} retries</span></div>
            <span className="dag-node-progress"/>
          </button>;
        })}
      </div>
    </div>
    <div className="workflow-footer"><div className="workflow-health"><span className="health-mark"><GitMerge size={15}/></span><span>{approved === run.steps.length ? 'Everything is in sync.' : streaming ? 'A little parallel thinking.' : 'A clear path. Every step in your control.'}<small>{approved} of {run.steps.length} steps approved{run.max_concurrency > 1 ? ` · Up to ${run.max_concurrency} agents in parallel` : ''}</small></span></div>
    <div className="canvas-dock"><div className="zoom-controls"><button aria-label="Zoom out" disabled={zoom <= 0.5} onClick={() => setZoom(value => Math.max(0.5, value - 0.1))}><Minus size={14}/></button><span>{Math.round(zoom * 100)}%</span><button aria-label="Zoom in" disabled={zoom >= 1.6} onClick={() => setZoom(value => Math.min(1.6, value + 0.1))}><Plus size={14}/></button><button className="fit-button" onClick={() => { setZoom(1); setPan({ x: 0, y: 0 }); }}><Maximize2 size={13}/>Fit</button></div><button className="events-button" onClick={onEvents}><span className={`tiny-dot ${streaming ? 'is-active' : ''}`}/><span>Live events</span><span className="events-count">{eventsCount}</span></button></div>
    <span className="canvas-keyboard-hint"><Command size={11}/> Click a step to inspect <span>·</span> Drag canvas to pan</span></div>
  </>;
}

export function SynodOrchestrator({ active = true, sidebarOpen = true, defaultRepoPath = '', onSettings, onChat, onTerminal }: SynodOrchestratorProps) {
  const preview = !window.electronAPI?.synod;
  const api = useMemo(() => window.electronAPI?.synod ?? createSynodPreviewApi(), []);
  const [runs, setRuns] = useState<SynodRunSummary[]>([]);
  const [run, setRun] = useState<SynodWorkflowRun | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [filter, setFilter] = useState('');
  const [tab, setTab] = useState<InspectorTab>('summary');
  const [events, setEvents] = useState<EngineEvent[]>([]);
  const [streamId, setStreamId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [initOpen, setInitOpen] = useState(false);
  const [helpOpen, setHelpOpen] = useState(false);
  const [runSwitcherOpen, setRunSwitcherOpen] = useState(false);
  const [goal, setGoal] = useState('');
  const [repo, setRepo] = useState(defaultRepoPath);
  const [runner, setRunner] = useState<SynodCliRunner>('codex');
  const [planRunner, setPlanRunner] = useState<SynodCliRunner>('claude');
  const [verifyRunner, setVerifyRunner] = useState<SynodCliRunner>('claude');
  const [verifyCommand, setVerifyCommand] = useState('npx tsc --noEmit && npx vitest run');
  const [concurrency, setConcurrency] = useState(2);
  const runIdRef = useRef<string | null>(null);
  const eventHistory = useRef(new Map<string, EngineEvent[]>());
  const streamRef = useRef<string | null>(null);
  const loadVersion = useRef(0);
  const searchRef = useRef<HTMLInputElement>(null);
  const initDialog = useRef<HTMLDialogElement>(null);
  const initGoalInput = useRef<HTMLTextAreaElement>(null);
  const helpDialog = useRef<HTMLDialogElement>(null);
  const runSwitcherDialog = useRef<HTMLDialogElement>(null);
  const compactSearch = useRef<HTMLInputElement>(null);
  const selected = run?.steps.find(step => step.id === selectedId) ?? run?.steps[0] ?? null;
  const availability = getActionAvailability(run, selected, !!streamId);
  const canRetryFailedBatch = preview && !streamId && run?.steps.some(step => step.status.state === 'failed' && step.retry_count < step.max_retries && step.depends_on.every(id => run.steps.find(parent => parent.id === id)?.status.state === 'approved'));
  const filteredRuns = runs.filter(item => `${item.goal} ${item.id} ${item.default_runner}`.toLowerCase().includes(filter.toLowerCase()));

  const refreshRuns = useCallback(async () => setRuns(await api.listRuns(50)), [api]);
  const selectRun = useCallback(async (id: string) => {
    const version = ++loadVersion.current;
    setBusy(true); setError('');
    try {
      const next = await api.getStatus(id);
      if (version !== loadVersion.current) return;
      runIdRef.current = next.id;
      setRun(next);
      setSelectedId(next.steps.find(step => step.status.state === 'needs_approval')?.id ?? next.steps[0]?.id ?? null);
      const history = eventHistory.current.get(next.id) ?? (preview ? getPreviewEvents(next.id) : []);
      eventHistory.current.set(next.id, history);
      setEvents(history); setTab('summary');
    } catch (err) { if (version === loadVersion.current) setError(`Could not load run. ${String(err)}`); }
    finally { if (version === loadVersion.current) setBusy(false); }
  }, [api, preview]);

  useEffect(() => {
    let cancelled = false;
    const selectionVersion = loadVersion;
    api.listRuns(50).then(async list => {
      if (cancelled) return;
      setRuns(list);
      if (list.length) await selectRun(list[0].id);
    }).catch(err => { if (!cancelled) setError(`Could not load runs. ${String(err)}`); }).finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; selectionVersion.current++; };
  }, [api, selectRun]);
  useEffect(() => {
    const unsubscribe = api.onEvent(({ event, streamId: incoming }) => {
      if (event.run_id !== runIdRef.current || (streamRef.current && streamRef.current !== incoming)) return;
      setEvents(previous => {
        const next = [...previous.slice(-999), event];
        eventHistory.current.set(event.run_id, next);
        return next;
      });
      setRun(previous => applyEngineEventToRun(previous, event));
    });
    const unsubscribeEnd = api.onStreamEnd(({ streamId: incoming, error: streamError }) => {
      if (streamRef.current && streamRef.current !== incoming) return;
      streamRef.current = null; setStreamId(null); setBusy(false);
      if (!streamError) setNotice('Batch finished. Review the completed steps.');
      if (streamError && !/cancel/i.test(streamError)) setError(streamError);
      const id = runIdRef.current;
      if (id) void api.getStatus(id).then(next => { if (runIdRef.current === id) setRun(next); }).catch(err => setError(String(err)));
      void refreshRuns().catch(err => setError(String(err)));
    });
    return () => { unsubscribe(); unsubscribeEnd(); };
  }, [api, refreshRuns]);
  useEffect(() => {
    if (initOpen) { initDialog.current?.showModal(); initGoalInput.current?.focus(); }
    else initDialog.current?.close();
  }, [initOpen]);
  useEffect(() => { if (helpOpen) helpDialog.current?.showModal(); else helpDialog.current?.close(); }, [helpOpen]);
  useEffect(() => {
    if (runSwitcherOpen) { runSwitcherDialog.current?.showModal(); compactSearch.current?.focus(); }
    else runSwitcherDialog.current?.close();
  }, [runSwitcherOpen]);
  useEffect(() => { if (!notice) return; const timer = setTimeout(() => setNotice(''), 4200); return () => clearTimeout(timer); }, [notice]);

  const mutateStep = async (action: 'approve' | 'fix', reason = '') => {
    if (!run || !selected || busy || streamId) return;
    setBusy(true); setError('');
    try {
      const next = action === 'approve' ? await api.approveStep(selected.id, run.id) : await api.fixStep(selected.id, reason, run.id);
      setRun(next); await refreshRuns();
      setNotice(action === 'approve' ? `${selected.id} approved` : `Fix queued for ${selected.id}`);
    } catch (err) { setError(String(err)); throw err; }
    finally { setBusy(false); }
  };
  const startRun = async (stepId?: string) => {
    if (!run || busy || streamId) return;
    setBusy(true); setError('');
    try {
      const result = await api.startRun({ runId: run.id, step: stepId, cwd: run.repo_path });
      streamRef.current = result.streamId; setStreamId(result.streamId);
      setNotice(stepId ? `Running ${stepId}` : 'Ready batch started');
    } catch (err) { setError(`Could not start execution. ${String(err)}`); }
    finally { setBusy(false); }
  };
  const rerun = async () => {
    if (!run || !selected || busy || streamId) return;
    if (selected.status.state === 'ready') { await startRun(selected.id); return; }
    setBusy(true); setError('');
    try {
      const next = await api.fixStep(selected.id, 'Re-run this step and verify the result.', run.id);
      setRun(next);
      const result = await api.startRun({ runId: next.id, step: selected.id, cwd: next.repo_path });
      streamRef.current = result.streamId; setStreamId(result.streamId); await refreshRuns();
    } catch (err) { setError(`Could not re-run step. ${String(err)}`); }
    finally { setBusy(false); }
  };
  const cancelRun = async () => {
    if (!streamId || busy) return;
    setBusy(true);
    try { await api.cancelRun(streamId); setNotice('Execution cancelled. Your progress is saved.'); }
    catch (err) { setError(String(err)); }
    finally { setBusy(false); }
  };
  const createRun = async (event: FormEvent) => {
    event.preventDefault(); if (!goal.trim() || busy || streamId) return;
    setBusy(true); setError('');
    try {
      const next = await api.initRun({ goal: goal.trim(), repo: repo.trim() || undefined, runner, planRunner, implementRunner: runner, verifyRunner, maxConcurrency: concurrency, verifyCmd: verifyCommand.trim() || undefined });
      await refreshRuns(); runIdRef.current = next.id; setRun(next); setSelectedId(next.steps[0]?.id ?? null); setEvents([]); setTab('summary'); setGoal(''); setInitOpen(false);
    } catch (err) { setError(`Could not create run. ${String(err)}`); }
    finally { setBusy(false); }
  };
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (!active || document.querySelector('dialog[open], [role="dialog"]')) return;
      if ((event.target as HTMLElement)?.closest('input, textarea, select, [contenteditable="true"], dialog[open]')) return;
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'n') { event.preventDefault(); if (!streamId) setInitOpen(true); }
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') { event.preventDefault(); if (window.matchMedia('(max-width: 900px)').matches) setRunSwitcherOpen(true); else searchRef.current?.focus(); }
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'r') { event.preventDefault(); if (availability.canRunBatch || canRetryFailedBatch) void startRun(); }
      if (event.key === '?') { event.preventDefault(); setHelpOpen(true); }
    };
    window.addEventListener('keydown', onKeyDown); return () => window.removeEventListener('keydown', onKeyDown);
  });
  const workspacePath = (run?.repo_path || defaultRepoPath || '~/Desktop/synod').replace(/^\/home\/[^/]+/, '~');
  const completeCount = run?.steps.filter(step => step.status.state === 'approved').length ?? 0;

  return <main className={`synod-shell ${sidebarOpen ? '' : 'rail-hidden'}`}>
    {sidebarOpen && <aside className="synod-rail synod-island" aria-label="Workflow runs">
      {window.electronAPI && <div className="native-window-controls"><button className="synod-icon-button" aria-label="Close window" onClick={() => { void window.electronAPI.windowClose().catch(err => setError(String(err))); }}><X size={13}/></button><button className="synod-icon-button" aria-label="Minimize window" onClick={() => { void window.electronAPI.windowMinimize().catch(err => setError(String(err))); }}><Minus size={13}/></button><button className="synod-icon-button" aria-label="Maximize window" onClick={() => { void window.electronAPI.windowMaximize().catch(err => setError(String(err))); }}><Maximize2 size={12}/></button></div>}
      <div className="synod-brand-row" style={{ WebkitAppRegion: window.electronAPI ? 'drag' : 'no-drag' } as CSSProperties}><div className="synod-brand"><SynodMark/><span>synod<span className="brand-period">.</span></span></div><button className="synod-icon-button new-run-button" aria-label="New run" title="New run (⌘N)" disabled={!!streamId || busy} onClick={() => setInitOpen(true)}><Plus size={18}/></button></div>
      <div className="rail-intro">Better together. Built locally.</div>
      <label className="run-search"><Search size={15}/><input aria-label="Search runs" placeholder="Search runs…" value={filter} onChange={event => setFilter(event.target.value)} ref={searchRef}/><kbd>⌘ K</kbd></label>
      <div className="rail-section-label"><span>Workspace runs</span><span>{runs.length.toString().padStart(2, '0')}</span></div>
      <nav className="run-list" aria-label="Recent runs">{filteredRuns.map((item, index) => {
        const current = item.id === run?.id; const approved = current ? completeCount : item.approved_steps; const completed = approved === item.total_steps;
        return <button key={item.id} className="synod-run-card" data-active={current} aria-current={current ? 'true' : undefined} disabled={!!streamId || busy} onClick={() => { void selectRun(item.id); }}>
          <div className="run-card-top"><span className={`run-state-icon ${completed ? 'is-complete' : ''}`}>{completed ? <Check size={13}/> : <Workflow size={14}/>}</span><span>{index === 0 ? 'Today' : 'Previous run'}</span>{current && <span className="active-run-label">Active</span>}</div>
          <span className="run-card-title">{item.goal}</span>
          <div className="run-progress-line"><span style={{ transform: `scaleX(${item.total_steps ? approved / item.total_steps : 0})` }}/></div>
          <div className="run-card-bottom"><span>{approved}/{item.total_steps} approved</span><div className="run-agent-pair"><span title="Claude"><RunnerMark runner="claude"/></span><span title="Codex"><RunnerMark runner="codex"/></span></div></div>
        </button>;
      })}{!filteredRuns.length && <div className="run-list-empty">{loading ? 'Loading your runs…' : filter ? 'No matching runs. Try a different search.' : 'Your next idea starts here.'}{!filter && !loading && <button className="synod-button" onClick={() => setInitOpen(true)}><Plus size={14}/>Create a run</button>}</div>}</nav>
      <div className="rail-bottom"><div className="local-first-note"><ShieldCheck size={15}/><span>Local first. Yours, always.</span></div><div className="workspace-card"><div><span className="tiny-dot is-ok"/><span className="workspace-path" title={workspacePath}>{workspacePath}</span><Folder size={13}/></div><span className="workspace-concurrency"><Layers3 size={12}/>{run?.max_concurrency ?? 2}× parallel<span>{preview ? 'Preview workspace' : 'Local workspace'}</span></span></div>
      <div className="rail-utilities"><button className="synod-icon-button" aria-label="Settings" title="Settings" onClick={onSettings}><Settings2 size={17}/></button><button className="synod-icon-button" aria-label="Open chat" title="Open chat" onClick={onChat}><MessageSquare size={16}/></button><button className="synod-icon-button" aria-label="Toggle terminal" title="Terminal" onClick={onTerminal}><Terminal size={16}/></button><span className="rail-version">v0.1</span><button className="synod-icon-button" aria-label="Keyboard shortcuts" title="Keyboard shortcuts (?)" onClick={() => setHelpOpen(true)}><CircleHelp size={16}/></button></div></div>
    </aside>}
    <section className="synod-canvas-island synod-island" aria-label="Workflow canvas">
      <header className="canvas-header"><div className="canvas-breadcrumb"><button className="synod-icon-button compact-workspace-control" aria-label="Browse workflow runs" onClick={() => setRunSwitcherOpen(true)}><PanelLeftOpen size={16}/></button><span><Folder size={13}/>synod</span><span>/</span><span>Orchestrator</span><span className="local-mode-pill"><span className="tiny-dot is-ok"/>{preview ? 'Interactive preview' : 'Local engine'}</span><button className="synod-icon-button compact-workspace-control compact-new-run" aria-label="New run" disabled={busy || !!streamId} onClick={() => setInitOpen(true)}><Plus size={16}/></button></div>
        <div className="canvas-title-row"><h1>{run?.goal ?? 'Make room for your next idea.'}</h1></div>
        <div className="canvas-action-row"><div className="branch-pill"><GitBranch size={13}/><span>{preview ? 'master' : 'local'}</span><span className="branch-separator"/><Layers3 size={12}/><span>{run?.max_concurrency ?? 2} threads</span></div><div className="batch-actions"><button className="synod-button cancel-button" disabled={!streamId || busy} onClick={() => void cancelRun()}>{streamId && <Square size={11}/>}Cancel</button><button className="synod-button synod-primary batch-button" disabled={busy || (!availability.canRunBatch && !canRetryFailedBatch)} onClick={() => void startRun()}><Play size={13} fill="currentColor"/>{streamId ? 'Batch running' : 'Run Ready Batch'}<kbd>⌘ R</kbd></button></div></div>
      </header>
      {error && !initOpen && <div className="synod-error-banner" role="alert"><span>{error}</span><button className="synod-icon-button" aria-label="Dismiss error" onClick={() => setError('')}><X size={14}/></button></div>}
      {run && run.steps.length ? <WorkflowCanvas run={run} selectedId={selectedId} onSelect={id => { setSelectedId(id); }} eventsCount={events.length} onEvents={() => setTab('stream')} streaming={!!streamId}/> : <div className="canvas-empty"><div className="empty-mark"><SynodMark/></div><h2>{loading ? 'Opening your workspace' : run ? 'This run has no steps yet' : 'One goal. A team in sync.'}</h2><p>{loading ? 'Bringing your agents and runs together.' : 'Give Claude and Codex a shared goal. Review each step, and keep the final say.'}</p><button className="synod-button synod-primary" disabled={loading} onClick={() => setInitOpen(true)}><Plus size={15}/>New run</button></div>}
    </section>
    <StepInspector key={run?.id} active={active} step={selected} events={events} tab={tab} onTabChange={setTab} busy={busy} streaming={!!streamId} onApprove={() => { void mutateStep('approve').catch(() => {}); }} onFix={reason => mutateStep('fix', reason)} onRerun={() => void rerun()}/>
    <div className="synod-announcement" role="status" aria-live="polite">{notice && <div className="synod-toast"><Check size={15}/>{notice}</div>}</div>
    <dialog ref={runSwitcherDialog} className="synod-dialog compact-run-dialog" aria-labelledby="run-switcher-title" onCancel={() => setRunSwitcherOpen(false)} onClick={event => { if (event.target === event.currentTarget) setRunSwitcherOpen(false); }}><div className="dialog-heading"><h2 id="run-switcher-title">Workspace runs</h2><button className="synod-icon-button" aria-label="Close workflow runs" onClick={() => setRunSwitcherOpen(false)}><X size={18}/></button></div><label className="run-search"><Search size={15}/><input ref={compactSearch} aria-label="Search workspace runs" placeholder="Search runs…" value={filter} onChange={event => setFilter(event.target.value)}/></label><nav className="compact-run-list" aria-label="Choose a workflow run">{filteredRuns.map(item => <button key={item.id} className="synod-run-card" data-active={item.id === run?.id} disabled={busy || !!streamId} onClick={() => { setRunSwitcherOpen(false); void selectRun(item.id); }}><span className="run-card-title">{item.goal}</span><span className="run-card-bottom">{item.approved_steps}/{item.total_steps} approved</span></button>)}{!filteredRuns.length && <p className="run-list-empty">No matching runs. Try a different search.</p>}</nav></dialog>
    <dialog ref={initDialog} className="synod-dialog" onCancel={() => setInitOpen(false)} onClick={event => { if (event.target === event.currentTarget) setInitOpen(false); }} aria-labelledby="new-run-title"><form onSubmit={event => void createRun(event)}><div className="dialog-heading"><div><span className="dialog-symbol"><Workflow size={21}/></span><h2 id="new-run-title">Start something together.</h2><p>A clear goal. The right agents. Your approval.</p></div><button className="synod-icon-button" type="button" aria-label="Close new run" onClick={() => setInitOpen(false)}><X size={18}/></button></div>
      <label htmlFor="new-run-goal">What are we working on?</label><textarea ref={initGoalInput} id="new-run-goal" required placeholder="Describe your engineering goal…" value={goal} onChange={event => setGoal(event.target.value)} rows={3}/>
      <label htmlFor="new-run-repo">Workspace</label><div className="repo-input"><input id="new-run-repo" placeholder="~/Desktop/synod" value={repo} onChange={event => setRepo(event.target.value)}/>{window.electronAPI?.openProjectFolder && <button type="button" className="synod-icon-button" aria-label="Choose workspace folder" onClick={() => { void window.electronAPI.openProjectFolder().then(path => { if (path) setRepo(path); }).catch(err => setError(String(err))); }}><Folder size={16}/></button>}</div>
      <div className="new-run-agents">{([{ label: 'Planner', value: planRunner, change: setPlanRunner }, { label: 'Implementer', value: runner, change: setRunner }, { label: 'Verifier', value: verifyRunner, change: setVerifyRunner }]).map(field => <label key={field.label}>{field.label}<select value={field.value} onChange={event => field.change(event.target.value as SynodCliRunner)}><option value="claude">Claude</option><option value="codex">Codex</option></select></label>)}</div>
      <div className="new-run-options"><label>Parallel agents<select value={concurrency} onChange={event => setConcurrency(Number(event.target.value))}><option value="1">1 agent</option><option value="2">2 agents</option><option value="3">3 agents</option><option value="4">4 agents</option></select></label><label>Verification command<input value={verifyCommand} onChange={event => setVerifyCommand(event.target.value)} placeholder="npm test"/></label></div>
      {error && <p className="dialog-error" role="alert">{error}</p>}<div className="dialog-footer"><span>{preview ? 'Runs in this interactive preview are simulated.' : 'Runs execute in your local workspace.'}</span><button type="submit" className="synod-button synod-primary" disabled={busy || !goal.trim() || !!streamId}><Plus size={15}/>{busy ? 'Creating…' : 'Create run'}</button></div></form></dialog>
    <dialog ref={helpDialog} className="synod-dialog shortcut-dialog" onCancel={() => setHelpOpen(false)} onClick={event => { if (event.target === event.currentTarget) setHelpOpen(false); }} aria-labelledby="shortcuts-title"><div className="dialog-heading"><div><h2 id="shortcuts-title">A little less clicking.</h2><p>Your workspace, at your fingertips.</p></div><button className="synod-icon-button" aria-label="Close keyboard shortcuts" onClick={() => setHelpOpen(false)}><X size={18}/></button></div>{[['New run', '⌘ / Ctrl + N'], ['Search runs', '⌘ / Ctrl + K'], ['Run ready batch', '⌘ / Ctrl + R'], ['Approve selected step', '⌘ / Ctrl + Enter'], ['Fix selected step', 'F'], ['Re-run selected step', 'R'], ['Close dialog or fix', 'Esc']].map(([label, key]) => <div className="shortcut-row" key={label}><span>{label}</span><kbd>{key}</kbd></div>)}</dialog>
  </main>;
}
