import { getProviderCapability } from '../conversation/capabilities';
import type {
  ChatMessage,
  Conversation,
  ConversationEvent,
  ConversationSummary,
} from '../conversation/types';
import type { AgentScan } from './agents';

export type FailureDisposition = 'transport' | 'provider';

export interface PendingSubmission {
  requestId: string;
  conversationId: string;
  content: string;
  model: string;
  status: 'sending' | 'failed';
  failureKind?: FailureDisposition;
  error?: string;
}

export interface ConversationStoreState {
  summaries: ConversationSummary[];
  threads: Record<string, Conversation>;
  deletedIds: Record<string, true>;
  deletingIds: Record<string, true>;
  committedRequestIds: Record<string, true>;
  pendingByConversation: Record<string, PendingSubmission>;
  errorsByConversation: Record<string, string>;
}

export interface ConversationProviderStatus {
  available: boolean;
  model: string;
  origin?: string;
  reason?: string;
}

export type ConversationRecencyGroup =
  | 'Today'
  | 'Yesterday'
  | 'Previous 7 days'
  | 'Older';

export interface ConversationGroup {
  label: ConversationRecencyGroup;
  items: ConversationSummary[];
}

export function createInitialConversationState(): ConversationStoreState {
  return {
    summaries: [],
    threads: {},
    deletedIds: {},
    deletingIds: {},
    committedRequestIds: {},
    pendingByConversation: {},
    errorsByConversation: {},
  };
}

