import { ReviewTabs } from './ReviewTabs';
import { memo, useEffect, useMemo, useRef, useState } from 'react';
import type { KeyboardEvent as ReactKeyboardEvent } from 'react';
import type { ReviewSource } from '@synod/shared/workflows/reviewModel';
import {
  buildReviewFiles,
  countReviewedFiles,
  fingerprintFile,
  getReviewStageInfo,
  isFileReviewed,
  readReviewedMap,
  reconcileReviewedMap,
  summarizeReviewTotals,
  toggleFileReviewed,
  writeReviewedMap,
  type ReviewFileEntry,
} from '@synod/shared/workflows/reviewModel';
import {
  filterReviewFiles,
  resolveSelectedPath,
  stepFileSelection,
  type ReviewFilter,
} from '@synod/shared/workflows/reviewNavigation';
import { ReviewHeader } from './ReviewHeader';
import { ReviewFileList } from './ReviewFileList';
import { ReviewDiffViewer } from './ReviewDiffViewer';
import { ReviewEvidence } from './ReviewEvidence';
import './ReviewCentre.css';

export const FileReview = memo(function FileReview({
  name,
  before,
  after,
}: {
  name: string;
  before: string | null | undefined;
  after: string;
}) {
  const [reviewed, setReviewed] = useState(false);
  const entry = useMemo<ReviewFileEntry>(() => {
    const idx = name.lastIndexOf('/');
    const directory = idx === -1 ? '' : name.slice(0, idx);
    const shortName = idx === -1 ? name : name.slice(idx + 1);
    const status = before === null ? 'new' : typeof before === 'string' ? 'modified' : 'unknown_base';
    return {
      path: name,
      directory,
      name: shortName,
      status,
      before,
      after,
      fingerprint: fingerprintFile(name, before, after),
      stats: { status: 'unavailable' },
    };
  }, [name, before, after]);

  return (
    <div className="rc-root">
      <ReviewDiffViewer
        file={entry}
        isReviewed={reviewed}
        canSplit={false}
        onToggleReviewed={() => setReviewed((v) => !v)}
      />
    </div>
  );
});

function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable) return true;
  const tag = target.tagName;
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT';
}

