import { type ReactNode } from 'react';
import { RuntimeContext } from '@synod/shared/contracts/useRuntime';
import type { Connection } from './connection';
import { WebSessionView, WebStatusView } from './WebStatus';

export function RuntimeProvider({ initial, children }: { initial: Connection; children: ReactNode }) {
  if (initial.state === 'ready') {
    return <RuntimeContext.Provider value={initial.runtime}>{children}</RuntimeContext.Provider>;
  }
  if (initial.state === 'web') return <WebSessionView session={initial.session} />;
  if (initial.state === 'unavailable') {
    return <WebStatusView status={initial} />;
  }
  if (initial.kind === 'web') return <WebStatusView status={initial} />;
  const message = initial.kind === 'electron'
    ? 'The desktop runtime could not initialize. Restart Synod or rebuild the desktop app.'
    : 'The demo could not initialize. Reload this page to try again.';
  return (
    <main className="runtime-failure">
      <h1>Synod</h1>
      <p role="alert">{message}</p>
      <button className="synod-button synod-primary" onClick={() => window.location.reload()}>
        Retry
      </button>
    </main>
  );
}
