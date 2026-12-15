import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { splitMarkdownWithTables } from '@synod/shared/utils/markdownTables';
import { ChatMarkdown } from './ChatMarkdown';

describe('ChatMarkdown', () => {
  it('renders headings, inline code, fenced code blocks with copy button, and safe links', () => {
    const md = [
      '## Summary',
      '',
      'Use `conversation.stop(id)` rather than a global controller.',
      '',
      '```ts',
      'export async function cancel(id: string) {',
      '  await api.stop(id);',
      '}',
      '```',
      '',
      '[Spec](https://example.com/spec) and [Blocked](javascript:alert(1))',
    ].join('\n');

    const html = renderToStaticMarkup(<ChatMarkdown content={md} />);
    expect(html).toContain('<h2>Summary</h2>');
    expect(html).toContain('<code>conversation.stop(id)</code>');
    expect(html).toContain('chat-code-block');
    expect(html).toContain('Copy ts code block');
    expect(html).toContain('href="https://example.com/spec"');
    expect(html).not.toContain('javascript:alert(1)');
  });

  it('parses markdown pipe tables while ignoring pipes inside fenced code blocks', () => {
    const md = [
      'Before table:',
      '',
      '| Option | Status | Notes |',
      '| :--- | :---: | ---: |',
      '| `SSE` | **Live** | 40ms |',
      '| Retry | Safe | UUID |',
      '',
      '```sh',
      '| not | a | table |',
      '| --- | --- | --- |',
      '```',
    ].join('\n');

    const segments = splitMarkdownWithTables(md);
    expect(segments.map((s) => s.type)).toEqual(['markdown', 'table', 'markdown']);

    const html = renderToStaticMarkup(<ChatMarkdown content={md} />);
    expect(html).toContain('<table class="chat-table">');
    expect(html).toContain('<th style="text-align:left">Option</th>');
    expect(html).toContain('text-align:right');
    expect(html).toContain('<code>SSE</code>');
  });
});