export const ChangeReview = memo(function ChangeReview({ s }: { s: ReviewSource }) {
  const rootRef = useRef<HTMLDivElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const [containerWidth, setContainerWidth] = useState<number>(700);
  const [navCollapsed, setNavCollapsed] = useState(() => {
    if (typeof window === 'undefined') return false;
    try { return localStorage.getItem('synod.review.nav') === 'closed'; } catch { return false; }
  });
  const drawer = useRef<HTMLDialogElement>(null);
  const [tabs, setTabs] = useState<string[]>([]);
  const compact = containerWidth < 740;
  const collapsed = compact || navCollapsed;
  useEffect(() => {
    try { localStorage.setItem('synod.review.nav', navCollapsed ? 'closed' : 'open'); } catch { /* Session only. */ }
  }, [navCollapsed]);
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<ReviewFilter>('all');
  const [selectedPath, setSelectedPath] = useState<string | null>(null);
  const [reviewedMap, setReviewedMap] = useState<Record<string, string>>(() =>
    readReviewedMap(s.id),
  );

  useEffect(() => {
    const el = rootRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const initial = Math.round(el.clientWidth || 700);
    setContainerWidth(initial);
    let rafId = 0;
    const observer = new ResizeObserver((entries) => {
      const raw = entries[0]?.contentRect.width;
      if (typeof raw !== 'number' || raw <= 0) return;
      const rounded = Math.round(raw);
      cancelAnimationFrame(rafId);
      rafId = requestAnimationFrame(() => {
        setContainerWidth((prev) => (prev === rounded ? prev : rounded));
      });
    });
    observer.observe(el);
    return () => {
      cancelAnimationFrame(rafId);
      observer.disconnect();
    };
  }, []);

  const files = useMemo(() => buildReviewFiles(s), [s]);
  const totals = useMemo(() => summarizeReviewTotals(files), [files]);
  const stageInfo = useMemo(() => getReviewStageInfo(s, files.length), [s, files.length]);

  useEffect(() => {
    const stored = readReviewedMap(s.id);
    const reconciled = reconcileReviewedMap(stored, files);
    setReviewedMap(reconciled);
    writeReviewedMap(s.id, reconciled);
  }, [s.id, files]);

  useEffect(() => {
    setQuery('');
    setFilter('all');
  }, [s.id]);

  const visibleFiles = useMemo(
    () => filterReviewFiles(files, query, filter, reviewedMap),
    [files, query, filter, reviewedMap],
  );

  const activePath = useMemo(
    () => resolveSelectedPath(visibleFiles, files, selectedPath),
    [visibleFiles, files, selectedPath],
  );

  useEffect(() => {
    if (activePath !== selectedPath) {
      setSelectedPath(activePath);
    }
  }, [activePath, selectedPath]);

  const activeFile = useMemo(
    () => files.find((f) => f.path === activePath) ?? null,
    [files, activePath],
  );

  const reviewedCount = useMemo(
    () => countReviewedFiles(reviewedMap, files),
    [reviewedMap, files],
  );

  const handleToggleReviewed = (file: ReviewFileEntry) => {
    setReviewedMap((prev) => {
      const next = toggleFileReviewed(prev, file);
      writeReviewedMap(s.id, next);
      return next;
    });
  };

  const canSplit = collapsed ? containerWidth >= 700 : containerWidth >= 940;
  useEffect(() => {
    setTabs(previous => {
      const next = previous.filter(path => files.some(file => file.path === path));
      if (activePath && !next.includes(activePath)) next.push(activePath);
      return next;
    });
  }, [activePath, files]);

  function selectTab(path: string) {
    if (!visibleFiles.some(file => file.path === path)) {
      setFilter('all');
      setQuery('');
    }
    setSelectedPath(path);
  }
  function closeTab(path: string) {
    const remaining = tabs.filter(item => item !== path);
    if (path === activePath) selectTab(remaining[Math.min(tabs.indexOf(path), remaining.length - 1)]);
    setTabs(remaining);
  }
  function showNavigator() {
    if (compact) drawer.current?.showModal();
    else setNavCollapsed(false);
    requestAnimationFrame(() => searchInputRef.current?.focus());
  }
  function navigatorList(mini: boolean) {
    return <ReviewFileList
      files={files} visibleFiles={visibleFiles} selectedPath={activePath} reviewedMap={reviewedMap}
      query={query} filter={filter} collapsed={mini} searchInputRef={searchInputRef}
      onSelect={(path, keyboardStep) => {
        setSelectedPath(path);
        if (!keyboardStep) drawer.current?.close();
      }}
      onToggleReviewed={handleToggleReviewed} onQueryChange={setQuery} onFilterChange={setFilter}
      onToggleCollapse={() => {
        if (mini) showNavigator();
        else if (compact) drawer.current?.close();
        else setNavCollapsed(true);
      }}
    />;
  }

  const handleKeyDown = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    if (!stageInfo.isReviewing || files.length === 0 || e.nativeEvent.isComposing || e.defaultPrevented) return;
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    if (isEditableTarget(e.target)) return;

    if (e.key === 'j' || e.key === 'J') {
      e.preventDefault();
      const next = stepFileSelection(visibleFiles, activePath, 1);
      if (next) setSelectedPath(next);
    } else if (e.key === 'k' || e.key === 'K') {
      e.preventDefault();
      const prev = stepFileSelection(visibleFiles, activePath, -1);
      if (prev) setSelectedPath(prev);
    } else if (e.key === 'v' || e.key === 'V') {
      if (activeFile) {
        e.preventDefault();
        handleToggleReviewed(activeFile);
      }
    } else if (e.key === 'Escape' && (query || filter !== 'all')) {
      e.preventDefault();
      setQuery('');
      setFilter('all');
    }
  };

  return (
    <div
      ref={rootRef}
      className="rc-root"
      tabIndex={-1}
      onKeyDown={handleKeyDown}
    >
      <ReviewHeader
        session={s}
        stageInfo={stageInfo}
        totals={totals}
        reviewedCount={reviewedCount}
      />

      {stageInfo.isReviewing && files.length > 0 && (
        <div className="rc-workspace" data-collapsed={collapsed}>
          {navigatorList(collapsed)}
          {compact && <dialog className="rc-drawer" closedby="any" aria-label="Changed files" ref={drawer}>
            {navigatorList(false)}
          </dialog>}
          {activeFile && (
            <div className="rc-editor">
              <ReviewTabs active={activeFile.path} reviewed={reviewedMap} select={selectTab} close={closeTab}
                files={tabs.flatMap(path => files.filter(file => file.path === path))}/>
              <ReviewDiffViewer
                file={activeFile}
                isReviewed={isFileReviewed(reviewedMap, activeFile)}
                canSplit={canSplit}
                onDirectory={prefix => { setFilter('all'); setQuery(prefix); showNavigator(); }}
                onToggleReviewed={() => handleToggleReviewed(activeFile)}
              />
            </div>
          )}
        </div>
      )}

      <ReviewEvidence session={s} stageInfo={stageInfo} />
    </div>
  );
});
