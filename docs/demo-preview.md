# Synod Interactive Product Demo (`mode: demo`)

Synod's browser demo preview runs the real React application (`SynodOrchestrator`, `ChatWorkspace`, `BossPanel`, and `ChangeReview`) against an in-memory demo runtime (`packages/demo/adapters/demoRuntime.ts`). It never opens local files, executes shell commands, contacts AI providers, or writes to disk.

---

## Launch Commands

### Development server (recommended for local preview)

```bash
npm run dev:demo
```

Runs `vite --mode demo --host 127.0.0.1`. Opens the interactive workspace at the printed local URL (typically `http://127.0.0.1:5173/`).

### Disposable production-style demo bundle

```bash
npx --no-install vite build --mode demo --outDir /tmp/synod-demo-dist
npx --no-install vite preview --outDir /tmp/synod-demo-dist --host 127.0.0.1 --port 4173
```

Clean frontend installation on a fresh checkout:

```bash
npm ci --ignore-scripts
```

> Use `--ignore-scripts` when verifying frontend-only/web workflows if Electron binary download scripts are unnecessary in CI or restricted environments.

---

## How to Start the Guided Sample (`Orbit`)

1. Launch the demo workspace and complete (or skip) the quick preview setup if shown.
2. On the empty chat screen (`What are we building?`), ordinary chat works independently for any typed message (no keyword triggers exist).
3. Click **`Explore a sample project`** below the shortcut hint to open the explicit **Orbit (`orbit-web`)** dark-mode walkthrough:
   - **Stage 1 — Conversation**: User prompt *"Add dark mode and remember my preference between visits."* paired with a concise architectural explanation of Orbit's theme tokens and storage layer.
   - **Stage 2 — Implementation plan**: Expandable 3-step plan (`Introduce theme preference storage`, `Add the appearance control`, `Verify persistence and keyboard behavior`).
   - **Stage 3 — Agent activity**: Collapsible simulated activity across `Interface agent`, `Implementation agent`, and `Reviewer`.
   - **Stage 4 — Review Centre**: Click **`Open Review Centre`** to open Orbit inside the live `BossPanel` + `ChangeReview` UI (6 files: 2 new, 3 modified, and `src/styles/palette-reference.json` with missing original base content showing accurate incomplete coverage totals).
   - **Stage 5 — Revision (`"Use the system theme by default."`)**: Trigger the explicit revision action from either the Orbit conversation card or the Review Centre sample bar. `src/theme/types.ts`, `src/theme/storage.ts`, `src/components/AppearanceToggle.tsx`, and `src/theme/storage.test.ts` update to Revision 2 (`version` increments) and invalidate their reviewed checkmarks via real SHA/FNV fingerprinting, while unchanged `src/styles/theme.css` preserves its reviewed checkmark.
   - **Stage 6 — Simulated completion & restoration**: Click **`Apply changes & verify`**, **`Accept result`**, and optionally **`Simulate interrupted restore`** -> **`Restore original & cancel`** to inspect non-destructive conflict recovery explanations and in-memory restoration.

---

## What Is Simulated vs. What Is Genuine

### Genuinely implemented UI & client logic

- **`ChangeReview` diff engine & state**: Real `diff`-based line comparison (`packages/shared/workflows/reviewDiff.ts`), FNV-1a content fingerprinting, session-isolated review progress (`sessionStorage`), split/unified/original/proposed modes, folded gap expansion, hunk stepping (`↑ / ↓`), keyboard navigation (`J`, `K`, `V`, `Esc`), file search & filtering, and raw source copy.
- **Conversation workspace state**: Thread switching, rename/delete lifecycle, message Markdown rendering & code-block copy, scroll tracking, request ID tracking, and provider capability gating (`packages/shared/conversation/state.ts`).
- **Accessibility & responsiveness**: Real desktop and narrow mobile (`390px`–`1920px`) layouts, keyboard focus management, and reduced-motion rules.

### Explicitly simulated (in-memory only)

- **Orbit sample conversation & agent summaries** (`packages/demo/fixtures/orbitDemoFixture.ts`, `packages/demo/adapters/demoConversation.ts`).
- **Staged preview workflow & verification reports** (`packages/demo/adapters/bossPreview.ts`, `packages/demo/adapters/synodPreview.ts`) — clearly labeled `Simulated` / `Demo preview`; no real host commands, compiler checks, tests, or git/file mutations execute.
- **Recovery / restoration state** — updates only the in-memory `Map` in `bossPreview.ts` and leaves real files untouched.

---

## How to Reset the Sample Demo

- Click **`Restart sample`** from either the **Orbit action card** at the bottom of the sample conversation or the **Simulated sample strip** inside Review Centre (`BossPanel`).
- Resetting clears `ORBIT_SAMPLE_SESSION_ID` reviewed progress in `sessionStorage`, restores Orbit Revision 1 (`version: 1`), and preserves any other ordinary chat conversations in memory.
- Reloading the browser page resets the entire in-memory demo runtime (`createBossPreview()`, `createDemoConversationApi()`, `createSynodPreviewApi()`).

---

## Recommended 30–60 Second Recording Sequence

1. **0:00–0:08**: Empty demo workspace -> click **`Explore a sample project`**.
2. **0:08–0:16**: Scan Stage 1 architectural reply, Stage 2 Plan, and toggle Stage 3 collapsible Agent activity.
3. **0:16–0:28**: Click **`Open Review Centre`**, inspect Split Diff (`src/components/AppearanceToggle.tsx`), expand folded unchanged context, and mark `src/styles/theme.css` (`Reviewed`) and `src/theme/types.ts` (`Reviewed`).
4. **0:28–0:38**: Click **`"Use the system theme by default."`**, observe Revision 2 update (1/6 reviewed preserved on unchanged `theme.css`, invalidated on updated files) and check `src/styles/palette-reference.json` incomplete-coverage note.
5. **0:38–0:50**: Click **`Apply changes & verify`** -> **`Accept result`** -> **`Simulate interrupted restore`** -> inspect disabled conflict hint -> **`Restore original & cancel`** -> **`Restart sample`**.

---

## Known Limitations

- Ordinary demo chat replies are static simulated placeholders; connect an OpenAI-compatible host endpoint (`SYNOD_CHAT_URL`) in Electron desktop mode for live multi-turn LLM streaming.
- Browser preview does not inspect real local repositories or persist conversations across full browser restarts (except demo workspace settings stored under `localStorage['synod_workspace_config']`).
- `Accept` / `Apply` / `Restore` operate strictly at the whole-proposal boundary, matching backend `boss-v1` semantics.
