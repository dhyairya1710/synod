# Frontend runtime v1

Phase 04B adds an authenticated metadata adapter to the Phase 01B runtime selection boundary. The [Boss contract](boss-v1.md), CLI, engine events, IPC validation and host persistence still define desktop behaviour. Browser execution and recovery of in-flight work remain open under [P0-07](boss-migration-gaps.md).

## Launch policy

`src/main.tsx` calls `bootstrap()` once before rendering StrictMode. `createRuntime` checks the Electron and explicit demo cases before inspecting the [browser transport](web-runtime-v1.md). Read the table from top to bottom.

| Launch intent | Preload bridge | Result |
| --- | --- | --- |
| Desktop marker, including a conflicting demo mode | Valid | Electron ready |
| Desktop marker | Missing, invalid or throws | Electron error |
| Explicit demo without desktop marker | Ignored, even if present | Demo ready, or demo error if construction fails |
| Ordinary launch | Valid | Electron ready |
| Ordinary launch | Present but invalid, or throws | Electron error |
| Ordinary launch with a callable `window.synodWeb.read` | Absent | Initialize the metadata session |
| Broken web helper, or embedded page missing the helper after refresh | Absent | Web error with instructions for a new launch |
| Standalone browser without a helper | Absent | Web unavailable with an explicit demo option |

Electron main appends `#synod-desktop` to its entry document so a failed preload is distinguishable from a browser. The fragment only requires a valid bridge. It grants no IPC access. Existing main-process document and sender checks remain authoritative. Query parameters and user-agent strings play no role. A browser that supplies the fragment without a bridge sees the desktop error.

Only Vite mode `demo` or a click on **Open demo** from web unavailable requests simulation. The click applies to the current page. Reloading an ordinary browser returns to unavailable. No connection failure switches services or retries a mutation.

## Interface and capabilities

`src/runtime/types.ts` defines the `Connection` union. Only `ready` supplies the complete Electron or demo services to `useRuntime()` and mounts the workspace. The `web` branch owns a separate [metadata session](../../src/runtime/webRuntime.ts). Its [status view](../../src/runtime/WebStatus.tsx) displays connectivity, the authenticated session, embedding status, unavailable features and recovery instructions. It never mounts App, the chat composer, configuration, terminal or project components. The presence of the bootstrap script alone selects refresh guidance and grants no authority.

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
7. Run `npx --no-install vitest run src/runtime` for selection, delegation, metadata validation, cleanup, recovery and isolation checks. Run `npx --no-install vitest run electron/bossConformance.test.ts` for the existing Boss contract.
8. Follow the [embedded build procedure](web-runtime-v1.md#development-and-release-builds). Open a fresh launch link. Verify that the fragment disappears and the session connects. Reuse the link in a second tab, then refresh that tab. Expect authorization failure followed by fresh-link guidance. Take the first tab offline, wait for connection loss, restore the network and use **Retry connection**. The browser should issue only metadata reads during retry. Stop the server and check that a fresh launch connects.

## Browser session lifecycle

The server-supplied helper owns the only ticket exchange. React receives only an endpoint-limited read function. The adapter checks API version 1 on every reply, requires healthy status and authenticated state, and copies only the seven declared boolean capability fields. Advertised flags remain metadata. Each new operation needs an implemented interface and server authorization before its controls can appear.

The first subscriber schedules initialization in a microtask. React StrictMode can dispose the first subscription before I/O. The last unsubscribe cancels the timer and invalidates outstanding results. A generation check also discards late replies after timeout or retry. Only one check is scheduled at a time. Connected sessions check authenticated health ten seconds after each successful check. Background tab throttling can delay detection.

Each check has a 20-second deadline. A lost connection stops polling. **Retry connection** repeats discovery on the same helper, with no new exchange. Authentication errors, failed bootstrap, malformed replies and unsupported versions require a fresh launch or a compatible installation. Errors use fixed text. The adapter stores no credentials, raw errors or unrecognized server fields. See [reauthorization](web-runtime-v1.md#future-reauthorization) for refresh limitations.

Future execution needs authoritative run status, replay or reconciliation and operation-specific permissions. A lost connection cannot establish that a remote task stopped. Reconnection must never duplicate a submission.
