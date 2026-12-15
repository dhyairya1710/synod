import { ActionButton } from './Controls';
import { moveTaskFocus } from '@synod/shared/utils/workspaceKeyboard';
import { useEffect, useState } from 'react';
import type { SynodRunSummary } from '@synod/shared/types/workflow';

interface Props {
  runs: SynodRunSummary[];
  currentId?: string;
  approvedCount: number;
  disabled: boolean;
  onSelect(id: string): void;
}

function relativeTime(date: string, now: number) {
  const mins = Math.floor((now - Date.parse(date)) / 60000);
  if (mins < 1) return 'now';
  if (mins < 60) return mins + 'm';
  if (mins < 1440) return Math.floor(mins / 60) + 'h';
  if (mins < 43200) return Math.floor(mins / 1440) + 'd';
  return new Date(date).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

export function RunList({ runs, currentId, approvedCount, disabled, onSelect }: Props) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 60000);
    return () => clearInterval(timer);
  }, []);
  const firstId = runs[0]?.id;
  const tabStop = runs.some((run) => run.id === currentId) ? currentId : firstId;
  return runs.map((run) => {
    const approved = run.id === currentId ? approvedCount : run.approved_steps;
    const state =
      run.total_steps && approved === run.total_steps ? 'approved' : run.active_status?.split(': ').at(-1);
    const status =
      state === 'approved'
        ? 'Done'
        : state === 'failed' || state === 'blocked'
          ? 'Needs attention'
          : state === 'needs_approval'
            ? 'Ready for review'
            : state === 'running'
              ? 'Running'
              : 'In progress';
    return (
      <ActionButton
        type="button"
        className="run-row"
        key={run.id}
        aria-current={run.id === currentId || undefined}
        tabIndex={run.id === tabStop ? 0 : -1}
        onKeyDown={moveTaskFocus}
        title={run.goal + ' — ' + status}
        disabled={disabled}
        onClick={() => onSelect(run.id)}
      >
        <i data-state={state} aria-hidden="true" />
        <span className="truncated">{run.goal}</span>
        <span className="sr-only">{status}</span>
        <time dateTime={run.updated_at}>{relativeTime(run.updated_at, now)}</time>
      </ActionButton>
    );
  });
}
