import { randomUUID } from 'node:crypto';
import { getProviderCapability } from '@synod/shared/conversation/capabilities';
import { buildConversationPromptMessages } from '@synod/shared/conversation/prompt';
import { DEFAULT_CONVERSATION_TITLE, deriveConversationTitle } from '@synod/shared/conversation/title';
import type {
  ChatMessage,
  Conversation,
  ConversationEvent,
  ConversationSummary,
  SendMessageInput,
} from '@synod/shared/conversation/types';
import {
  CONVERSATION_LIMITS,
  validateConversationId,
  validateConversationTitle,
  validateSendMessageInput,
  validateWorkspacePath,
} from '@synod/shared/conversation/validation';
import {
  ConversationStreamError,
  createConversationProvider,
  type ConversationProvider,
} from './conversationProvider';
import {
  CONVERSATION_SCHEMA_VERSION,
  MAX_HISTORY_CHARS,
  MAX_TURNS,
  ConversationStore,
  toPublicConversation,
  type StoredConversationRecord,
} from './conversationStore';

interface ActiveGeneration {
  reply?: ChatMessage;
  controller: AbortController;
  requestId: string;
  token: symbol;
  promise: Promise<Conversation>;
}

export interface ConversationHostOptions {
  provider?: ConversationProvider;
  timeoutMs?: number;
}

export class ConversationHost {
  private readonly store: ConversationStore;
  private readonly provider: ConversationProvider;
  private readonly active = new Map<string, ActiveGeneration>();
  private readonly removing = new Set<string>();
  private readonly listeners = new Set<(event: ConversationEvent) => void>();

  constructor(root: string, options: ConversationHostOptions = {}) {
    this.store = new ConversationStore(root);
    this.provider = options.provider ?? createConversationProvider(options.timeoutMs);
  }

  get generating(): boolean {
    return this.active.size > 0;
  }

