import { getProviderCapability } from '@synod/shared/conversation/capabilities';
import type {
  ChatMessage, Conversation, ConversationAPI, ConversationEvent, ConversationSummary, SendMessageInput,
} from '@synod/shared/conversation/types';
import {
  CONVERSATION_LIMITS as limits, isConversationUuid, isSafeNonBlankText,
  validateConversationId, validateConversationTitle, validateSendMessageInput, validateWorkspacePath,
} from '@synod/shared/conversation/validation';

// These functions are installed by the embedded page's bootstrap script.
// Type declarations never replace validation at the browser boundary.
export interface ConversationTransport {
  list(): Promise<ConversationSummary[]>;
  create(workspace?: string): Promise<Conversation>;
  get(id: string): Promise<Conversation>;
  rename(id: string, title: string): Promise<ConversationSummary>;
  remove(id: string): Promise<void>;
  stop(id: string, messageId?: string): Promise<void>;
  send(input: SendMessageInput, listener: (event: ConversationEvent) => void): Promise<ChatMessage>;
}

export interface ModelTransport {
  get(): Promise<{ model: string }>;
  set(model: string): Promise<{ model: string }>;
  check?(model: string): Promise<unknown>;
}

export interface ModelCheck {
  status: 'available' | 'missing' | 'reachable' | 'unreachable' | 'authentication' | 'configuration';
  models: string[];
}

export function modelFeedback({ status, models }: ModelCheck, model: string) {
  switch (status) {
    case 'available': return 'Connection check passed. Your provider lists this model.';
    case 'missing': return 'The provider does not list this model. Check its ID or choose another model.';
    case 'unreachable': return 'Provider unreachable. Start the model server and test again, or check Advanced setup.';
    case 'authentication': return 'The provider rejected the connection. Check your key on the host and restart Synod.';
    case 'configuration': return 'The host configuration is invalid. Check Advanced setup, then restart Synod.';
    case 'reachable': return model ? 'Provider reachable. It did not confirm this model ID.'
      : models.length ? 'Provider reachable. Choose a model or enter its ID.'
      : 'Provider reachable. Enter the model ID manually.';
  }
}

export interface ProviderInfo {
  configured: boolean;
  valid: boolean;
  streamRequested: boolean;
  reachability: 'unknown' | 'reachable' | 'unreachable';
}

const errors = {
  authentication: 'Session not authorized. Restart synod ui and open the new link.',
  disconnected: 'The local server disconnected. Check the saved conversation before retrying.',
  interrupted: 'The response was interrupted. Check the saved reply before sending again.',
  delivery_unknown: 'The provider may have received this message. Check the saved reply before sending again.',
  malformed: 'Synod could not verify the conversation data. Check your server version.',
  provider_configuration: 'Check your provider in Advanced setup, then restart Synod.',
  provider_authentication: 'The provider rejected authentication. Check your key on the host and restart Synod.',
  provider_rate_limited: 'The provider rate limit was reached. Wait before trying again.',
  provider_unavailable: 'The model server is unreachable. Start it and test the connection in chat settings.',
  provider_rejected: 'The provider rejected the request. Check the selected model ID.',
  unsupported_model: 'Choose a named OpenAI-compatible chat model.',
  invalid_response: 'The provider returned an empty or invalid response.',
  unsupported_tool: 'This provider requested a tool. Select a text chat model.',
  response_too_large: 'The response exceeded the size limit.',
  storage: 'Synod could not read or save local data. Check the host storage.',
  store_busy: 'Another Synod process has this chat history open. Close it and retry.',
  corrupt_record: 'Synod could not validate a saved record.',
  conversation_full: 'This conversation or profile is full. Check your saved chats.',
  not_found: 'This conversation is no longer available.',
  request_conflict: 'This request ID was already used with different content or a different model.',
  generation_busy: 'A reply is already in progress in this chat.',
  generation_mismatch: 'This response has already changed. Check the latest message.',
  capacity: 'Synod is handling too many requests. Wait for a response to finish.',
  invalid_input: 'Check the model ID or shorten your message to fit the context window.',
  request_failed: 'Synod could not confirm this operation. Check the saved conversation.',
};

export class ChatError extends Error {
  constructor(readonly code: keyof typeof errors) {
    super(errors[code]);
  }
}

export function chatError(error: unknown): ChatError {
  if (error instanceof ChatError) return error;
  try {
    const code = object(error) ? error.code : undefined;
    if (typeof code === 'string' && Object.hasOwn(errors, code)) {
      return new ChatError(code as keyof typeof errors);
    }
  } catch { /* Never forward a transport diagnostic. */ }
  return new ChatError('request_failed');
}

