import { useEffect, useEffectEvent, useId, useMemo, useRef, useState } from 'react';
import type { KeyboardEvent } from 'react';
import ReactMarkdown from 'react-markdown';
import { Activity, ArrowUpRight, Check, CheckCheck, ChevronDown, Circle, CircleCheck, Clipboard, Clock3, FileCode2, GitPullRequest, PanelRightClose, RotateCcw, Search, ShieldCheck, Terminal, Wrench, X } from 'lucide-react';
import type { EngineEvent, SynodStepNode, SynodStepStatus } from '../types';
import { formatShortTimestamp } from '../utils/synodOrchestrator';
import { parseAgentOutput as parseOutput } from '../utils/synodOutput';
import './StepInspector.css';

/** Interaction Thesis: The tab indicator slides and the selected step's content crossfades to preserve context.
 * The inspector frame and action dock stay fixed; opening a fix form moves only the form itself. */
export type InspectorTab = 'summary' | 'stream' | 'diff' | 'verify';
interface Props {
  active?: boolean;
  step: SynodStepNode | null;
  verification: boolean | null;
  events: EngineEvent[];
  tab: InspectorTab;
  onTabChange: (tab: InspectorTab) => void;
  busy: boolean;
  streaming: boolean;
  onApprove: () => void;
  onFix: (reason: string) => Promise<void>;
  onRerun: () => void;
  onClose?: () => void;
}

const statusLabels: Record<SynodStepStatus['state'], string> = {
  pending: 'Pending', ready: 'Ready', running: 'Running', needs_verification: 'Needs Verification',
  needs_approval: 'Needs Approval', approved: 'Approved', stale: 'Stale', blocked: 'Blocked', failed: 'Failed',
};

export function StepStatusBadge({ status, compact = false }: { status: SynodStepStatus; compact?: boolean }) {
  const exit = status.state === 'failed' ? status.reason.match(/exit(?:ed)?(?:\s+with)?(?:\s+code)?\s*[:=]?\s*(\d+)/i)?.[1] : null;
  return <span className={`synod-status synod-status-${status.state}${compact ? ' synod-status-compact' : ''}`}>
    {status.state === 'approved' ? <Check size={11} aria-hidden="true" /> : <span className="synod-status-dot" aria-hidden="true" />}
    <span>{statusLabels[status.state]}{exit ? ` · exit ${exit}` : ''}</span>
  </span>;
}

function describeEvent(event: EngineEvent): { label: string; detail: string; tone: string } {
  switch (event.type) {
    case 'step_started': return { label: 'Step started', detail: `${event.runner} · revision ${event.revision}`, tone: 'info' };
    case 'runner_chunk': {
      const parsed = parseOutput(event.text);
      return { label: event.stream === 'stderr' ? 'Runner message' : parsed.tools.length ? 'Tool completed' : 'Agent output', detail: parsed.tools[0]?.command || parsed.answer || 'Runner activity received', tone: event.stream === 'stderr' ? 'error' : 'info' };
    }
    case 'verify_shell_started': return { label: 'Verification started', detail: event.command, tone: 'info' };
    case 'verify_shell_finished': return { label: event.exit_code === 0 ? 'Verification passed' : 'Verification failed', detail: event.output.trim() || `Exit code ${event.exit_code}`, tone: event.exit_code === 0 ? 'success' : 'error' };
    case 'step_finished': return { label: 'Step finished', detail: statusLabels[event.status.state], tone: 'success' };
    case 'step_failed': return { label: 'Step failed', detail: event.error, tone: 'error' };
  }
}

