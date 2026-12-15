import { useState, useSyncExternalStore, type ReactNode } from 'react';
import { BrowserWorkspace } from './BrowserWorkspace';
import { createRuntime } from './createRuntime';
import { RuntimeContext } from '@synod/shared/contracts/useRuntime';
import type { Connection } from './connection';
import { Activity, Monitor, RefreshCw, ShieldCheck } from 'lucide-react';
import { SynodMark } from '@synod/ui/components/SynodMark';
import type { WebRuntime, WebStatus } from './webRuntime';
import './WebStatus.css';

const messages = {
  initializing: ['Connecting to Synod…', 'Checking the local server and your browser session.'],
  connected: ['Synod local server connected', 'This tab can check server status. It has no project access.'],
  disconnected: ['Connection lost', 'Check that Synod is still running, then retry in this tab.'],
  unavailable: ['Local server unavailable', 'This page has no connection to Synod. Open the desktop app for real tasks.'],
  missing: ['A new launch link is required', 'A refresh or a copied page address cannot restore this private session.'],
  transport: ['Browser connection unavailable', 'The browser helper could not start. Check your Synod installation.'],
  authentication: ['Session not authorized', 'The launch link may have expired or already been used, or your session has ended.'],
  bootstrap: ['Could not start a session', 'Synod could not confirm the one-time sign-in. The link cannot be retried safely.'],
  version: ['Incompatible server version', 'Update Synod and use the browser page bundled with that version.'],
  malformed: ['Invalid server response', 'Synod could not verify the local server’s reply. Check your installation.'],
};

type Status = WebStatus | { state: 'unavailable' } | { state: 'error'; reason: 'missing' };

export function WebSessionView({ session, children }: { session: WebRuntime; children: ReactNode }) {
  const status = useSyncExternalStore(session.subscribe, session.getSnapshot, session.getSnapshot);
  const [demo, setDemo] = useState<Connection | null>(null);
  const fallback = <WebStatusView status={status} retry={session.retry} />;
  if (status.state === 'error' || !status.chat) return fallback;
  // Keep the authenticated store mounted across transient outages and the explicit
  // demo. Only the separate demo tree receives a full workspace runtime.
  const sample = demo && (
    <div className="web-sample">
      <button className="synod-button" onClick={() => setDemo(null)}>Back to conversations</button>
      {demo.state === 'ready' ? <RuntimeContext.Provider value={demo.runtime}>{children}</RuntimeContext.Provider>
        : <p role="alert">The demo could not start.</p>}
    </div>
  );
  return <BrowserWorkspace chat={status.chat} online={status.state === 'connected'}
    openDemo={() => setDemo(createRuntime({ desktop: false, demo: true }))}>
    {sample || (status.state !== 'connected' && fallback)}
  </BrowserWorkspace>;
}

export function WebStatusView({ status, retry, openDemo }: {
  status: Status;
  retry?: () => void;
  openDemo?: () => void;
}) {
  const [title, description] = messages[status.state === 'error' ? status.reason : status.state];
  return (
    <main className="web-status">
      <div className="web-status-content">
        <SynodMark />
        <header role="status" aria-atomic="true">
          <h1>{title}</h1>
          <p>{description}</p>
        </header>
        {status.state === 'connected' && (
          <section className="web-capabilities" aria-label="Available capabilities">
            <dl>
              <div><dt><Activity />Server health</dt><dd>Healthy</dd></div>
              <div><dt><ShieldCheck />Browser session</dt><dd>Authenticated</dd></div>
              <div><dt><Monitor />Interface</dt><dd>{status.capabilities.embeddedFrontend ? 'Embedded' : 'Standalone'}</dd></div>
            </dl>
            <h2>Awaiting browser support</h2>
            <p>Conversations, streaming, workflows, the terminal, project inspection and file changes.</p>
          </section>
        )}
        {status.state === 'disconnected' && (
          <button className="synod-button synod-primary" onClick={retry}>
            <RefreshCw size={15} /> Retry connection
          </button>
        )}
        {status.state !== 'initializing' && (
          <p className="web-recovery">
            {status.state === 'unavailable'
              ? <>Run <code>synod ui</code> in a terminal and use the page it opens.</>
              : <>For a fresh session, stop the server with <kbd>Ctrl+C</kbd>, run <code>synod ui</code> again and use the new link.</>}
          </p>
        )}
        {status.state === 'unavailable' && (
          <button className="synod-button" onClick={openDemo}>Open demo</button>
        )}
      </div>
    </main>
  );
}
