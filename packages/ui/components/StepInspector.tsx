import { useRuntime } from '@synod/shared/contracts/useRuntime';
import { ActionButton } from './Controls';
import { memo, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { KeyboardEvent } from 'react';
import ReactMarkdown from 'react-markdown';
import {
  ChevronLeft,
  ChevronRight,
  Activity,
  Check,
  ChevronDown,
  FileDiff,
  History,
  ShieldCheck,
  Terminal,
  X,
} from 'lucide-react';
import type { EngineEvent, SynodStepNode, SynodStepStatus } from '@synod/shared/types/workflow';
import { formatShortTimestamp, formatStepStatusLabel } from '@synod/shared/workflows/orchestrator';
import { parseAgentOutput } from '@synod/shared/workflows/output';
import { diffBlocks } from '@synod/shared/workflows/diffBlocks';
import { runnerNames, taskStep } from '@synod/shared/utils/workspaceLabels';
import { statusText, simpleEvent, readableAnswer } from '@synod/shared/workflows/flow';
import './StepInspector.css';

export type InspectorTab = 'summary' | 'diff' | 'stream';
const tabs: InspectorTab[] = ['summary', 'diff', 'stream'];

interface Props {
  open: boolean;
  dev: boolean;
  step: SynodStepNode | null;

  verification: boolean | null;
  events: EngineEvent[];
  tab: InspectorTab;
  onTabChange: (tab: InspectorTab) => void;
  busy: boolean;
  streaming: boolean;
  onApprove: () => void;
  onStop: () => void;
  onRollback: () => void;
  onCompose: () => void;
  onClose: () => void;
}

export function StepStatusBadge({ status, simple }: { status: SynodStepStatus; simple?: SynodStepNode }) {
  return (
    <span className="step-status" data-status={status.state}>
      {status.state === 'approved' ? <Check size={12} aria-hidden="true" /> : <i aria-hidden="true" />}
      {simple ? statusText(simple) : formatStepStatusLabel(status)}
    </span>
  );
}

interface StreamDescription {
  title: string;
  detail: string;
  tools?: ReturnType<typeof parseAgentOutput>['tools'];
}

function describeEvent(event: EngineEvent): StreamDescription {
  switch (event.type) {
    case 'step_started':
      return { title: 'Step started', detail: `${runnerNames[event.runner]}, revision ${event.revision}` };
    case 'runner_chunk': {
      const parsed = parseAgentOutput(event.text);
      return {
        title:
          event.stream === 'stderr' ? 'Runner message' : parsed.tools.length ? 'Tool activity' : 'Agent output',
        tools: parsed.tools,
        detail: parsed.tools
          .map((tool) => tool.command)
          .concat(parsed.answer)
          .filter(Boolean)
          .join('\n'),
      };
    }
    case 'verify_shell_started':
      return { title: 'Verification started', detail: event.command };
    case 'verify_shell_finished':
      return {
        title: event.exit_code === 0 ? 'Verification passed' : 'Verification failed',
        detail: parseAgentOutput(event.output).answer || `Exit code ${event.exit_code}`,
      };
    case 'step_finished':
      return { title: 'Step finished', detail: formatStepStatusLabel(event.status) };
    case 'step_failed':
      return { title: 'Step failed', detail: event.error };
  }
}

interface StreamEntry extends StreamDescription {
  id: number;
  time: string;
}
const entries = new WeakMap<EngineEvent, StreamEntry>();
let eventSequence = 0;
// IPC events are immutable. Keep each row's identity as the bounded history drops older events.
const simpleEntries = new WeakMap<EngineEvent, StreamEntry>();
function streamEntry(event: EngineEvent, dev = true) {
  const cache = dev ? entries : simpleEntries;
  let entry = cache.get(event);
  if (!entry) {
    entry = {
      ...(dev ? describeEvent(event) : simpleEvent(event)),
      time: event.timestamp,
      id: ++eventSequence,
    };
    cache.set(event, entry);
  }
  return entry;
}

const StreamRow = memo(function StreamRow({ entry }: { entry: StreamEntry }) {
  return (
    <li>
      <header>
        <strong>{entry.title}</strong>
        <time dateTime={entry.time}>{formatShortTimestamp(entry.time)}</time>
      </header>
      {entry.detail.length > 2048 ? (
        <details className="long-event">
          <summary>
            <span className="event-excerpt">{entry.detail.slice(0, 192)}…</span>
            <span className="event-disclosure">
              <ChevronDown size={13} />
              Full output <small>{entry.detail.length.toLocaleString()} characters</small>
            </span>
          </summary>
          <pre tabIndex={0} aria-label="Full event output">
            {entry.detail}
          </pre>
        </details>
      ) : (
        <p className="max-w-prose">{entry.detail}</p>
      )}
    </li>
  );
});

const RawStreamLine = memo(function RawStreamLine({ event }: { event: EngineEvent }) {
  return (
    <span>
      {JSON.stringify(event)}
      {'\n'}
    </span>
  );
});

const Summary = memo(function Summary({
  step,
  events,
  verification,
  dev,
}: Pick<Props, 'events' | 'verification' | 'dev'> & { step: SynodStepNode }) {
  const { clipboardHandoff } = useRuntime();
  const parsed = useMemo(
    () =>
      dev
        ? parseAgentOutput(step.last_output || '')
        : { answer: readableAnswer(step.last_output || ''), tools: [] },
    [step.last_output, dev],
  );
  const calls = useMemo(() => {
    if (!dev) return [];
    const commands = [
      ...parsed.tools,
      ...events.flatMap((event) => (event.type === 'runner_chunk' ? (streamEntry(event).tools ?? []) : [])),
    ];
    return [...new Map(commands.map((call) => [call.command, call])).values()];
  }, [dev, parsed.tools, events]);
  const blocked = step.status.state === 'blocked' || step.status.state === 'failed';
  return (
    <>
      {blocked && 'reason' in step.status && <p className="inspector-error-note">{step.status.reason}</p>}
      <section className="summary-section">
        <h3>{parsed.answer ? 'Agent summary' : 'Instructions'}</h3>
        {parsed.answer || step.instructions ? (
          <div className="inspector-markdown">
            <ReactMarkdown>{parsed.answer || step.instructions}</ReactMarkdown>
          </div>
        ) : (
          <p className="inspector-prose max-w-prose">
            {step.status.state === 'pending'
              ? `Waiting for ${step.depends_on.join(', ') || 'dependencies'} to be approved.`
              : step.status.state === 'running'
                ? 'Open Stream to follow this step as it runs.'
                : step.status.state === 'ready'
                  ? 'Run this step to see the agent’s findings.'
                  : 'No summary recorded. Open Stream for runner activity.'}
          </p>
        )}
      </section>
      {clipboardHandoff && step.runner === 'browser_handoff' && step.status.state === 'running' && (
        <p className="inspector-prose max-w-prose" role="status">
          Paste the copied prompt into your browser, then copy the reply starting with{' '}
          <code>SYNOD_REPLY:{step.id}</code>.
        </p>
      )}
      {dev && calls.length > 0 && (
        <section className="summary-section">
          <h3>
            Commands <span>{calls.length}</span>
          </h3>
          {calls.map((call) => (
            <details className="tool-detail" key={call.command}>
              <summary>
                <Terminal size={14} />
                <code>{call.command}</code>
                {call.duration !== undefined && <small>{(call.duration / 1000).toFixed(2)}s</small>}
                <ChevronDown size={13} />
              </summary>
              <pre>{call.output || 'No output recorded.'}</pre>
            </details>
          ))}
        </section>
      )}
      {dev && (
        <section className="summary-section verification-section">
          <h3>
            <ShieldCheck size={15} />
            Verification
            <span className="check-result" data-passed={verification}>
              {verification === null
                ? step.requires_verification
                  ? 'Awaiting check'
                  : 'Optional'
                : verification
                  ? 'Passed'
                  : 'Failed'}
            </span>
          </h3>
          {step.verify_command && <code className="verify-command">{step.verify_command}</code>}
          {step.last_verifier_log && (
            <details className="tool-detail">
              <summary>
                Verification log
                <ChevronDown size={13} />
              </summary>
              <pre>{step.last_verifier_log}</pre>
            </details>
          )}
        </section>
      )}
    </>
  );
});

const pageSize = 150;
type DiffPosition = { page: number; top: number; left: number };
const Diff = memo(function Diff({
  diff,
  identity,
  positions,
}: {
  diff: string;
  identity: string;
  positions: Map<string, DiffPosition>;
}) {
  const { blocks, added, removed } = useMemo(() => diffBlocks(diff), [diff]);
  const file = useMemo(() => diff.match(/^\+\+\+ (?:b\/)?([^\r\n\t]+)/m)?.[1], [diff]);
  const total = useMemo(() => blocks.reduce((sum, block) => sum + block.lines.length, 0), [blocks]);
  const [selection, setSelection] = useState({ identity, page: positions.get(identity)?.page ?? 0 });
  const page = Math.max(
    0,
    Math.min(
      Math.ceil(total / pageSize) - 1,
      selection.identity === identity ? selection.page : (positions.get(identity)?.page ?? 0),
    ),
  );
  const start = page * pageSize;
  const viewer = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const element = viewer.current;
    if (!element) return;
    const saved = positions.get(identity);
    element.scrollTo(saved?.left ?? 0, saved?.top ?? 0);
  }, [identity, page, positions]);
  if (!blocks.length)
    return (
      <div className="inspector-placeholder">
        <FileDiff size={22} />
        <h3>No file changes</h3>
        <p>Recorded changes will appear here after a step modifies the workspace.</p>
      </div>
    );
  const rows = [];
  let offset = 0;
  for (const block of blocks) {
    const end = Math.min(block.lines.length, start + pageSize - offset);
    for (let i = Math.max(0, start - offset); i < end; i++) {
      rows.push(
        <span className="diff-line" data-kind={block.tone} key={offset + i}>
          <span aria-hidden="true">{offset + i + 1}</span>
          {block.lines[i] || ' '}
        </span>,
      );
    }
    offset += block.lines.length;
    if (offset >= start + pageSize) break;
  }
  function move(next: number) {
    positions.set(identity, { page: next, top: 0, left: 0 });
    setSelection({ identity, page: next });
  }
  return (
    <section className="diff-section">
      <h3>
        <FileDiff size={16} />
        <span className="diff-filename truncated" title={file}>
          {file && file !== '/dev/null' ? file : 'Unified diff'}
        </span>
        <span className="diff-totals">
          <b>+{added}</b>
          <b>−{removed}</b>
        </span>
      </h3>
      {total > pageSize && (
        <div className="diff-pages">
          <ActionButton
            className="synod-icon-button"
            aria-label="Previous diff page"
            disabled={!page}
            onClick={() => move(page - 1)}
          >
            <ChevronLeft size={16} />
          </ActionButton>
          <output>
            {start + 1}–{Math.min(start + pageSize, total)} of {total}
          </output>
          <ActionButton
            className="synod-icon-button"
            aria-label="Next diff page"
            disabled={start + pageSize >= total}
            onClick={() => move(page + 1)}
          >
            <ChevronRight size={16} />
          </ActionButton>
        </div>
      )}
      <div
        className="inspector-diff"
        ref={viewer}
        role="region"
        aria-label="Unified diff"
        tabIndex={0}
        onScroll={({ currentTarget }) =>
          positions.set(identity, { page, top: currentTarget.scrollTop, left: currentTarget.scrollLeft })
        }
      >
        <pre>{rows}</pre>
      </div>
    </section>
  );
});

