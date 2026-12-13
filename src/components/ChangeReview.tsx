import { ActionButton } from './Controls';
import { useState, useMemo, memo } from 'react';
import { FilePlus2, FilePenLine, ChevronLeft, ChevronRight, Copy, Check } from 'lucide-react';
import { reviewDiff } from '../utils/reviewDiff';
import type { Session } from '../boss';

const pageSize = 150;
export const FileReview = memo(function FileReview({
  name,
  before,
  after,
}: {
  name: string;
  before: string | null | undefined;
  after: string;
}) {
  const diff = useMemo(() => (before === undefined ? null : reviewDiff(before, after)), [before, after]);
  const [mode, setMode] = useState<'diff' | 'original' | 'proposed'>(diff ? 'diff' : 'proposed');
  const [page, setPage] = useState(0);
  const pages = Math.ceil((diff?.lines.length ?? 0) / pageSize);
  return (
    <article className="change-card">
      <header>
        {before === null ? <FilePlus2 size={17} /> : <FilePenLine size={17} />}
        <span>{before === null ? 'Create' : 'Replace'}</span>
        <strong>{name}</strong>
        {diff && (
          <code aria-label={diff.added + ' added and ' + diff.removed + ' removed'}>
            +{diff.added} −{diff.removed}
          </code>
        )}
      </header>
      <nav aria-label={'View ' + name}>
        {diff && (
          <ActionButton aria-pressed={mode === 'diff'} onClick={() => setMode('diff')}>
            Changes
          </ActionButton>
        )}
        {typeof before === 'string' && (
          <ActionButton aria-pressed={mode === 'original'} onClick={() => setMode('original')}>
            Original
          </ActionButton>
        )}
        <ActionButton aria-pressed={mode === 'proposed'} onClick={() => setMode('proposed')}>
          Proposed
        </ActionButton>
      </nav>
      {!diff && (
        <p>
          {before === undefined
            ? 'Original unavailable for this older task.'
            : 'Large change. Compare the complete texts.'}
        </p>
      )}
      {mode === 'diff' && diff ? (
        <div className="review-lines" tabIndex={0} key={page} role="region" aria-label={'Diff for ' + name}>
          {diff.lines.slice(page * pageSize, (page + 1) * pageSize).map(({ tone, number, text }, i) => (
            <div data-tone={tone} key={i}>
              <small>{number || ''}</small>
              <b>{tone === 'add' ? '+' : tone === 'remove' ? '−' : tone === 'gap' ? '…' : ''}</b>
              <span>{text}</span>
            </div>
          ))}
        </div>
      ) : (
        <pre tabIndex={0}>{mode === 'original' ? before : after}</pre>
      )}
      {mode === 'diff' && pages > 1 && (
        <footer>
          <ActionButton disabled={!page} aria-label="Previous diff page" onClick={() => setPage(page - 1)}>
            <ChevronLeft size={16} />
          </ActionButton>
          {page + 1} / {pages}
          <ActionButton disabled={page + 1 === pages} aria-label="Next diff page" onClick={() => setPage(page + 1)}>
            <ChevronRight size={16} />
          </ActionButton>
        </footer>
      )}
    </article>
  );
});

export function ChangeReview({ s }: { s: Session }) {
  const [copy, setCopy] = useState('Copy answer');
  const edits = Object.keys(s.proposal);
  const reviewing = s.stage === 'REVIEW' || s.stage === 'RECOVERY';
  return (
    <>
      {reviewing && edits.length > 0 ? (
        <p className="build-result">{s.summary}</p>
      ) : (
        s.summary && (
          <details open={reviewing || s.stage === 'DONE'} key={s.stage}>
            <summary>{reviewing && !edits.length ? 'Answer' : 'Build result'}</summary>
            <pre>{s.summary}</pre>
            {!edits.length && (
              <ActionButton
                className="synod-button"
                onClick={() =>
                  void navigator.clipboard.writeText(s.summary).then(
                    () => setCopy('Copied'),
                    () => setCopy('Select text to copy'),
                  )
                }
              >
                {copy === 'Copied' ? <Check size={15} /> : <Copy size={15} />}
                {copy}
              </ActionButton>
            )}
          </details>
        )
      )}
      {reviewing && (
        <div className="review-heading">
          <strong>
            {edits.length
              ? edits.length + ' proposed file ' + (edits.length === 1 ? 'change' : 'changes')
              : 'No file changes proposed'}
          </strong>
          <p>
            {s.brief.writes.length && !edits.length
              ? 'The builder returned no edits. Verify the answer only if it meets your goal. '
              : ''}
            Acceptance criteria · {s.brief.acceptance}
          </p>
        </div>
      )}
      {s.recovery && (
        <div className="recovery-note" role="status">
          <strong>{s.stage === 'CANCELLED' ? 'Recovery finished' : 'Apply was interrupted'}</strong>
          {Object.entries(s.recovery).map(([file, status]) => (
            <p key={file}>
              {file} ·{' '}
              {status === 'written' ? 'Saved' : status === 'pending' ? 'Original state' : 'Changed elsewhere'}
            </p>
          ))}
          {s.stage === 'RECOVERY' && (
            <p>
              Resume skips saved files. Restore returns matching replacements to their original contents and
              cancels the task. New files and external edits are kept.
            </p>
          )}
        </div>
      )}
      {reviewing &&
        edits.map((name) => (
          <FileReview key={name} name={name} before={s.originals?.[name]} after={s.proposal[name]!} />
        ))}
      {s.changed.length > 0 && <p>Saved files · {s.changed.join(', ')}</p>}
      {s.stage === 'VERIFY' && (
        <p role="status">{s.changed.length ? 'Changes saved. ' : ''}Verification incomplete.</p>
      )}
      {s.report && (
        <details open>
          <summary>
            {['BUILD', 'REVIEW', 'RECOVERY'].includes(s.stage) ? 'Previous findings' : 'Verification'} ·{' '}
            {s.evidence.slice(0, 12)}
          </summary>
          <p>Acceptance criteria · {s.brief.acceptance}</p>
          {s.checks && (
            <p>
              Host checks ·{' '}
              {s.checks.length
                ? s.checks.join(' · ')
                : s.brief.reads.length + s.brief.writes.length
                  ? 'File revision and content checks passed'
                  : 'No project files to check'}
            </p>
          )}
          <strong>Reviewer’s evidence</strong>
          <pre>{s.report}</pre>
        </details>
      )}
    </>
  );
}
