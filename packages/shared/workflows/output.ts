export interface AgentToolCall {
  command: string;
  output: string;
  duration?: number;
}

export interface AgentOutput {
  answer: string;
  tools: AgentToolCall[];
}

/** Keep transport metadata in Stream while extracting the runner's human answer. */
export function parseAgentOutput(raw: string): AgentOutput {
  const answers: string[] = [];
  const tools: AgentToolCall[] = [];
  const consume = (record: unknown): void => {
    if (!record || typeof record !== 'object') return;
    if (Array.isArray(record)) { record.forEach(consume); return; }
    const object = record as Record<string, unknown>;
    if (object.item && typeof object.item === 'object') consume({ duration_ms: object.duration_ms, ...object.item });
    if (object.message && typeof object.message === 'object') consume(object.message);
    if (Array.isArray(object.content)) object.content.forEach(consume);
    if ((object.type === 'agent_message' || object.type === 'text') && typeof object.text === 'string') answers.push(object.text);
    else if ((object.type === 'result' || object.role === 'assistant') && typeof object.result === 'string') answers.push(object.result);
    else if (object.role === 'assistant' && typeof object.content === 'string') answers.push(object.content);
    const input = object.input && typeof object.input === 'object' ? object.input as Record<string, unknown> : null;
    const command = typeof object.command === 'string' ? object.command : typeof input?.command === 'string' ? input.command : null;
    if (command) tools.push({
      command,
      output: typeof object.aggregated_output === 'string' ? object.aggregated_output : typeof object.output === 'string' ? object.output : '',
      duration: typeof object.duration_ms === 'number' ? object.duration_ms : undefined,
    });
  };
  const trimmed = raw.trim();
  if (!trimmed) return { answer: '', tools };
  // Parse a complete JSON object/array first, including pretty-printed runner output.
  if (/^[{[]/.test(trimmed)) {
    try {
      consume(JSON.parse(trimmed));
      return { answer: [...new Set(answers)].join('\n\n'), tools };
    } catch { /* It may be NDJSON, a partial event, or a normal Markdown link. */ }
  }
  const prose: string[] = [];
  let fence = '';
  for (const line of raw.split('\n')) {
    const value = line.trim();
    const marker = line.match(/^ {0,3}(`{3,}|~{3,})(.*)$/);
    if (fence) {
      prose.push(line);
      if (marker && marker[1].startsWith(fence) && !marker[2].trim()) fence = '';
      continue;
    }
    if (marker) {
      fence = marker[1];
      prose.push(line);
      continue;
    }
    const transportLine = /^(?:\{|\[(?:\s*\{|\s*")|"[^"\n]+"\s*:|[}\]]\s*,?\s*$)/.test(value);
    if (transportLine) {
      try { consume(JSON.parse(value)); } catch { /* Incomplete records belong only in raw Stream. */ }
    } else {
      prose.push(line);
    }
  }
  return { answer: [...new Set([prose.join('\n').trim(), ...answers].filter(Boolean))].join('\n\n'), tools };
}
