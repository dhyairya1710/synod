# Frontend runtime v1

Phase 04D connects the shared conversation workspace to the authenticated Rust browser transport. The [Boss contract](boss-v1.md), CLI, engine events, IPC validation and host persistence still define desktop behaviour. ASTRA-013 adds [single-file native workflows](workflow-http-v1.md). Full Boss parity remains open under [P0-07](boss-migration-gaps.md).

## Launch policy

`apps/web/src/main.tsx` calls `bootstrap()` once before rendering StrictMode (while `apps/electron/renderer/main.tsx` calls `bootstrapDesktop()`). `createRuntime` checks desktop markers and explicit demo cases before inspecting the [browser transport](web-runtime-v1.md). Read the table from top to bottom.

| Launch intent | Preload bridge | Result |
| --- | --- | --- |
| Desktop marker, including a conflicting demo mode | Valid | Electron ready |
| Desktop marker | Missing, invalid or throws | Electron error |
| Explicit demo without desktop marker | Ignored, even if present | Demo ready, or demo error if construction fails |
| Ordinary launch | Valid | Electron ready |
| Ordinary launch | Present but invalid, or throws | Electron error |
| Ordinary launch with a callable `window.synodWeb.read` | Absent | Authenticate and negotiate metadata and conversation capabilities |
| Broken web helper, or embedded page missing the helper after refresh | Absent | Web error with instructions for a new launch |
| Standalone browser without a helper | Absent | Web unavailable with an explicit demo option |

Electron main appends `#synod-desktop` to its entry document so a failed preload is distinguishable from a browser. The fragment only requires a valid bridge. It grants no IPC access. Existing main-process document and sender checks remain authoritative. Query parameters and user-agent strings play no role. A browser that supplies the fragment without a bridge sees the desktop error.

Only Vite mode `demo` or a click on **Open demo** from the standalone page or authenticated conversation sidebar requests simulation. The click applies to the current page. **Back to conversations** leaves the separate demo tree. Reloading an ordinary standalone browser returns to unavailable. No connection failure switches services or retries a mutation.

## Interface and capabilities

`apps/web/src/runtime/connection.ts` defines the `Connection` union and `packages/shared/contracts/runtime.ts` defines `Runtime`. Only Electron and explicit demo mounts supply the full services to `useRuntime()`. The `web` branch owns a separate [session](../../apps/web/src/runtime/webRuntime.ts). Its [status view](../../apps/web/src/runtime/WebStatus.tsx) displays connectivity and recovery instructions. When the authenticated server supports conversation streaming and exposes all seven helper methods, [BrowserWorkspace](../../apps/web/src/runtime/BrowserWorkspace.tsx) mounts the shared ChatWorkspace, Markdown renderer and conversation history. With an authorized root, the web session additionally supplies validated [project](../../apps/web/src/adapters/webProject.ts) and [workflow](../../apps/web/src/adapters/webWorkflows.ts) adapters. They share the existing IDE shell and Review Centre. The Windows host can authorize a project through its folder picker. [Project tasks](repository-tasks.md) and single-file Boss reviews have separate contracts. The browser has no unrestricted shell or window-control API. The presence of the bootstrap script alone selects refresh guidance and grants no authority.

| Member | Electron | Demo |
| --- | --- | --- |
| `boss: BossAPI` | Request, list and stop via preload | In-memory interview, manual exchange and simulated stages |
| `workflows: ISynodAPI` | History, status, existing gated init, DAG controls, start, cancellation and streams | In-memory runs and timed events |
| `config` | Load and save workspace defaults through the host | Browser preferences or session-only state |
| `discover` | Installed agents and configured model origin | Absent |
| `chooseFolder` | Optional native picker returning a path or null | Absent |
| `terminal`, `controls` | Optional terminal session and window operations | Absent |
| `modifierKey`, `clipboardHandoff` | Platform shortcut label and real workflow handoff instructions | Browser shortcut label, no engine clipboard instructions |
| `initialEvents` | Absent | Seeded sample history |