function object(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function check(valid: unknown): asserts valid {
  if (!valid) throw new ChatError('malformed');
}

export function readProviderInfo(value: unknown): ProviderInfo {
  check(object(value));
  const { configured, valid, streamRequested, reachability } = value;
  check(typeof configured === 'boolean' && typeof valid === 'boolean' && typeof streamRequested === 'boolean');
  check(reachability === 'unknown' || reachability === 'reachable' || reachability === 'unreachable');
  return { configured, valid, streamRequested, reachability };
}

export function supportsChat(value: unknown): value is ConversationTransport {
  return object(value) && ['list', 'create', 'get', 'rename', 'remove', 'stop', 'send']
    .every(name => typeof value[name] === 'function');
}

export function validModel(model: unknown): model is string {
  return typeof model === 'string' && model === model.trim() && (getProviderCapability(model).supported || /^@codex\/[a-zA-Z0-9][\w.-]{0,111}$/.test(model));
}

interface ModelPreferences {
  load(): Promise<string>;
  save(model: string): Promise<void>;
  check?(model: string): Promise<ModelCheck>;
}

function parseModelCheck(value: unknown): ModelCheck {
  check(object(value) && value.version === 1);
  const { status, models } = value;
  check(status === 'available' || status === 'missing' || status === 'reachable' ||
    status === 'unreachable' || status === 'authentication' || status === 'configuration');
  // The host checks the complete catalog but returns only a bounded list of suggestions.
  check(Array.isArray(models) && models.length <= 100 && models.every(validModel));
  return { status, models: [...models] };
}

export function modelPreferences(transport?: ModelTransport): ModelPreferences | undefined {
  if (!transport || typeof transport.get !== 'function' || typeof transport.set !== 'function') return;
  const parse = (value: unknown) => {
    check(object(value) && (value.model === '' || validModel(value.model)));
    return value.model;
  };
  return {
    load: async () => parse(await call(() => transport.get())),
    check: typeof transport.check !== 'function' ? undefined : async (model: string) => {
      if (model && model !== '@codex' && !validModel(model)) throw new ChatError('unsupported_model');
      return parseModelCheck(await call(() => transport.check!(model)));
    },
    save: async (model: string) => {
      if (model && !validModel(model)) throw new ChatError('unsupported_model');
      check(parse(await call(() => transport.set(model))) === model);
    },
  };
}

async function call<T>(fn: () => Promise<T>): Promise<T> {
  try {
    const result = fn();
    check(result && typeof result.then === 'function');
    return await result;
  } catch (error) {
    throw chatError(error);
  }
}

function timestamp(value: unknown): value is string {
  return typeof value === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,9})?Z$/.test(value)
    && Number.isFinite(Date.parse(value));
}

function summary(value: unknown, expectedId?: string): ConversationSummary {
  check(object(value));
  const { id, title, createdAt, updatedAt, workspace } = value;
  check(isConversationUuid(id) && (!expectedId || expectedId === id));
  check(isSafeNonBlankText(title, limits.maxTitleChars) && timestamp(createdAt) && timestamp(updatedAt));
  check(workspace === undefined || isSafeNonBlankText(workspace, limits.maxWorkspaceChars));
  return { id, title, createdAt, updatedAt, ...(workspace ? { workspace } : {}) };
}

function message(value: unknown, thread: string): ChatMessage {
  check(object(value));
  const { id, conversationId, role, content, status, createdAt } = value;
  check(isConversationUuid(id) && conversationId === thread && timestamp(createdAt));
  check(role === 'user' || role === 'assistant');
  check(status === 'complete' || (role === 'assistant' &&
    (status === 'streaming' || status === 'stopped' || status === 'error')));
  check(typeof content === 'string' && !content.includes('\0') &&
    content.length <= (role === 'user' ? limits.maxMessageChars : limits.maxResponseChars));
  check(status !== 'complete' || content.trim());
  return { id, conversationId, role, content, status, createdAt };
}

function conversation(value: unknown, expectedId?: string): Conversation {
  const meta = summary(value, expectedId);
  check(object(value) && Array.isArray(value.messages));
  const raw: unknown[] = value.messages;
  check(raw.length <= 1000 && raw.length % 2 === 0);
  const ids = new Set<string>();
  let size = 0;
  const messages = raw.map((item, i) => {
    const msg = message(item, meta.id);
    check(!ids.has(msg.id) && msg.role === (i % 2 ? 'assistant' : 'user'));
    check(msg.status !== 'streaming' || i === raw.length - 1);
    ids.add(msg.id);
    size += msg.content.length;
    check(size <= 2_000_000);
    return msg;
  });
  return { ...meta, messages };
}

function sameReply(a: ChatMessage, b: ChatMessage) {
  return a.id === b.id && a.role === b.role && a.createdAt === b.createdAt &&
    a.content === b.content && a.status === b.status;
}