  subscribe(listener: (event: ConversationEvent) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private emit(event: ConversationEvent, extraListener?: (event: ConversationEvent) => void): void {
    const listeners = extraListener ? [extraListener, ...this.listeners] : this.listeners;
    for (const listener of listeners) {
      try { listener(structuredClone(event)); } catch { /* A disconnected observer cannot fail a turn. */ }
    }
  }

  async list(): Promise<ConversationSummary[]> {
    return this.store.list();
  }

  async create(workspace?: string): Promise<Conversation> {
    const validWorkspace = validateWorkspacePath(workspace);
    const now = new Date().toISOString();
    const record: StoredConversationRecord = {
      schemaVersion: CONVERSATION_SCHEMA_VERSION,
      id: randomUUID(),
      title: DEFAULT_CONVERSATION_TITLE,
      createdAt: now,
      updatedAt: now,
      ...(validWorkspace ? { workspace: validWorkspace } : {}),
      messages: [],
      processedRequestIds: [],
    };
    await this.store.create(record);
    return toPublicConversation(record);
  }

  async get(id: string): Promise<Conversation> {
    const validId = validateConversationId(id);
    const record = await this.store.get(validId);
    const live = this.active.get(validId)?.reply;
    if (live && live.id === record.messages.at(-1)?.id) record.messages[record.messages.length - 1] = live;
    return toPublicConversation(record);
  }

  async rename(id: string, title: string): Promise<void> {
    const validId = validateConversationId(id);
    const validTitle = validateConversationTitle(title);
    await this.store.update(validId, (current) => {
      current.title = validTitle;
      current.updatedAt = new Date().toISOString();
    });
  }

  async stop(id: string): Promise<void> {
    const validId = validateConversationId(id);
    const job = this.active.get(validId);
    job?.controller.abort();
    await job?.promise;
  }

  async remove(id: string): Promise<void> {
    const validId = validateConversationId(id);
    if (this.removing.has(validId)) throw Error('Conversation deletion is in progress.');
    this.removing.add(validId);
    try {
      // Settle even an in-flight initial commit before unlinking the file. Providers
      // that ignore cancellation cannot hold up the aborted host generation.
      const job = this.active.get(validId);
      if (job) {
        job.controller.abort();
        await Promise.allSettled([job.promise]);
      }
      await this.store.remove(validId);
    } finally {
      this.removing.delete(validId);
    }
  }

  async stopAll(): Promise<void> {
    for (const entry of this.active.values()) {
      entry.controller.abort();
    }
    await Promise.allSettled(Array.from(this.active.values(), (entry) => entry.promise));
  }

  async send(
    rawInput: SendMessageInput,
    onEvent?: (event: ConversationEvent) => void,
  ): Promise<Conversation> {
    const input = validateSendMessageInput(rawInput);
    if (this.removing.has(input.conversationId)) throw Error('Conversation deletion is in progress.');
    const capability = getProviderCapability(input.model);
    if (!capability.supported) {
      throw Error(capability.reason);
    }

    const existing = this.active.get(input.conversationId);
    if (existing) {
      if (existing.requestId === input.requestId) {
        return existing.promise;
      }
      throw Error('A response is already generating for this conversation.');
    }

    const controller = new AbortController();
    const token = Symbol('generation');

    const run = (async (): Promise<Conversation> => {
      let deduplicated = false;
      let userMessage!: ChatMessage;
      let assistantMessage!: ChatMessage;
      let promptMessages = [] as ReturnType<typeof buildConversationPromptMessages>;
      let snapshotRecord!: StoredConversationRecord;

      try {
        snapshotRecord = await this.store.update(input.conversationId, (current) => {
          if (current.processedRequestIds.includes(input.requestId)) {
            deduplicated = true;
            return current;
          }

          const size = current.messages.reduce((sum, m) => sum + m.content.length, 0);
          if (current.processedRequestIds.length >= MAX_TURNS ||
              size + input.content.length + CONVERSATION_LIMITS.maxResponseChars > MAX_HISTORY_CHARS)
            throw Error('Conversation is full. Start another conversation.');
          const userTime = new Date().toISOString();
          userMessage = {
            id: randomUUID(),
            conversationId: input.conversationId,
            role: 'user',
            content: input.content,
            createdAt: userTime,
            status: 'complete',
          };

          if (current.title === DEFAULT_CONVERSATION_TITLE && current.messages.length === 0) {
            current.title = deriveConversationTitle(input.content);
          }

          current.messages.push(userMessage);
          promptMessages = buildConversationPromptMessages(current.messages);

          const assistantTime = new Date().toISOString();
          assistantMessage = {
            id: randomUUID(),
            conversationId: input.conversationId,
            role: 'assistant',
            content: '',
            createdAt: assistantTime,
            status: 'streaming',
          };

          current.messages.push(assistantMessage);
          current.processedRequestIds.push(input.requestId);
          current.updatedAt = assistantTime;
        });
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        if (msg === 'Conversation not found.' || msg === 'Conversation was deleted.') {
          throw err;
        }
        if (msg.startsWith('Conversation is full') || msg.startsWith('Conversation record')) throw err;
        throw Error('Failed to persist conversation message. Check local storage.');
      }

      if (deduplicated) {
        return toPublicConversation(snapshotRecord);
      }

      const id = input.conversationId;
      const job = this.active.get(id)!;
      if (this.store.isDeleted(id)) throw Error('Conversation was deleted.');
      job.reply = assistantMessage;
      this.emit({ type: 'message', message: { ...userMessage } }, onEvent);
      this.emit({ type: 'message', message: { ...assistantMessage } }, onEvent);

      const { signal } = controller;
      let accepting = true;
      let lastCheckpoint = 0;
      let checkpointPending = false;
      let failure: string | undefined;
      const onDelta = (chunk: string) => {
        if (!accepting || signal.aborted || this.store.isDeleted(id) ||
            this.active.get(id)?.token !== token || !chunk) return;
        if (chunk.includes('\0') || assistantMessage.content.length + chunk.length > CONVERSATION_LIMITS.maxResponseChars)
          throw new ConversationStreamError('Invalid or oversized model response.', assistantMessage.content);
        assistantMessage.content += chunk;
        // At most one outstanding checkpoint. A required final commit follows in the same queue.
        if (!checkpointPending && Date.now() - lastCheckpoint >= 500) {
          lastCheckpoint = Date.now();
          checkpointPending = true;
          const snapshot = { ...assistantMessage };
          void this.store.update(id, current => {
            const last = current.messages.at(-1);
            if (last?.id === snapshot.id) Object.assign(last, snapshot);
          }).catch(() => {
            // A transient checkpoint failure can recover at final commit.
          }).finally(() => { checkpointPending = false; });
        }
        this.emit({ type: 'delta', conversationId: id, messageId: assistantMessage.id, text: chunk }, onEvent);
      };

      try {
        if (!signal.aborted) {
          const stopped = new Promise<undefined>(resolve => {
            signal.addEventListener('abort', () => resolve(undefined), { once: true });
          });
          const result = await Promise.race([
            this.provider({ model: input.model, messages: promptMessages, signal, onDelta }), stopped,
          ]);
          if (result?.aborted) controller.abort();
          if (result && !signal.aborted) {
            const content = result.content || assistantMessage.content;
            if (!content.trim() || content.includes('\0') || content.length > CONVERSATION_LIMITS.maxResponseChars)
              throw Error('Invalid or empty model response.');
            assistantMessage.content = content;
          }
        }
      } catch (err) {
        if (!signal.aborted) {
          if (err instanceof ConversationStreamError && err.partialContent)
            assistantMessage.content = err.partialContent;
          failure = err instanceof Error ? err.message : 'Model request failed.';
        }
      } finally {
        accepting = false;
      }

      if (this.store.isDeleted(id)) throw Error('Conversation was deleted.');
      assistantMessage.status = signal.aborted ? 'stopped' : failure ? 'error' : 'complete';
      let updated: StoredConversationRecord;
      try {
        updated = await this.store.update(id, current => {
          const last = current.messages.at(-1);
          if (last?.id !== assistantMessage.id) throw Error('Response no longer current.');
          Object.assign(last, assistantMessage);
          current.updatedAt = new Date().toISOString();
        });
      } catch {
        if (this.store.isDeleted(id)) throw Error('Conversation was deleted.');
        const message = 'Failed to persist the conversation reply. Check local storage.';
        this.emit({ type: 'error', conversationId: id, messageId: assistantMessage.id, message }, onEvent);
        throw Error(message);
      }
      if (this.store.isDeleted(id)) throw Error('Conversation was deleted.');
      this.emit({ type: 'message', message: { ...assistantMessage } }, onEvent);
      if (failure) {
        this.emit({ type: 'error', conversationId: id, messageId: assistantMessage.id, message: failure }, onEvent);
        throw Error(failure);
      }
      return toPublicConversation(updated);
    })();

    const entry: ActiveGeneration = {
      controller,
      requestId: input.requestId,
      token,
      promise: run,
    };
    this.active.set(input.conversationId, entry);

    try {
      return await run;
    } finally {
      if (this.active.get(input.conversationId)?.token === token) {
        this.active.delete(input.conversationId);
      }
    }
  }
}
