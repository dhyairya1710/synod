import { useState, type ReactNode } from 'react';
import { createRuntime } from './createRuntime';
import { RuntimeContext } from '@synod/shared/contracts/useRuntime';
import type { Connection } from './connection';
import { WebSessionView, WebStatusView } from './WebStatus';

export function RuntimeProvider({ initial, children }: { initial: Connection; children: ReactNode }) {
  const [connection, setConnection] = useState(initial);
  if (connection.state === 'ready') {
    return <RuntimeContext.Provider value={connection.runtime}>{children}</RuntimeContext.Provider>;
  }
  if (connection.state === 'web') return <WebSessionView session={connection.session}>{children}</WebSessionView>;
  if (connection.state === 'unavailable') {
    return <WebStatusView status={connection}
      openDemo={() => setConnection(createRuntime({ desktop: false, demo: true }))} />;
  }
  if (connection.kind === 'web') return <WebStatusView status={connection} />;
  const message = connection.kind === 'electron'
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