function sortSummaries(items: ConversationSummary[]): ConversationSummary[] {
  return [...items].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

function toSummary(conv: Conversation): ConversationSummary {
  return {
    id: conv.id,
    title: conv.title,
    createdAt: conv.createdAt,
    updatedAt: conv.updatedAt,
    ...(conv.workspace ? { workspace: conv.workspace } : {}),
  };
}

function isTerminalStatus(status: ChatMessage['status']): boolean {
  return status === 'complete' || status === 'stopped' || status === 'error';
}

function mergeMessage(existing: ChatMessage, incoming: ChatMessage): ChatMessage {
  const existingTerminal = isTerminalStatus(existing.status);
  const incomingTerminal = isTerminalStatus(incoming.status);

  // Never let a late streaming snapshot regress a terminal message.
  if (existingTerminal && !incomingTerminal) {
    return existing;
  }
  if (!existingTerminal && incomingTerminal) {
    return incoming;
  }
  if (!existingTerminal && !incomingTerminal) {
    return existing.content.length > incoming.content.length ? existing : incoming;
  }
  // Both terminal: preserve non-empty content if an older snapshot lacks it.
  if (!incoming.content && existing.content) {
    return existing;
  }
  return incoming;
}

function mergeConversationMessages(
  existingMessages: ChatMessage[],
  incomingMessages: ChatMessage[],
): ChatMessage[] {
  if (existingMessages.length === 0) return incomingMessages;
  if (incomingMessages.length === 0) return existingMessages;

  const existingById = new Map(existingMessages.map((m) => [m.id, m]));
  const seen = new Set<string>();
  const merged: ChatMessage[] = [];

  for (const msg of incomingMessages) {
    const prev = existingById.get(msg.id);
    merged.push(prev ? mergeMessage(prev, msg) : msg);
    seen.add(msg.id);
  }

  // Retain newer local messages appended while an older snapshot was in flight.
  for (const prev of existingMessages) {
    if (!seen.has(prev.id)) {
      merged.push(prev);
    }
  }

  return merged;
}

export function setConversationSummaries(
  state: ConversationStoreState,
  summaries: ConversationSummary[],
): ConversationStoreState {
  const filtered = summaries.filter((s) => !state.deletedIds[s.id]);
  return {
    ...state,
    summaries: sortSummaries(filtered),
  };
}

export function upsertConversationRecord(
  state: ConversationStoreState,
  conversation: Conversation,
): ConversationStoreState {
  if (state.deletedIds[conversation.id]) return state;
  const existing = state.threads[conversation.id];
  let merged = conversation;

  if (existing) {
    const mergedMessages = mergeConversationMessages(existing.messages, conversation.messages);
    const keepExistingMeta = existing.updatedAt > conversation.updatedAt;
    merged = {
      ...conversation,
      title:
        keepExistingMeta && existing.title
          ? existing.title
          : conversation.title || existing.title,
      updatedAt: keepExistingMeta ? existing.updatedAt : conversation.updatedAt,
      messages: mergedMessages,
    };
  }

  const nextSummary = toSummary(merged);
  const summaries = sortSummaries([
    nextSummary,
    ...state.summaries.filter((s) => s.id !== merged.id),
  ]);

  return {
    ...state,
    summaries,
    threads: {
      ...state.threads,
      [merged.id]: merged,
    },
  };
}

function upsertMessageInList(messages: ChatMessage[], incoming: ChatMessage): ChatMessage[] {
  const idx = messages.findIndex((m) => m.id === incoming.id);
  if (idx === -1) {
    return [...messages, incoming];
  }
  const next = messages.slice();
  next[idx] = mergeMessage(next[idx], incoming);
  return next;
}

export function applyConversationEvent(
  state: ConversationStoreState,
  event: ConversationEvent,
): ConversationStoreState {
  const convId = event.type === 'message' ? event.message.conversationId : event.conversationId;
  if (state.deletedIds[convId]) return state;

  const existing = state.threads[convId];

  if (event.type === 'message') {
    const msg = event.message;
    const summaryMeta = state.summaries.find((s) => s.id === convId);
    const base: Conversation = existing ?? {
      id: convId,
      title: summaryMeta?.title ?? 'New conversation',
      createdAt: summaryMeta?.createdAt ?? msg.createdAt,
      updatedAt: msg.createdAt,
      messages: [],
    };
    const nextMessages = upsertMessageInList(base.messages, msg);
    const updatedConv: Conversation = {
      ...base,
      updatedAt: msg.createdAt > base.updatedAt ? msg.createdAt : base.updatedAt,
      messages: nextMessages,
    };

    let nextErrors = state.errorsByConversation;
    if (msg.role === 'assistant' && (msg.status === 'complete' || msg.status === 'stopped')) {
      if (convId in state.errorsByConversation) {
        const copy = { ...state.errorsByConversation };
        delete copy[convId];
        nextErrors = copy;
      }
    }

    // Recording an assistant turn means the host already accepted and consumed this requestId.
    let nextCommitted = state.committedRequestIds;
    const activePending = state.pendingByConversation[convId];
    if (
      msg.role === 'assistant' &&
      activePending?.status === 'sending' &&
      !nextCommitted[activePending.requestId]
    ) {
      nextCommitted = { ...nextCommitted, [activePending.requestId]: true };
    }

    const nextSummaries = sortSummaries([
      toSummary(updatedConv),
      ...state.summaries.filter((s) => s.id !== convId),
    ]);

    return {
      ...state,
      summaries: nextSummaries,
      threads: {
        ...state.threads,
        [convId]: updatedConv,
      },
      committedRequestIds: nextCommitted,
      errorsByConversation: nextErrors,
    };
  }

  if (event.type === 'delta') {
    if (!existing) return state;
    const idx = existing.messages.findIndex((m) => m.id === event.messageId);
    if (idx === -1) return state;
    const target = existing.messages[idx];
    // Authoritative terminal status freezes content against late deltas.
    if (target.status !== 'streaming') return state;

    const nextMessages = existing.messages.slice();
    nextMessages[idx] = {
      ...target,
      content: target.content + event.text,
    };

    return {
      ...state,
      threads: {
        ...state.threads,
        [convId]: {
          ...existing,
          messages: nextMessages,
        },
      },
    };
  }

  // event.type === 'error'
  let nextThread = existing;
  if (existing && event.messageId) {
    const idx = existing.messages.findIndex((m) => m.id === event.messageId);
    if (idx !== -1 && existing.messages[idx].status === 'streaming') {
      const nextMessages = existing.messages.slice();
      nextMessages[idx] = { ...nextMessages[idx], status: 'error' };
      nextThread = { ...existing, messages: nextMessages };
    }
  }

  let nextCommitted = state.committedRequestIds;
  const activePending = state.pendingByConversation[convId];
  if (
    event.messageId &&
    activePending?.status === 'sending' &&
    !nextCommitted[activePending.requestId]
  ) {
    nextCommitted = { ...nextCommitted, [activePending.requestId]: true };
  }

  return {
    ...state,
    threads: nextThread ? { ...state.threads, [convId]: nextThread } : state.threads,
    committedRequestIds: nextCommitted,
    errorsByConversation: {
      ...state.errorsByConversation,
      [convId]: event.message,
    },
  };
}

export function renameConversationInState(
  state: ConversationStoreState,
  id: string,
  title: string,
): ConversationStoreState {
  if (state.deletedIds[id]) return state;
  const now = new Date().toISOString();
  const thread = state.threads[id];
  return {
    ...state,
    summaries: sortSummaries(
      state.summaries.map((s) => (s.id === id ? { ...s, title, updatedAt: now } : s)),
    ),
    threads: thread
      ? {
          ...state.threads,
          [id]: { ...thread, title, updatedAt: now },
        }
      : state.threads,
  };
}

export function setConversationDeleting(
  state: ConversationStoreState,
  id: string,
  deleting: boolean,
): ConversationStoreState {
  if (deleting) {
    return {
      ...state,
      deletingIds: { ...state.deletingIds, [id]: true },
    };
  }
  if (!state.deletingIds[id]) return state;
  const nextDeleting = { ...state.deletingIds };
  delete nextDeleting[id];
  return {
    ...state,
    deletingIds: nextDeleting,
  };
}

export function removeConversationFromState(
  state: ConversationStoreState,
  id: string,
): ConversationStoreState {
  const nextThreads = { ...state.threads };
  delete nextThreads[id];
  const nextPending = { ...state.pendingByConversation };
  delete nextPending[id];
  const nextErrors = { ...state.errorsByConversation };
  delete nextErrors[id];
  const nextDeleting = { ...state.deletingIds };
  delete nextDeleting[id];

  return {
    ...state,
    summaries: state.summaries.filter((s) => s.id !== id),
    threads: nextThreads,
    deletedIds: { ...state.deletedIds, [id]: true },
    deletingIds: nextDeleting,
    pendingByConversation: nextPending,
    errorsByConversation: nextErrors,
  };
}

export function setPendingSubmission(
  state: ConversationStoreState,
  conversationId: string,
  submission: PendingSubmission | null,
): ConversationStoreState {
  const next = { ...state.pendingByConversation };
  if (!submission) {
    delete next[conversationId];
  } else {
    const resolvedFailureKind: FailureDisposition | undefined =
      submission.status === 'failed'
        ? submission.failureKind ??
          (state.committedRequestIds[submission.requestId] ? 'provider' : 'transport')
        : undefined;
    next[conversationId] = resolvedFailureKind
      ? { ...submission, failureKind: resolvedFailureKind }
      : submission;
  }
  return {
    ...state,
    pendingByConversation: next,
  };
}

export function settleConversationSendSuccess(
  state: ConversationStoreState,
  conversationId: string,
  requestId: string,
  updated: Conversation,
): ConversationStoreState {
  const nextState = upsertConversationRecord(state, updated);
  const last = nextState.threads[conversationId]?.messages.at(-1);
  // If a retry hit a deduplicated failed host record, mark requestId consumed so it cannot endlessly retry.
  if (last?.role === 'assistant' && last.status === 'error') {
    const existingPending = nextState.pendingByConversation[conversationId];
    return {
      ...setPendingSubmission(
        {
          ...nextState,
          committedRequestIds: { ...nextState.committedRequestIds, [requestId]: true },
        },
        conversationId,
        {
          requestId,
          conversationId,
          content: existingPending?.content ?? getLastUserPromptForRegeneration(updated) ?? '',
          model: existingPending?.model ?? '',
          status: 'failed',
          failureKind: 'provider',
          error:
            nextState.errorsByConversation[conversationId] ||
            'The previous provider attempt failed. Retry with a fresh request.',
        },
      ),
    };
  }
  return setPendingSubmission(clearConversationError(nextState, conversationId), conversationId, null);
}

export function clearConversationError(
  state: ConversationStoreState,
  conversationId: string,
): ConversationStoreState {
  if (!(conversationId in state.errorsByConversation)) return state;
  const next = { ...state.errorsByConversation };
  delete next[conversationId];
  return {
    ...state,
    errorsByConversation: next,
  };
}

export function isConversationStreaming(
  state: ConversationStoreState,
  conversationId: string | null,
): boolean {
  if (!conversationId) return false;
  if (state.pendingByConversation[conversationId]?.status === 'sending') return true;
  const thread = state.threads[conversationId];
  return !!thread?.messages.some((m) => m.status === 'streaming');
}

export function isConversationFailed(
  state: ConversationStoreState,
  conversationId: string,
): boolean {
  if (state.pendingByConversation[conversationId]?.status === 'failed') return true;
  if (conversationId in state.errorsByConversation) return true;
  const last = state.threads[conversationId]?.messages.at(-1);
  return last?.role === 'assistant' && last.status === 'error';
}

export function getLastUserPromptForRegeneration(conversation: Conversation | null): string | null {
  if (!conversation || !conversation.messages.length) return null;
  for (let i = conversation.messages.length - 1; i >= 0; i--) {
    if (conversation.messages[i].role === 'user') {
      return conversation.messages[i].content;
    }
  }
  return null;
}

export function groupConversationsByRecency(
  summaries: ConversationSummary[],
  now = Date.now(),
): ConversationGroup[] {
  const startOfToday = new Date(now);
  startOfToday.setHours(0, 0, 0, 0);
  const todayMs = startOfToday.getTime();
  const yesterdayMs = todayMs - 86_400_000;
  const weekMs = todayMs - 7 * 86_400_000;

  const buckets: Record<ConversationRecencyGroup, ConversationSummary[]> = {
    Today: [],
    Yesterday: [],
    'Previous 7 days': [],
    Older: [],
  };

  for (const item of summaries) {
    const updatedMs = Date.parse(item.updatedAt);
    if (!Number.isFinite(updatedMs) || updatedMs >= todayMs) {
      buckets.Today.push(item);
    } else if (updatedMs >= yesterdayMs) {
      buckets.Yesterday.push(item);
    } else if (updatedMs >= weekMs) {
      buckets['Previous 7 days'].push(item);
    } else {
      buckets.Older.push(item);
    }
  }

  return (['Today', 'Yesterday', 'Previous 7 days', 'Older'] as const)
    .filter((label) => buckets[label].length > 0)
    .map((label) => ({ label, items: buckets[label] }));
}

export function resolveConversationProvider(options: {
  hasConversationApi: boolean;
  preview: boolean;
  configuredChatModel: string | undefined;
  bossTriageRoute: string;
  scan?: AgentScan;
}): ConversationProviderStatus {
  const { hasConversationApi, preview, configuredChatModel, bossTriageRoute, scan } = options;

  if (!hasConversationApi) {
    return {
      available: false,
      model: '',
      reason: 'Conversation capability is unavailable in this runtime.',
    };
  }

  let candidate = '';
  if (configuredChatModel !== undefined) {
    candidate = configuredChatModel.trim();
  } else if (getProviderCapability(bossTriageRoute).supported) {
    candidate = bossTriageRoute.trim();
  } else if (preview) {
    candidate = 'demo-preview';
  }

  if (!candidate) {
    return {
      available: false,
      model: '',
      origin: scan?.origin,
      reason: 'Select an OpenAI-compatible model ID to enable natural chat.',
    };
  }

  const capability = getProviderCapability(candidate);
  if (!capability.supported) {
    return {
      available: false,
      model: candidate,
      origin: scan?.origin,
      reason: capability.reason,
    };
  }

  if (!preview && scan?.origin && !scan.origin.startsWith('http')) {
    return {
      available: false,
      model: candidate,
      origin: scan.origin,
      reason:
        'SYNOD_CHAT_URL is unavailable or invalid. Configure it in the host environment and restart Synod.',
    };
  }

  return {
    available: true,
    model: candidate,
    origin: preview ? 'In-memory preview' : scan?.origin,
  };
}
