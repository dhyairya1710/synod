import { memo, type ReactNode } from 'react';

// A line-oriented lexer keeps the review page bounded. Never evaluate source or inject HTML.
const keywords = new Set(('as async await break case catch class const continue def default do else enum ' +
  'export extends false finally fn for from function if impl import in interface let match mod mut new ' +
  'None null of pass private pub public raise readonly return self static struct super switch this throw ' +
  'true try type undefined use var void while with yield bool boolean number string int str').split(' '));

export const SourceCode = memo(function SourceCode({ text, language }: { text: string; language: string }) {
  if (!text || text.length > 64000) return text;
  const ext = language.split('.').at(-1)?.toLowerCase() ?? '';
  const hashComment = /^(py|python|bash|sh|zsh|shell|rb|ruby|toml|yaml|yml)$/.test(ext);
  const tokens = /\/\/[^\n]*|\/\*.*?\*\/|#[^\n]*|--[^\n]*|"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'|\x60(?:\\.|[^\x60\\\n])*\x60|\b\d+(?:\.\d+)?\b|[a-zA-Z_$][\w$]*/g;
  const parts: ReactNode[] = [];
  let cursor = 0;
  for (const match of text.matchAll(tokens)) {
    const word = match[0];
    const start = match.index;
    const end = start + word.length;
    const tone = word[0] === '/' || (hashComment && word[0] === '#') || (ext === 'sql' && word.startsWith('--'))
      ? 'comment' : /^["'\x60]/.test(word) ? 'string' : /^\d/.test(word) ? 'number'
      : keywords.has(word) ? 'keyword' : text[end] === '(' ? 'call' : '';
    if (!tone) continue;
    if (cursor < start) parts.push(text.slice(cursor, start));
    parts.push(<span key={start} className={'syntax-' + tone}>{word}</span>);
    cursor = end;
    if (parts.length >= 3000) break;
  }
  parts.push(text.slice(cursor));
  return parts;
});