function VerificationGate({ step, passed, expanded = false }: { step: SynodStepNode; passed: boolean | null; expanded?: boolean }) {
  const verified = passed !== null;
  const summary = step.last_verifier_log?.split('\n').filter(line => /tests?|\d+\s*m?s\b|passed/i.test(line)).at(-1);
  return <section className="inspector-gate" aria-label="Verification gate">
    <div className="inspector-section-heading"><span><ShieldCheck size={16} aria-hidden="true" /> Verification gate</span><span className={`inspector-gate-status ${passed ? 'is-pass' : verified ? 'is-fail' : ''}`}>{passed ? <Check size={11} /> : <Circle size={9} />}{passed ? 'PASS' : verified ? 'FAIL' : 'WAITING'}</span></div>
    <code className="inspector-verify-command">{step.verify_command || 'No verification command configured'}</code>
    <div className="inspector-gate-result">{verified ? <>{passed ? <CircleCheck size={13} /> : <X size={13} />}<span>{passed ? summary || 'Verification passed.' : step.status.state === 'failed' ? step.status.reason : 'Verification failed.'}</span></> : <><Clock3 size={13} aria-hidden="true" /><span>{step.requires_verification ? 'Runs before this step can be approved.' : 'No verification required for this step.'}</span></>}</div>
    {expanded && step.last_verifier_log && <pre className="inspector-verifier-log">{step.last_verifier_log}</pre>}
  </section>;
}

const tabs: { id: InspectorTab; label: string }[] = [{ id: 'summary', label: 'Summary' }, { id: 'stream', label: 'Stream' }, { id: 'diff', label: 'Diff' }, { id: 'verify', label: 'Verify' }];

