import { getProviderCapability } from '@synod/shared/conversation/capabilities';
import type { ProviderChatMessage } from '@synod/shared/conversation/prompt';
import { CONVERSATION_LIMITS } from '@synod/shared/conversation/validation';
import { modelEndpoint } from './bossMemory';

export interface ConversationCompletionResult {
  content: string;
  streamed: boolean;
  aborted: boolean;
}

export class ConversationStreamError extends Error {
  readonly partialContent: string;

  constructor(message: string, partialContent = '') {
    super(message);
    this.name = 'ConversationStreamError';
    this.partialContent = partialContent;
  }
}

export type ConversationProvider = (params: {
  model: string;
  messages: ProviderChatMessage[];
  signal: AbortSignal;
  onDelta: (text: string) => void;
}) => Promise<ConversationCompletionResult>;

const DEFAULT_TIMEOUT_MS = 120_000;
const MAX_WIRE_BYTES = 4 * 1024 * 1024;

// Bound the body before parsing, including unterminated SSE lines and ignored fields.
async function* bodyChunks(response: Response, signal: AbortSignal) {
  const reader = response.body?.getReader();
  if (!reader) throw Error('Provider returned an empty response.');
  const cancel = () => { void reader.cancel().catch(() => {}); };
  signal.addEventListener('abort', cancel, { once: true });
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let size = 0;
  try {
    for (;;) {
      signal.throwIfAborted();
      const { value, done } = await reader.read();
      signal.throwIfAborted();
      size += value?.byteLength ?? 0;
      if (size > MAX_WIRE_BYTES) throw Error('Response too large.');
      yield decoder.decode(value, { stream: !done });
      if (done) break;
    }
  } finally {
    signal.removeEventListener('abort', cancel);
    cancel();
  }
}

