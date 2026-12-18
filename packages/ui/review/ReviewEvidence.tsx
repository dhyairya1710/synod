import type { ReviewSource } from '@synod/shared/workflows/reviewModel';
import type { ReviewStageInfo } from '@synod/shared/workflows/reviewModel';

type Props = {
  session: ReviewSource;
  stageInfo: ReviewStageInfo;
};

export function ReviewEvidence({ session, stageInfo }: Props) {
  const hasRecovery = !!session.recovery;
  const hasChanged = session.changed.length > 0;
  const isVerifyIncomplete = session.stage === 'VERIFY';
  const hasReport = !!session.report;

  if (!hasRecovery && !hasChanged && !isVerifyIncomplete && !hasReport) {
    return null;
  }

  return (
    <div className="rc-evidence-stack" tabIndex={-1} role="region" aria-label="Workflow evidence">
      {session.recovery && (
        <div className="rc-recovery-card" role="status">
          <strong>
            {session.stage === 'CANCELLED' ? 'Recovery finished' : 'Apply was interrupted'}
          </strong>
          <ul className="rc-recovery-list">
            {Object.entries(session.recovery).map(([file, status]) => (
              <li key={file}>
                <code className="rc-mono">{file}</code>
                <span className="rc-recovery-status" data-status={status}>
                  {status === 'written'
                    ? 'Saved'
                    : status === 'pending'
                      ? 'Original state'
                      : 'Changed elsewhere'}
                </span>
              </li>
            ))}
          </ul>
          {session.stage === 'RECOVERY' && (
            <p style={{ margin: 0, fontSize: 12, color: 'var(--rc-text-secondary)' }}>
              Resume skips saved files. Restore returns matching replacements to their original contents and cancels the task. New files and external edits are kept.
            </p>
          )}
        </div>
      )}

      {hasChanged && (
        <div className="rc-evidence-card">
          <span style={{ fontSize: 12, color: 'var(--rc-text-secondary)' }}>
            Saved files · <code className="rc-mono">{session.changed.join(', ')}</code>
          </span>
        </div>
      )}

      {isVerifyIncomplete && (
        <div className="rc-recovery-card" role="status">
          <strong>
            {hasChanged ? 'Changes saved. ' : ''}Verification incomplete.
          </strong>
        </div>
      )}

      {hasReport && (
        <details className="rc-evidence-card" open>
          <summary>
            {stageInfo.reportKind === 'previous' ? 'Previous findings' : 'Verification'} ·{' '}
            <code className="rc-mono">{session.evidence.slice(0, 12)}</code>
          </summary>

          {stageInfo.reportKind === 'previous' && (
            <p className="rc-evidence-warning">
              From an earlier revision — not proof that the current unverified proposal passed.
            </p>
          )}

          <p className="rc-acceptance" style={{ marginTop: 6 }}>
            Acceptance criteria · {session.brief.acceptance}
          </p>

          {session.checks && (
            <p className="rc-acceptance" style={{ marginTop: 4 }}>
              Host checks ·{' '}
              {session.checks.length
                ? session.checks.join(' · ')
                : session.brief.reads.length + session.brief.writes.length
                  ? 'File revision and content checks passed'
                  : 'No project files to check'}
            </p>
          )}

          <div style={{ marginTop: 8 }}>
            <strong style={{ fontSize: 12 }}>Reviewer&rsquo;s evidence</strong>
            <pre className="rc-evidence-pre">{session.report}</pre>
          </div>
        </details>
      )}
    </div>
  );
}
