type DiffTone = 'file' | 'hunk' | 'add' | 'remove' | 'context';

function tone(line: string): DiffTone {
  if (line.startsWith('diff ') || /^(?:\+\+\+|---)\s/.test(line)) return 'file';
  if (line.startsWith('@@')) return 'hunk';
  if (line.startsWith('+')) return 'add';
  if (line.startsWith('-')) return 'remove';
  return 'context';
}

/** One text block per contiguous tint keeps large patches selectable and searchable. */
export function diffBlocks(diff: string) {
  const blocks: { tone: DiffTone; lines: string[] }[] = [];
  let added = 0;
  let removed = 0;
  if (diff) {
    for (const line of diff.replace(/\r?\n$/, '').split(/\r?\n/)) {
      const kind = tone(line);
      if (kind === 'add') added++;
      if (kind === 'remove') removed++;
      const last = blocks.at(-1);
      if (last?.tone === kind) last.lines.push(line);
      else blocks.push({ tone: kind, lines: [line] });
    }
  }
  return { blocks, added, removed };
}
