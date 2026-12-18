import { useSyncExternalStore } from 'react';
import { BrowserWorkspace } from './BrowserWorkspace';
import { Activity, Monitor, RefreshCw, ShieldCheck } from 'lucide-react';
import { SynodMark } from '@synod/ui/components/SynodMark';
import type { WebRuntime, WebStatus } from './webRuntime';
import './WebStatus.css';

const messages = {
  initializing: ['Connecting to Synod…', 'Checking the local server and your browser session.'],
  connected: ['Synod local server connected', 'This tab can check server status. It has no project access.'],
  disconnected: ['Connection lost', 'Check that Synod is still running, then retry in this tab.'],
  unavailable: ['Local server unavailable', 'This page has no connection to Synod. Run synod ui in a terminal and open the printed URL.'],
  missing: ['A new launch link is required', 'A refresh or a copied page address cannot restore this private session.'],
  transport: ['Browser connection unavailable', 'The browser helper could not start. Check your Synod installation.'],
  authentication: ['Session not authorized', 'The launch link may have expired or already been used, or your session has ended.'],
  bootstrap: ['Could not start a session', 'Synod could not confirm the one-time sign-in. The link cannot be retried safely.'],
  version: ['Incompatible server version', 'Update Synod and use the browser page bundled with that version.'],
  malformed: ['Invalid server response', 'Synod could not verify the local server’s reply. Check your installation.'],
};

type Status = WebStatus | { state: 'unavailable' } | { state: 'error'; reason: 'missing' };

export function WebSessionView({ session }: { session: WebRuntime }) {
  const status = useSyncExternalStore(session.subscribe, session.getSnapshot, session.getSnapshot);
  const fallback = <WebStatusView status={status} retry={session.retry} />;
  if (status.state === 'error' || !status.chat) return fallback;
  return <BrowserWorkspace chat={status.chat} online={status.state === 'connected'}
    project={status.state === 'connected' ? status.project : undefined}
    workflows={status.state === 'connected' ? status.workflows : undefined}>
    {status.state !== 'connected' && fallback}
  </BrowserWorkspace>;
}

export function WebStatusView({ status, retry }: {
  status: Status;
  retry?: () => void;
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
      </div>
    </main>
  );
}
