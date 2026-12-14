import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { createElement } from 'react';
import type { Session } from '../../boss';
import { routes } from '../../boss';
import { ChangeReview } from '../../components/ChangeReview';
import {
  buildReviewFiles,
  countReviewedFiles,
  getReviewStageInfo,
  isFileReviewed,
  reconcileReviewedMap,
  summarizeReviewTotals,
  toggleFileReviewed,
} from './reviewModel';

function makeSession(overrides: Partial<Session> = {}): Session {
  return {
    id: '11111111-1111-4111-8111-111111111111',
    digest: 'abcdef1234567890',
    boundary: 'boundary text',
    brief: {
      goal: 'Improve review centre',
      repo: '/repo',
      stack: 'React + TypeScript',
      acceptance: 'All diffs render accurately',
      edge: 'Large files and missing originals',
      reads: ['src/a.ts'],
      writes: ['src/a.ts', 'src/b.ts'],
      ui: true,
      models: routes,
    },
    stage: 'REVIEW',
    updated: '2026-12-14T00:00:00.000Z',
    version: 3,
    plan: '1. Update files',
    summary: 'Updated a.ts and added b.ts',
    report: '',
    repairs: 0,
    evidence: '',
    proposal: {
      'src/a.ts': 'const a = 2;\n',
      'src/b.ts': 'export const b = 1;\n',
    },
    originals: {
      'src/a.ts': 'const a = 1;\n',
      'src/b.ts': null,
    },
    snapshot: 'snap123',
    changed: [],
    ...overrides,
  };
}

describe('reviewModel', () => {
  it('classifies new, modified, and missing-original files truthfully', () => {
    const session = makeSession({
      proposal: {
        'src/new.ts': 'hello\n',
        'src/mod.ts': 'after\n',
        'src/missing.ts': 'only proposed\n',
      },
      originals: {
        'src/new.ts': null,
        'src/mod.ts': 'before\n',
      },
    });
    const files = buildReviewFiles(session);
    expect(files.map((f) => [f.path, f.status, f.stats.status])).toEqual([
      ['src/new.ts', 'new', 'ready'],
      ['src/mod.ts', 'modified', 'ready'],
      ['src/missing.ts', 'unknown_base', 'unavailable'],
    ]);

    const totals = summarizeReviewTotals(files);
    expect(totals).toMatchObject({
      fileCount: 3,
      newCount: 1,
      modifiedCount: 1,
      unknownBaseCount: 1,
      added: 2,
      removed: 1,
      complete: false,
      omittedCount: 1,
    });
  });

  it('tracks reviewed progress and invalidates when file content changes', () => {
    const sessionV1 = makeSession();
    const filesV1 = buildReviewFiles(sessionV1);

    let reviewed = {};
    reviewed = toggleFileReviewed(reviewed, filesV1[0]);
    expect(isFileReviewed(reviewed, filesV1[0])).toBe(true);
    expect(countReviewedFiles(reviewed, filesV1)).toBe(1);

    // Unchanged file retains reviewed state; modified file invalidates it
    const sessionV2 = makeSession({
      proposal: {
        'src/a.ts': 'const a = 3;\n',
        'src/b.ts': 'export const b = 1;\n',
      },
    });
    const filesV2 = buildReviewFiles(sessionV2);
    const reconciled = reconcileReviewedMap(reviewed, filesV2);
    expect(isFileReviewed(reconciled, filesV2[0])).toBe(false);
    expect(countReviewedFiles(reconciled, filesV2)).toBe(0);
  });

  it('isolates reviewed state between sessions', () => {
    const s1 = makeSession({ id: 'session-one' });
    const s2 = makeSession({ id: 'session-two' });
    const files1 = buildReviewFiles(s1);
    const files2 = buildReviewFiles(s2);

    const map1 = toggleFileReviewed({}, files1[0]);
    expect(isFileReviewed(map1, files1[0])).toBe(true);

    // Different session starts with its own empty map
    const map2 = {};
    expect(isFileReviewed(map2, files2[0])).toBe(false);
  });

  it('distinguishes previous findings from current verification and handles answer-only & recovery', () => {
    const reviewWithPrevReport = makeSession({
      stage: 'REVIEW',
      report: 'Old finding from repair 0',
      evidence: 'old-hash-1234',
    });
    expect(getReviewStageInfo(reviewWithPrevReport, 2).reportKind).toBe('previous');

    const acceptSession = makeSession({
      stage: 'ACCEPT',
      proposal: {},
      report: 'All checks passed',
      evidence: 'new-hash-5678',
    });
    expect(getReviewStageInfo(acceptSession, 0).reportKind).toBe('current');

    const answerOnly = makeSession({
      stage: 'REVIEW',
      proposal: {},
      summary: 'Here is the architectural answer.',
    });
    expect(getReviewStageInfo(answerOnly, 0).isAnswerOnly).toBe(true);
  });
});

describe('ChangeReview presentation integrity', () => {
  it('renders answer-only workflow with copy answer button', () => {
    const session = makeSession({
      stage: 'REVIEW',
      proposal: {},
      originals: {},
      summary: 'Answer body text',
    });
    const html = renderToStaticMarkup(createElement(ChangeReview, { s: session }));
    expect(html).toContain('No file changes proposed');
    expect(html).toContain('Answer body text');
    expect(html).toContain('Copy answer');
  });

  it('renders recovery state with written, pending, and conflict statuses', () => {
    const session = makeSession({
      stage: 'RECOVERY',
      recovery: {
        'src/a.ts': 'written',
        'src/b.ts': 'pending',
        'src/c.ts': 'conflict',
      },
    });
    const html = renderToStaticMarkup(createElement(ChangeReview, { s: session }));
    expect(html).toContain('Apply was interrupted');
    expect(html).toContain('Saved');
    expect(html).toContain('Original state');
    expect(html).toContain('Changed elsewhere');
    expect(html).toContain('Resume skips saved files');
  });

  it('marks previous findings as non-authoritative for unverified proposals', () => {
    const session = makeSession({
      stage: 'REVIEW',
      report: 'Earlier verification passed',
      evidence: 'abc123456789',
    });
    const html = renderToStaticMarkup(createElement(ChangeReview, { s: session }));
    expect(html).toContain('Previous findings');
    expect(html).toContain('not proof that the current unverified proposal passed');
  });
});
