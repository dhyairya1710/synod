export interface TableBlockData {
  headers: string[];
  alignments: Array<'left' | 'center' | 'right' | undefined>;
  rows: string[][];
}

export type MarkdownSegment =
  | { type: 'markdown'; content: string }
  | { type: 'table'; table: TableBlockData };

const TABLE_DIVIDER_RE = /^\s*\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)+\|?\s*$/;
const FENCE_RE = /^\s*(```|~~~)/;

function splitTableRow(line: string): string[] {
  let trimmed = line.trim();
  if (trimmed.startsWith('|')) trimmed = trimmed.slice(1);
  if (trimmed.endsWith('|')) trimmed = trimmed.slice(0, -1);

  const cells: string[] = [];
  let current = '';
  let escaped = false;
  let inCode = false;

  for (let i = 0; i < trimmed.length; i++) {
    const ch = trimmed[i];
    if (escaped) {
      current += ch;
      escaped = false;
      continue;
    }
    if (ch === '\\') {
      escaped = true;
      current += ch;
      continue;
    }
    if (ch === '`') {
      inCode = !inCode;
      current += ch;
      continue;
    }
    if (ch === '|' && !inCode) {
      cells.push(current.trim());
      current = '';
      continue;
    }
    current += ch;
  }
  cells.push(current.trim());
  return cells;
}

function parseAlignments(line: string): Array<'left' | 'center' | 'right' | undefined> {
  return splitTableRow(line).map((cell) => {
    const t = cell.trim();
    const left = t.startsWith(':');
    const right = t.endsWith(':');
    if (left && right) return 'center';
    if (right) return 'right';
    if (left) return 'left';
    return undefined;
  });
}

export function splitMarkdownWithTables(source: string): MarkdownSegment[] {
  const lines = source.split('\n');
  const segments: MarkdownSegment[] = [];
  let buffer: string[] = [];
  let fenceMarker: string | null = null;

  const flushBuffer = () => {
    if (buffer.length > 0) {
      segments.push({ type: 'markdown', content: buffer.join('\n') });
      buffer = [];
    }
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const fenceMatch = line.match(FENCE_RE);
    if (fenceMatch) {
      const marker = fenceMatch[1];
      if (!fenceMarker) {
        fenceMarker = marker;
      } else if (line.trim().startsWith(fenceMarker)) {
        fenceMarker = null;
      }
      buffer.push(line);
      continue;
    }

    if (
      !fenceMarker &&
      i + 1 < lines.length &&
      line.includes('|') &&
      TABLE_DIVIDER_RE.test(lines[i + 1])
    ) {
      const headers = splitTableRow(line);
      const alignments = parseAlignments(lines[i + 1]);
      if (headers.length >= 2 && alignments.length === headers.length) {
        flushBuffer();
        const rows: string[][] = [];
        let j = i + 2;
        while (j < lines.length && lines[j].includes('|') && lines[j].trim() && !FENCE_RE.test(lines[j])) {
          const parsedRow = splitTableRow(lines[j]);
          while (parsedRow.length < headers.length) parsedRow.push('');
          rows.push(parsedRow.slice(0, headers.length));
          j++;
        }
        segments.push({
          type: 'table',
          table: { headers, alignments, rows },
        });
        i = j - 1;
        continue;
      }
    }

    buffer.push(line);
  }

  flushBuffer();
  return segments;
}
