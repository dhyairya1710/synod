import type { ISynodAPI } from '../types/workflow';

// Own the two listeners as a pair. Ignore queued callbacks after effect teardown.
export function subscribeWorkflow(
  api: ISynodAPI,
  event: Parameters<ISynodAPI['onEvent']>[0],
  end: Parameters<ISynodAPI['onStreamEnd']>[0],
) {
  let live = true;
  const offEvent = api.onEvent((payload) => {
    if (live) event(payload);
  });
  try {
    const offEnd = api.onStreamEnd((payload) => {
      if (live) end(payload);
    });
    return () => {
      if (!live) return;
      live = false;
      try {
        offEvent();
      } finally {
        offEnd();
      }
    };
  } catch (error) {
    live = false;
    offEvent();
    throw error;
  }
}
