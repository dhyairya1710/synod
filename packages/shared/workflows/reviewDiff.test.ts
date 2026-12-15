import { describe, expect, it } from 'vitest';
import { buildSplitRows, expandDiffGaps, findHunkIndices, reviewDiff } from './reviewDiff';

it('shows edits and unrelated deletions with line numbers', () => {
  const diff = reviewDiff('old\nkeep\ndeleted\n', 'new\nkeep\n');
  expect(diff).toMatchObject({ added: 1, removed: 2 });
  expect(diff?.lines.at(-1)).toMatchObject({ number: 3, oldNumber: 3, newNumber: null, tone: 'remove', text: 'deleted' });
});

it('folds unchanged lines and preserves final newline differences', () => {
  const context = 'line\n'.repeat(60);
  const diff = reviewDiff(context + 'last\n', context + 'last');
  expect(diff?.lines.some((l) => l.tone === 'gap')).toBe(true);
  expect(diff?.lines.at(-1)?.text).toContain('no final newline');
});

it('handles new files', () => {
  expect(reviewDiff(null, 'first\nsecond\n')).toMatchObject({ added: 2, removed: 0 });
});

describe('reviewDiff extended coverage', () => {
  it('handles empty original and empty proposed files', () => {
    const emptyIdentical = reviewDiff('', '');
    expect(emptyIdentical).toEqual({ added: 0, removed: 0, lines: [], identical: true });

    const newEmpty = reviewDiff(null, '');
    expect(newEmpty).toEqual({ added: 0, removed: 0, lines: [], identical: true });

    const cleared = reviewDiff('one\ntwo\n', '');
    expect(cleared).toMatchObject({ added: 0, removed: 2, identical: false });
  });

  it('handles identical non-empty files and folds middle context', () => {
    const content = Array.from({ length: 12 }, (_, i) => `row-${i + 1}`).join('\n') + '\n';
    const diff = reviewDiff(content, content);
    expect(diff?.identical).toBe(true);
    expect(diff?.added).toBe(0);
    expect(diff?.removed).toBe(0);
    const gap = diff?.lines.find((l) => l.tone === 'gap');
    expect(gap).toBeDefined();
    expect(gap?.gap).toEqual({ oldStart: 4, newStart: 4, count: 6 });
  });

  it('tracks accurate old and new line numbers across additions and removals', () => {
    const before = 'a\nb\nc\nd\n';
    const after = 'a\nx\ny\nc\ne\n';
    const diff = reviewDiff(before, after);
    expect(diff).not.toBeNull();
    expect(diff?.lines).toEqual([
      { tone: 'same', number: 1, oldNumber: 1, newNumber: 1, text: 'a' },
      { tone: 'remove', number: 2, oldNumber: 2, newNumber: null, text: 'b' },
      { tone: 'add', number: 2, oldNumber: null, newNumber: 2, text: 'x' },
      { tone: 'add', number: 3, oldNumber: null, newNumber: 3, text: 'y' },
      { tone: 'same', number: 4, oldNumber: 3, newNumber: 4, text: 'c' },
      { tone: 'remove', number: 4, oldNumber: 4, newNumber: null, text: 'd' },
      { tone: 'add', number: 5, oldNumber: null, newNumber: 5, text: 'e' },
    ]);
  });

  it('expands folded context gaps accurately', () => {
    const lines = Array.from({ length: 15 }, (_, i) => `line-${i + 1}`);
    const before = lines.join('\n') + '\n';
    const after = [...lines.slice(0, 14), 'line-15-edited'].join('\n') + '\n';
    const diff = reviewDiff(before, after)!;
    const gapLine = diff.lines.find((l) => l.tone === 'gap')!;
    expect(gapLine.gap).toBeDefined();

    const expanded = expandDiffGaps(after, diff.lines, new Set([gapLine.gap!.newStart]));
    expect(expanded.some((l) => l.tone === 'gap')).toBe(false);
    expect(expanded.find((l) => l.text === 'line-6')).toMatchObject({
      tone: 'same',
      oldNumber: 6,
      newNumber: 6,
    });
  });

  it('preserves unicode, tabs, CRLF, and long lines', () => {
    const longLine = 'x'.repeat(2500);
    const before = `\tconst label = "こんにちは";\r\n${longLine}\r\n`;
    const after = `\tconst label = "こんにちは 🚀";\r\n${longLine}\r\n`;
    const diff = reviewDiff(before, after)!;
    expect(diff.added).toBe(1);
    expect(diff.removed).toBe(1);
    expect(diff.lines[0].text).toContain('\tconst label = "こんにちは"; ␍');
    expect(diff.lines[1].text).toContain('🚀');
    expect(diff.lines[2].text).toBe(longLine);
  });

  it('returns null fallback for oversized files without stalling', () => {
    const huge = 'a\n'.repeat(9000);
    expect(reviewDiff('a\n', huge)).toBeNull();
    const hugeChars = 'x'.repeat(260_000);
    expect(reviewDiff('x', hugeChars)).toBeNull();
  });

  it('aligns split-view rows for unequal insertions and deletions', () => {
    const diff = reviewDiff('a\nb\nc\nd\n', 'a\nx\nd\n')!;
    const rows = buildSplitRows(diff.lines);
    expect(rows).toEqual([
      {
        kind: 'pair',
        left: { tone: 'same', number: 1, text: 'a' },
        right: { tone: 'same', number: 1, text: 'a' },
      },
      {
        kind: 'pair',
        left: { tone: 'remove', number: 2, text: 'b' },
        right: { tone: 'add', number: 2, text: 'x' },
      },
      {
        kind: 'pair',
        left: { tone: 'remove', number: 3, text: 'c' },
        right: { tone: 'empty', number: null, text: '' },
      },
      {
        kind: 'pair',
        left: { tone: 'same', number: 4, text: 'd' },
        right: { tone: 'same', number: 3, text: 'd' },
      },
    ]);
  });

  it('finds hunk start indices for change navigation', () => {
    const diff = reviewDiff('1\n2\n3\n4\n5\n', '1\n2b\n3\n4b\n5\n')!;
    expect(findHunkIndices(diff.lines)).toEqual([1, 4]);
  });
});
