import type { Session, Stage } from './boss';
import { reviewDiff, type ReviewDiffResult } from './reviewDiff';

/** The Review Centre needs file revisions and evidence, independent of how a task was planned. */
export type ReviewSource = Pick<Session,
  'id' | 'version' | 'stage' | 'summary' | 'originals' | 'proposal' | 'report' |
  'changed' | 'checks' | 'recovery' | 'evidence'> & {
  reviewNotice?: string;
  brief: Pick<Session['brief'], 'reads' | 'writes' | 'acceptance'>;
};

export type ReviewFileStatus = 'new' | 'modified' | 'unknown_base';

export type ReviewFileStats =
  | { status: 'ready'; added: number; removed: number; identical: boolean }
  | { status: 'unavailable' }
  | { status: 'large' };

export type ReviewFileEntry = {
  path: string;
  directory: string;
  name: string;
  status: ReviewFileStatus;
  before: string | null | undefined;
  after: string;
  fingerprint: string;
  stats: ReviewFileStats;
};

export type ReviewTotals = {
  fileCount: number;
  newCount: number;
  modifiedCount: number;
  unknownBaseCount: number;
  added: number;
  removed: number;
  complete: boolean;
  omittedCount: number;
};

const STORAGE_KEY = 'synod.review.progress.v1';
const MAX_STORED_SESSIONS = 20;
const MAX_TOTAL_AUTO_DIFF_CHARS = 600_000;

/**
 * Deterministic 64-bit FNV-1a hex fingerprint over path + base presence + contents.
 * Used solely to invalidate local reading progress when file contents change;
 * never stores or leaks source text.
 */
export function fingerprintFile(
  path: string,
  before: string | null | undefined,
  after: string,
): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x811c9dc5;
  const feed = (str: string) => {
    for (let i = 0; i < str.length; i++) {
      const c = str.charCodeAt(i);
      h1 ^= c;
      h1 = Math.imul(h1, 0x01000193);
      h2 ^= c ^ (i & 0xff);
      h2 = Math.imul(h2, 0x01000193);
    }
  };
  feed(path);
  feed('\0');
  if (before === undefined) feed('U');
  else if (before === null) feed('N');
  else {
    feed('S:');
    feed(String(before.length));
    feed(':');
    feed(before);
  }
  feed('\0');
  feed(String(after.length));
  feed(':');
  feed(after);
  return (h1 >>> 0).toString(16).padStart(8, '0') + (h2 >>> 0).toString(16).padStart(8, '0');
}

function splitPath(filePath: string): { directory: string; name: string } {
  const idx = filePath.lastIndexOf('/');
  if (idx === -1) return { directory: '', name: filePath };
  return {
    directory: filePath.slice(0, idx),
    name: filePath.slice(idx + 1),
  };
}

const diffCache = new Map<string, ReviewDiffResult | null>();

export function getCachedReviewDiff(
  fingerprint: string,
  before: string | null | undefined,
  after: string,
): ReviewDiffResult | null {
  if (before === undefined) return null;
  if (diffCache.has(fingerprint)) return diffCache.get(fingerprint) ?? null;
  const result = reviewDiff(before, after);
  if (diffCache.size > 200) {
    const firstKey = diffCache.keys().next().value;
    if (firstKey !== undefined) diffCache.delete(firstKey);
  }
  diffCache.set(fingerprint, result);
  return result;
}

export function buildReviewFiles(session: ReviewSource): ReviewFileEntry[] {
  const entries = Object.entries(session.proposal);
  let totalBudget = 0;
  return entries.map(([path, rawAfter]) => {
    const after = rawAfter ?? '';
    const before = session.originals?.[path];
    const status: ReviewFileStatus =
      before === null ? 'new' : typeof before === 'string' ? 'modified' : 'unknown_base';
    const { directory, name } = splitPath(path);
    const fingerprint = fingerprintFile(path, before, after);

    let stats: ReviewFileStats;
    if (before === undefined) {
      stats = { status: 'unavailable' };
    } else {
      const charCost = (before?.length ?? 0) + after.length;
      if (totalBudget + charCost > MAX_TOTAL_AUTO_DIFF_CHARS) {
        stats = { status: 'large' };
      } else {
        totalBudget += charCost;
        const diff = getCachedReviewDiff(fingerprint, before, after);
        if (!diff) {
          stats = { status: 'large' };
        } else {
          stats = {
            status: 'ready',
            added: diff.added,
            removed: diff.removed,
            identical: diff.identical,
          };
        }
      }
    }

    return {
      path,
      directory,
      name,
      status,
      before,
      after,
      fingerprint,
      stats,
    };
  });
}

export function summarizeReviewTotals(files: ReviewFileEntry[]): ReviewTotals {
  let newCount = 0;
  let modifiedCount = 0;
  let unknownBaseCount = 0;
  let added = 0;
  let removed = 0;
  let omittedCount = 0;

  for (const file of files) {
    if (file.status === 'new') newCount++;
    else if (file.status === 'modified') modifiedCount++;
    else unknownBaseCount++;

    if (file.stats.status === 'ready') {
      added += file.stats.added;
      removed += file.stats.removed;
    } else {
      omittedCount++;
    }
  }

  return {
    fileCount: files.length,
    newCount,
    modifiedCount,
    unknownBaseCount,
    added,
    removed,
    complete: omittedCount === 0,
    omittedCount,
  };
}