export function createConversationProvider(
  timeoutMs: number = DEFAULT_TIMEOUT_MS,
): ConversationProvider {
  return async ({ model, messages, signal, onDelta }) => {
    const capability = getProviderCapability(model);
    if (!capability.supported) {
      throw Error(capability.reason);
    }

    if (signal.aborted) {
      return { content: '', streamed: false, aborted: true };
    }

    let endpoint: URL;
    try { endpoint = modelEndpoint(); } catch { throw Error('Check SYNOD_CHAT_URL. Use HTTPS or loopback.'); }
    const key = process.env.SYNOD_CHAT_KEY;
    const timeoutController = new AbortController();
    const timer = setTimeout(() => timeoutController.abort(), timeoutMs);
    const combinedSignal = AbortSignal.any([signal, timeoutController.signal]);

    try {
      const configuredTokens = Number(process.env.SYNOD_CONTEXT_TOKENS || 32768);
      const maxTokens = Number.isSafeInteger(configuredTokens) && configuredTokens >= 8192
        ? Math.min(4096, Math.ceil(configuredTokens * 0.15))
        : 4096;

      let response: Response;
      try {
        response = await fetch(endpoint, {
          method: 'POST',
          redirect: 'error',
          signal: combinedSignal,
          headers: {
            'Content-Type': 'application/json',
            ...(key ? { Authorization: `Bearer ${key}` } : {}),
          },
          body: JSON.stringify({
            model,
            messages,
            stream: process.env.SYNOD_CHAT_STREAM !== '0',
            max_tokens: maxTokens,
          }),
        });
      } catch {
        if (signal.aborted) {
          return { content: '', streamed: false, aborted: true };
        }
        if (timeoutController.signal.aborted) {
          throw Error('Model request timed out.');
        }
        throw Error('Could not reach the model server. Check SYNOD_CHAT_URL and server status.');
      }

      if (!response.ok) {
        void response.body?.cancel().catch(() => {});
        if (response.status === 401 || response.status === 403) {
          throw Error(`Provider authentication failed (HTTP ${response.status}). Check SYNOD_CHAT_KEY.`);
        }
        throw Error(`Provider returned HTTP ${response.status}.`);
      }

      const contentType = (response.headers.get('content-type') || '').toLowerCase();

      if (contentType.includes('text/event-stream')) {
        if (!response.body) {
          throw Error('Provider returned an empty stream.');
        }

        let buffer = '';
        let accumulated = '';
        let sawDone = false;
        let finished = false;
        let frames = 0;

        const processLine = (rawLine: string) => {
          const line = rawLine.replace(/\r$/, '');
          if (!line || line.startsWith(':') || !line.startsWith('data:')) return;
          const payload = line.slice(5).trimStart();
          if (++frames > 32_768) throw new ConversationStreamError('Too many stream events.', accumulated);
          if (payload === '[DONE]') {
            sawDone = true;
            return;
          }
          let parsed: unknown;
          try {
            parsed = JSON.parse(payload);
          } catch {
            throw new ConversationStreamError('Provider returned malformed streaming JSON.', accumulated);
          }
          if (!parsed || typeof parsed !== 'object') {
            throw new ConversationStreamError('Provider returned malformed streaming payload.', accumulated);
          }
          const obj = parsed as {
            error?: unknown;
            usage?: unknown;
            choices?: Array<{
              finish_reason?: unknown;
              delta?: { content?: unknown; tool_calls?: unknown; function_call?: unknown };
              message?: { content?: unknown };
            }>;
          };
          if (obj.error) throw new ConversationStreamError('Provider reported an error.', accumulated);
          if (Array.isArray(obj.choices) && !obj.choices.length && obj.usage) return;
          const choice = obj.choices?.[0];
          if (finished || !choice || !Array.isArray(obj.choices) || (!choice.delta && !choice.message)
            || choice.delta?.tool_calls != null || choice.delta?.function_call != null
            || (choice.delta?.content != null && typeof choice.delta.content !== 'string')) {
            throw new ConversationStreamError('Provider returned malformed streaming payload.', accumulated);
          }
          const delta =
            typeof choice?.delta?.content === 'string'
              ? choice.delta.content
              : accumulated.length === 0 && typeof choice?.message?.content === 'string'
                ? choice.message.content
                : '';

          if (delta.length > 0) {
            if (delta.includes('\0') || accumulated.length + delta.length > CONVERSATION_LIMITS.maxResponseChars) {
              throw new ConversationStreamError(
                'Provider response exceeded maximum size limit.',
                accumulated,
              );
            }
            if (!signal.aborted) {
              accumulated += delta;
              onDelta(delta);
            }
          }
          if (choice.finish_reason != null) {
            if (choice.finish_reason !== 'stop')
              throw new ConversationStreamError('Model response ended before completion.', accumulated);
            finished = true;
          }
        };

        try {
          for await (const chunk of bodyChunks(response, combinedSignal)) {
            if (signal.aborted) break;
            buffer += chunk;
            let newlineIdx = buffer.indexOf('\n');
            while (newlineIdx !== -1) {
              const line = buffer.slice(0, newlineIdx);
              buffer = buffer.slice(newlineIdx + 1);
              processLine(line);
              if (sawDone || signal.aborted) break;
              newlineIdx = buffer.indexOf('\n');
            }
            if (sawDone) break;
          }
          if (!sawDone && !signal.aborted) {
            if (buffer.trim()) {
              for (const tail of buffer.split('\n')) {
                processLine(tail);
              }
            }
          }
        } catch (err) {
          if (signal.aborted) {
            return { content: accumulated, streamed: true, aborted: true };
          }
          if (timeoutController.signal.aborted) {
            throw new ConversationStreamError('Model stream timed out.', accumulated);
          }
          if (err instanceof ConversationStreamError) throw err;
          throw new ConversationStreamError(
            'Stream interrupted before completion.',
            accumulated,
          );
        }

        if (signal.aborted) {
          return { content: accumulated, streamed: true, aborted: true };
        }

        if (!sawDone && !finished)
          throw new ConversationStreamError('Stream interrupted before completion.', accumulated);
        if (!accumulated.trim()) {
          throw Error('Provider returned an empty response.');
        }

        return { content: accumulated, streamed: true, aborted: false };
      }

      let rawBody = '';
      try {
        for await (const chunk of bodyChunks(response, combinedSignal)) rawBody += chunk;
      } catch {
        if (signal.aborted) {
          return { content: '', streamed: false, aborted: true };
        }
        if (timeoutController.signal.aborted) {
          throw Error('Model request timed out.');
        }
        throw Error('Failed to read model response.');
      }

      if (signal.aborted) {
        return { content: '', streamed: false, aborted: true };
      }

      let parsed: unknown;
      try {
        parsed = JSON.parse(rawBody);
      } catch {
        throw Error('Provider returned malformed JSON.');
      }
      if (!parsed || typeof parsed !== 'object') {
        throw Error('Provider returned an invalid JSON payload.');
      }

      const obj = parsed as {
        error?: { message?: unknown };
        choices?: Array<{ finish_reason?: unknown; message?: {
          content?: unknown; role?: unknown; tool_calls?: unknown; function_call?: unknown;
        } }>;
      };

      if (obj.error) throw Error('Provider reported an error.');
      const choice = obj.choices?.[0];
      const message = choice?.message;
      if (!Array.isArray(obj.choices) || message?.tool_calls != null || message?.function_call != null
        || (message?.role != null && message.role !== 'assistant')) throw Error('Invalid model response.');

      const content = obj.choices?.[0]?.message?.content;
      if (
        typeof content !== 'string' ||
        !content.trim() || content.includes('\0') ||
        content.length > CONVERSATION_LIMITS.maxResponseChars
      ) {
        throw Error('Provider returned an empty or oversized response.');
      }

      if (choice?.finish_reason != null && choice.finish_reason !== 'stop')
        throw new ConversationStreamError('Model response ended before completion.', content);
      return { content, streamed: false, aborted: false };
    } finally {
      clearTimeout(timer);
    }
  };
}
