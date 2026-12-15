import type { ReactNode } from 'react';
import { RuntimeContext } from '@synod/shared/contracts/useRuntime';
import type { DesktopConnection } from '../adapters/createDesktopConnection';

export function DesktopProvider({
  initial,
  children,
}: {
  initial: DesktopConnection;
  children: ReactNode;
}) {
  if (initial.state === 'ready') {
    return <RuntimeContext.Provider value={initial.runtime}>{children}</RuntimeContext.Provider>;
  }
  return (
    <main className="runtime-failure">
      <h1>Synod</h1>
      <p role="alert">
        The desktop runtime could not initialize. Restart Synod or rebuild the desktop app.
      </p>
      <button className="synod-button synod-primary" onClick={() => window.location.reload()}>
        Retry
      </button>
    </main>
  );
}
