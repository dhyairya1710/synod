import { SourceCode } from '../chat/SourceCode';
import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  Copy,
  FilePenLine,
  FilePlus2,
  FileQuestion,
  UnfoldVertical,
  WrapText,
} from 'lucide-react';
import {
  buildSplitRows,
  expandDiffGaps,
  findHunkIndices,
  type ReviewLine,
} from '@synod/shared/workflows/reviewDiff';
import { getCachedReviewDiff, type ReviewFileEntry } from '@synod/shared/workflows/reviewModel';

const PAGE_SIZE = 150;

type ViewMode = 'unified' | 'split' | 'original' | 'proposed';

type Props = {
  file: ReviewFileEntry;
  isReviewed: boolean;
  canSplit: boolean;
  onToggleReviewed: () => void;
  onDirectory?: (prefix: string) => void;
};

function splitRawLines(text: string): string[] {
  if (!text) return [];
  const lines = text.split('\n');
  if (text.endsWith('\n')) lines.pop();
  return lines;
}

export function ReviewDiffViewer({ file, isReviewed, canSplit, onToggleReviewed, onDirectory }: Props) {
  const diff = useMemo(
    () => getCachedReviewDiff(file.fingerprint, file.before, file.after),
    [file.fingerprint, file.before, file.after],
  );

  const [preferredDiff, setPreferredDiff] = useState<'auto' | 'unified' | 'split'>(() => {
    if (typeof window === 'undefined') return 'auto';
    try {
      const value = localStorage.getItem('synod.review.diff');
      if (value === 'split' || value === 'unified') return value;
    } catch { /* Session only. */ }
    return 'auto';
  });
  useEffect(() => {
    if (preferredDiff !== 'auto') {
      try { localStorage.setItem('synod.review.diff', preferredDiff); } catch { /* Session only. */ }
    }
  }, [preferredDiff]);
  const [inspectMode, setInspectMode] = useState<'diff' | 'original' | 'proposed'>(
    diff ? 'diff' : 'proposed',
  );
  const [page, setPage] = useState(0);
  const [wrap, setWrap] = useState(true);
  const [expandedGaps, setExpandedGaps] = useState<Set<number>>(() => new Set());
  const [activeHunk, setActiveHunk] = useState(0);
  const [copiedTarget, setCopiedTarget] = useState<'original' | 'proposed' | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    scrollRef.current?.scrollTo(0, 0);
    setPage(0);
    setExpandedGaps(new Set());
    setActiveHunk(0);
    setCopiedTarget(null);
    setInspectMode(diff ? 'diff' : 'proposed');
  }, [file.path, file.fingerprint, diff, file.before]);

  const effectiveMode: ViewMode =
    inspectMode === 'original' && typeof file.before === 'string'
      ? 'original'
      : inspectMode === 'proposed' || !diff
        ? 'proposed'
        : preferredDiff === 'unified'
          ? 'unified'
          : canSplit
            ? 'split'
            : 'unified';

  const expandedLines = useMemo(() => {
    if (!diff) return [];
    return expandDiffGaps(file.after, diff.lines, expandedGaps);
  }, [diff, file.after, expandedGaps]);

  const splitRows = useMemo(() => {
    if (effectiveMode !== 'split') return [];
    return buildSplitRows(expandedLines);
  }, [effectiveMode, expandedLines]);

  const rawLines = useMemo(() => {
    if (effectiveMode === 'original') return splitRawLines(file.before ?? '');
    if (effectiveMode === 'proposed') return splitRawLines(file.after);
    return [];
  }, [effectiveMode, file.before, file.after]);

  const hunkIndices = useMemo(() => {
    if (effectiveMode === 'unified') return findHunkIndices(expandedLines);
    if (effectiveMode === 'split') {
      const indices: number[] = [];
      let inHunk = false;
      for (let i = 0; i < splitRows.length; i++) {
        const row = splitRows[i];
        const isChange =
          row.kind === 'pair' &&
          (row.left.tone === 'remove' || row.right.tone === 'add');
        if (isChange && !inHunk) {
          indices.push(i);
          inHunk = true;
        } else if (!isChange) {
          inHunk = false;
        }
      }
      return indices;
    }
    return [];
  }, [effectiveMode, expandedLines, splitRows]);

  const totalItems =
    effectiveMode === 'unified'
      ? expandedLines.length
      : effectiveMode === 'split'
        ? splitRows.length
        : rawLines.length;

  const pages = Math.max(1, Math.ceil(totalItems / PAGE_SIZE));
  const safePage = Math.min(page, pages - 1);
  const startIdx = safePage * PAGE_SIZE;
  const endIdx = startIdx + PAGE_SIZE;

  const jumpToHunk = (nextHunkIndex: number) => {
    if (!hunkIndices.length) return;
    const clamped = Math.max(0, Math.min(hunkIndices.length - 1, nextHunkIndex));
    setActiveHunk(clamped);
    const targetRow = hunkIndices[clamped];
    const targetPage = Math.floor(targetRow / PAGE_SIZE);
    setPage(targetPage);
    requestAnimationFrame(() => {
      const el = scrollRef.current?.querySelector<HTMLElement>(`[data-row-index="${targetRow}"]`);
      el?.scrollIntoView({ block: 'center' });
    });
  };

  const copySource = (target: 'original' | 'proposed') => {
    const text = target === 'original' ? (file.before ?? '') : file.after;
    void navigator.clipboard.writeText(text).then(
      () => setCopiedTarget(target),
      () => setCopiedTarget(null),
    );
  };

  const expandGap = (newStart: number) => {
    setExpandedGaps((prev) => {
      const next = new Set(prev);
      next.add(newStart);
      return next;
    });
  };

  const statusIcon =
    file.status === 'new' ? (
      <FilePlus2 size={15} />
    ) : file.status === 'modified' ? (
      <FilePenLine size={15} />
    ) : (
      <FileQuestion size={15} />
    );

  const statusLabel =
    file.status === 'new'
      ? 'New file'
      : file.status === 'modified'
        ? 'Modified'
        : 'Original unavailable';

  const activeHunkRow = hunkIndices[activeHunk];

  return (
    <section className="rc-diff-pane" aria-label={`Diff viewer for ${file.path}`}>
      <div className="rc-diff-header">
        <div className="rc-diff-path-group">
          <span className="rc-file-badge" data-status={file.status}>
            {statusIcon}
            {statusLabel}
          </span>
          <nav className="rc-diff-path rc-mono" aria-label="File path" title={file.path}>
            {file.path.split('/').map((segment, index, arr) => {
              const prefix = arr.slice(0, index + 1).join('/') + '/';
              if (index === arr.length - 1) return <strong key={prefix}>{segment}</strong>;
              return <span key={prefix}>{onDirectory ?
                <button type="button" title={'Show files in ' + prefix} onClick={() => onDirectory(prefix)}>{segment}</button>
                : segment} / </span>;
            })}
          </nav>
        </div>

        <div className="rc-diff-header-actions">
          {diff && (
            <code className="rc-diff-counts" aria-label={`${diff.added} added and ${diff.removed} removed`}>
              <span className="rc-stat-add">+{diff.added}</span>{' '}
              <span className="rc-stat-rem">−{diff.removed}</span>
            </code>
          )}
          <button
            type="button"
            aria-pressed={isReviewed}
            onClick={onToggleReviewed}
            title={isReviewed ? 'Mark file as unreviewed (V)' : 'Mark file as reviewed (V)'}
          >
            <Check size={13} />
            {isReviewed ? 'Reviewed' : 'Mark reviewed'}
          </button>
        </div>
      </div>

      <div className="rc-diff-toolbar">
        <div className="rc-toolbar-group" role="group" aria-label={`View mode for ${file.path}`}>
          {diff && (
            <button
              type="button"
              aria-pressed={effectiveMode === 'unified'}
              onClick={() => {
                setPreferredDiff('unified');
                setInspectMode('diff');
                setPage(0);
                setActiveHunk(0);
                scrollRef.current?.scrollTo(0, 0);
              }}
            >
              Unified
            </button>
          )}
          {diff && canSplit && (
            <button
              type="button"
              aria-pressed={effectiveMode === 'split'}
              onClick={() => {
                setPreferredDiff('split');
                setInspectMode('diff');
                setPage(0);
                setActiveHunk(0);
                scrollRef.current?.scrollTo(0, 0);
              }}
            >
              Split
            </button>
          )}
          {typeof file.before === 'string' && (
            <button
              type="button"
              aria-pressed={effectiveMode === 'original'}
              onClick={() => {
                setInspectMode('original');
                setPage(0);
                setActiveHunk(0);
                scrollRef.current?.scrollTo(0, 0);
              }}
            >
              Original
            </button>
          )}
          <button
            type="button"
            aria-pressed={effectiveMode === 'proposed'}
            onClick={() => {
              setInspectMode('proposed');
              setPage(0);
            }}
          >
            Proposed
          </button>
        </div>

        <div className="rc-toolbar-group">
          {hunkIndices.length > 0 && (effectiveMode === 'unified' || effectiveMode === 'split') && (
            <>
              <button
                type="button"
                className="rc-btn-icon"
                aria-label="Previous change"
                title="Previous change"
                disabled={activeHunk <= 0}
                onClick={() => jumpToHunk(activeHunk - 1)}
              >
                <ChevronUp size={14} />
              </button>
              <span className="rc-mono rc-hunk-counter">
                {activeHunk + 1}/{hunkIndices.length}
              </span>
              <button
                type="button"
                className="rc-btn-icon"
                aria-label="Next change"
                title="Next change"
                disabled={activeHunk >= hunkIndices.length - 1}
                onClick={() => jumpToHunk(activeHunk + 1)}
              >
                <ChevronDown size={14} />
              </button>
            </>
          )}

          <button
            type="button"
            aria-pressed={wrap}
            aria-label="Toggle line wrap"
            title="Toggle line wrap"
            onClick={() => setWrap((w) => !w)}
          >
            <WrapText size={13} />
            Wrap
          </button>

          {typeof file.before === 'string' && (
            <button
              type="button"
              aria-label="Copy original source"
              onClick={() => copySource('original')}
              title="Copy exact original file contents"
            >
              {copiedTarget === 'original' ? <Check size={13} /> : <Copy size={13} />}
              {copiedTarget === 'original' ? 'Copied orig' : 'Copy orig'}
            </button>
          )}

          <button
            type="button"
            aria-label="Copy proposed source"
            onClick={() => copySource('proposed')}
            title="Copy exact proposed file contents"
          >
            {copiedTarget === 'proposed' ? <Check size={13} /> : <Copy size={13} />}
            {copiedTarget === 'proposed' ? 'Copied prop' : 'Copy prop'}
          </button>
        </div>
      </div>

      {!diff && (
        <div className="rc-diff-notice">
          {file.before === undefined
            ? 'Original content unavailable for this file. Showing proposed content.'
            : 'Large file or complex diff omitted to keep the UI responsive. Inspect Original or Proposed view.'}
        </div>
      )}

      {diff?.identical && (
        <div className="rc-diff-notice" data-tone="neutral">
          No content differences between original and proposed.
        </div>
      )}

      <div
        ref={scrollRef}
        className="rc-diff-scroll"
        data-wrap={wrap}
        tabIndex={0}
        role="region"
        aria-label={`Code content for ${file.path}`}
      >
        {effectiveMode === 'split' && (
          <div className="rc-split-labels" aria-hidden="true">
            <span>Original</span>
            <span>Proposed</span>
          </div>
        )}
        <div className="rc-diff-table">
          {effectiveMode === 'unified' &&
            expandedLines.slice(startIdx, endIdx).map((line: ReviewLine & { sourceGapStart?: number }, idx) => {
              const absoluteIdx = startIdx + idx;
              if (line.tone === 'gap' && line.gap) {
                return (
                  <div key={`gap-${line.gap.newStart}-${absoluteIdx}`} className="rc-gap-row">
                    <button
                      type="button"
                      className="rc-gap-btn"
                      onClick={() => expandGap(line.gap!.newStart)}
                    >
                      <UnfoldVertical size={13} />
                      Expand {line.gap.count} unchanged lines
                    </button>
                  </div>
                );
              }
              return (
                <div
                  key={absoluteIdx}
                  data-row-index={absoluteIdx}
                  data-tone={line.tone}
                  data-hunk-active={absoluteIdx === activeHunkRow}
                  className="rc-uline"
                >
                  <span className="rc-lnum">{line.oldNumber ?? ''}</span>
                  <span className="rc-lnum">{line.newNumber ?? ''}</span>
                  <span className="rc-lmark">
                    {line.tone === 'add' ? '+' : line.tone === 'remove' ? '−' : ''}
                  </span>
                  <span className="rc-uline-text"><SourceCode language={file.name} text={line.text || ' '} /></span>
                </div>
              );
            })}

          {effectiveMode === 'split' &&
            splitRows.slice(startIdx, endIdx).map((row, idx) => {
              const absoluteIdx = startIdx + idx;
              if (row.kind === 'gap') {
                return (
                  <div key={`sgap-${row.gap.newStart}-${absoluteIdx}`} className="rc-gap-row">
                    <button
                      type="button"
                      className="rc-gap-btn"
                      onClick={() => expandGap(row.gap.newStart)}
                    >
                      <UnfoldVertical size={13} />
                      Expand {row.gap.count} unchanged lines
                    </button>
                  </div>
                );
              }
              return (
                <div
                  key={absoluteIdx}
                  data-row-index={absoluteIdx}
                  data-hunk-active={absoluteIdx === activeHunkRow}
                  className="rc-srow"
                >
                  <div className="rc-scell" data-tone={row.left.tone}>
                    <span className="rc-lnum">{row.left.number ?? ''}</span>
                    <span className="rc-lmark">{row.left.tone === 'remove' ? '−' : ''}</span>
                    <span className="rc-scell-text"><SourceCode language={file.name} text={row.left.text || ' '} /></span>
                  </div>
                  <div className="rc-scell" data-tone={row.right.tone}>
                    <span className="rc-lnum">{row.right.number ?? ''}</span>
                    <span className="rc-lmark">{row.right.tone === 'add' ? '+' : ''}</span>
                    <span className="rc-scell-text"><SourceCode language={file.name} text={row.right.text || ' '} /></span>
                  </div>
                </div>
              );
            })}

          {(effectiveMode === 'original' || effectiveMode === 'proposed') &&
            (rawLines.length === 0 ? (
              <div className="rc-diff-notice" data-tone="neutral">
                Empty file (0 bytes).
              </div>
            ) : (
              rawLines.slice(startIdx, endIdx).map((text, idx) => {
                const lineNum = startIdx + idx + 1;
                return (
                  <div key={lineNum} data-tone="same" className="rc-uline rc-uline-single">
                    <span className="rc-lnum">{lineNum}</span>
                    <span className="rc-uline-text"><SourceCode language={file.name} text={text || ' '} /></span>
                  </div>
                );
              })
            ))}
        </div>
      </div>

      {pages > 1 && (
        <div className="rc-diff-footer">
          <span>
            Showing {startIdx + 1}–{Math.min(endIdx, totalItems)} of {totalItems} lines
          </span>
          <div className="rc-toolbar-group">
            <button
              type="button"
              disabled={safePage === 0}
              aria-label="Previous diff page"
              onClick={() => setPage((p) => Math.max(0, p - 1))}
            >
              <ChevronLeft size={14} />
              Prev
            </button>
            <span className="rc-mono">
              {safePage + 1} / {pages}
            </span>
            <button
              type="button"
              disabled={safePage + 1 >= pages}
              aria-label="Next diff page"
              onClick={() => setPage((p) => Math.min(pages - 1, p + 1))}
            >
              Next
              <ChevronRight size={14} />
            </button>
          </div>
        </div>
      )}
    </section>
  );
}
