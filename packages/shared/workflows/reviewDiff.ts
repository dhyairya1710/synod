import { diffLines } from 'diff';

export type ReviewGap = {
  oldStart: number;
  newStart: number;
  count: number;
};

export type ReviewLine = {
  tone: 'add' | 'remove' | 'same' | 'gap';
  text: string;
  number: number;
  oldNumber?: number | null;
  newNumber?: number | null;
  gap?: ReviewGap;
};

export type ReviewDiffResult = {
  added: number;
  removed: number;
  lines: ReviewLine[];
  identical: boolean;
};

export type SplitDiffCell = {
  tone: 'add' | 'remove' | 'same' | 'empty';
  number: number | null;
  text: string;
};

export type SplitDiffRow =
  | {
      kind: 'pair';
      left: SplitDiffCell;
      right: SplitDiffCell;
    }
  | {
      kind: 'gap';
      text: string;
      gap: ReviewGap;
      lineIndex: number;
    };

const MAX_DIFF_CHARS = 250_000;
const MAX_DIFF_LINES = 8_000;

function countLinesQuick(value: string): number {
  let count = 1;
  for (let i = 0; i < value.length; i++) {
    if (value.charCodeAt(i) === 10) {
      count++;
      if (count > MAX_DIFF_LINES) return count;
    }
  }
  return count;
}

function splitPreservingLines(value: string): string[] {
  if (!value) return [];
  const parts = value.split('\n');
  if (value.endsWith('\n')) parts.pop();
  return parts;
}

export function reviewDiff(original: string | null, proposed: string): ReviewDiffResult | null {
  const beforeText = original ?? '';
  if (
    beforeText.length > MAX_DIFF_CHARS ||
    proposed.length > MAX_DIFF_CHARS ||
    countLinesQuick(beforeText) > MAX_DIFF_LINES ||
    countLinesQuick(proposed) > MAX_DIFF_LINES
  ) {
    return null;
  }

  if (original !== null && beforeText === proposed) {
    const rawLines = splitPreservingLines(proposed);
    const lines: ReviewLine[] = [];
    for (let i = 0; i < rawLines.length; i++) {
      if (rawLines.length > 7 && i >= 3 && i < rawLines.length - 3) {
        if (i === 3) {
          const count = rawLines.length - 6;
          lines.push({
            tone: 'gap',
            number: 0,
            oldNumber: null,
            newNumber: null,
            text: `${count} unchanged lines`,
            gap: { oldStart: 4, newStart: 4, count },
          });
        }
        continue;
      }
      lines.push({
        tone: 'same',
        number: i + 1,
        oldNumber: i + 1,
        newNumber: i + 1,
        text: rawLines[i],
      });
    }
    return { added: 0, removed: 0, lines, identical: true };
  }

  const chunks = diffLines(beforeText, proposed, { maxEditLength: 1800, timeout: 80 });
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
      const oldNum = chunk.added ? null : before;
      const newNum = chunk.removed ? null : after;
      const number = chunk.removed ? before : after;
      if (!chunk.added) before++;
      if (!chunk.removed) after++;
      if (chunk.added) added++;
      if (chunk.removed) removed++;
      if (!changed && values.length > 7 && i >= 3 && i < values.length - 3) {
        if (i === 3) {
          const count = values.length - 6;
          lines.push({
            tone: 'gap',
            number: 0,
            oldNumber: null,
            newNumber: null,
            text: `${count} unchanged lines`,
            gap: { oldStart: oldNum!, newStart: newNum!, count },
          });
        }
        continue;
      }
      const ending =
        changed && i === values.length - 1 && !chunk.value.endsWith('\n') ? '  ⟵ no final newline' : '';
      lines.push({
        tone,
        number,
        oldNumber: oldNum,
        newNumber: newNum,
        text: values[i].replace(/\r$/, changed ? ' ␍' : '') + ending,
      });
    }
  }
  return { added, removed, lines, identical: added === 0 && removed === 0 };
}

export function expandDiffGaps(
  proposed: string,
  lines: ReviewLine[],
  expandedGapStarts: ReadonlySet<number>,
): Array<ReviewLine & { sourceGapStart?: number }> {
  if (!expandedGapStarts.size) {
    return lines.map((line) => (line.tone === 'gap' && line.gap ? { ...line, sourceGapStart: line.gap.newStart } : line));
  }
  const proposedLines = splitPreservingLines(proposed);
  const result: Array<ReviewLine & { sourceGapStart?: number }> = [];
  for (const line of lines) {
    if (line.tone === 'gap' && line.gap && expandedGapStarts.has(line.gap.newStart)) {
      const { oldStart, newStart, count } = line.gap;
      for (let offset = 0; offset < count; offset++) {
        const lineText = proposedLines[newStart - 1 + offset] ?? '';
        result.push({
          tone: 'same',
          number: newStart + offset,
          oldNumber: oldStart + offset,
          newNumber: newStart + offset,
          text: lineText.replace(/\r$/, ''),
        });
      }
    } else {
      result.push(
        line.tone === 'gap' && line.gap ? { ...line, sourceGapStart: line.gap.newStart } : line,
      );
    }
  }
  return result;
}

export function buildSplitRows(lines: ReviewLine[]): SplitDiffRow[] {
  const rows: SplitDiffRow[] = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (line.tone === 'gap') {
      rows.push({
        kind: 'gap',
        text: line.text,
        gap: line.gap ?? { oldStart: 0, newStart: 0, count: 0 },
        lineIndex: i,
      });
      i++;
      continue;
    }
    if (line.tone === 'same') {
      rows.push({
        kind: 'pair',
        left: { tone: 'same', number: line.oldNumber ?? line.number, text: line.text },
        right: { tone: 'same', number: line.newNumber ?? line.number, text: line.text },
      });
      i++;
      continue;
    }
    const removes: ReviewLine[] = [];
    const adds: ReviewLine[] = [];
    while (i < lines.length && lines[i].tone === 'remove') {
      removes.push(lines[i]);
      i++;
    }
    while (i < lines.length && lines[i].tone === 'add') {
      adds.push(lines[i]);
      i++;
    }
    const maxLen = Math.max(removes.length, adds.length);
    for (let k = 0; k < maxLen; k++) {
      const rem = removes[k];
      const add = adds[k];
      rows.push({
        kind: 'pair',
        left: rem
          ? { tone: 'remove', number: rem.oldNumber ?? rem.number, text: rem.text }
          : { tone: 'empty', number: null, text: '' },
        right: add
          ? { tone: 'add', number: add.newNumber ?? add.number, text: add.text }
          : { tone: 'empty', number: null, text: '' },
      });
    }
  }
  return rows;
}

export function findHunkIndices(lines: ReadonlyArray<{ tone: string }>): number[] {
  const indices: number[] = [];
  let inHunk = false;
  for (let i = 0; i < lines.length; i++) {
    const isChange = lines[i].tone === 'add' || lines[i].tone === 'remove';
    if (isChange && !inHunk) {
      indices.push(i);
      inHunk = true;
    } else if (!isChange) {
      inHunk = false;
    }
  }
  return indices;
}
