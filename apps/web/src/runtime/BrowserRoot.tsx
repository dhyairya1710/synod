import type { Connection } from './connection';
import { WebSessionView, WebStatusView } from './WebStatus';

// Demo and Electron have independent entry points. Never mount their app in a browser session.
export function BrowserRoot({initial}: {initial: Connection}) {
  if (initial.state === 'web') return <WebSessionView session={initial.session} />;
  if (initial.state !== 'ready' && initial.kind === 'web') return <WebStatusView status={initial} />;
  return <WebStatusView status={{state:'error', reason:'transport'}} />;
}
