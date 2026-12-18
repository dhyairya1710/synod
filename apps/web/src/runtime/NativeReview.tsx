import { useEffect, useState } from 'react';
import { reviewSource } from '../adapters/webWorkflows';
import type { NativeRun } from '@synod/shared/contracts/native';
import type { ReviewSource } from '@synod/shared/workflows/reviewModel';
import { Handoff } from './BossComposer';
import { ChangeReview } from '@synod/ui/review/ChangeReview';
import { ActionButton } from '@synod/ui/components/Controls';
import { projectMessage } from '../adapters/webProject';
import type { WorkflowSession } from './workflowSession';

export function NativeReview({ run, runs, busy, close }: {
  run: NativeRun;
  runs: WorkflowSession;
  busy: boolean;
  close(): void;
}) {
  const [source, setSource] = useState<ReviewSource>();
  const [error, setError] = useState('');
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let live = true;
    queueMicrotask(() => {
      if (!live) return;
      void runs.proposal(run).then(edit => { if (live) setSource(reviewSource(run, edit)); },
        reason => { if (live) setError(projectMessage(reason)); });
    });
    return () => { live = false; };
  }, [run, runs, attempt]);
  if (error) return <div role="alert" className="studio-taskbar">{error}
    <ActionButton className="synod-button" onClick={() => { setError(''); setAttempt(n => n + 1); }}>Reload proposal</ActionButton>
  </div>;
  if (!source) return <p role="status">Checking proposal revisions…</p>;
  return <>
    <div className="native-review">
      {run.team && <p>Review Centre · Proposed by {run.plan ? 'Implementer' : 'Boss AI'} · {run.model}</p>}
      <ChangeReview s={source} />
      <Handoff run={run} />
      <details><summary>Execution events · {run.model}</summary>
        <ol>{run.events.map((message, i) => <li key={i}>{message}</li>)}</ol>
      </details>
    </div>
    <footer className="studio-taskbar native-decision">
      {run.status === 'review' ? <>
        <span>{runs.canApply ? <>Replace <b>{run.path}</b> with the reviewed contents?</> :
          'Review only. This host does not support applying changes.'}</span>
        <ActionButton className="synod-button" disabled={busy}
          onClick={() => void runs.decide(run, source.evidence, 'reject')}>Reject changes</ActionButton>
        {runs.canApply && <ActionButton className="synod-button synod-primary" disabled={busy}
          onClick={() => void runs.decide(run, source.evidence, 'approve')}>Approve and apply</ActionButton>}
      </> : <>
        {run.error ? <span role="alert">{projectMessage({ code: run.error })}</span> :
          <span>Saved proposal · {run.path}</span>}
        {run.status !== 'recovery' && run.status !== 'conflict' &&
          <ActionButton className="synod-button" onClick={close}>Back to outcome</ActionButton>}
        <ActionButton className="synod-button" onClick={() => {
          const url = URL.createObjectURL(new Blob([source.originals?.[run.path] ?? ''], { type: 'text/plain' }));
          const link = document.createElement('a');
          link.href = url;
          link.download = 'synod-original.txt';
          link.click();
          setTimeout(() => URL.revokeObjectURL(url), 1000);
        }}>Download original</ActionButton>
      </>}
    </footer>
  </>;
}
