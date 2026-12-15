import type { Runtime } from '@synod/shared/contracts/runtime';
import type { IElectronAPI } from '../preload/bridge';
import { electronRuntime } from './electronRuntime';

export type DesktopConnection =
  | { state: 'ready'; runtime: Runtime }
  | { state: 'error'; kind: 'electron' };

interface DesktopLaunch {
  desktop: boolean;
  bridge?: IElectronAPI;
}

export function createDesktopConnection(launch: DesktopLaunch): DesktopConnection {
  try {
    const bridge = launch.bridge;
    if (bridge !== undefined) return { state: 'ready', runtime: electronRuntime(bridge) };
  } catch {
    // Sanitize incomplete or throwing preload bridge initialization errors.
  }
  return { state: 'error', kind: 'electron' };
}

export function bootstrapDesktop(): DesktopConnection {
  return createDesktopConnection({
    desktop: window.location.hash === '#synod-desktop',
    get bridge() {
      return window.electronAPI;
    },
  });
}
