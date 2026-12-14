import { createBossPreview } from '../utils/bossPreview';
import { createSynodPreviewApi, getPreviewEvents } from '../utils/synodPreview';
import { configuration, isConfig } from './configuration';
import type { Runtime } from './types';
import { createDemoConversationApi } from '../conversation/demoAdapter';

const key = 'synod_workspace_config'; // Existing browser-only preferences

export function demoRuntime(): Runtime {
  return {
    kind: 'demo',
    conversation: createDemoConversationApi(),
    clipboardHandoff: false,
    modifierKey: globalThis.navigator?.platform?.startsWith('Mac') ? '⌘' : 'Ctrl',
    workflows: createSynodPreviewApi(),
    boss: createBossPreview(),
    initialEvents: getPreviewEvents,
    config: configuration(
      async () => {
        try {
          const values: unknown = JSON.parse(localStorage.getItem(key) ?? 'null');
          if (isConfig(values)) return values;
        } catch {
          // Demo storage is optional.
        }
        return {};
      },
      async (values) => {
        try {
          localStorage.setItem(key, JSON.stringify(values));
          return 'saved';
        } catch {
          return 'session';
        }
      },
    ),
  };
}
