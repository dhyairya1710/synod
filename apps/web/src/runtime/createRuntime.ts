import type { Runtime } from '@synod/shared/contracts/runtime';
import type { Connection } from './connection';
import { isWebTransport, webRuntime } from './webRuntime';

interface Launch {
  desktop: boolean;
  demo: boolean;
  readyFactory?: () => Runtime;
  bridge?: unknown;
  web?: unknown;
  embedded?: boolean;
}

// The desktop marker and injected preload checks only fail closed in browser builds.
export function createRuntime(launch: Launch): Connection {
  try {
    if (launch.desktop || launch.bridge !== undefined) {
      return { state: 'error', kind: 'electron' };
    }
    if (launch.demo && launch.readyFactory) return { state: 'ready', runtime: launch.readyFactory() };
  } catch {
    return { state: 'error', kind: launch.demo ? 'demo' : 'electron' };
  }

  try {
    const web = launch.web;
    if (web === undefined) {
      return launch.embedded
        ? { state: 'error', kind: 'web', reason: 'missing' }
        : { state: 'unavailable', kind: 'web' };
    }
    if (isWebTransport(web)) return { state: 'web', kind: 'web', session: webRuntime(web) };
  } catch {
    // A broken global must not leak diagnostics or select another transport.
  }
  return { state: 'error', kind: 'web', reason: 'transport' };
}

export function bootstrap(): Connection {
  return createRuntime({
    desktop: window.location.hash === '#synod-desktop',
    demo: false,
    get bridge() {
      return (window as unknown as { electronAPI?: unknown }).electronAPI;
    },
    get web() {
      return window.synodWeb;
    },
    get embedded() {
      // This marker only selects recovery guidance after refresh. It grants no access.
      return !!window.document?.querySelector('script[src="/bootstrap.js"]');
    },
  });
}
