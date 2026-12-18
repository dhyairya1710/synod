# SYNOD Architecture & Capability Audit (AGY-006)

> Historical migration snapshot. For current behavior see the [architecture overview](../architecture/overview.md) and [repository tasks](../contracts/repository-tasks.md). For the public preview use the [tagged Windows guide](https://github.com/dhyairya1710/synod/blob/v0.1.0/docs/release/windows-user-guide.md).

**Repository:** `https://github.com/dhyairya1710/synod` (`master`)
**Audit Baseline:** Post-restructuring commit `4ec0cb3` (`fix(engine): update prompt contract fixture path after restructuring`)
**Production Target:** Native Rust executable (`synod-cli` + `synod-web` + embedded pure-browser `dist/`)
**Legacy Target:** Electron desktop shell (`apps/electron/`, retained temporarily for migration compatibility)

---

## 1. Executive Summary

Synod has been restructured from a flat Electron-first layout (`src/` + `electron/` + `engine/`) into an explicit workspace separating:

1. **Primary Web Application (`apps/web/`):** Pure browser React application communicating with `synod-web` over authenticated same-origin HTTP/SSE routes via bootstrap-installed transport (`bootstrap.js` + `webConversation.ts` + `webRuntime.ts`). Contains zero Electron or Node.js imports (`tests/integration/architectureBoundaries.test.ts` + bundle verification).
2. **Legacy Electron Application (`apps/electron/`):** Isolated desktop shell (`main/`, `preload/`, `adapters/`, `renderer/`). Retains legacy IPC handlers for Boss multi-agent orchestration, `node-pty` terminals, native folder dialogs, config storage, and desktop-only window controls.
3. **Shared Frontend (`packages/shared/`, `packages/ui/`):** Reusable Chat UI, Review Centre, Workspace Shell, Markdown renderer, types, contracts, conversation helpers, and workflow models decoupled from both Electron and demo fixtures.
4. **Isolated Demo (`packages/demo/`):** Simulated Orbit walkthrough and preview adapters, only selectable when built/run with `--mode demo` or explicit preview opt-in.
5. **Native Rust Engine (`engine/`):** Five-crate Cargo workspace (`synod-cli`, `synod-core`, `synod-runtime`, `synod-conversation`, `synod-web`) handling SQLite persistence, workspace containment, DAG execution, review/apply/recovery, OpenAI-compatible chat streaming, and authenticated local web serving.

**Can Synod run entirely without Electron today?**
- **For standalone AI Chat + Mode-switched Web Shell:** **Yes.** `synod.exe ui` serves the embedded browser UI, exchanges one-time bootstrap tickets for `HttpOnly` session cookies, persists conversations in SQLite, configures bounded named model preferences, and streams OpenAI-compatible responses end-to-end without Node.js or Electron at runtime.
- **For full IDE orchestration, Boss multi-agent runs, Review Centre file apply/verify, and integrated terminals:** **No.** Those capabilities exist in `engine/crates/synod-runtime` and `apps/electron/main/`, but HTTP/SSE endpoints in `synod-web` and browser runtime adapters in `apps/web/` are not yet implemented for them.

---

## 2. Target Repository Architecture & Dependency Diagram

```mermaid
flowchart TB
  subgraph Production["Production Runtime (No Electron / No Node.js)"]
    CLI["engine/crates/synod-cli (synod.exe)"]
    WEB["engine/crates/synod-web (HTTP + Auth + SSE + Embedded Assets)"]
    CONV["engine/crates/synod-conversation (SQLite + OpenAI Provider)"]
    CORE["engine/crates/synod-core"]
    RT["engine/crates/synod-runtime (DAG, Workspace, Apply/Recover)"]
    DIST["apps/web -> dist/ (Embedded via include_bytes!)"]
    CLI --> WEB
    CLI --> RT
    WEB --> CONV
    WEB --> DIST
    RT --> CORE
  end

  subgraph Frontend["Frontend Packages"]
    UI["packages/ui (Chat, Review, WorkspaceShell)"]
    SH["packages/shared (Contracts, Types, Workflows, Utils)"]
    DEMO["packages/demo (Orbit Simulation, --mode demo only)"]
    UI --> SH
    APPS_WEB["apps/web (Browser Runtime & Adapters)"] --> UI
    APPS_WEB --> SH
    APPS_WEB -. "optional --mode demo" .-> DEMO
  end

  subgraph Legacy["Legacy Desktop Shell (apps/electron/)"]
    EL_R["apps/electron/renderer (DesktopProvider)"] --> UI
    EL_A["apps/electron/adapters (electronRuntime)"] --> SH
    EL_P["apps/electron/preload (preload.ts + bridge.ts)"]
    EL_M["apps/electron/main (main.ts, boss.ts, synodEngine.ts, node-pty)"]
    EL_R --> EL_A
    EL_A --> EL_P
    EL_P --> EL_M
    EL_M --> CLI
  end
```

---

## 3. Complete Feature Capability Matrix

Classification rubric:
- **IMPLEMENTED AND VERIFIED:** Built and directly verified by automated tests or end-to-end checks in this audit.
- **IMPLEMENTED BUT UNVERIFIED:** Code exists and compiles, but runtime path was not exercised end-to-end in a live session during this audit.
- **PARTIALLY IMPLEMENTED:** Core path works, but key sub-capabilities or integrations remain incomplete.
- **ELECTRON ONLY:** Implemented only through Electron IPC (`apps/electron/main/`, `window.electronAPI`); unavailable in `apps/web/`.
- **RUST BACKEND ONLY:** Implemented in Rust crates (`synod-runtime` / `synod-cli`), but lacks `synod-web` HTTP routes and `apps/web` browser wiring.
- **DEMO ONLY:** Available only in the simulated Orbit demo (`packages/demo/`).
- **BROKEN:** Present but failing in current state.
- **MISSING:** Not implemented anywhere.

### 3.1 Application Foundation

| Capability | Classification | Evidence & Source Files |
|---|---|---|
| Rust executable (`synod.exe`) | **IMPLEMENTED AND VERIFIED** | `engine/crates/synod-cli/src/main.rs`; release binary built cleanly (`12,275,200` bytes). |
| Embedded frontend (`embed-ui`) | **IMPLEMENTED AND VERIFIED** | `engine/crates/synod-web/build.rs`, `src/assets.rs`; `cargo test -p synod-web --features embed-ui` (`13 passed`), `tests/e2e/embedded-web-smoke.mjs` PASS. |
| Bootstrap tickets (`?ticket=...` -> `HttpOnly` cookie) | **IMPLEMENTED AND VERIFIED** | `engine/crates/synod-web/src/auth.rs`, `bootstrap.js`, `tests.rs` (`single_use_exchange_and_rotation`, `simultaneous_exchange_has_one_winner`). |
| Origin & header security (`Sec-Fetch-Site`, exact origin, `401` guard) | **IMPLEMENTED AND VERIFIED** | `engine/crates/synod-web/src/http.rs`, `tests.rs` (`reject_wrong_authority_origin_query_and_bodies`, `auth_required_even_for_unknown_routes_and_duplicate_headers`). |
| Browser launch (`synod ui` / `--no-open`) | **IMPLEMENTED BUT UNVERIFIED** | `engine/crates/synod-web/src/browser.rs`, `synod-cli/tests/ui.rs` (`2 passed`); `--no-open` verified live, interactive OS browser launch not clicked interactively. |
| Browser refresh & session recovery | **IMPLEMENTED AND VERIFIED** | `apps/web/src/runtime/webRuntime.ts`, `chatSession.ts`, `BrowserWorkspace.tsx`, `webRuntime.test.tsx` (`37 passed`), `chatSession.test.ts` (`12 passed`). |
| Reauthorization / expired ticket prompt | **IMPLEMENTED AND VERIFIED** | `apps/web/src/runtime/BrowserWorkspace.tsx`, `WebStatus.tsx`, `synod-web/src/auth.rs` (`expired_credentials_are_rejected`). |
| Bounded shutdown with in-flight request | **IMPLEMENTED AND VERIFIED** | `engine/crates/synod-web/src/server.rs`, `tests.rs` (`shutdown_is_bounded_with_an_incomplete_request`). |

### 3.2 Conversations

| Capability | Classification | Evidence & Source Files |
|---|---|---|
| Host provider configuration (`SYNOD_CHAT_URL`, `SYNOD_CHAT_KEY`, `SYNOD_CHAT_MODEL`) | **IMPLEMENTED AND VERIFIED** | `engine/crates/synod-conversation/src/provider.rs`, `synod-web/src/conversations.rs`. |
| Model preferences (`GET`/`PUT /api/v1/model-preference`) | **IMPLEMENTED AND VERIFIED** | `engine/crates/synod-web/src/model_preference.rs`, `tests.rs` (`model_preference_requires_auth_and_exact_origin_and_rejects_unknown_fields`), `webConversation.test.ts`. |
| Conversation creation, list, get, rename, delete | **IMPLEMENTED AND VERIFIED** | `engine/crates/synod-conversation/src/service.rs`, `store.rs`, `synod-web/src/conversations.rs`, `apps/web/src/adapters/webConversation.ts`. |
| Persistent SQLite history | **IMPLEMENTED AND VERIFIED** | `engine/crates/synod-conversation/src/store.rs`, `tests/contract.rs` (`7 passed`). |
| SSE streaming (`POST /api/v1/conversations/:id/messages`) | **IMPLEMENTED AND VERIFIED** | `engine/crates/synod-web/src/conversations.rs`, `tests.rs` (`authenticated_stream_stops_after_first_delta_and_matches_storage`). |
| Per-request cancellation (`stop`) | **IMPLEMENTED AND VERIFIED** | `engine/crates/synod-conversation/src/service.rs`, `apps/web/src/runtime/chatSession.ts`. |
| Retry, regenerate, duplicate protection (`clientRequestId`) | **IMPLEMENTED AND VERIFIED** | `engine/crates/synod-conversation/src/service.rs`, `packages/shared/conversation/state.ts`, `state.test.ts` (`9 passed`). |
| Interrupted response recovery | **IMPLEMENTED AND VERIFIED** | `engine/crates/synod-conversation/src/service.rs`, `apps/web/src/runtime/chatSession.ts`, `packages/ui/chat/ChatWorkspace.tsx`. |

### 3.3 Workspace & Files

| Capability | Classification | Evidence & Source Files |
|---|---|---|
| Folder selection dialog | **ELECTRON ONLY** | `apps/electron/main/main.ts` (`openProjectFolder`), `apps/electron/adapters/electronRuntime.ts`. Browser capability flag is `false`. |
| Workspace containment & path boundary enforcement | **RUST BACKEND ONLY** (for IDE/apply); **ELECTRON ONLY** (desktop IPC) | `engine/crates/synod-runtime/src/workspace.rs`, `tests/workspace.rs` (`4 passed`), `apps/electron/main/validation.ts`. |
| Workspace authorization & browser IDE file tree / read / edit | **MISSING** (Web) / **ELECTRON ONLY** (Desktop) | `apps/web/src/runtime/webRuntime.ts` exposes `capabilities.workspaceSelection = false`, `capabilities.orchestration = false`; no HTTP file/tree endpoints in `synod-web`. |
| Git integration (checkpoint / rollback / conflict checks) | **RUST BACKEND ONLY** | `engine/crates/synod-runtime/src/workspace.rs` (`workspace_abc`, `busy_rollback_preserves_the_index_checkout_and_saved_snapshot`). |

### 3.4 Multi-Agent Orchestration & Boss

| Capability | Classification | Evidence & Source Files |
|---|---|---|
| Boss natural task interpretation, brief, interview, planning | **ELECTRON ONLY** / **DEMO ONLY** | `apps/electron/main/boss.ts`, `bossMemory.ts`, `boss.test.ts` (`20 passed`), `bossConformance.test.ts` (`18 passed`); simulated in `packages/demo/adapters/bossPreview.ts`. |
| DAG execution, parallel workers, process supervision | **RUST BACKEND ONLY** (via CLI / Electron spawn) | `engine/crates/synod-runtime/src/lib.rs`, `tests/execution.rs` (`6 passed`), `tests/cancellation.rs` (`10 passed`), `apps/electron/main/synodEngine.ts`. |
| Live cancellation, auto-repair, recovery, run history (UI) | **ELECTRON ONLY** / **RUST BACKEND ONLY** | `engine/crates/synod-cli/tests/recovery.rs` (`4 passed`), `apps/electron/main/synodEngine.ts`; not exposed over `synod-web` HTTP API. |
| Interactive PTY terminals | **ELECTRON ONLY** | `apps/electron/main/main.ts` (`node-pty`), `packages/ui/workspace/Terminal.tsx`. |

### 3.5 Review Centre

| Capability | Classification | Evidence & Source Files |
|---|---|---|
| Unified & split diff viewer, file navigation, review progress | **IMPLEMENTED AND VERIFIED** (UI/Model) / **ELECTRON ONLY** or **DEMO ONLY** (Live data) | `packages/ui/review/{ChangeReview.tsx,ReviewDiffViewer.tsx,ReviewTabs.tsx,ReviewFileList.tsx}`, `packages/shared/workflows/{reviewDiff.ts,reviewModel.ts,reviewNavigation.ts}` (unit tests pass); no `synod-web` backend endpoints yet. |
| Real proposed changes, approve, apply, verify, conflict & external edit recovery | **RUST BACKEND ONLY** / **ELECTRON ONLY** | `engine/crates/synod-runtime/tests/workspace.rs`, `apps/electron/main/boss.ts` (`resumes a partial apply after restart`, `preserves intervening edits`). |

### 3.6 Frontend Shell & Distribution

| Capability | Classification | Evidence & Source Files |
|---|---|---|
| Chat mode, IDE mode, mode switching (`Ctrl/Cmd+1/2`), shortcuts | **IMPLEMENTED AND VERIFIED** | `packages/ui/workspace/{WorkspaceShell.tsx,useWorkspaceMode.ts,SynodApp.tsx}`, `packages/shared/utils/workspaceKeyboard.test.ts` (`22 passed`), verified in Playwright (`vite --mode demo`). |
| Settings modal | **PARTIALLY IMPLEMENTED** | `packages/ui/workspace/SettingsModal.tsx`; Electron persists host config via `saveConfig`, browser mode handles model preference via `/api/v1/model-preference` (`SYNOD_CHAT_KEY` stays host-env only). |
| Demo isolation (`--mode demo` vs `--mode browser`) | **IMPLEMENTED AND VERIFIED** | `apps/web/src/runtime/createRuntime.ts`, `tests/integration/architectureBoundaries.test.ts` (`6 passed`), Playwright verified `vite --mode browser` shows `"Local server unavailable"` without Orbit fixtures. |
| Windows executable (`synod.exe`) | **IMPLEMENTED AND VERIFIED** | `npm run build:embedded -- --release` -> `engine/target/release/synod.exe` (`12,275,200` bytes). |
| Linux / macOS CI & cross-platform Rust build | **PARTIALLY IMPLEMENTED** | `.github/workflows/ci.yml` configured for Ubuntu + Windows; Linux/macOS runtime binaries not executed locally in this Windows audit. |
| CLI installation / npm binary distribution / release packaging | **MISSING** | No `bin` distribution wrapper or release workflow publishing prebuilt binaries yet (`scripts/build-embedded.mjs` builds locally). |

---

## 4. Electron Dependency Inventory & Removal Roadmap

### Explicit Architectural Answers

1. **Can Synod run entirely without Electron today?**
   Only for **authenticated local web conversations** (`synod ui`). Full multi-agent orchestration, workspace folder selection, Review Centre apply/verify, and terminals still require Electron.
2. **Which features still require Electron?**
   Boss orchestration (`boss.ts`), `synod` CLI subprocess bridging (`synodEngine.ts`), native folder picker (`openProjectFolder`), desktop config persistence (`getConfig`/`saveConfig`), agent CLI discovery (`installedAgents`), `node-pty` terminals, and custom frameless window controls.
3. **Which Electron features already exist in Rust?**
   Conversation persistence & streaming (`synod-conversation`), DAG execution, workspace containment, Git snapshot/rollback, apply/recover (`synod-runtime`), and CLI orchestration (`synod-cli`).
4. **Which Rust features lack browser integration?**
   `synod-runtime` workspace listing/reading, orchestration run submission/streaming/cancellation, Review Centre diff retrieval, approval, apply/restore, and run history have **no** `synod-web` HTTP/SSE routes or `apps/web/` adapters yet.
5. **What prevents complete Electron removal?**
   Lack of `synod-web` HTTP/SSE endpoints for `synod-runtime` orchestration, workspace file/folder authorization, and Review Centre mutations; plus `apps/electron/main/boss.ts` still owning Boss interview/planning logic rather than Rust.
6. **What is the safest removal sequence?**
   (a) Expose workspace authorization + read-only tree/diff endpoints in `synod-web`; (b) Port or wrap `synod-runtime` DAG run/cancel/apply/recover endpoints in `synod-web` + `apps/web/src/adapters/`; (c) Move Boss planning/interview orchestration out of `apps/electron/main/boss.ts` into Rust (`synod-runtime` / new crate); (d) Replace `node-pty` with optional browser-safe run logs or WebSocket PTY in Rust; (e) Deprecate and delete `apps/electron/`.
7. **Which dependencies can eventually be removed?**
   `electron`, `electron-builder`, `node-pty`, `esbuild` (if only used for Electron main/preload bundling), and `@types/node` (for app runtime once scripts are minimal).
8. **What is the current production execution path?**
   `npm run build:embedded -- --release` -> `vite build --mode browser` (`apps/web/` -> `dist/`) -> `cargo build --release -p synod-cli --features embed-ui` -> `engine/target/release/synod.exe ui` -> embeds `dist/` via `include_bytes!`, binds `127.0.0.1:<port>`, opens `/?ticket=...` -> `/bootstrap.js` exchanges ticket for `HttpOnly` cookie -> React renders Chat + workspace shell against `/api/v1/*`.

### Remaining Electron Runtime Surfaces (`apps/electron/preload/bridge.ts`)

| Source File | Responsibility | Web / Rust Equivalent | Missing Implementation | Priority |
|---|---|---|---|---|
| `apps/electron/main/synodEngine.ts` | Spawns `synod` CLI & streams NDJSON | `engine/crates/synod-runtime` + `synod-cli` | HTTP/SSE run endpoints in `synod-web` + browser adapter | **P0** |
| `apps/electron/main/boss.ts`, `bossMemory.ts` | Boss task planning, interview, apply/restore | Partial in `synod-runtime`; planning is Electron-only | Rust Boss service + `/api/v1/boss/*` routes | **P0** |
| `apps/electron/main/main.ts` (`openProjectFolder`) | OS directory picker & workspace root | `synod-runtime::workspace` (CLI flag) | Browser workspace picker / server-configured root API | **P0** |
| `apps/electron/main/config.ts`, `agents.ts` | Host provider config & installed CLI detection | `SYNOD_CHAT_*` env + `model_preference.rs` | Safe browser-visible capabilities/config endpoint | **P1** |
| `apps/electron/main/main.ts` (`node-pty`) | Interactive PTY terminals | None in `synod-web` | WebSocket/SSE terminal or process log stream in Rust | **P1** |
| `apps/electron/main/main.ts` (window IPC) | `windowMinimize`/`Maximize`/`Close` | Native browser window | None needed in web (delete on Electron removal) | **P2** |

---

## 5. Verification Results & Measurements

All checks below ran cleanly **after** the final code/path fix (`4ec0cb3`):

| Check | Command | Exact Result |
|---|---|---|
| TypeScript | `npm run typecheck` (`tsc -b`) | **0 errors** |
| Linter | `npm run lint` (`oxlint`) | **0 warnings, 0 errors** (125 files, 103 rules) |
| Vitest Suite | `npm test` (`vitest run`) | **33/33 files passed**; **309 passed**, **3 skipped** (`synodEngine.test.ts` Unix-only `skipIf(win32)` tests) |
| Web Build | `npm run build:web` (`vite build --mode browser`) | `dist/index.html` (`0.96 kB`), `dist/synod.css` (`125.95 kB`), `dist/synod.js` (`1,046.75 kB`) |
| Electron Build | `npm run build:electron` | `dist-electron/renderer/{index.html,synod.css,synod.js}`, `dist-electron/main.js` (`80.27 kB`), `dist-electron/preload.cjs` (`1.98 kB`) |
| Rust Workspace Tests | `cargo +stable-gnu test --workspace --manifest-path engine/Cargo.toml` | **118 passed, 0 failed**: `synod-cli` (7+0+0+4+3+2+1 = 17), `synod-conversation` (2+7 = 9), `synod-core` (26), `synod-runtime` (35+10+6+4 = 55), `synod-web` (13 without `embed-ui`) |
| Rust Embedded Tests | `cargo +stable-gnu test --manifest-path engine/Cargo.toml -p synod-web --features embed-ui` | **13 passed, 0 failed** |
| Rust Clippy | `cargo +stable-gnu clippy --workspace --all-targets --manifest-path engine/Cargo.toml -- -D warnings` | **0 warnings, 0 errors** |
| Release Embedded Build | `npm run build:embedded -- --release` | Built `engine/target/release/synod.exe` = **`12,275,200` bytes** (`~11.71 MiB`) |
| Embedded E2E Smoke | `node tests/e2e/embedded-web-smoke.mjs` | **PASS** (listener, `/`, `/bootstrap.js`, pure web `/synod.js`, `401` unauthenticated `/api/v1/health`) |
| Browser Modes (Edge) | Playwright headless Edge (`--mode demo` & `--mode browser`) | **PASS** (`vite --mode demo` and `vite --mode browser` each rendered expected state with **0 console errors** and **0 failed network requests**) |

---

## 6. Prioritized Backlog (P0 / P1 / P2)

### P0 — Critical for Electron Parity in Web
1. **Expose `synod-runtime` Workspace & Review HTTP APIs in `synod-web`:** Add authenticated `/api/v1/workspaces`, file tree/content read, and Review Centre diff/approve/apply/restore routes so `apps/web/` can drive real IDE workflows.
2. **Expose Orchestration Run & Streaming Routes in `synod-web`:** Bridge `synod-runtime` DAG execution, SSE step/log streaming, and cancellation to `apps/web/src/adapters/`.
3. **Migrate Boss Orchestration Out of `apps/electron/main/boss.ts`:** Move natural-language task interpretation, brief generation, and interview state machine into a Rust crate so the browser product does not depend on Electron.

### P1 — Important Product & Hardening Gaps
4. **Web-Safe Terminal / Process Output Stream:** Provide read-only or interactive PTY streaming over authenticated WebSocket/SSE from Rust to replace `node-pty`.
5. **Host Provider & Agent Capability Management:** Allow safe host configuration inspection and provider diagnostics via `synod-web` without exposing raw API keys.
6. **Cross-Platform E2E & CI Validation:** Run `build:embedded` and `embedded-web-smoke.mjs` on Linux/macOS runners in `.github/workflows/ci.yml`.

### P2 — Cleanup & Distribution
7. **Npm / Binary Distribution Packaging:** Publish platform-specific `synod` CLI binaries or wrapper packages cleanly.
8. **Remove Legacy `apps/electron/`:** Once P0 + P1 are complete and verified in `apps/web/`, remove `apps/electron/`, `electron`, `electron-builder`, and `node-pty`.

---

## 7. Exact Commands for Every Mode

- **Native Production Binary (Embedded Web UI):**
  `npm run build:embedded -- --release`
  `.\engine\target\release\synod.exe ui`
- **Vite Pure Browser Dev (requires running `synod` backend to connect; shows honest offline state standalone):**
  `npm run dev:web`
- **Simulated Orbit Demo (explicit preview fixtures only):**
  `npm run dev:demo`
- **Legacy Electron Desktop App (requires `dist-electron/` build):**
  `npm run build:electron`
  `npm run dev:electron`
- **Full Verification Gate:**
  `npm run verify`
