import type { Conversation, ConversationEvent, SendMessageInput } from '@synod/shared/conversation/types';
import { DEFAULT_CONVERSATION_TITLE, deriveConversationTitle } from '@synod/shared/conversation/title';
import { CONVERSATION_LIMITS, isSafeNonBlankText } from '@synod/shared/conversation/validation';
import {
  applyConversationEvent, clearConversationError, createInitialConversationState, isConversationStreaming,
  removeConversationFromState, renameConversationInState, setConversationDeleting, setConversationSummaries,
  setPendingSubmission, settleConversationSendSuccess, upsertConversationRecord,
  type ConversationStoreState,
} from '@synod/shared/conversation/state';
import { chatError, ChatError, validModel, type ModelCheck } from '../adapters/webConversation';
import type { WebChat } from './webRuntime';

export type ModelStatus = ModelCheck['status'] | 'responded' | 'failed';

interface Snapshot {
  data: ConversationStoreState;
  active: string | null;
  drafts: Record<string, string>;
  model: string;
  modelStatus?: ModelStatus;
  initializing: boolean;
  creating: boolean;
  notice: string;
  historyError: string;
}

interface Attempt {
  input: SendMessageInput;
  assistant?: string;
}

const empty = (): Snapshot => ({
  data: createInitialConversationState(), active: null, drafts: {}, model: '',
  initializing: true, creating: false, notice: '', historyError: '',
});

