import { useState, type ReactNode } from 'react';
import { createRuntime } from './createRuntime';
import { RuntimeContext } from './useRuntime';
import type { Connection } from './types';

export function RuntimeProvider({ initial, children }: { initial: Connection; children: ReactNode }) {
  const [connection, setConnection] = useState(initial);
  if (connection.state === 'ready') {
    return <RuntimeContext.Provider value={connection.runtime}>{children}</RuntimeContext.Provider>;
  }
  const web = connection.state === 'unavailable';
  const message =
    connection.state === 'initializing'
      ? 'Opening Synod…'
      : connection.state === 'disconnected'
        ? 'Connection lost. Check task status before retrying work.'
        : web
          ? 'This build cannot connect to the local engine. Open the desktop app for real tasks.'
          : connection.kind === 'electron'
            ? 'The desktop runtime could not initialize. Restart Synod or rebuild the desktop app.'
            : 'The demo could not initialize. Reload this page to try again.';
  return (
    <main className="runtime-failure">
      <h1>Synod</h1>
      <p role="alert">{message}</p>
      {web && (
        <button
          className="synod-button synod-primary"
          onClick={() => setConnection(createRuntime({ desktop: false, demo: true }))}
        >
          Open demo
        </button>
      )}
      {connection.state === 'error' && (
        <button className="synod-button synod-primary" onClick={() => window.location.reload()}>
          Retry
        </button>
      )}
    </main>
  );
}
