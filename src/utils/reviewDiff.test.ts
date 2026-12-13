import { expect, it } from 'vitest';
import { reviewDiff } from './reviewDiff';
it('shows edits and unrelated deletions with line numbers', () => {
  const diff = reviewDiff('old\nkeep\ndeleted\n', 'new\nkeep\n');
  expect(diff).toMatchObject({ added: 1, removed: 2 });
  expect(diff?.lines.at(-1)).toMatchObject({ number: 3, tone: 'remove', text: 'deleted' });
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
