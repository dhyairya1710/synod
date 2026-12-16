# Shared Frontend Architecture (`packages/`)

Reusable TypeScript logic and React UI live under `packages/` with strict unidirectional dependencies:

```mermaid
flowchart LR
  Web["apps/web"] --> UI["packages/ui"]
  Web --> Shared["packages/shared"]
  Web -. "Demo only" .-> Demo["packages/demo"]
  Electron["apps/electron"] --> UI
  Electron --> Shared
  UI --> Shared
  Demo --> Shared
```

## `packages/shared` (`@synod/shared`)

Pure, runtime-agnostic TypeScript modules with **zero** Electron, Node.js, or React component UI dependencies:

- [`types/workflow.ts`](../../packages/shared/types/workflow.ts): Rust CLI/engine schemas (`SynodWorkflowRun`, `SynodStepNode`, `SynodBotTurn`, `EngineEvent`, `ISynodAPI`).
- [`contracts/`](../../packages/shared/contracts):
  - `runtime.ts`: `Runtime`, `Configuration`, `Terminal`, `WindowControls`, and `DemoSampleDriver` dependency-injection contracts.
  - `useRuntime.ts`: React `RuntimeContext` and `useRuntime()` hook.
  - `configuration.ts` & `subscriptions.ts`: Generation-guarded config lifecycle and paired workflow stream cleanup.
- [`conversation/`](../../packages/shared/conversation):
  - `types.ts`, `capabilities.ts`, `prompt.ts`, `title.ts`, `validation.ts`, and `state.ts` (immutable `ConversationStoreState` reducer/selectors, recency grouping, failure classification).
- [`workflows/`](../../packages/shared/workflows):
  - `boss.ts`: Boss workflow state types, brief validation, managed `AGENTS.md` boundary rendering (`boss/plugins.json`, `boss/SYSTEM_PROMPT.md`, `boss/templates/AGENTS.md`).
  - `orchestrator.ts`, `flow.ts`, `output.ts`, `streamLifecycle.ts`, `reviewModel.ts`, `reviewNavigation.ts`, `reviewDiff.ts`, `diffBlocks.ts`.
- [`utils/`](../../packages/shared/utils):
  - `agents.ts`, `discovery.ts`, `setup.ts`, `markdownTables.ts`, `transition.ts`, `workspaceKeyboard.ts`, `workspaceLabels.ts`.

## `packages/ui` (`@synod/ui`)

Matte Obsidian design system and shared React presentation layer (never imports `packages/demo` or `apps/*`):

- [`styles/`](../../packages/ui/styles): `index.css` CSS tokens (`#0B0B0B` canvas, `#151515` surface, `#292929` borders, `#F2F2F2` text, `#F04432` accent) + `fonts.ts` loading bundled `@fontsource-variable/geist` and `@fontsource-variable/jetbrains-mono` offline via Vite `?inline` data URLs.
- [`assets/`](../../packages/ui/assets): `favicon.svg`.
- [`chat/`](../../packages/ui/chat): `ChatWorkspace.tsx`, `ChatMarkdown.tsx`, `SourceCode.tsx` (bounded line-oriented syntax tokenizer without `dangerouslySetInnerHTML`).
- [`review/`](../../packages/ui/review): `ChangeReview.tsx`, `ReviewHeader.tsx`, `ReviewFileList.tsx`, `ReviewTabs.tsx`, `ReviewDiffViewer.tsx` (Unified/Split/Original/Proposed modes, 150-line pagination, hunk stepping, FNV-1a reviewed progress), `ReviewEvidence.tsx`.
- [`workspace/`](../../packages/ui/workspace): `WorkspaceShell.tsx` (Chat / IDE switcher, Ctrl/Cmd+K command palette, collapsible rail, responsive mobile overlay), `SynodOrchestrator.tsx`, `SynodApp.tsx`, `FirstRun.tsx`, `SettingsModal.tsx`, `Terminal.tsx`, `useWorkspaceMode.ts`, `useConversationFeed.ts`.
- [`components/`](../../packages/ui/components): `Controls.tsx`, `SynodMark.tsx`, `BossPanel.tsx`, `BossPicker.tsx`, `Flow.tsx`, `WorkflowCanvas.tsx`, `StepInspector.tsx`, `RunList.tsx`, `TaskComposer.tsx`, `InterviewExchange.tsx`.

## `packages/demo` (`@synod/demo`)

Isolated simulation layer used exclusively when running `npm run dev:demo` or explicitly clicking **Open demo**:

- [`fixtures/orbitDemoFixture.ts`](../../packages/demo/fixtures/orbitDemoFixture.ts): Guided 6-file Orbit dark-mode sample (`Revision 1` -> `Revision 2`, partial diff coverage, simulated interrupted restore).
- [`adapters/demoConversation.ts`](../../packages/demo/adapters/demoConversation.ts), [`bossPreview.ts`](../../packages/demo/adapters/bossPreview.ts), [`synodPreview.ts`](../../packages/demo/adapters/synodPreview.ts), [`demoRuntime.ts`](../../packages/demo/adapters/demoRuntime.ts): In-memory adapters supplying `Runtime.sample` (`orbitDemoSample`) so UI components remain fixture-free.
