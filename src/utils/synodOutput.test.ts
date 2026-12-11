import { describe, expect, it } from 'vitest';
import { parseAgentOutput } from './synodOutput';

describe('human-readable runner output', () => {
  it('extracts Codex text and tool results without exposing transport metadata', () => {
    const result = parseAgentOutput([
      JSON.stringify({ type: 'thread.started', thread_id: 'private-session-id' }),
      JSON.stringify({ type: 'item.completed', duration_ms: 10, item: { type: 'command_execution', command: 'rg --files src/utils', aggregated_output: 'src/utils/payload.ts' } }),
      JSON.stringify({ type: 'item.completed', item: { type: 'agent_message', text: 'Found **one source file**.' } }),
    ].join('\n'));
    expect(result.answer).toBe('Found **one source file**.');
    expect(result.tools).toEqual([{ command: 'rg --files src/utils', output: 'src/utils/payload.ts', duration: 10 }]);
  });
  it('handles an ordinary CLI notice before NDJSON', () => {
    const output = parseAgentOutput('Reviewing workspace…\n{"type":"agent_message","text":"All checks passed."}\n{"type":"session","token":"hidden"}');
    expect(output.answer).toBe('Reviewing workspace…\n\nAll checks passed.');
  });
  it('preserves normal Markdown links and code examples', () => {
    const markdown = '[See the source](src/utils/payload.ts)\n\n- Keep `buildPayload()` unchanged.';
    expect(parseAgentOutput(markdown).answer).toBe(markdown);
  });
  it('extracts Claude assistant text and deduplicates its final result', () => {
    const output = parseAgentOutput(JSON.stringify([
      { type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: 'Ready for review.' }] } },
      { type: 'result', result: 'Ready for review.' },
    ], null, 2));
    expect(output.answer).toBe('Ready for review.');
  });
  it('keeps partial and unknown transport records out of Summary', () => {
    expect(parseAgentOutput('{"type":"item.completed","item":').answer).toBe('');
    expect(parseAgentOutput('{"type":"system","session_id":"internal"}').answer).toBe('');
  });
});

it('keeps the contents of fenced source examples intact in a readable answer', () => {
  const reply = 'Result\n~~~~json\n{\n  "value": 3\n}\n~~~~\n\n```js\nfunction run() {\n}\n```';
  expect(parseAgentOutput(reply).answer).toBe(reply);
});
