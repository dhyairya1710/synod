import { getProviderCapability } from '../conversation/capabilities';
import type {
  ChatMessage,
  Conversation,
  ConversationEvent,
  ConversationSummary,
} from '../conversation/types';
import type { AgentScan } from './agents';

export interface PendingSubmission {
  requestId: string;
  content: string;
  model: string;
  status: 'sending' | 'failed';
  error?: string;
}

export interface ConversationStoreState {
  summaries: ConversationSummary[];
  threads: Record<string, Conversation>;
  deletedIds: Record<string, true>;
  pendingByConversation: Record<string, PendingSubmission>;
  errorsByConversation: Record<string, string>;
}

export interface ConversationProviderStatus {
  available: boolean;
  model: string;
  origin?: string;
  reason?: string;
}

export function createInitialConversationState(): ConversationStoreState {
  return {
    summaries: [],
    threads: {},
    deletedIds: {},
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

  // Preserve any newer streamed deltas if a stale snapshot arrives while actively streaming.
  if (existing) {
    const existingLast = existing.messages.at(-1);
    const incomingLast = conversation.messages.at(-1);
    if (
      existingLast &&
      incomingLast &&
      existingLast.id === incomingLast.id &&
      existingLast.status === 'streaming' &&
      incomingLast.status === 'streaming' &&
      existingLast.content.length > incomingLast.content.length
    ) {
      merged = {
        ...conversation,
        messages: [
          ...conversation.messages.slice(0, -1),
          { ...incomingLast, content: existingLast.content },
        ],
      };
    }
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
  next[idx] = incoming;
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
    const base: Conversation = existing ?? {
      id: convId,
      title:
        state.summaries.find((s) => s.id === convId)?.title ?? 'New conversation',
      createdAt: state.summaries.find((s) => s.id === convId)?.createdAt ?? msg.createdAt,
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

  return {
    ...state,
    threads: nextThread ? { ...state.threads, [convId]: nextThread } : state.threads,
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

  return {
    summaries: state.summaries.filter((s) => s.id !== id),
    threads: nextThreads,
    deletedIds: { ...state.deletedIds, [id]: true },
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
    next[conversationId] = submission;
  }
  return {
    ...state,
    pendingByConversation: next,
  };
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

export function getLastUserPromptForRegeneration(conversation: Conversation | null): string | null {
  if (!conversation || !conversation.messages.length) return null;
  for (let i = conversation.messages.length - 1; i >= 0; i--) {
    if (conversation.messages[i].role === 'user') {
      return conversation.messages[i].content;
    }
  }
  return null;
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
      reason:
        'Enter an OpenAI-compatible model ID (for example gpt-4o or qwen2.5-coder:14b) to chat.',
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
        'SYNOD_CHAT_URL is invalid. Configure an HTTPS or loopback HTTP endpoint in the host environment and restart Synod.',
    };
  }

  return {
    available: true,
    model: candidate,
    origin: preview ? 'In-memory preview' : scan?.origin,
  };
}