The Electron adapter validates platform, both domain APIs including both listeners, configuration and discovery before rendering. Each optional group must be complete or absent. The UI hides unavailable controls and terminal shortcuts. Manual path entry remains available. No component receives generic IPC send or invoke access. Domain calls preserve their payloads, rejection and cancellation semantics. A false cancellation result for a still-active run is unconfirmed. A refused desktop save rejects.

Only the demo adapter constructs the two preview services and supplies sample event history. It never reads the preload bridge or contacts providers. The persistent **Demo** strip identifies simulated tasks, including during setup. Paths are labels in demo, and reload discards runs. Manual interview copy and paste remains available.

## Transport inventory

The baseline is `cbfba220`. The last column identifies the new owner or consumer.

| Previous frontend dependency | Runtime boundary |
| --- | --- |
| App inferred preview, read and saved defaults, chose window actions and a terminal placeholder | Runtime identity, guarded config, optional controls and terminal |
| SynodOrchestrator independently selected Boss and engine fallbacks, seeded history, opened folders and registered listeners | One runtime pair, optional initial events and picker, paired workflow subscription |
| BossPicker and discovery inferred preview from global availability. BossPanel and FirstRun validated routes against discovery | Explicit demo identity and runtime discovery result |
| FirstRun and SettingsModal called the native picker | Optional chooser |
| Terminal called shell methods and registered a data listener | Typed terminal capability with its own cleanup |
| Flow and StepInspector inferred clipboard instructions from preload presence | Clipboard handoff capability |
| workspaceLabels read platform. Setup and model preferences used browser keys | Runtime modifier label and runtime-scoped preferences |
| Global Window declaration assumed a bridge | Optional global read only in bootstrap. The Electron adapter validates the supplied value |

ChangeReview, WorkflowCanvas, RunList and TaskComposer use supplied domain data and callbacks. The preload still owns IPC channel bindings. Main and validation still enforce host privileges.

## Lifecycle and storage

- Construction registers no listeners. The orchestrator effect owns one event/end pair. Cleanup deactivates callbacks, cancels the pending frame and removes both listeners once. A failed second registration releases the first. A subscription failure blocks the workspace and offers reload.
- The existing `StreamLifecycle` buffers early events, matches stream IDs and handles early or repeated ends. The orchestrator flushes its batch before finishing a stream. Terminal tabs own their sessions and the panel releases the output listener on unmount.
- Versions guard Boss history, workflow lists and run selection. Discovery ignores results after cleanup. Only the latest live configuration read can unlock writes. Starting another read or disposing the active read locks saves. Failed or malformed desktop reads leave defaults locked.
- Desktop uses the existing host configuration store, `boss.routes`, `synod.sidebar` and `synod.setup.v1.desktop`. Demo uses `synod_workspace_config`, `synod.demo.routes`, `synod.demo.sidebar` and `synod.setup.v1.preview`. Shared historical model and sidebar keys are deliberately ignored by demo. Browser storage failures can limit saves to the session. Terminal width is a local layout preference.

## Development and manual verification

Install with `npm ci`. Use a disposable checkout for `npm run build` if the generated folders must stay untouched. Keep the built renderer, main and preload together. Use a fresh desktop profile, a scratch repository and local manual replies for these checks.