export function StepInspector({
  open,
  dev,
  step,
  verification,
  events,
  tab,
  onTabChange,
  busy,
  streaming,
  onApprove,
  onStop,
  onRollback,
  onCompose,
  onClose,
}: Props) {
  const [rawMode, setRaw] = useState(false);
  const raw = dev && rawMode;
  const tabButtons = useRef<(HTMLButtonElement | null)[]>([]);
  const body = useRef<HTMLDivElement>(null);
  const follow = useRef(true);
  const id = useId();
  const selectedEvents = useMemo(
    () => (open ? events.filter((event) => event.step_id === step?.id) : []),
    [open, events, step?.id],
  );
  const readable = useMemo(
    () =>
      open && tab === 'stream' && !raw
        ? selectedEvents.map((event) => streamEntry(event, dev)).filter((row) => row.detail)
        : [],
    [open, tab, raw, dev, selectedEvents],
  );
  const idle = !busy && !streaming;
  const canApprove = idle && step?.status.state === 'needs_approval';

  const [positions] = useState(() => new Map<string, DiffPosition>());
  const [expanded] = useState(() => new Map<string, Set<number>>());
  const [scroll] = useState(() => new Map<string, { top: number; follow: boolean }>());
  const identity = JSON.stringify([step?.id, step?.revision]);
  const scrollKey = identity + tab + (tab === 'stream' && raw ? '-raw' : '');
  useLayoutEffect(() => setRaw(false), [step?.id, dev]);
  useLayoutEffect(() => {
    if (open) tabButtons.current[tabs.indexOf(tab)]?.focus({ preventScroll: true });
  }, [open, tab]);
  useLayoutEffect(() => {
    const content = body.current;
    const recordOpen = () => {
      const details = Array.from(content?.querySelectorAll('details') ?? []);
      expanded.set(scrollKey, new Set(details.flatMap((detail, index) => (detail.open ? [index] : []))));
    };
    content?.addEventListener('toggle', recordOpen, true);
    const open = expanded.get(scrollKey);
    body.current?.querySelectorAll('details').forEach((detail, index) => {
      detail.open = open?.has(index) ?? false;
    });
    const saved = scroll.get(scrollKey);
    follow.current = saved?.follow ?? true;
    if (body.current) body.current.scrollTop = saved?.top ?? 0;
    return () => content?.removeEventListener('toggle', recordOpen, true);
  }, [scrollKey, scroll, expanded, open]);
  useLayoutEffect(() => {
    if (tab === 'stream' && follow.current && body.current) body.current.scrollTop = body.current.scrollHeight;
  }, [selectedEvents, tab, raw]);
  function moveTab(event: KeyboardEvent<HTMLButtonElement>, current: number) {
    const next = {
      ArrowRight: (current + 1) % tabs.length,
      ArrowLeft: (current + tabs.length - 1) % tabs.length,
      Home: 0,
      End: tabs.length - 1,
    }[event.key];
    if (next === undefined) return;
    event.preventDefault();
    onTabChange(tabs[next]);
    tabButtons.current[next]?.focus();
  }
  if (!step || !open) return null;
  return (
    <aside className="synod-inspector synod-island" aria-label="Step inspector">
      <header className="inspector-header" data-long={taskStep(step).length > 30}>
        <div className="sheet-title">
          <h2 title={step.id}>{taskStep(step)}</h2>
          <ActionButton className="synod-icon-button inspector-close" aria-label="Close details" onClick={onClose}>
            <X size={18} />
          </ActionButton>
        </div>
        <div className="inspector-meta">
          <StepStatusBadge status={step.status} simple={dev ? undefined : step} />
          {dev && (
            <>
              <span>{runnerNames[step.runner]}</span>
              <code>
                rev {step.revision} · retries {step.retry_count}/{step.max_retries}
              </code>
            </>
          )}
        </div>
      </header>
      <div className="inspector-tabs" data-tab={tab} role="tablist" aria-label="Step details">
        {tabs.map((name, index) => (
          <ActionButton
            key={name}
            ref={(node) => {
              tabButtons.current[index] = node;
            }}
            role="tab"
            id={id + name}
            aria-selected={tab === name}
            aria-controls={id + '-panel'}
            tabIndex={tab === name ? 0 : -1}
            onKeyDown={(event) => moveTab(event, index)}
            aria-keyshortcuts={String(index + 1)}
            onClick={() => onTabChange(name)}
          >
            {{ summary: 'Output', diff: 'Changes', stream: 'Stream' }[name]}
          </ActionButton>
        ))}
      </div>
      <div
        className="inspector-body"
        ref={body}
        onScroll={(event) => {
          const pane = event.currentTarget;
          follow.current = pane.scrollHeight - pane.scrollTop - pane.clientHeight < 40;
          scroll.set(scrollKey, { top: pane.scrollTop, follow: follow.current });
        }}
      >
        <div
          className="inspector-tab-content"
          role="tabpanel"
          id={id + '-panel'}
          aria-labelledby={id + tab}
          tabIndex={0}
        >
          {tab === 'summary' && (
            <Summary dev={dev} step={step} events={selectedEvents} verification={verification} />
          )}
          {tab === 'diff' && <Diff diff={step.last_diff ?? ''} identity={identity} positions={positions} />}
          {tab === 'stream' && (
            <section className="stream-section">
              <h3>
                <Activity size={15} />
                Stream <span>{selectedEvents.length}</span>
                {dev && (
                  <ActionButton type="button" aria-pressed={raw} onClick={() => setRaw((value) => !value)}>
                    {raw ? 'Readable view' : 'Raw view'}
                  </ActionButton>
                )}
              </h3>
              {raw && selectedEvents.length ? (
                <pre className="raw-stream">
                  {selectedEvents.map((event) => (
                    <RawStreamLine key={streamEntry(event).id} event={event} />
                  ))}
                </pre>
              ) : readable.length ? (
                <ol className="event-list">
                  {readable.map((entry) => (
                    <StreamRow key={entry.id} entry={entry} />
                  ))}
                </ol>
              ) : (
                <p className="inspector-prose max-w-prose">Run this step to follow its activity here.</p>
              )}
              <p className="stream-state" role="status">
                {streaming
                  ? 'Receiving events…'
                  : selectedEvents.length
                    ? 'End of recorded events'
                    : 'Waiting for events'}
              </p>
            </section>
          )}
        </div>
      </div>
      <footer className="inspector-footer">
        {streaming && (
          <ActionButton className="synod-button" onClick={onStop} disabled={busy}>
            Stop
          </ActionButton>
        )}
        {dev && (
          <ActionButton className="synod-button" disabled={!idle} onClick={onRollback}>
            <History size={15} />
            Rollback
          </ActionButton>
        )}
        <ActionButton className="synod-button" onClick={onCompose}>
          Give feedback
        </ActionButton>
        {canApprove && (
          <ActionButton className="synod-button synod-primary" onClick={onApprove}>
            Approve &amp; continue
          </ActionButton>
        )}
      </footer>
    </aside>
  );
}
