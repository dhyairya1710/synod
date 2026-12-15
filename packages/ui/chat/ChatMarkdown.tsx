import { SourceCode } from './SourceCode';
import { isValidElement, memo, useState } from 'react';
import type { ReactNode } from 'react';
import ReactMarkdown from 'react-markdown';
import type { Components } from 'react-markdown';
import { Check, Copy } from 'lucide-react';
import { splitMarkdownWithTables } from '@synod/shared/utils/markdownTables';

function isSafeHref(href: string | undefined): string | null {
  if (!href) return null;
  const trimmed = href.trim();
  if (/^(https?:|mailto:)/i.test(trimmed)) return trimmed;
  return null;
}

function extractText(node: ReactNode): string {
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(extractText).join('');
  if (isValidElement<{ children?: ReactNode }>(node)) {
    return extractText(node.props.children);
  }
  return '';
}

function extractLanguage(children: ReactNode): string {
  if (isValidElement<{ className?: string }>(children)) {
    const cls = children.props.className ?? '';
    const match = cls.match(/language-([a-z0-9_+-]+)/i);
    if (match) return match[1];
  }
  return 'code';
}

function CodeBlock({ children }: { children?: ReactNode }) {
  const [copied, setCopied] = useState(false);
  const codeText = extractText(children).replace(/\n$/, '');
  const language = extractLanguage(children);

  const handleCopy = () => {
    void navigator.clipboard.writeText(codeText).then(
      () => {
        setCopied(true);
        window.setTimeout(() => setCopied(false), 1800);
      },
      () => setCopied(false),
    );
  };

  return (
    <div className="chat-code-block">
      <div className="chat-code-head">
        <span className="chat-code-lang">{language}</span>
        <button
          type="button"
          className="chat-code-copy"
          aria-label={`Copy ${language} code block`}
          onClick={handleCopy}
        >
          {copied ? <Check size={13} /> : <Copy size={13} />}
          {copied ? 'Copied' : 'Copy'}
        </button>
      </div>
      <pre><code><SourceCode language={language} text={codeText} /></code></pre>
    </div>
  );
}

const markdownComponents: Components = {
  pre({ children }) {
    return <CodeBlock>{children}</CodeBlock>;
  },
  a({ href, children }) {
    const safe = isSafeHref(href);
    if (!safe) return <span>{children}</span>;
    return (
      <a href={safe} target="_blank" rel="noreferrer noopener">
        {children}
      </a>
    );
  },
};

const tableCellComponents: Components = {
  ...markdownComponents,
  p({ children }) {
    return <>{children}</>;
  },
};

export const ChatMarkdown = memo(function ChatMarkdown({ content }: { content: string }) {
  const segments = splitMarkdownWithTables(content);

  return (
    <>
      {segments.map((seg, idx) => {
        if (seg.type === 'markdown') {
          return (
            <ReactMarkdown key={`md-${idx}`} components={markdownComponents}>
              {seg.content}
            </ReactMarkdown>
          );
        }
        const { headers, alignments, rows } = seg.table;
        return (
          <div className="chat-table-wrap" key={`tbl-${idx}`}>
            <table className="chat-table">
              <thead>
                <tr>
                  {headers.map((head, hIdx) => (
                    <th key={hIdx} style={alignments[hIdx] ? { textAlign: alignments[hIdx] } : undefined}>
                      <ReactMarkdown components={tableCellComponents}>{head}</ReactMarkdown>
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {rows.map((row, rIdx) => (
                  <tr key={rIdx}>
                    {row.map((cell, cIdx) => (
                      <td key={cIdx} style={alignments[cIdx] ? { textAlign: alignments[cIdx] } : undefined}>
                        <ReactMarkdown components={tableCellComponents}>{cell}</ReactMarkdown>
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        );
      })}
    </>
  );
});
