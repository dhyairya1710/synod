import { createElement, createRef } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { BossAPI } from '@synod/shared/workflows/boss';
import { routes } from '@synod/shared/workflows/boss';
import { RuntimeContext } from '@synod/shared/contracts/useRuntime';
import { BossPanel } from '@synod/ui/components/BossPanel';
import { BossPicker } from '@synod/ui/components/BossPicker';
import { ChangeReview } from '@synod/ui/review/ChangeReview';
import { ChatWorkspace } from '@synod/ui/chat/ChatWorkspace';
import { FirstRun } from '@synod/ui/workspace/FirstRun';
import {
  createDemoConversationApi,
  seedOrbitDemoConversation,
} from '../adapters/demoConversation';
import { demoRuntime } from '../adapters/demoRuntime';
import type { ConversationAPI } from '@synod/shared/conversation/types';
import {
  createBossPreview,
  isPreviewBoss,
  resetOrbitPreviewSession,
  reviseOrbitPreviewSession,
  simulateOrbitPreviewRecovery,
  startOrbitPreviewSession,
} from '../adapters/bossPreview';
import {
  ORBIT_SAMPLE_CONVERSATION_ID,
  ORBIT_SAMPLE_PLAN_STEPS,
  ORBIT_SAMPLE_REVISION_PROMPT,
  ORBIT_SAMPLE_SESSION_ID,
  ORBIT_SAMPLE_USER_PROMPT,
  createOrbitConversation,
  createOrbitRecoverySession,
  createOrbitSession,
  getOrbitAgentActivity,
  replaceOrbitConversationRecord,
} from './orbitDemoFixture';
import {
  createInitialConversationState,
  removeConversationFromState,
  upsertConversationRecord,
} from '@synod/shared/conversation/state';
import {
  buildReviewFiles,
  countReviewedFiles,
  isFileReviewed,
  reconcileReviewedMap,
  summarizeReviewTotals,
  toggleFileReviewed,
} from '@synod/shared/workflows/reviewModel';