export function StepInspector({ active = true, step, verification, events, tab, onTabChange, busy, streaming, onApprove, onFix, onRerun, onClose }: Props) {
  const [fixOpen, setFixOpen] = useState(false);
  const [fixReason, setFixReason] = useState('');
  const [fixError, setFixError] = useState('');
  const [rawStream, setRawStream] = useState(false);
  const fixInput = useRef<HTMLTextAreaElement>(null);
  const fixButton = useRef<HTMLButtonElement>(null);
  const tabButtons = useRef<(HTMLButtonElement | null)[]>([]);
  const body = useRef<HTMLDivElement>(null);
  const id = useId();
  const selectedEvents = useMemo(() => events.filter(event => event.step_id === step?.id), [events, step?.id]);
  const parsed = useMemo(() => parseOutput(step?.last_output || ''), [step?.last_output]);
  const calls = useMemo(() => {
    const all = [...parsed.tools, ...selectedEvents.flatMap(event => event.type === 'runner_chunk' ? parseOutput(event.text).tools : [])];
    return all.filter((item, index) => all.findIndex(other => other.command === item.command) === index);
  }, [parsed.tools, selectedEvents]);
  const files = useMemo(() => [...new Set(calls.flatMap(call => call.output.split('\n').filter(line => /^[\w./-]+\.(?:tsx?|jsx?|rs|json|css)$/.test(line.trim()))))].slice(0, 12), [calls]);
  const canApprove = !busy && !streaming && step?.status.state === 'needs_approval';
  const canFix = !busy && !streaming && !!step && !['pending', 'running', 'blocked'].includes(step.status.state) && step.retry_count < step.max_retries;
  const canRerun = !busy && !streaming && !!step && (step.status.state === 'ready' || canFix);

  useEffect(() => { setFixOpen(false); setFixReason(''); setFixError(''); setRawStream(false); }, [step?.id]);
  useEffect(() => { if (fixOpen) fixInput.current?.focus(); }, [fixOpen]);
  useEffect(() => {
    const pane = body.current;
    if (pane && tab === 'stream' && pane.scrollHeight - pane.scrollTop - pane.clientHeight < 180) pane.scrollTop = pane.scrollHeight;
  }, [selectedEvents.length, tab]);
  const keydown = useEffectEvent((event: globalThis.KeyboardEvent) => {
      if (!active || document.querySelector('dialog[open], [role="dialog"]')) return;
      if (event.key === 'Escape' && fixOpen) { event.preventDefault(); setFixOpen(false); fixButton.current?.focus(); return; }
      const target = event.target as HTMLElement;
      if (target?.closest('input, textarea, select, [contenteditable="true"]')) return;
      if ((event.metaKey || event.ctrlKey) && event.key === 'Enter' && canApprove) { event.preventDefault(); onApprove(); }
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      if (event.key.toLowerCase() === 'f' && canFix) { event.preventDefault(); setFixOpen(true); }
      if (event.key.toLowerCase() === 'r' && canRerun) { event.preventDefault(); onRerun(); }
    });
  useEffect(() => {
    window.addEventListener('keydown', keydown);
    return () => window.removeEventListener('keydown', keydown);
  }, []);

  function moveTab(event: KeyboardEvent<HTMLButtonElement>, current: number) {
    let next = current;
    if (event.key === 'ArrowRight') next = (current + 1) % tabs.length;
    else if (event.key === 'ArrowLeft') next = (current + tabs.length - 1) % tabs.length;
    else if (event.key === 'Home') next = 0;
    else if (event.key === 'End') next = tabs.length - 1;
    else return;
    event.preventDefault(); onTabChange(tabs[next].id); tabButtons.current[next]?.focus();
  }

  const isWaiting = step && ['pending', 'ready', 'running'].includes(step.status.state) && !parsed.answer;
  const stepTitle = step?.title?.trim() || '';
  const heading = step ? stepTitle || step.id : 'Select a step';
  const showStepId = Boolean(step && heading !== step.id);
  const diffLines = step?.last_diff?.split('\n') || [];
  const additions = diffLines.filter(line => line.startsWith('+') && !line.startsWith('+++')).length;
  const removals = diffLines.filter(line => line.startsWith('-') && !line.startsWith('---')).length;

  return <aside className="synod-inspector synod-island" aria-label="Step inspector">
    <header className="inspector-header">
      <div className="inspector-eyebrow"><span><GitPullRequest size={15} aria-hidden="true" /> Step inspector</span>{onClose && <button className="synod-icon-button inspector-close" onClick={onClose} aria-label="Close step inspector"><PanelRightClose size={15} /></button>}</div>
      <div key={step?.id || 'empty'} className="inspector-title-enter"><h2 title={step ? heading : undefined}>{heading}</h2>{step && <div className="inspector-header-meta"><StepStatusBadge status={step.status} />{showStepId && <code className="inspector-step-id">{step.id}</code>}<span className="inspector-runner"><Terminal size={12} aria-hidden="true" />{step.runner}<span className="inspector-meta-dot">·</span>rev {step.revision}</span></div>}</div>
    </header>
    <div className="inspector-tabs" role="tablist" aria-label="Step details"><span className="inspector-tab-indicator" style={{ transform: `translateX(${tabs.findIndex(item => item.id === tab) * 100}%)` }} aria-hidden="true" />{tabs.map((item, index) => <button key={item.id} ref={node => { tabButtons.current[index] = node; }} id={`${id}-${item.id}`} type="button" role="tab" aria-selected={tab === item.id} aria-controls={`${id}-panel`} tabIndex={tab === item.id ? 0 : -1} onKeyDown={event => moveTab(event, index)} onClick={() => onTabChange(item.id)}>{item.label}</button>)}</div>
    <div className="inspector-body" ref={body}>
      <div className="inspector-tab-content" key={`${step?.id}-${tab}`} id={`${id}-panel`} role="tabpanel" aria-labelledby={`${id}-${tab}`} tabIndex={0}>
        {!step ? <div className="inspector-empty"><GitPullRequest size={26} /><h3>A closer look</h3><p>Select a step on the canvas to review its output, changes, and verification.</p></div> : <>
          {tab === 'summary' && <>
            <div className="inspector-section-heading inspector-activity-heading"><span>Activity</span><span className="inspector-quiet">{step.status.state === 'running' ? 'In progress' : selectedEvents.length ? `${selectedEvents.length} events` : 'Step overview'}</span></div>
            {calls.map((call, index) => <details className="inspector-tool" key={`${call.command}-${index}`}><summary><span className="inspector-tool-icon"><Search size={15} aria-hidden="true" /></span><span className="inspector-tool-label">Ran <code>{call.command}</code><span className="inspector-tool-meta">{call.duration !== undefined ? `${(call.duration / 1000).toFixed(2)}s` : 'Command completed'}{files.length > 0 ? ` · ${files.length} files` : ''}</span></span><ChevronDown size={14} className="inspector-tool-chevron" aria-hidden="true" /></summary><pre>{call.output || 'No command output recorded.'}</pre></details>)}
            {parsed.answer ? <section className="inspector-answer"><div className="inspector-answer-heading"><span className={`inspector-agent-icon ${step.runner === 'claude_cli' ? 'is-claude' : ''}`}>{step.runner === 'browser_handoff' ? <Clipboard size={16} aria-hidden="true" /> : step.runner === 'claude_cli' ? '✳' : <span aria-hidden="true">⌘</span>}</span><span>{step.runner === 'browser_handoff' ? 'Browser (Clipboard)' : step.runner === 'claude_cli' ? 'Claude' : step.runner === 'codex_cli' ? 'Codex' : 'Agent'}<span className="inspector-answer-caption">{step.status.state === 'running' ? 'Working' : 'Summary'}</span></span><CheckCheck size={15} aria-hidden="true" /></div><div className="inspector-markdown"><ReactMarkdown>{parsed.answer}</ReactMarkdown></div></section> : <div className="inspector-empty inspector-empty-compact"><Clock3 size={24} /><h3>{isWaiting ? step.status.state === 'running' ? 'Working on this step' : step.status.state === 'ready' ? 'Ready when you are' : 'Waiting for dependencies' : 'No summary recorded'}</h3><p>{isWaiting ? step.status.state === 'pending' ? `Approve ${step.depends_on.join(' and ') || 'the preceding steps'} to unlock this step.` : step.status.state === 'running' ? 'Follow the Stream tab for live activity.' : 'Run this step to see the agent’s findings here.' : 'Open Stream to inspect the runner’s activity.'}</p></div>}
            {step.runner === 'browser_handoff' && step.status.state === 'running' && <p className="inspector-review-hint" role="status" aria-live="polite"><Clipboard size={14} aria-hidden="true" /><span>Prompt copied to clipboard — paste into Gemini, then copy the reply starting with <code>SYNOD_REPLY:{step.id}</code>.</span></p>}
            {(step.status.state === 'failed' || step.status.state === 'blocked') && <div className="inspector-error-note"><X size={15} /><div><strong>{step.status.state === 'failed' ? 'Execution stopped' : 'Step blocked'}</strong><p>{step.status.reason}</p>{canFix && <span>Request a fix or re-run this step to continue.</span>}</div></div>}
            {(step.verify_command || step.last_verifier_log || step.requires_verification) && <VerificationGate step={step} passed={verification} />}
            {step.status.state === 'needs_approval' && <p className="inspector-review-hint"><CircleCheck size={14} aria-hidden="true" /> Ready for your review. You’re in control.</p>}
          </>}
          {tab === 'stream' && <><div className="inspector-section-heading inspector-stream-heading"><span><Activity size={15} /> Live stream <span className="inspector-count">{selectedEvents.length}</span></span><button className="inspector-raw-toggle" type="button" aria-pressed={rawStream} onClick={() => setRawStream(value => !value)}>{rawStream ? 'Readable' : 'Raw NDJSON'}</button></div>{selectedEvents.length === 0 ? <div className="inspector-empty"><Activity size={25} /><h3>No events yet</h3><p>Run this step to follow its activity here.</p></div> : rawStream ? <pre className="inspector-raw-stream">{selectedEvents.map(event => JSON.stringify(event)).join('\n')}</pre> : <ol className="inspector-timeline">{selectedEvents.map((event, index) => { const description = describeEvent(event); return <li key={`${event.timestamp}-${index}`} className={`inspector-event is-${description.tone}`}><span className="inspector-event-mark" aria-hidden="true">{description.tone === 'success' ? <Check size={10} /> : description.tone === 'error' ? <X size={10} /> : <Circle size={7} />}</span><div><div className="inspector-event-header"><strong>{description.label}</strong><time dateTime={event.timestamp}>{formatShortTimestamp(event.timestamp)}</time></div><p>{description.detail}</p></div></li>; })}</ol>}<div className="inspector-stream-state" role="status">{streaming ? 'Receiving live events…' : 'All caught up'}</div></>}
          {tab === 'diff' && <><div className="inspector-section-heading"><span><FileCode2 size={15} /> Changes</span>{diffLines.length > 0 && <span className="inspector-diff-stats"><span>+{additions}</span><span>−{removals}</span></span>}</div>{step.last_diff ? <div className="inspector-diff" aria-label="Unified diff">{diffLines.map((line, index) => <div key={index} className={line.startsWith('+') && !line.startsWith('+++') ? 'is-added' : line.startsWith('-') && !line.startsWith('---') ? 'is-removed' : line.startsWith('@@') ? 'is-hunk' : line.startsWith('diff ') || line.startsWith('+++') || line.startsWith('---') ? 'is-file' : ''}><span className="inspector-diff-line-number" aria-hidden="true">{index + 1}</span><code>{line || ' '}</code></div>)}</div> : <div className="inspector-empty"><FileCode2 size={25} /><h3>No file changes</h3><p>{step.status.state === 'pending' || step.status.state === 'ready' ? 'Changes will appear after this step runs.' : 'This step has no recorded diff. Review its findings in Summary.'}</p></div>}</>}
          {tab === 'verify' && <><div className="inspector-section-heading"><span>Quality checks</span><ShieldCheck size={15} /></div><p className="inspector-tab-description">Review the verification result before approving this step.</p><VerificationGate step={step} passed={verification} expanded /><div className="inspector-verification-facts"><div><span>Revision</span><code>{step.revision}</code></div><div><span>Retries used</span><code>{step.retry_count} / {step.max_retries}</code></div><div><span>Verification required</span><span>{step.requires_verification ? 'Yes' : 'No'}</span></div></div></>}
        </>}
      </div>
    </div>
    <div className="inspector-footer">
      {fixOpen && step && <form className="inspector-fix-form" onSubmit={async event => { event.preventDefault(); if (!fixReason.trim() || !canFix) return; setFixError(''); try { await onFix(fixReason.trim()); setFixOpen(false); setFixReason(''); fixButton.current?.focus(); } catch (error) { setFixError(error instanceof Error ? error.message : String(error)); } }}><div className="inspector-section-heading"><label htmlFor={`${id}-fix`}>Request a fix</label><button className="synod-icon-button" type="button" aria-label="Close fix form" onClick={() => { setFixOpen(false); fixButton.current?.focus(); }}><X size={14} /></button></div><textarea id={`${id}-fix`} ref={fixInput} value={fixReason} onChange={event => setFixReason(event.target.value)} onKeyDown={event => { if (event.key === 'Enter' && !event.shiftKey) { event.preventDefault(); event.currentTarget.form?.requestSubmit(); } }} placeholder="Describe what to fix…" rows={3} required disabled={busy} /><div className="inspector-fix-bottom"><span>Retry {step.retry_count + 1}/{step.max_retries}</span><button className="synod-button synod-primary" type="submit" disabled={!fixReason.trim() || !canFix}>Queue Fix <ArrowUpRight size={13} /></button></div>{fixError && <p className="inspector-fix-error" role="alert">{fixError}</p>}</form>}
      <div className="inspector-action-dock"><button className="synod-button synod-primary inspector-approve" type="button" onClick={onApprove} disabled={!canApprove} title={canApprove ? 'Approve step (⌘ Enter / Ctrl Enter)' : step?.status.state === 'approved' ? 'This step is approved' : 'Available when this step needs approval'}><Check size={15} aria-hidden="true" /><span>{busy ? 'Working…' : step?.status.state === 'approved' ? 'Approved' : 'Approve Step'}</span><kbd>⌘↵</kbd></button><button ref={fixButton} className="synod-button inspector-secondary" type="button" onClick={() => setFixOpen(value => !value)} disabled={!canFix} aria-expanded={fixOpen} title="Request a fix (F)"><Wrench size={14} aria-hidden="true" /><span>Fix</span><kbd>F</kbd></button><button className="synod-button inspector-secondary" type="button" onClick={onRerun} disabled={!canRerun} title="Re-run step (R)"><RotateCcw size={14} aria-hidden="true" /><span>Re-run</span></button></div>
      <div className="inspector-footer-note"><span className="inspector-local-dot" aria-hidden="true" /> Local execution. Human approval.</div>
    </div>
  </aside>;
}
