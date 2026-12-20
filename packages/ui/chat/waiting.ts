import type { ChatMessage } from '@synod/shared/conversation/types';
import type { PendingSubmission } from '@synod/shared/conversation/state';

export function waitingForText(
  creating: boolean,
  streaming: boolean,
  last: Pick<ChatMessage, 'role' | 'status' | 'content'> | undefined,
  pending: PendingSubmission['status'] | undefined,
  error: boolean,
) {
  if (error || pending === 'failed') return false;
  if (creating) return true;
  if (pending === 'sending') {
    return last?.role !== 'assistant' || last.status !== 'streaming' || !last.content.trim();
  }
  if (!streaming) return false;
  return last?.role !== 'assistant' || (last.status === 'streaming' && !last.content.trim());
}
