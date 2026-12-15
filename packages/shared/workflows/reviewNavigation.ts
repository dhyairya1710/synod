import type { ReviewFileEntry } from './reviewModel';
import { isFileReviewed } from './reviewModel';

export type ReviewFilter = 'all' | 'unreviewed';

export type ReviewDirectoryGroup = {
  directory: string;
  files: ReviewFileEntry[];
};

export function filterReviewFiles(
  files: ReviewFileEntry[],
  query: string,
  filter: ReviewFilter,
  reviewedMap: Record<string, string>,
): ReviewFileEntry[] {
  const q = query.trim().toLowerCase();
  return files.filter((file) => {
    if (filter === 'unreviewed' && isFileReviewed(reviewedMap, file)) {
      return false;
    }
    if (q && !file.path.toLowerCase().includes(q)) {
      return false;
    }
    return true;
  });
}

export function groupReviewFilesByDirectory(files: ReviewFileEntry[]): ReviewDirectoryGroup[] {
  const groups: ReviewDirectoryGroup[] = [];
  const byDir = new Map<string, ReviewDirectoryGroup>();

  for (const file of files) {
    let group = byDir.get(file.directory);
    if (!group) {
      group = { directory: file.directory, files: [] };
      byDir.set(file.directory, group);
      groups.push(group);
    }
    group.files.push(file);
  }

  return groups;
}

export function stepFileSelection(
  files: ReviewFileEntry[],
  currentPath: string | null,
  delta: 1 | -1,
): string | null {
  if (!files.length) return null;
  if (!currentPath) return delta > 0 ? files[0].path : files[files.length - 1].path;
  const index = files.findIndex((file) => file.path === currentPath);
  if (index === -1) return files[0].path;
  const nextIndex = Math.max(0, Math.min(files.length - 1, index + delta));
  return files[nextIndex].path;
}

export function resolveSelectedPath(
  visibleFiles: ReviewFileEntry[],
  allFiles: ReviewFileEntry[],
  currentPath: string | null,
): string | null {
  if (currentPath && visibleFiles.some((f) => f.path === currentPath)) {
    return currentPath;
  }
  if (visibleFiles.length > 0) {
    return visibleFiles[0].path;
  }
  if (currentPath && allFiles.some((f) => f.path === currentPath)) {
    return currentPath;
  }
  return allFiles[0]?.path ?? null;
}
