import type { RefObject } from 'react';
import { Check, Circle, PanelLeftClose, PanelLeftOpen, Search, X } from 'lucide-react';
import { isFileReviewed, type ReviewFileEntry } from '@synod/shared/workflows/reviewModel';
import {
  groupReviewFilesByDirectory,
  stepFileSelection,
  type ReviewFilter,
} from '@synod/shared/workflows/reviewNavigation';

type Props = {
  files: ReviewFileEntry[];
  visibleFiles: ReviewFileEntry[];
  selectedPath: string | null;
  reviewedMap: Record<string, string>;
  query: string;
  filter: ReviewFilter;
  collapsed: boolean;
  searchInputRef: RefObject<HTMLInputElement | null>;
  onSelect: (path: string, keyboardStep?: boolean) => void;
  onToggleReviewed: (file: ReviewFileEntry) => void;
  onQueryChange: (value: string) => void;
  onFilterChange: (filter: ReviewFilter) => void;
  onToggleCollapse: () => void;
};

const STATUS_SHORT: Record<ReviewFileEntry['status'], string> = {
  new: 'N',
  modified: 'M',
  unknown_base: '?',
};

const STATUS_TITLE: Record<ReviewFileEntry['status'], string> = {
  new: 'New file',
  modified: 'Modified file',
  unknown_base: 'Original unavailable',
};

export function ReviewFileList({
  files,
  visibleFiles,
  selectedPath,
  reviewedMap,
  query,
  filter,
  collapsed,
  searchInputRef,
  onSelect,
  onToggleReviewed,
  onQueryChange,
  onFilterChange,
  onToggleCollapse,
}: Props) {
  const unreviewedCount = files.filter((f) => !isFileReviewed(reviewedMap, f)).length;
  const groups = groupReviewFilesByDirectory(visibleFiles);

  if (collapsed) {
    return (
      <div className="rc-collapsed-bar">
        <button
          type="button"
          onClick={onToggleCollapse}
          aria-expanded={false}
          aria-label="Show file navigator"
          title="Show file navigator"
        >
          <PanelLeftOpen size={14} />
          Files ({visibleFiles.length})
        </button>
        {selectedPath && (
          <span className="rc-mono truncated" title={selectedPath} style={{ fontSize: 12 }}>
            {selectedPath}
          </span>
        )}
      </div>
    );
  }

  return (
    <aside className="rc-filelist" aria-label="Changed files navigator">
      <div className="rc-filelist-head">
        <span className="rc-filelist-title">
          Files ({visibleFiles.length}/{files.length})
        </span>
        <button
          type="button"
          onClick={onToggleCollapse}
          aria-expanded={true}
          aria-label="Collapse file navigator"
          title="Collapse file navigator"
          style={{ minHeight: 28, padding: '0 6px' }}
        >
          <PanelLeftClose size={14} />
        </button>
      </div>

      <div className="rc-filelist-controls">
        <div className="rc-search-wrap">
          <Search size={13} className="rc-search-icon" aria-hidden="true" />
          <input
            ref={searchInputRef}
            type="search"
            className="rc-search-input"
            value={query}
            onChange={(e) => onQueryChange(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Escape' && query) {
                e.stopPropagation();
                onQueryChange('');
              }
            }}
            placeholder="Filter files…"
            aria-label="Filter changed files"
          />
          {query && (
            <button
              type="button"
              className="rc-search-clear"
              aria-label="Clear file filter"
              onClick={() => onQueryChange('')}
            >
              <X size={12} />
            </button>
          )}
        </div>

        <div className="rc-filter-tabs" role="group" aria-label="Filter by review status">
          <button
            type="button"
            aria-pressed={filter === 'all'}
            onClick={() => onFilterChange('all')}
          >
            All ({files.length})
          </button>
          <button
            type="button"
            aria-pressed={filter === 'unreviewed'}
            onClick={() => onFilterChange('unreviewed')}
          >
            Unreviewed ({unreviewedCount})
          </button>
        </div>
      </div>

      <div
        className="rc-file-groups"
        role="listbox"
        aria-label="Changed files"
        onKeyDown={(e) => {
          if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp' && e.key !== 'Home' && e.key !== 'End') return;
          e.preventDefault();
          const next = e.key === 'Home' ? visibleFiles[0]?.path :
            e.key === 'End' ? visibleFiles.at(-1)?.path :
              stepFileSelection(visibleFiles, selectedPath, e.key === 'ArrowDown' ? 1 : -1);
          if (!next) return;
          onSelect(next, true);
          const list = e.currentTarget;
          requestAnimationFrame(() => list.querySelector<HTMLButtonElement>('.rc-file-select[aria-selected=true]')?.focus());
        }}
      >
        {visibleFiles.length === 0 ? (
          <div className="rc-empty-list">
            {query ? (
              <>
                <span>No files match &ldquo;{query}&rdquo;</span>
                <button type="button" onClick={() => onQueryChange('')}>
                  Clear search
                </button>
              </>
            ) : filter === 'unreviewed' ? (
              <>
                <span>All {files.length} files have been reviewed.</span>
                <button type="button" onClick={() => onFilterChange('all')}>
                  Show all files
                </button>
              </>
            ) : (
              <span>No proposed file changes.</span>
            )}
          </div>
        ) : (
          groups.map((group) => (
            <div key={group.directory || '__root__'}>
              {group.directory && (
                <div className="rc-dir-label rc-mono" title={group.directory}>
                  {group.directory}/
                </div>
              )}
              <div className="rc-dir-items">
                {group.files.map((file) => {
                  const selected = file.path === selectedPath;
                  const reviewed = isFileReviewed(reviewedMap, file);
                  return (
                    <div
                      key={file.path}
                      className="rc-file-row"
                      data-selected={selected}
                    >
                      <button
                        type="button"
                        role="option"
                        tabIndex={selected ? 0 : -1}
                        aria-selected={selected}
                        className="rc-file-select"
                        title={file.path}
                        onClick={() => onSelect(file.path)}
                      >
                        <span
                          className="rc-file-badge"
                          data-status={file.status}
                          title={STATUS_TITLE[file.status]}
                          aria-label={STATUS_TITLE[file.status]}
                        >
                          {STATUS_SHORT[file.status]}
                        </span>
                        <span className="rc-file-name rc-mono">{file.name}</span>
                        {file.stats.status === 'ready' ? (
                          <span className="rc-file-delta rc-mono">
                            {file.stats.added > 0 && (
                              <span className="rc-stat-add">+{file.stats.added}</span>
                            )}
                            {file.stats.removed > 0 && (
                              <span className="rc-stat-rem">−{file.stats.removed}</span>
                            )}
                          </span>
                        ) : (
                          <span className="rc-file-delta rc-stat-muted">
                            {file.stats.status === 'large' ? 'Large' : 'No base'}
                          </span>
                        )}
                      </button>

                      <button
                        type="button"
                        className="rc-file-check"
                        aria-pressed={reviewed}
                        aria-label={
                          reviewed
                            ? `Mark ${file.path} as unreviewed`
                            : `Mark ${file.path} as reviewed`
                        }
                        title={reviewed ? 'Reviewed (click to unmark)' : 'Mark as reviewed'}
                        onClick={() => onToggleReviewed(file)}
                      >
                        {reviewed ? <Check size={14} /> : <Circle size={13} />}
                      </button>
                    </div>
                  );
                })}
              </div>
            </div>
          ))
        )}
      </div>
    </aside>
  );
}
