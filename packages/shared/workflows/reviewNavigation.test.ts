import { describe, expect, it } from 'vitest';
import type { ReviewFileEntry } from './reviewModel';
import {
  filterReviewFiles,
  groupReviewFilesByDirectory,
  resolveSelectedPath,
  stepFileSelection,
} from './reviewNavigation';

function makeFile(path: string, fp = 'fp'): ReviewFileEntry {
  const idx = path.lastIndexOf('/');
  return {
    path,
    directory: idx === -1 ? '' : path.slice(0, idx),
    name: idx === -1 ? path : path.slice(idx + 1),
    status: 'modified',
    before: 'a\n',
    after: 'b\n',
    fingerprint: fp,
    stats: { status: 'ready', added: 1, removed: 1, identical: false },
  };
}

describe('reviewNavigation', () => {
  const files = [
    makeFile('README.md', 'fp1'),
    makeFile('src/components/review/ReviewHeader.tsx', 'fp2'),
    makeFile('src/components/review/ReviewFileList.tsx', 'fp3'),
    makeFile('src/utils/reviewDiff.ts', 'fp4'),
  ];

  it('filters by query and unreviewed status', () => {
    const reviewed = { 'src/components/review/ReviewHeader.tsx': 'fp2' };

    expect(filterReviewFiles(files, 'review/', 'all', reviewed)).toHaveLength(2);
    expect(filterReviewFiles(files, '', 'unreviewed', reviewed)).toHaveLength(3);
    expect(filterReviewFiles(files, 'ReviewHeader', 'unreviewed', reviewed)).toHaveLength(0);
  });

  it('groups files by directory preserving order', () => {
    const groups = groupReviewFilesByDirectory(files);
    expect(groups.map((g) => [g.directory, g.files.length])).toEqual([
      ['', 1],
      ['src/components/review', 2],
      ['src/utils', 1],
    ]);
  });

  it('steps file selection forward and backward within bounds', () => {
    expect(stepFileSelection(files, null, 1)).toBe('README.md');
    expect(stepFileSelection(files, 'README.md', 1)).toBe('src/components/review/ReviewHeader.tsx');
    expect(stepFileSelection(files, 'README.md', -1)).toBe('README.md');
    expect(stepFileSelection(files, 'src/utils/reviewDiff.ts', 1)).toBe('src/utils/reviewDiff.ts');
    expect(stepFileSelection(files, 'src/utils/reviewDiff.ts', -1)).toBe(
      'src/components/review/ReviewFileList.tsx',
    );
  });

  it('resolves selected path when filter changes', () => {
    const visible = [files[1], files[2]];
    expect(resolveSelectedPath(visible, files, 'README.md')).toBe(
      'src/components/review/ReviewHeader.tsx',
    );
    expect(resolveSelectedPath(visible, files, 'src/components/review/ReviewFileList.tsx')).toBe(
      'src/components/review/ReviewFileList.tsx',
    );
  });
});
