import { useEffect, type Dispatch, type SetStateAction } from 'react';
import type { ConversationAPI, ConversationEvent } from '@synod/shared/conversation/types';
import {
  applyConversationEvent, setConversationSummaries, type ConversationStoreState,
} from '@synod/shared/conversation/state';

// One subscription for the renderer. No dependency on the surface, file or selected thread.
export function useConversationFeed(
  api: ConversationAPI | undefined,
  publish: Dispatch<SetStateAction<ConversationStoreState>>,
  fail: (message: string) => void,
) {
  useEffect(() => {
    if (!api) return;
    let live = true;
    let frame: number | undefined;
    let pending: ConversationEvent[] = [];
    function flush() {
      if (frame !== undefined) cancelAnimationFrame(frame);
      frame = undefined;
      const batch = pending;
      pending = [];
      publish(previous => batch.reduce(applyConversationEvent, previous));
    }
    const release = api.subscribe(event => {
      if (!live) return;
      const last = pending.at(-1);
      if (event.type === 'delta' && last?.type === 'delta' &&
          last.messageId === event.messageId && last.conversationId === event.conversationId) {
        last.text += event.text;
      } else {
        pending.push({ ...event });
      }
      if (event.type !== 'delta') flush();
      else frame ??= requestAnimationFrame(flush);
    });
    // StrictMode can dispose the initial mount before the first request is needed.
    queueMicrotask(() => {
      if (!live) return;
      void api.list().then(
        list => { if (live) publish(previous => setConversationSummaries(previous, list)); },
        error => { if (live) fail('Could not load conversations. ' + String(error)); },
      );
    });
    return () => {
      live = false;
      if (frame !== undefined) cancelAnimationFrame(frame);
      release();
    };
  }, [api, publish, fail]);
}
