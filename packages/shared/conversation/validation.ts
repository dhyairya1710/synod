import type { SendMessageInput } from './types';

export const CONVERSATION_LIMITS = {
  maxMessageChars: 65_536,
  maxTitleChars: 120,
  maxModelChars: 120,
  maxRequestIdChars: 128,
  maxWorkspaceChars: 4096,
  maxResponseChars: 500_000,
} as const;

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isConversationUuid(value: unknown): value is string {
  return typeof value === 'string' && UUID_PATTERN.test(value);
}

export function isSafeNonBlankText(value: unknown, maxLength: number): value is string {
  return (
    typeof value === 'string' &&
    value.length <= maxLength &&
    value.trim().length > 0 &&
    !value.includes('\0')
  );
}

export function validateConversationId(id: unknown): string {
  if (!isConversationUuid(id)) {
    throw Error('Invalid conversation ID.');
  }
  return id.toLowerCase();
}

export function validateConversationTitle(title: unknown): string {
  if (!isSafeNonBlankText(title, CONVERSATION_LIMITS.maxTitleChars)) {
    throw Error(`Title must be 1 to ${CONVERSATION_LIMITS.maxTitleChars} non-empty characters.`);
  }
  return title.trim();
}

export function validateWorkspacePath(workspace: unknown): string | undefined {
  if (workspace === undefined) return undefined;
  if (!isSafeNonBlankText(workspace, CONVERSATION_LIMITS.maxWorkspaceChars)) {
    throw Error('Invalid workspace path.');
  }
  return workspace.trim();
}

export function validateSendMessageInput(input: unknown): SendMessageInput {
  if (!input || typeof input !== 'object' || Object.getPrototypeOf(input) !== Object.prototype ||
      Object.keys(input).length !== 4) {
    throw Error('Invalid send message payload.');
  }
  const record = input as Record<string, unknown>;
  const conversationId = validateConversationId(record.conversationId);
  if (!isSafeNonBlankText(record.content, CONVERSATION_LIMITS.maxMessageChars)) {
    throw Error(`Message must be 1 to ${CONVERSATION_LIMITS.maxMessageChars} characters.`);
  }
  if (!isSafeNonBlankText(record.model, CONVERSATION_LIMITS.maxModelChars)) {
    throw Error('Select a conversation model.');
  }
  if (!isSafeNonBlankText(record.requestId, CONVERSATION_LIMITS.maxRequestIdChars)
      || !/^[\w.:-]+$/.test(record.requestId)) {
    throw Error('Missing request identifier.');
  }
  return {
    conversationId,
    content: record.content,
    model: record.model.trim(),
    requestId: record.requestId.trim(),
  };
}
