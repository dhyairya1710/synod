import { useRuntime } from '@synod/shared/contracts/useRuntime';
import { ActionButton } from './Controls';
import { memo, useMemo } from 'react';
import ReactMarkdown from 'react-markdown';
import {
  ArrowRight,
  Check,
  ChevronRight,
  FileDiff,
  Play,
  RotateCcw,
  Undo2,
  CircleAlert,
  CircleDashed,
  Loader,
  MessageSquareText,
  PencilLine,
  ShieldCheck,
  ListChecks,
} from 'lucide-react';
import type { EngineEvent, SynodStepNode, SynodWorkflowRun } from '@synod/shared/types/workflow';
import { getActionAvailability } from '@synod/shared/workflows/orchestrator';
import { runnerNames, taskStep } from '@synod/shared/utils/workspaceLabels';
import { fileCount, liveText, readableAnswer } from '@synod/shared/workflows/flow';
import { StepStatusBadge } from './StepInspector';
import type { InspectorTab } from './StepInspector';

interface Props {
  run: SynodWorkflowRun;
  selected: string | null;
  events: EngineEvent[];
  dev: boolean;
  locked: boolean;
  inspect(node: SynodStepNode, tab: InspectorTab): void;
  approve(node: SynodStepNode): void;
  rerun(node: SynodStepNode): void;
  undo(node: SynodStepNode): void;
  compose(node: SynodStepNode): void;
}

const Result = memo(function Result({ text, live }: { text: string; live: boolean }) {
  const answer = useMemo(() => (live ? text : readableAnswer(text)), [live, text]);
  if (!answer) return null;
  return (
    <div className="inspector-markdown">
      <ReactMarkdown>{answer}</ReactMarkdown>
    </div>
  );
});

const Changes = memo(function Changes({ diff, open }: { diff: string; open: () => void }) {
  const files = useMemo(() => fileCount(diff), [diff]);
  return (
    <ActionButton className="changes-link" onClick={open}>
      <FileDiff size={16} />
      View changes
      {files > 0 && (
        <span>
          ({files} {files === 1 ? 'file' : 'files'})
        </span>
      )}
      <ChevronRight size={14} />
    </ActionButton>
  );
});

export function Flow({ run, selected, events, dev, locked, inspect, approve, rerun, undo, compose }: Props) {
  const { clipboardHandoff } = useRuntime();
  return (
    <div className="flow-feed">
      <h1 className="goal">{run.goal}</h1>
      <ol className="timeline">
        {run.steps.map((step) => {
          const state = step.status.state;
          const waiting = state === 'pending' || state === 'stale';
          const live = state === 'running';
          const failed = state === 'failed' || state === 'blocked';
          const Icon =
            state === 'approved'
              ? Check
              : live
                ? Loader
                : failed
                  ? CircleAlert
                  : waiting
                    ? CircleDashed
                    : step.role.kind === 'verifier'
                      ? ShieldCheck
                      : step.role.kind === 'planner'
                        ? ListChecks
                        : PencilLine;
          const text = live ? liveText(events, step.id) : waiting || state === 'ready' ? '' : step.last_output;
          const actions = getActionAvailability(run, step, locked);
          const review = state === 'needs_approval';
          const interactive = !waiting && !live;
          return (
            <li
              key={step.id}
              aria-current={step.id === selected ? 'step' : undefined}
              data-state={state}
              data-step={step.id}
              data-target={step.id === selected}
            >
              <div className="phase-mark">
                <Icon size={17} strokeWidth={1.8} />
              </div>
              <article className="flow-step">
                <header>
                  <ActionButton
                    className="phase-title"
                    onClick={() => inspect(step, 'summary')}
                    title={'Open details for ' + taskStep(step)}
                  >
                    {taskStep(step)}
                    <ChevronRight size={15} />
                  </ActionButton>
                  <StepStatusBadge status={step.status} simple={!dev ? step : undefined} />
                </header>
                {dev && (
                  <p className="developer-info">
                    {runnerNames[step.runner]} · rev {step.revision} · retries {step.retry_count}/
                    {step.max_retries}
                    {step.verify_command && <code>{step.verify_command}</code>}
                  </p>
                )}
                {text && <Result text={text} live={live} />}
                {live && !text && (
                  <p className="flow-note" role="status">
                    Working on it…
                  </p>
                )}
                {live && clipboardHandoff && step.runner === 'browser_handoff' && (
                  <p className="flow-note">
                    Paste the prompt from your clipboard into your browser, then copy the answer starting with{' '}
                    <code>SYNOD_REPLY:{step.id}</code>.
                  </p>
                )}
                {failed && 'reason' in step.status && step.status.reason.trim() !== text?.trim() && (
                  <p className="flow-note">{step.status.reason}</p>
                )}
                {step.last_diff && <Changes diff={step.last_diff} open={() => inspect(step, 'diff')} />}
                {interactive && (
                  <div className="flow-actions">
                    {review && (
                      <>
                        <ActionButton
                          className="synod-button synod-primary"
                          disabled={locked}
                          onClick={() => approve(step)}
                        >
                          Approve &amp; continue
                          <ArrowRight size={15} />
                        </ActionButton>
                        <ActionButton className="text-action" disabled={locked} onClick={() => undo(step)}>
                          <Undo2 size={15} />
                          Undo changes
                        </ActionButton>
                      </>
                    )}
                    {state === 'ready' && (
                      <ActionButton className="synod-button" disabled={locked} onClick={() => rerun(step)}>
                        <Play size={14} />
                        {step.id === 'verify' ? 'Run checks' : 'Start step'}
                      </ActionButton>
                    )}
                    {failed && actions.canFixSelectedStep && (
                      <ActionButton className="synod-button" onClick={() => rerun(step)}>
                        <RotateCcw size={15} />
                        Try again
                      </ActionButton>
                    )}
                    <ActionButton
                      className="text-action"
                      onClick={() => compose(step)}
                      aria-label={'Give feedback on ' + taskStep(step)}
                    >
                      <MessageSquareText size={15} />
                      Feedback
                    </ActionButton>
                    {dev && (
                      <ActionButton className="text-action" onClick={() => inspect(step, 'stream')}>
                        Stream
                      </ActionButton>
                    )}
                  </div>
                )}
              </article>
            </li>
          );
        })}
      </ol>
    </div>
  );
}
