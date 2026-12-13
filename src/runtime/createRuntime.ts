import type { IElectronAPI } from '../types';
import { demoRuntime } from './demoRuntime';
import { electronRuntime } from './electronRuntime';
import type { Connection } from './types';

interface Launch {
  desktop: boolean;
  demo: boolean;
  bridge?: IElectronAPI;
}

// The desktop marker only makes validation stricter. It cannot supply privileges.
export function createRuntime(launch: Launch): Connection {
  const demo = launch.demo && !launch.desktop;
  try {
    if (demo) return { state: 'ready', runtime: demoRuntime() };
    const bridge = launch.bridge;
    if (bridge !== undefined) return { state: 'ready', runtime: electronRuntime(bridge) };
    if (launch.desktop) return { state: 'error', kind: 'electron' };
    return { state: 'unavailable', kind: 'web' };
  } catch {
    return { state: 'error', kind: demo ? 'demo' : 'electron' };
  }
}

export function bootstrap(): Connection {
  return createRuntime({
    desktop: window.location.hash === '#synod-desktop',
    demo: import.meta.env.MODE === 'demo',
    get bridge() {
      return window.electronAPI;
    },
  });
}
