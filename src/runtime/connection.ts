import type { Runtime } from '@synod/shared/contracts/runtime';
import type { WebRuntime } from './webRuntime';

export type Connection =
  | { state: 'ready'; runtime: Runtime }
  | { state: 'web'; kind: 'web'; session: WebRuntime }
  | { state: 'unavailable'; kind: 'web' }
  | { state: 'error'; kind: 'web'; reason: 'missing' | 'transport' }
  | { state: 'error'; kind: 'electron' | 'demo' };