type PersistedSessions = Record<string, Record<string, string>>;

function readStorage(): PersistedSessions {
  try {
    if (typeof sessionStorage === 'undefined') return {};
    const raw = sessionStorage.getItem(STORAGE_KEY);
    if (!raw) return {};
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    return parsed as PersistedSessions;
  } catch {
    return {};
  }
}

function writeStorage(data: PersistedSessions): void {
  try {
    if (typeof sessionStorage === 'undefined') return;
    const keys = Object.keys(data);
    if (keys.length > MAX_STORED_SESSIONS) {
      const trimmed: PersistedSessions = {};
      for (const k of keys.slice(keys.length - MAX_STORED_SESSIONS)) {
        trimmed[k] = data[k];
      }
      sessionStorage.setItem(STORAGE_KEY, JSON.stringify(trimmed));
      return;
    }
    sessionStorage.setItem(STORAGE_KEY, JSON.stringify(data));
  } catch {
    // Ignore storage quota or private-mode restrictions.
  }
}

export function readReviewedMap(sessionId: string): Record<string, string> {
  const all = readStorage();
  const entry = all[sessionId];
  if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return {};
  const clean: Record<string, string> = {};
  for (const [k, v] of Object.entries(entry)) {
    if (typeof v === 'string') clean[k] = v;
  }
  return clean;
}

export function writeReviewedMap(sessionId: string, map: Record<string, string>): void {
  const all = readStorage();
  if (Object.keys(map).length === 0) {
    delete all[sessionId];
  } else {
    delete all[sessionId];
    all[sessionId] = map;
  }
  writeStorage(all);
}

export function reconcileReviewedMap(
  map: Record<string, string>,
  files: ReviewFileEntry[],
): Record<string, string> {
  const next: Record<string, string> = {};
  const byPath = new Map(files.map((f) => [f.path, f]));
  for (const [path, fp] of Object.entries(map)) {
    const file = byPath.get(path);
    if (file && file.fingerprint === fp) {
      next[path] = fp;
    }
  }
  return next;
}

export function isFileReviewed(map: Record<string, string>, file: ReviewFileEntry): boolean {
  return map[file.path] === file.fingerprint;
}

export function toggleFileReviewed(
  map: Record<string, string>,
  file: ReviewFileEntry,
): Record<string, string> {
  const next = { ...map };
  if (next[file.path] === file.fingerprint) {
    delete next[file.path];
  } else {
    next[file.path] = file.fingerprint;
  }
  return next;
}

export function countReviewedFiles(
  map: Record<string, string>,
  files: ReviewFileEntry[],
): number {
  let count = 0;
  for (const file of files) {
    if (isFileReviewed(map, file)) count++;
  }
  return count;
}

export type ReviewStageInfo = {
  label: string;
  tone: 'neutral' | 'accent' | 'warning' | 'success' | 'error' | 'running';
  isReviewing: boolean;
  isRecovery: boolean;
  isAnswerOnly: boolean;
  reportKind: 'none' | 'previous' | 'current';
};

const STAGE_LABELS: Record<Stage, string> = {
  WAIT_APPROVAL: 'Awaiting approval',
  PLAN: 'Planning',
  BUILD: 'Building',
  REVIEW: 'Ready for review',
  RECOVERY: 'Recovery required',
  VERIFY: 'Verification incomplete',
  ACCEPT: 'Verified · Ready to accept',
  DONE: 'Completed',
  BLOCKED: 'Blocked',
  CANCELLED: 'Cancelled',
};

const STAGE_TONES: Record<Stage, ReviewStageInfo['tone']> = {
  WAIT_APPROVAL: 'neutral',
  PLAN: 'running',
  BUILD: 'running',
  REVIEW: 'accent',
  RECOVERY: 'warning',
  VERIFY: 'warning',
  ACCEPT: 'success',
  DONE: 'success',
  BLOCKED: 'error',
  CANCELLED: 'neutral',
};

export function getReviewStageInfo(session: ReviewSource, fileCount: number): ReviewStageInfo {
  const isReviewing = session.stage === 'REVIEW' || session.stage === 'RECOVERY';
  const isRecovery = session.stage === 'RECOVERY';
  const isAnswerOnly = isReviewing && fileCount === 0;
  const reportKind = !session.report
    ? 'none'
    : ['BUILD', 'REVIEW', 'RECOVERY'].includes(session.stage)
      ? 'previous'
      : 'current';

  return {
    label: session.reviewNotice ?? (isAnswerOnly ? 'Answer review' : STAGE_LABELS[session.stage]),
    tone: session.reviewNotice ? 'warning' : STAGE_TONES[session.stage],
    isReviewing,
    isRecovery,
    isAnswerOnly,
    reportKind,
  };
}