describe('Orbit guided sample demo', () => {
  it('stays isolated from non-preview Boss/conversation services and avoids keyword routing', async () => {
    const fakeBoss: BossAPI = {
      list: vi.fn(async () => []),
      stop: vi.fn(async () => {}),
      request: vi.fn(async () => ({})),
    };
    const fakeConv: ConversationAPI = {
      list: vi.fn(async () => []),
      create: vi.fn(),
      get: vi.fn(),
      send: vi.fn(),
      stop: vi.fn(async () => {}),
      rename: vi.fn(async () => {}),
      remove: vi.fn(async () => {}),
      subscribe: vi.fn(() => () => {}),
    };

    expect(isPreviewBoss(fakeBoss)).toBe(false);
    expect(startOrbitPreviewSession(fakeBoss)).toBeNull();
    expect(seedOrbitDemoConversation(fakeConv, false)).toBeNull();

    // Ordinary chat typing sample keywords must NEVER trigger Orbit scenario
    const demoConvApi = createDemoConversationApi();
    const demoBoss = createBossPreview();
    expect(isPreviewBoss(demoBoss)).toBe(true);

    const chat = await demoConvApi.create();
    const reply = await demoConvApi.send({
      conversationId: chat.id,
      content: ORBIT_SAMPLE_USER_PROMPT,
      model: 'gpt-4o',
      requestId: 'ordinary-dark-mode-chat',
    });

    expect(reply.id).not.toBe(ORBIT_SAMPLE_CONVERSATION_ID);
    expect(reply.messages[1].content).toContain('Demo preview');
    expect(await demoBoss.list()).toEqual([]);
  });

  it('produces coherent 6-file Revision 1 and Revision 2 proposals with truthful partial coverage', () => {
    const rev1 = createOrbitSession(false, 1);
    const files1 = buildReviewFiles(rev1);
    expect(files1).toHaveLength(6);

    const totals1 = summarizeReviewTotals(files1);
    expect(totals1.newCount).toBe(2);
    expect(totals1.modifiedCount).toBe(3);
    expect(totals1.unknownBaseCount).toBe(1);
    expect(totals1.complete).toBe(false);
    expect(totals1.omittedCount).toBe(1);

    // Incomplete coverage warning + prior non-authoritative baseline note must render truthfully
    const html1 = renderToStaticMarkup(createElement(ChangeReview, { s: rev1 }));
    expect(html1).toContain('6 files');
    expect(html1).toContain('1 omitted');
    expect(html1).toContain('Incomplete coverage');
    expect(html1).toContain('Previous findings');
    expect(html1).toContain('not proof that the current unverified proposal passed');
    expect(html1).toContain('Apply changes acts on the complete proposed change set');

    // Mark unchanged CSS + modified types as reviewed in Revision 1
    let reviewed: Record<string, string> = {};
    const cssV1 = files1.find((f) => f.path === 'src/styles/theme.css')!;
    const typesV1 = files1.find((f) => f.path === 'src/theme/types.ts')!;
    const storageV1 = files1.find((f) => f.path === 'src/theme/storage.ts')!;
    reviewed = toggleFileReviewed(reviewed, cssV1);
    reviewed = toggleFileReviewed(reviewed, typesV1);
    reviewed = toggleFileReviewed(reviewed, storageV1);
    expect(countReviewedFiles(reviewed, files1)).toBe(3);

    // Revision 2 ("Use the system theme by default.") modifies types/storage/component/tests
    // while leaving src/styles/theme.css untouched -> its reviewed mark persists, others invalidate!
    const boss = createBossPreview();
    startOrbitPreviewSession(boss);
    const rev2 = reviseOrbitPreviewSession(boss)!;
    expect(rev2.id).toBe(ORBIT_SAMPLE_SESSION_ID);
    expect(rev2.version).toBe(2);

    const files2 = buildReviewFiles(rev2);
    const reconciled = reconcileReviewedMap(reviewed, files2);
    const cssV2 = files2.find((f) => f.path === 'src/styles/theme.css')!;
    const typesV2 = files2.find((f) => f.path === 'src/theme/types.ts')!;
    const storageV2 = files2.find((f) => f.path === 'src/theme/storage.ts')!;

    expect(isFileReviewed(reconciled, cssV2)).toBe(true);
    expect(isFileReviewed(reconciled, typesV2)).toBe(false);
    expect(isFileReviewed(reconciled, storageV2)).toBe(false);
    expect(countReviewedFiles(reconciled, files2)).toBe(1);
  });

  it('supports Stage 4-6 approval, simulated recovery with conflict guidance, and clean reset', async () => {
    const boss = createBossPreview();
    const s1 = startOrbitPreviewSession(boss)!;
    expect(s1.stage).toBe('REVIEW');

    // Revision 2
    const s2 = reviseOrbitPreviewSession(boss)!;
    expect(s2.brief.goal).toContain('system theme');

    // Apply -> Verify -> Accept -> Done
    const applying = await boss.request({
      action: 'apply',
      id: s2.id,
      digest: s2.digest,
      version: s2.version,
    });
    expect(applying.session?.stage).toBe('VERIFY');

    const verifying = await boss.request({
      action: 'run',
      id: applying.session!.id,
      digest: applying.session!.digest,
      version: applying.session!.version,
    });
    expect(verifying.session?.stage).toBe('ACCEPT');
    expect(verifying.session?.report).toContain('Simulated verification summary');
    expect(verifying.session?.report).toContain('Revision 2');

    const accepted = await boss.request({
      action: 'accept',
      id: verifying.session!.id,
      digest: verifying.session!.digest,
      version: verifying.session!.version,
    });
    expect(accepted.session?.stage).toBe('DONE');

    // Simulated interrupted apply & in-memory restore
    const rec = simulateOrbitPreviewRecovery(boss)!;
    expect(rec.stage).toBe('RECOVERY');
    expect(rec.recovery?.['src/styles/theme.css']).toBe('conflict');

    const restored = await boss.request({
      action: 'restore',
      id: rec.id,
      digest: rec.digest,
      version: rec.version,
    });
    expect(restored.session?.stage).toBe('CANCELLED');
    expect(restored.session?.restored).toBe(true);

    // Reset returns cleanly to Revision 1
    const reset = resetOrbitPreviewSession(boss)!;
    expect(reset.stage).toBe('REVIEW');
    expect(reset.version).toBe(1);
    expect(reset.brief.goal).toContain('remember user preference');
  });

  it('renders Orbit UI without repeated disclaimers, explains disabled recovery actions, and replaces Boss AI labels', () => {
    const emptyHtml = renderToStaticMarkup(
      createElement(ChatWorkspace, {
        conversation: null,
        draft: '',
        onDraftChange: vi.fn(),
        inputRef: createRef<HTMLTextAreaElement>(),
        preview: true,
        repoPath: '',
        onChooseFolder: vi.fn(),
        providerStatus: { available: true, model: 'demo-preview', origin: 'In-memory preview' },
        onSaveChatModel: vi.fn(async () => {}),
        onOpenSettings: vi.fn(),
        onStartWorkflow: vi.fn(),
        isStreaming: false,
        onSend: vi.fn(),
        onRetry: vi.fn(),
        onRegenerate: vi.fn(),
        onStop: vi.fn(),
        onRename: vi.fn(async () => {}),
        onDelete: vi.fn(async () => {}),
        onDismissError: vi.fn(),
        onExploreSample: vi.fn(),
      }),
    );
    expect(emptyHtml).toContain('Explore a sample project');

    const orbitConv = createOrbitConversation(true);
    expect(orbitConv.messages).toHaveLength(4);
    const orbitChatHtml = renderToStaticMarkup(
      createElement(ChatWorkspace, {
        conversation: orbitConv,
        draft: '',
        onDraftChange: vi.fn(),
        inputRef: createRef<HTMLTextAreaElement>(),
        preview: true,
        repoPath: orbitConv.workspace ?? '',
        onChooseFolder: vi.fn(),
        providerStatus: { available: true, model: 'demo-preview', origin: 'In-memory preview' },
        onSaveChatModel: vi.fn(async () => {}),
        onOpenSettings: vi.fn(),
        onStartWorkflow: vi.fn(),
        isStreaming: false,
        onSend: vi.fn(),
        onRetry: vi.fn(),
        onRegenerate: vi.fn(),
        onStop: vi.fn(),
        onRename: vi.fn(async () => {}),
        onDelete: vi.fn(async () => {}),
        onDismissError: vi.fn(),
        orbitSampleState: {
          conversationId: ORBIT_SAMPLE_CONVERSATION_ID,
          revisionPrompt: ORBIT_SAMPLE_REVISION_PROMPT,
          planSteps: ORBIT_SAMPLE_PLAN_STEPS,
          agentActivity: getOrbitAgentActivity(false),
          revised: false,
          sessionStage: 'REVIEW',
          onOpenReview: vi.fn(),
          onRevise: vi.fn(),
          onReset: vi.fn(),
        },
      }),
    );
    expect(orbitChatHtml).toContain('Implementation plan');
    expect(orbitChatHtml).toContain('Interface agent');
    expect(orbitChatHtml).toContain('Implementation agent');
    expect(orbitChatHtml).toContain('Reviewer');
    expect(orbitChatHtml).toContain('Open Review Centre');
    expect(orbitChatHtml).toContain(ORBIT_SAMPLE_REVISION_PROMPT);
    // Single Demo indicator pill in header, NOT repeated in assistant messages
    expect(orbitChatHtml.match(/Demo preview · Simulated/g) ?? []).toHaveLength(0);

    // Disabled recovery action explains why and what to do next + no Boss AI copy
    const recSession = createOrbitRecoverySession(createOrbitSession(false, 1));
    const bossHtml = renderToStaticMarkup(
      createElement(BossPanel, {
        api: createBossPreview(),
        preview: true,
        questions: [],
        goal: recSession.brief.goal,
        repo: recSession.brief.repo,
        models: routes,
        session: recSession,
        sampleSessionId: ORBIT_SAMPLE_SESSION_ID,
        update: vi.fn(),
        back: vi.fn(),
        busy: false,
        setBusy: vi.fn(),
        choose: vi.fn(),
      }),
    );
    expect(bossHtml).toContain('Resume apply &amp; verify is unavailable');
    expect(bossHtml).toContain('Restore original &amp; cancel');
    expect(bossHtml).not.toContain('Boss AI');

    const pickerHtml = renderToStaticMarkup(
      createElement(BossPicker, {
        value: routes,
        change: vi.fn(),
        discovery: { scan: undefined, simulated: true, failed: false, refresh: vi.fn() },
      }),
    );
    expect(pickerHtml).not.toContain('Boss AI');

    for (const step of ['welcome', 'models', 'practice'] as const) {
      const firstRunHtml = renderToStaticMarkup(
        <RuntimeContext.Provider value={demoRuntime()}>
          <FirstRun
            step={step}
            preview={true}
            ready={true}
            locked={false}
            controls={null}
            folder=""
            models={routes}
            move={vi.fn()}
            saveFolder={vi.fn(async () => {})}
            saveModels={vi.fn()}
          />
        </RuntimeContext.Provider>,
      );
      expect(firstRunHtml).not.toContain('Boss AI');
    }
  });

  it('replaces Orbit sample thread cleanly on explicit restart even after deletion', () => {
    const rev2 = createOrbitConversation(true);
    let state = upsertConversationRecord(createInitialConversationState(), rev2);
    state = removeConversationFromState(state, ORBIT_SAMPLE_CONVERSATION_ID);
    expect(state.deletedIds[ORBIT_SAMPLE_CONVERSATION_ID]).toBe(true);

    const rev1 = createOrbitConversation(false);
    state = replaceOrbitConversationRecord(state, rev1);
    expect(state.deletedIds[ORBIT_SAMPLE_CONVERSATION_ID]).toBeUndefined();
    expect(state.threads[ORBIT_SAMPLE_CONVERSATION_ID].messages).toHaveLength(2);
    expect(state.summaries.some((s) => s.id === ORBIT_SAMPLE_CONVERSATION_ID)).toBe(true);
  });
});
