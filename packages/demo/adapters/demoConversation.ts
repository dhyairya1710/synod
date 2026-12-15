import { getProviderCapability } from '@synod/shared/conversation/capabilities';
import { DEFAULT_CONVERSATION_TITLE, deriveConversationTitle } from '@synod/shared/conversation/title';
import {
  ORBIT_SAMPLE_CONVERSATION_ID,
  createOrbitConversation,
} from '../fixtures/orbitDemoFixture';
import type {
  ChatMessage,
  Conversation,
  ConversationAPI,
  ConversationEvent,
  ConversationSummary,
  SendMessageInput,
} from '@synod/shared/conversation/types';
import {
  validateConversationId,
  validateConversationTitle,
  validateSendMessageInput,
  validateWorkspacePath,
} from '@synod/shared/conversation/validation';

type StoredDemoConversation = Conversation & {
  processedRequestIds: Set<string>;
};

const SEEDED_ID = '00000000-0000-4000-8000-000000000001';

type OrbitConversationControl = {
  seedOrbit: (revised: boolean) => Conversation;
};

const orbitConversationControls = new WeakMap<ConversationAPI, OrbitConversationControl>();

export function seedOrbitDemoConversation(
  api: ConversationAPI | undefined,
  revised = false,
): Conversation | null {
  if (!api) return null;
  return orbitConversationControls.get(api)?.seedOrbit(revised) ?? null;
}

function cloneConversation(conv: StoredDemoConversation): Conversation {
  return {
    id: conv.id,
    title: conv.title,
    createdAt: conv.createdAt,
    updatedAt: conv.updatedAt,
    ...(conv.workspace ? { workspace: conv.workspace } : {}),
    messages: conv.messages.map((m) => ({ ...m })),
  };
}

function toSummary(conv: StoredDemoConversation): ConversationSummary {
  return {
    id: conv.id,
    title: conv.title,
    createdAt: conv.createdAt,
    updatedAt: conv.updatedAt,
    ...(conv.workspace ? { workspace: conv.workspace } : {}),
  };
}

export function createDemoConversationApi(): ConversationAPI {
  const now = new Date().toISOString();
  const conversations = new Map<string, StoredDemoConversation>([
    [
      SEEDED_ID,
      {
        id: SEEDED_ID,
        title: 'Demo conversation preview',
        createdAt: now,
        updatedAt: now,
        messages: [
          {
            id: '00000000-0000-4000-8000-000000000011',
            conversationId: SEEDED_ID,
            role: 'assistant',
            content:
              'Demo preview · Simulated in-memory conversation. No model server or project files are accessed here.',
            createdAt: now,
            status: 'complete',
          },
        ],
        processedRequestIds: new Set(),
      },
    ],
  ]);

  const listeners = new Set<(event: ConversationEvent) => void>();
  const activeControllers = new Map<string, AbortController>();

  const emit = (event: ConversationEvent) => {
    for (const listener of listeners) {
      listener(event);
    }
  };

  const api: ConversationAPI = {
    async list() {
      return Array.from(conversations.values(), toSummary).sort((a, b) =>
        b.updatedAt.localeCompare(a.updatedAt),
      );
    },

    async create(workspace?: string) {
      const validWorkspace = validateWorkspacePath(workspace);
      const id = crypto.randomUUID();
      const ts = new Date().toISOString();
      const record: StoredDemoConversation = {
        id,
        title: DEFAULT_CONVERSATION_TITLE,
        createdAt: ts,
        updatedAt: ts,
        ...(validWorkspace ? { workspace: validWorkspace } : {}),
        messages: [],
        processedRequestIds: new Set(),
      };
      conversations.set(id, record);
      return cloneConversation(record);
    },

    async get(id: string) {
      const validId = validateConversationId(id);
      const record = conversations.get(validId);
      if (!record) throw Error('Conversation not found.');
      return cloneConversation(record);
    },

    async send(rawInput: SendMessageInput) {
      const input = validateSendMessageInput(rawInput);
      const capability = getProviderCapability(input.model);
      if (!capability.supported) {
        throw Error(capability.reason);
      }
      const record = conversations.get(input.conversationId);
      if (!record) throw Error('Conversation not found.');
      if (record.processedRequestIds.has(input.requestId)) {
        return cloneConversation(record);
      }
      if (activeControllers.has(input.conversationId)) {
        throw Error('A response is already generating for this conversation.');
      }

      const controller = new AbortController();
      activeControllers.set(input.conversationId, controller);
      record.processedRequestIds.add(input.requestId);

      const userTime = new Date().toISOString();
      const userMessage: ChatMessage = {
        id: crypto.randomUUID(),
        conversationId: input.conversationId,
        role: 'user',
        content: input.content,
        createdAt: userTime,
        status: 'complete',
      };
      if (record.title === DEFAULT_CONVERSATION_TITLE && record.messages.length === 0) {
        record.title = deriveConversationTitle(input.content);
      }
      record.messages.push(userMessage);
      record.updatedAt = userTime;
      emit({ type: 'message', message: { ...userMessage } });

      const assistantId = crypto.randomUUID();
      const assistantMessage: ChatMessage = {
        id: assistantId,
        conversationId: input.conversationId,
        role: 'assistant',
        content: '',
        createdAt: new Date().toISOString(),
        status: 'streaming',
      };
      record.messages.push(assistantMessage);
      emit({ type: 'message', message: { ...assistantMessage } });

      try {
        await new Promise<void>((resolve) => {
          const timer = setTimeout(resolve, 40);
          controller.signal.addEventListener(
            'abort',
            () => {
              clearTimeout(timer);
              resolve();
            },
            { once: true },
          );
        });

        if (!conversations.has(input.conversationId)) {
          return cloneConversation(record);
        }

        if (controller.signal.aborted) {
          assistantMessage.status = 'stopped';
        } else {
          const reply =
            `Demo preview (${input.model}) · Simulated in-memory reply to "${input.content.trim().slice(0, 120)}". ` +
            'No live model server was contacted and no workspace files were read or modified.';
          assistantMessage.content = reply;
          assistantMessage.status = 'complete';
        }

        record.updatedAt = new Date().toISOString();
        emit({ type: 'message', message: { ...assistantMessage } });
        return cloneConversation(record);
      } finally {
        if (activeControllers.get(input.conversationId) === controller) {
          activeControllers.delete(input.conversationId);
        }
      }
    },

    async stop(id: string) {
      const validId = validateConversationId(id);
      activeControllers.get(validId)?.abort();
    },

    async rename(id: string, title: string) {
      const validId = validateConversationId(id);
      const validTitle = validateConversationTitle(title);
      const record = conversations.get(validId);
      if (!record) throw Error('Conversation not found.');
      record.title = validTitle;
      record.updatedAt = new Date().toISOString();
    },

    async remove(id: string) {
      const validId = validateConversationId(id);
      activeControllers.get(validId)?.abort();
      activeControllers.delete(validId);
      conversations.delete(validId);
    },

    subscribe(listener: (event: ConversationEvent) => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };

  orbitConversationControls.set(api, {
    seedOrbit(revised: boolean) {
      const base = createOrbitConversation(revised);
      const record: StoredDemoConversation = {
        ...base,
        messages: base.messages.map((m) => ({ ...m })),
        processedRequestIds: new Set(),
      };
      conversations.set(ORBIT_SAMPLE_CONVERSATION_ID, record);
      return cloneConversation(record);
    },
  });

  return api;
}