// Every submission gets a private parser. A replay may skip the streaming placeholder.
function turn(input: SendMessageInput, emit: (event: ConversationEvent) => void) {
  const id = input.conversationId;
  let user: ChatMessage | undefined;
  let reply: ChatMessage | undefined;
  let failure: ChatError | undefined;
  let size = 0;
  let closed = false;
  let resolve!: (target?: string) => void;
  const target = new Promise<string | undefined>(done => { resolve = done; });

  function accept(value: unknown) {
    check(object(value));
    if (value.type === 'message') {
      const msg = message(value.message, id);
      if (!user) {
        check(msg.role === 'user' && msg.content === input.content);
        user = msg;
      } else {
        check(msg.role === 'assistant' && msg.id !== user.id);
        if (reply) {
          check(reply.status === 'streaming' && msg.status !== 'streaming' &&
            reply.id === msg.id && reply.createdAt === msg.createdAt);
        }
        reply = msg;
        size = msg.content.length;
        resolve(msg.status === 'streaming' ? msg.id : undefined);
      }
      emit({ type: 'message', message: msg });
      return;
    }
    check(reply && value.conversationId === id && value.messageId === reply.id);
    if (value.type === 'delta') {
      if (reply.status !== 'streaming') return;
      check(typeof value.text === 'string' && value.text && !value.text.includes('\0'));
      size += value.text.length;
      check(size <= limits.maxResponseChars);
      emit({ type: 'delta', conversationId: id, messageId: reply.id, text: value.text });
      return;
    }
    check(value.type === 'error' && (reply.status === 'error' || reply.status === 'streaming'));
    failure = chatError(value);
    emit({ type: 'error', conversationId: id, messageId: reply.id, message: failure.message });
  }
  return {
    target,
    close() { closed = true; resolve(); },
    receive(value: unknown) {
      if (closed || failure) return;
      try { accept(value); } catch { failure = new ChatError('malformed'); throw failure; }
    },
    async finish(transport: ConversationTransport, get: ConversationAPI['get']) {
      const result = await call(() => transport.send(input, this.receive)).catch(error => {
        throw failure ?? error;
      });
      closed = true;
      if (failure) throw failure;
      check(user && reply && (reply.status === 'complete' || reply.status === 'stopped'));
      check(sameReply(reply, message(result, id)));
      const saved = await get(id);
      const index = saved.messages.findIndex(msg => msg.id === user?.id);
      check(index >= 0 && sameReply(user, saved.messages[index]) && sameReply(reply, saved.messages[index + 1]));
      return saved;
    },
  };
}

export function webConversation(transport: ConversationTransport): ConversationAPI {
  const listeners = new Set<(event: ConversationEvent) => void>();
  const active = new Map<string, ReturnType<typeof turn>>();
  const targets = new Map<string, string>();
  const get = async (id: string) => {
    const key = validateConversationId(id);
    const saved = conversation(await call(() => transport.get(key)), key);
    const last = saved.messages.at(-1);
    if (last?.status === 'streaming') targets.set(key, last.id);
    else targets.delete(key);
    return saved;
  };
  return {
    get,
    async list() {
      const rows = await call(() => transport.list());
      check(Array.isArray(rows) && rows.length <= 512);
      const items = rows.map(row => summary(row));
      check(new Set(items.map(row => row.id)).size === items.length);
      return items;
    },
    async create(workspace) {
      const label = validateWorkspacePath(workspace);
      const saved = conversation(await call(() => transport.create(label)));
      check(saved.messages.length === 0 && saved.workspace === label);
      return saved;
    },
    async rename(id, title) {
      const key = validateConversationId(id);
      const name = validateConversationTitle(title);
      check(summary(await call(() => transport.rename(key, name)), key).title === name);
    },
    async remove(id) {
      const key = validateConversationId(id);
      check(await call(() => transport.remove(key)) === undefined);
      active.get(key)?.close();
      targets.delete(key);
    },
    async send(raw) {
      const input = validateSendMessageInput(raw);
      if (!validModel(input.model)) throw new ChatError('unsupported_model');
      const id = input.conversationId;
      if (active.has(id)) throw new ChatError('generation_busy');
      const stream = turn(input, event => {
        if (event.type === 'message' && event.message.role === 'assistant') {
          if (event.message.status === 'streaming') targets.set(id, event.message.id);
          else targets.delete(id);
        }
        for (const listener of listeners) listener(event);
      });
      active.set(id, stream);
      try { return await stream.finish(transport, get); }
      finally { stream.close(); active.delete(id); }
    },
    async stop(id) {
      const key = validateConversationId(id);
      const stream = active.get(key);
      // An immediate click may precede acceptance. Never guess which turn to stop.
      if (!stream && !targets.has(key)) await get(key);
      const target = stream ? await stream.target : targets.get(key);
      if (target) check(await call(() => transport.stop(key, target)) === undefined);
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
  };
}
