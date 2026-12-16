import { useEffect, useRef, useState } from 'react';
import { Check, Copy, HelpCircle, X } from 'lucide-react';
import type { ReviewSource } from '@synod/shared/workflows/reviewModel';
import type { ReviewStageInfo, ReviewTotals } from '@synod/shared/workflows/reviewModel';

type Props = {
  session: ReviewSource;
  stageInfo: ReviewStageInfo;
  totals: ReviewTotals;
  reviewedCount: number;
};

export function ReviewHeader({ session, stageInfo, totals, reviewedCount }: Props) {
  const [copyLabel, setCopyLabel] = useState<'Copy answer' | 'Copied' | 'Select text to copy'>('Copy answer');
  const [showHelp, setShowHelp] = useState(false);
  const helpButtonRef = useRef<HTMLButtonElement>(null);
  const closeHelpButtonRef = useRef<HTMLButtonElement>(null);
  const editsCount = totals.fileCount;

  useEffect(() => {
    setCopyLabel('Copy answer');
  }, [session.id, session.version, session.summary]);

  useEffect(() => {
    if (!showHelp) return;
    closeHelpButtonRef.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        setShowHelp(false);
        helpButtonRef.current?.focus();
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [showHelp]);

  const pct = editsCount > 0 ? Math.round((reviewedCount / editsCount) * 100) : 0;

  return (
    <header className="rc-header">
      <div className="rc-header-top">
        <div className="rc-header-title-group">
          <span className="rc-stage-badge" data-tone={stageInfo.tone}>
            {stageInfo.label}
          </span>
          <h2 className="rc-header-title">
            {stageInfo.isReviewing
              ? editsCount > 0
                ? 'Review changes'
                : 'No file changes proposed'
              : 'Review summary'}
          </h2>

          {stageInfo.isReviewing && editsCount > 0 && (
            <div className="rc-header-metrics">
              <span>
                {editsCount} {editsCount === 1 ? 'file' : 'files'}
              </span>
              {totals.omittedCount < editsCount ? (
                <code aria-label={`${totals.added} added and ${totals.removed} removed`}>
                  <span className="rc-stat-add">+{totals.added}</span>{' '}
                  <span className="rc-stat-rem">−{totals.removed}</span>
                  {!totals.complete && (
                    <span className="rc-stat-muted">
                      {' '}
                      · {totals.omittedCount} omitted
                    </span>
                  )}
                </code>
              ) : (
                <span className="rc-stat-muted">Diff totals unavailable</span>
              )}
              <div className="rc-progress-wrap">
                <div
                  className="rc-progress-bar"
                  role="progressbar"
                  aria-label="Files reviewed"
                  aria-valuemin={0}
                  aria-valuemax={editsCount}
                  aria-valuenow={reviewedCount}
                >
                  <div className="rc-progress-fill" style={{ width: `${pct}%` }} />
                </div>
                <span>
                  {reviewedCount}/{editsCount} reviewed
                </span>
              </div>
            </div>
          )}
        </div>

        <div className="rc-header-actions">
          {stageInfo.isReviewing && (session.report || session.recovery || session.changed.length > 0) && (
            <button type="button" onClick={event => {
              const evidence = event.currentTarget.closest('.rc-root')?.querySelector<HTMLElement>('.rc-evidence-stack');
              evidence?.focus({ preventScroll: true });
              evidence?.scrollIntoView({ block: 'start' });
            }}>{session.recovery ? 'Recovery' : 'Evidence'}</button>
          )}
          {stageInfo.isReviewing && (
            <details className="rc-header-details">
              <summary>Details</summary>
              <div className="rc-header-details-body">
                {session.summary && (
                  <p className="rc-details-summary">{session.summary}</p>
                )}
                <p className="rc-acceptance">
                  {session.brief.writes.length > 0 && editsCount === 0
                    ? 'The builder returned no edits. Verify the answer only if it meets your goal. '
                    : ''}
                  Acceptance criteria · {session.brief.acceptance}
                </p>
                {editsCount > 0 && (
                  <p className="rc-scope-note">
                    Reviewed state tracks local reading progress only. Apply changes acts on the
                    complete proposed change set.
                  </p>
                )}
              </div>
            </details>
          )}
          {stageInfo.isReviewing && editsCount > 0 && (
            <button
              ref={helpButtonRef}
              type="button"
              aria-expanded={showHelp}
              aria-label="Keyboard shortcuts"
              title="Keyboard shortcuts"
              onClick={() => setShowHelp((prev) => !prev)}
            >
              <HelpCircle size={14} />
              Shortcuts
            </button>
          )}
        </div>
      </div>

      {showHelp && (
        <div className="rc-shortcut-popover" role="dialog" aria-label="Review keyboard shortcuts">
          <div className="rc-shortcut-popover-head">
            <span>Review shortcuts</span>
            <button
              ref={closeHelpButtonRef}
              type="button"
              aria-label="Close shortcuts"
              onClick={() => {
                setShowHelp(false);
                helpButtonRef.current?.focus();
              }}
            >
              <X size={14} />
            </button>
          </div>
          <ul className="rc-shortcut-list">
            <li>
              <span>Next file</span>
              <kbd>J</kbd>
            </li>
            <li>
              <span>Previous file</span>
              <kbd>K</kbd>
            </li>
            <li>
              <span>Toggle reviewed</span>
              <kbd>V</kbd>
            </li>
            <li>
              <span>Navigate file list</span>
              <kbd>↑ / ↓</kbd>
            </li>
            <li>
              <span>Dismiss search / overlay</span>
              <kbd>Esc</kbd>
            </li>
          </ul>
        </div>
      )}

      {stageInfo.isReviewing && editsCount > 0 && totals.omittedCount > 0 && (
        <div className="rc-coverage-warning" role="note">
          Incomplete coverage · {totals.omittedCount} {totals.omittedCount === 1 ? 'diff unavailable' : 'diffs unavailable'}
        </div>
      )}

      {(!stageInfo.isReviewing || editsCount === 0) && session.summary && (
        <details open={stageInfo.isReviewing || session.stage === 'DONE'} key={session.stage}>
          <summary>{stageInfo.isAnswerOnly ? 'Answer' : 'Build result'}</summary>
          <pre className="rc-evidence-pre">{session.summary}</pre>
          {editsCount === 0 && (
            <div style={{ marginTop: 8 }}>
              <button
                type="button"
                onClick={() =>
                  void navigator.clipboard.writeText(session.summary).then(
                    () => setCopyLabel('Copied'),
                    () => setCopyLabel('Select text to copy'),
                  )
                }
              >
                {copyLabel === 'Copied' ? <Check size={14} /> : <Copy size={14} />}
                {copyLabel}
              </button>
            </div>
          )}
        </details>
      )}
    </header>
  );
}
