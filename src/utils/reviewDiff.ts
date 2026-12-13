import { diffLines } from 'diff';

export type ReviewLine = { tone: 'add' | 'remove' | 'same' | 'gap'; text: string; number: number };
export function reviewDiff(original: string | null, proposed: string) {
  const chunks = diffLines(original ?? '', proposed, { maxEditLength: 1800, timeout: 80 });
  if (!chunks) return null;
  let before = 1,
    after = 1,
    added = 0,
    removed = 0;
  const lines: ReviewLine[] = [];
  for (const chunk of chunks) {
    const tone = chunk.added ? 'add' : chunk.removed ? 'remove' : 'same';
    const changed = tone !== 'same';
    const values = chunk.value.split('\n');
    if (chunk.value.endsWith('\n')) values.pop();
    for (let i = 0; i < values.length; i++) {
      const number = chunk.removed ? before : after;
      if (!chunk.added) before++;
      if (!chunk.removed) after++;
      if (chunk.added) added++;
      if (chunk.removed) removed++;
      if (!changed && values.length > 7 && i >= 3 && i < values.length - 3) {
        if (i === 3) lines.push({ tone: 'gap', number: 0, text: values.length - 6 + ' unchanged lines' });
        continue;
      }
      const ending =
        changed && i === values.length - 1 && !chunk.value.endsWith('\n') ? '  ⟵ no final newline' : '';
      lines.push({ tone, number, text: values[i].replace(/\r$/, changed ? ' ␍' : '') + ending });
    }
  }
  return { added, removed, lines };
}
