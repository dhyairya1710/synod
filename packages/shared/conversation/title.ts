export const DEFAULT_CONVERSATION_TITLE = 'New conversation';

const MAX_DERIVED_TITLE_LENGTH = 60;

export function deriveConversationTitle(firstUserMessage: string): string {
  const normalized = firstUserMessage.replace(/\s+/g, ' ').trim();
  if (!normalized) return DEFAULT_CONVERSATION_TITLE;
  if (normalized.length <= MAX_DERIVED_TITLE_LENGTH) return normalized;

  const sliced = Array.from(normalized).slice(0, MAX_DERIVED_TITLE_LENGTH - 1).join('');
  const lastSpace = sliced.lastIndexOf(' ');
  const cutoff = lastSpace >= 20 ? sliced.slice(0, lastSpace) : sliced;
  return `${cutoff.trimEnd()}…`;
}