// A single external store owns the subscription, transient drafts and async work.
// Changing the selected conversation never changes the destination of an event.
export function chatSession({ api, preferences }: WebChat) {
  let state = empty();
  let epoch = 0;
  let navigation = 0;
  const listeners = new Set<() => void>();
  const attempts = new Map<string, Attempt>();
  const retrying = new Set<string>();
  const reads = new Map<string, Promise<Conversation>>();
  const stopping = new Set<string>();
  const polling = new Map<string, ReturnType<typeof setTimeout>>();
  const deltas = new Map<string, Extract<ConversationEvent, { type: 'delta' }>>();
  let frame: number | undefined;
  let unsubscribe: (() => void) | undefined;
  let listing = false;

  function update(change: Partial<Snapshot>) {
    state = { ...state, ...change };
    if (change.active && Object.keys(state.data.threads).length > 8) {
      // Leave older history in SQLite. Keep in-flight work, pending retries and drafts.
      const threads = { ...state.data.threads };
      const idle = state.data.summaries.filter(({ id }) => threads[id] && id !== state.active &&
        !state.data.pendingByConversation[id] && !state.data.deletingIds[id] && !isConversationStreaming(state.data, id));
      for (const item of idle.slice(7)) delete threads[item.id];
      state = { ...state, data: { ...state.data, threads } };
    }
    for (const listener of listeners) listener();
  }
  function notify(error: unknown) { update({ notice: chatError(error).message }); }
  function current(id: string, revision: number) {
    return revision === epoch && !state.data.deletedIds[id];
  }
  function flush() {
    if (frame !== undefined) cancelAnimationFrame(frame);
    frame = undefined;
    let data = state.data;
    for (const event of deltas.values()) data = applyConversationEvent(data, event);
    deltas.clear();
    if (data !== state.data) update({ data });
  }
  function receive(event: ConversationEvent) {
    const id = event.type === 'message' ? event.message.conversationId : event.conversationId;
    const attempt = attempts.get(id);
    if (!attempt || state.data.deletedIds[id]) return;
    if (event.type === 'delta') {
      if (event.messageId !== attempt.assistant) return;
      const buffered = deltas.get(id);
      if (buffered) buffered.text += event.text;
      else deltas.set(id, { ...event });
      // Buffer background text until selection or settlement. No need to render
      // the visible thread's Markdown for another thread's tokens.
      if (state.active === id) frame ??= requestAnimationFrame(flush);
      return;
    }
    flush();
    if (event.type === 'message' && event.message.role === 'assistant') {
      attempt.assistant = event.message.id;
    }
    // A storage error can arrive without a saved terminal record.
    if (event.type === 'error' && state.data.threads[id]?.messages.at(-1)?.status === 'streaming') return;
    let data = state.data;
    const thread = data.threads[id];
    // The opening events carry no summary. Match the host title immediately so
    // an in-flight conversation is identifiable before the final GET.
    if (event.type === 'message' && event.message.role === 'user' &&
        thread?.title === DEFAULT_CONVERSATION_TITLE && !thread.messages.length) {
      data = upsertConversationRecord(data, { ...thread, title: deriveConversationTitle(event.message.content) });
    }
    update({ data: applyConversationEvent(data, event) });
  }

  function read(id: string) {
    let pending = reads.get(id);
    if (!pending) {
      pending = api.get(id).finally(() => { if (reads.get(id) === pending) reads.delete(id); });
      reads.set(id, pending);
    }
    return pending;
  }
  function cancelPoll(id: string) {
    clearTimeout(polling.get(id));
    polling.delete(id);
  }
  function schedule(id: string) {
    cancelPoll(id);
    if (id !== state.active || state.data.pendingByConversation[id]?.status === 'sending' ||
        state.data.threads[id]?.messages.at(-1)?.status !== 'streaming') return;
    // Only a detached live response needs polling. Never replay a POST in the background.
    polling.set(id, setTimeout(() => { void reconcile(id); }, 2000));
  }

  function merge(saved: Conversation) {
    const id = saved.id;
    if (state.data.deletedIds[id]) return;
    const previous = state.data.threads[id];
    // Terminal replies are immutable. Discard older reads that lost a race with settlement.
    if (previous && (saved.messages.length < previous.messages.length ||
        previous.messages.some((m, index) => {
          const incoming = saved.messages[index];
          return m.id !== incoming.id || (m.status !== 'streaming' &&
            (m.status !== incoming.status || m.content !== incoming.content));
        }))) return;
    let data = upsertConversationRecord(state.data, saved);
    const attempt = attempts.get(id);
    const pending = data.pendingByConversation[id];
    const reply = attempt?.assistant && saved.messages.find(m => m.id === attempt.assistant);
    if (pending?.status === 'failed' && reply && reply.status !== 'streaming') {
      if (reply.status === 'error') {
        data = setPendingSubmission(data, id, { ...pending, failureKind: 'provider' });
      } else {
        data = setPendingSubmission(clearConversationError(data, id), id, null);
        attempts.delete(id);
      }
    }
    update({ data });
    schedule(id);
  }

  async function reconcile(id: string) {
    const revision = epoch;
    try {
      const record = await read(id);
      if (current(id, revision)) merge(record);
    } catch (error) {
      if (current(id, revision)) notify(error);
    }
  }

  async function history() {
    if (listing) return;
    listing = true;
    const revision = epoch;
    const before = state.data.summaries;
    try {
      const items = await api.list();
      if (revision !== epoch) return;
      // Keep summaries published while the list request was in flight.
      const newer = state.data.summaries.filter(item => !before.includes(item));
      const ids = new Set(newer.map(item => item.id));
      update({ data: setConversationSummaries(state.data, [...newer, ...items.filter(s => !ids.has(s.id))]),
        historyError: '' });
    } catch (error) {
      if (revision === epoch) update({ historyError: chatError(error).message });
    } finally {
      if (revision === epoch) listing = false;
    }
  }

  async function initialize(revision: number) {
    const list = history();
    try {
      const model = await preferences?.load();
      if (revision === epoch && model !== undefined) update({ model });
    } catch (error) {
      if (revision === epoch) notify(error);
    }
    await list;
    if (revision === epoch) update({ initializing: false });
  }

  function subscribe(listener: () => void) {
    listeners.add(listener);
    if (listeners.size === 1) {
      const revision = ++epoch;
      queueMicrotask(() => {
        if (revision !== epoch) return;
        unsubscribe = api.subscribe(receive);
        void initialize(revision);
      });
    }
    return () => {
      if (!listeners.delete(listener) || listeners.size) return;
      epoch++;
      unsubscribe?.();
      unsubscribe = undefined;
      if (frame !== undefined) cancelAnimationFrame(frame);
      frame = undefined;
      for (const id of polling.keys()) cancelPoll(id);
      attempts.clear();
      deltas.clear();
      reads.clear();
      stopping.clear();
      listing = false;
    };
  }

  async function select(id: string | null) {
    if (id && (state.data.deletedIds[id] || state.data.deletingIds[id])) return;
    flush();
    const version = ++navigation;
    const revision = epoch;
    if (state.active) cancelPoll(state.active);
    if (!id || state.data.threads[id]) {
      update({ active: id, notice: '' });
      if (id) schedule(id);
      return;
    }
    try {
      const saved = await read(id);
      if (!current(id, revision) || version !== navigation) return;
      merge(saved);
      update({ active: id, notice: '' });
      schedule(id);
    } catch (error) {
      if (version === navigation && revision === epoch) notify(error);
    }
  }

  function draft(value: string) {
    update({ drafts: { ...state.drafts, [state.active ?? '']: value } });
  }

  async function dispatch(attempt: Attempt) {
    const { input } = attempt;
    const { conversationId: id, requestId } = input;
    const revision = epoch;
    attempts.set(id, attempt);
    cancelPoll(id);
    update({
      data: setPendingSubmission(clearConversationError(state.data, id), id, { ...input, status: 'sending' }),
      notice: '',
    });
    try {
      const saved = await api.send(input);
      if (!current(id, revision)) return;
      flush();
      const reply = saved.messages.at(-1);
      update({
        data: settleConversationSendSuccess(state.data, id, requestId, saved),
        ...(input.model === state.model && reply?.role === 'assistant' && reply.status === 'complete'
          ? { modelStatus: 'responded' as const } : {}),
      });
      attempts.delete(id);
    } catch (reason) {
      if (!current(id, revision)) return;
      flush();
      const error = chatError(reason);
      if (input.model === state.model) {
        if (error.code === 'provider_unavailable') update({ modelStatus: 'unreachable' });
        else if (error.code === 'provider_configuration') update({ modelStatus: 'configuration' });
        else if (error.code === 'provider_authentication') update({ modelStatus: 'authentication' });
        else if (error.code.startsWith('provider_') || error.code === 'invalid_response') update({ modelStatus: 'failed' });
      }
      const terminal = state.data.threads[id]?.messages.find(m => m.id === attempt.assistant);
      const committed = terminal?.status === 'error';
      update({ data: setPendingSubmission(state.data, id, {
        ...input, status: 'failed', failureKind: committed ? 'provider' : 'transport', error: error.message,
      }) });
      // A lost reply can still have been saved. Read once before offering any action.
      await reconcile(id);
    }
  }

  function blocked(id: string) {
    return state.initializing || !validModel(state.model) || !!state.data.deletingIds[id] ||
      (!!id && (isConversationStreaming(state.data, id) || !state.data.threads[id])) ||
      (!id && state.creating);
  }

  let creation = 0;
  async function send(content: string, regenerate = false, workspace?: string) {
    let id = state.active ?? '';
    if (blocked(id) || retrying.has(id)) return;
    if (!isSafeNonBlankText(content, CONVERSATION_LIMITS.maxMessageChars)) {
      notify(new ChatError('invalid_input'));
      return;
    }
    // A fresh composer submission or regeneration must not bypass reconciliation
    // if the previous attempt is still uncertain.
    const pending = state.data.pendingByConversation[id];
    if (pending?.status === 'failed' && pending.failureKind === 'transport') {
      if (!regenerate && pending.content === content) {
        await retry(false);
        if (state.active === id && state.drafts[id]?.trim() === content && !state.data.pendingByConversation[id]) draft('');
        return;
      }
      const revision = epoch;
      const previousDraft = state.drafts[id];
      retrying.add(id);
      try {
        const saved = await read(id);
        if (!current(id, revision) || state.active !== id) return;
        merge(saved);
        if (blocked(id) || (!regenerate && previousDraft !== state.drafts[id])) return;
      } catch (error) {
        if (current(id, revision)) notify(error);
        return;
      } finally {
        retrying.delete(id);
      }
    }
    const model = state.model;
    const original = state.drafts[id];
    if (!id) {
      const revision = epoch;
      const version = navigation;
      const attempt = ++creation;
      update({ creating: true, notice: '' });
      try {
        const created = await api.create(workspace);
        if (revision !== epoch || attempt !== creation) return;
        id = created.id;
        update({ data: upsertConversationRecord(state.data, created), creating: false,
          active: version === navigation ? id : state.active,
          drafts: { ...state.drafts, '': state.drafts[''] === original ? '' : state.drafts[''] } });
      } catch (error) {
        if (revision === epoch && attempt === creation) update({ creating: false, notice: chatError(error).message });
        return;
      }
    } else if (!regenerate) {
      draft('');
    }
    await dispatch({ input: { conversationId: id, content, model, requestId: crypto.randomUUID() } });
  }

  async function retry(fresh: boolean) {
    const id = state.active;
    if (!id || blocked(id) || retrying.has(id)) return;
    const attempt = attempts.get(id);
    const pending = state.data.pendingByConversation[id];
    if (!attempt || pending?.status !== 'failed' || fresh !== (pending.failureKind === 'provider')) return;
    const revision = epoch;
    retrying.add(id);
    try {
      const saved = await read(id);
      if (!current(id, revision) || attempts.get(id) !== attempt) return;
      merge(saved);
      if (blocked(id) || attempts.get(id) !== attempt || state.data.pendingByConversation[id]?.failureKind !== pending.failureKind) return;
      await dispatch(fresh ? { input: { ...attempt.input, requestId: crypto.randomUUID() } } : attempt);
    } catch (error) {
      if (current(id, revision)) notify(error);
    } finally {
      retrying.delete(id);
    }
  }

  async function stop() {
    const id = state.active;
    if (!id && state.creating) {
      creation++;
      update({ creating:false });
      return;
    }
    if (!id || stopping.has(id)) return;
    stopping.add(id);
    const revision = epoch;
    try {
      await api.stop(id);
      if (current(id, revision) && state.data.pendingByConversation[id]?.status !== 'sending') await reconcile(id);
    } catch (error) {
      if (current(id, revision)) notify(error);
    } finally {
      stopping.delete(id);
    }
  }

  async function rename(id: string, title: string) {
    const revision = epoch;
    try {
      if (!isSafeNonBlankText(title, 120)) throw new ChatError('invalid_input');
      await api.rename(id, title);
      if (current(id, revision)) update({ data: renameConversationInState(state.data, id, title.trim()) });
    } catch (error) { if (current(id, revision)) notify(error); }
  }

  async function remove(id: string) {
    if (state.data.deletingIds[id] || state.data.deletedIds[id]) return;
    const revision = epoch;
    update({ data: setConversationDeleting(state.data, id, true) });
    try {
      await api.remove(id);
      if (!current(id, revision)) return;
      cancelPoll(id);
      attempts.delete(id);
      deltas.delete(id);
      const drafts = { ...state.drafts };
      delete drafts[id];
      update({ data: removeConversationFromState(state.data, id), drafts,
        active: state.active === id ? null : state.active, notice: '' });
    } catch (error) {
      if (current(id, revision)) update({ data: setConversationDeleting(state.data, id, false), notice: chatError(error).message });
    }
  }

  return {
    subscribe, getSnapshot: () => state, draft, history, select, send, retry, stop, rename, remove,
    reconnect() {
      void history();
      if (state.active && state.data.pendingByConversation[state.active]?.status !== 'sending') void reconcile(state.active);
    },
    checked(model: string, status: ModelCheck['status']) {
      if (state.model === model) update({ modelStatus: status });
    },
    async saveModel(model: string, modelStatus?: ModelCheck['status']) {
      if (model && !validModel(model)) throw new ChatError('unsupported_model');
      const revision = epoch;
      await preferences?.save(model);
      if (revision === epoch) update({ model, modelStatus,
        notice: preferences ? '' : 'This server only supports model selection for this tab.' });
    },
    clearNotice() { update({ notice: '' }); },
    dismiss() {
      const id = state.active;
      if (!id || state.data.pendingByConversation[id]?.status === 'sending') return;
      attempts.delete(id);
      update({ data: setPendingSubmission(clearConversationError(state.data, id), id, null) });
    },
  };
}
