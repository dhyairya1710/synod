import type { IElectronAPI } from '@synod/shared/types/workflow';
import { demoRuntime } from '@synod/demo/adapters/demoRuntime';
import { electronRuntime } from './electronRuntime';
import type { Connection } from './connection';
import { isWebTransport, webRuntime } from './webRuntime';

interface Launch {
  desktop: boolean;
  demo: boolean;
  bridge?: IElectronAPI;
  web?: unknown;
  embedded?: boolean;
}

// The desktop marker only makes validation stricter. It cannot supply privileges.
export function createRuntime(launch: Launch): Connection {
  const demo = launch.demo && !launch.desktop;
  try {
    if (demo) return { state: 'ready', runtime: demoRuntime() };
    const bridge = launch.bridge;
    if (bridge !== undefined) return { state: 'ready', runtime: electronRuntime(bridge) };
    if (launch.desktop) return { state: 'error', kind: 'electron' };
  } catch {
    return { state: 'error', kind: demo ? 'demo' : 'electron' };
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
    demo: import.meta.env.MODE === 'demo',
    get bridge() {
      return window.electronAPI;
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