1. Run `npm run dev:web` or open the built `dist/index.html`. Verify the unavailable explanation and absence of tasks. Reload with `?demo=true` and expect the same screen.
2. Click **Open demo**. Check the strip during setup, skip setup, open sample history and switch between Flow and Graph. Check that the terminal is absent. Reload and confirm that the ordinary browser returns to unavailable.
3. Run `npm run dev:demo` and verify direct entry with the strip. Try a simulated task and reload to check that task data resets.
4. In a browser open the built page with `#synod-desktop` and reload. Expect a desktop error and **Retry**. Repeat with a browser test harness injecting `window.electronAPI = { boss: {} }` before page scripts. Neither case should show sample runs.
5. Run `npm run dev` or launch the built Electron app with a local CLI available. Use a saved manual CLI run to check history, Flow and Graph. Change a default folder, save and reload. Verify the saved path. Open the terminal, wait for the shell prompt and close it.
6. Select manual Boss routes in the disposable workspace. Answer the interview, review the brief, confirm the scratch AGENTS file, approve the plan and submit controlled plan, build and verification replies. Accept the result. Do not select a paid provider.
7. Run `npx --no-install vitest run apps/web/src/runtime apps/electron/adapters` for selection, delegation, metadata validation, cleanup, recovery and isolation checks. Run `npx --no-install vitest run apps/electron/main/bossConformance.test.ts` for the existing Boss contract.
8. Follow the [embedded build procedure](web-runtime-v1.md#development-and-release-builds). Open a fresh launch link. Verify that the fragment disappears and the session connects. Reuse the link in a second tab, then refresh that tab. Expect authorization failure followed by fresh-link guidance. Take the first tab offline, wait for connection loss, restore the network and use **Retry connection**. Connection recovery may refresh metadata, chat, workspace and workflow state. It must never replay a mutation. Stop the server and check that a fresh launch connects.

## Browser session lifecycle

The server-supplied helper owns the only ticket exchange. The adapter checks API version 1 on every metadata reply and requires healthy status, authenticated state and seven declared boolean capability fields. Older metadata-only sessions retain the status view. A complete conversation helper also requires typed provider configuration, streaming preference and reachability metadata. Only recognized fields reach React.

The first subscriber schedules initialization in a microtask. React StrictMode can dispose the first subscription before I/O. The last unsubscribe cancels the timer and invalidates outstanding results. A generation check also discards late replies after timeout or retry. Only one check is scheduled at a time. Connected sessions check authenticated health ten seconds after each successful check. Background tab throttling can delay detection.

Each check has a 20-second deadline. A lost connection stops polling. **Retry connection** repeats discovery on the same helper, with no new exchange. Authentication errors, failed bootstrap, malformed replies and unsupported versions require a fresh launch or a compatible installation. Errors use fixed text. The adapter stores no credentials, raw errors or unrecognized server fields. See [reauthorization](web-runtime-v1.md#future-reauthorization) for refresh limitations.

[Workflow sessions](../../apps/web/src/runtime/workflowSession.ts) reconcile subscriptions by reading history and run status. A disconnected observer never restarts a workflow. The chat action transfers a draft to the IDE. Only the IDE start action submits the selected file and task. A reviewed marker is distinct from permission to apply.

## Browser conversations

The [browser adapter](../../apps/web/src/adapters/webConversation.ts) implements ConversationAPI over the [v1 helper](conversation-http-v1.md#browser-integration). It validates UUIDs, dates, complete pairs, lengths and per-turn event order. A streaming assistant ID is the stop target. Stop requested before admission waits for that ID. A successful terminal must agree with the stream and the subsequent GET. Provider bodies and unrecognized diagnostics are discarded.

The [chat session](../../apps/web/src/runtime/chatSession.ts) subscribes before loading history. It keeps transient drafts and submissions per thread. New chat opens a blank composer and creates a record on first send. A failed create preserves the draft. Existing history loads on selection. Confirmed deletions leave a tombstone so late reads and events cannot recreate them. Failed deletion leaves the thread visible. The UI coalesces deltas per animation frame, flushes before terminal records, and routes updates by both thread and assistant identity. An active reply can continue while a different conversation is selected.

On an interrupted send, reconcile against saved history. Only a selected detached streaming reply receives periodic GETs. Retry repeats the same conversation, request ID, content and model after another read. **Try again** on a confirmed failed turn and **Regenerate** are deliberate new submissions and can incur a second provider charge. Browser disconnection leaves the host running. A new launch uses the same Rust history and model preference. A refresh requires a new launch link.

To verify locally, start a controlled OpenAI-compatible server, configure `SYNOD_CHAT_URL` in the host environment and run the [embedded build](web-runtime-v1.md#development-and-release-builds). Save a named model, send two messages, stop a third, switch threads and rename a chat. After restarting on a new port, select the saved conversation and check its stopped partial text. **Open demo** creates an independent simulated workspace. Returning keeps live history separate.
