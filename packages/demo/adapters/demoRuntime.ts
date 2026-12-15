import { configuration, isConfig } from '@synod/shared/contracts/configuration';
import type { DemoSampleDriver, Runtime } from '@synod/shared/contracts/runtime';
import {
  ORBIT_SAMPLE_CONVERSATION_ID,
  ORBIT_SAMPLE_PLAN_STEPS,
  ORBIT_SAMPLE_REVISION_PROMPT,
  ORBIT_SAMPLE_SESSION_ID,
  getOrbitAgentActivity,
  replaceOrbitConversationRecord,
} from '../fixtures/orbitDemoFixture';
import {
  createBossPreview,
  resetOrbitPreviewSession,
  reviseOrbitPreviewSession,
  simulateOrbitPreviewRecovery,
  startOrbitPreviewSession,
} from './bossPreview';
import { createDemoConversationApi, seedOrbitDemoConversation } from './demoConversation';
import { createSynodPreviewApi, getPreviewEvents } from './synodPreview';

const key = 'synod_workspace_config'; // Existing browser-only preferences

export const orbitDemoSample: DemoSampleDriver = {
  conversationId: ORBIT_SAMPLE_CONVERSATION_ID,
  sessionId: ORBIT_SAMPLE_SESSION_ID,
  revisionPrompt: ORBIT_SAMPLE_REVISION_PROMPT,
  planSteps: ORBIT_SAMPLE_PLAN_STEPS,
  activity: getOrbitAgentActivity,
  seedConversation: seedOrbitDemoConversation,
  startSession: startOrbitPreviewSession,
  reviseSession: reviseOrbitPreviewSession,
  simulateRecovery: simulateOrbitPreviewRecovery,
  resetSession: resetOrbitPreviewSession,
  replaceConversation: replaceOrbitConversationRecord,
};

export function demoRuntime(): Runtime {
  return {
    kind: 'demo',
    conversation: createDemoConversationApi(),
    clipboardHandoff: false,
    modifierKey: globalThis.navigator?.platform?.startsWith('Mac') ? '⌘' : 'Ctrl',
    workflows: createSynodPreviewApi(),
    boss: createBossPreview(),
    initialEvents: getPreviewEvents,
    sample: orbitDemoSample,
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
