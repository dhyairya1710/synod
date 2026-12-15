import { flushSync } from 'react-dom';

// Keep navigation interruptible. Only replace the old view after it has
// been captured, so a slow model or folder dialog never freezes the page.
export function changeView(commit: () => void, back = false) {
  if (
    !document.startViewTransition ||
    document.hidden ||
    document.documentElement.dataset.input === 'keyboard' ||
    matchMedia('(prefers-reduced-motion: reduce)').matches
  ) {
    commit();
    return;
  }
  const root = document.documentElement;
  root.dataset.direction = back ? 'back' : 'forward';
  const transition = document.startViewTransition(() => flushSync(commit));
  void transition.ready.catch(() => {
    /* A later navigation can supersede this one. */
  });
  return transition;
}
