import { expect, it } from 'vitest';
import { diffBlocks } from './diffBlocks';

it('groups adjacent tints, excludes file headers from counts and preserves whitespace', () => {
  const lines = ['diff --git a/f b/f', '--- a/f', '+++ b/f', '@@ -1,2 +1,2 @@', '-old', '+new ', '+more', ' context', ''];
  const { blocks, added, removed } = diffBlocks(lines.join('\r\n') + '\r\n');
  expect(blocks.map(block => block.tone)).toEqual(['file', 'hunk', 'remove', 'add', 'context']);
  expect(blocks.flatMap(block => block.lines)).toEqual(lines);
  expect([added, removed]).toEqual([2, 1]);
});

it('handles empty diffs and 3,000 consecutive additions', () => {
  expect(diffBlocks('')).toEqual({ blocks: [], added: 0, removed: 0 });
  const { blocks, added } = diffBlocks('+line\n'.repeat(3000));
  expect(blocks).toHaveLength(1);
  expect(blocks[0].lines).toHaveLength(3000);
  expect(added).toBe(3000);
});
