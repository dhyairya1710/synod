# Electron-to-Web Migration Status & Dependency Inventory

> Historical migration snapshot. For current behavior see the [architecture overview](../architecture/overview.md) and [repository tasks](../contracts/repository-tasks.md). For the public preview use the [tagged Windows guide](https://github.com/dhyairya1710/synod/blob/v0.1.0/docs/release/windows-user-guide.md).

## Direct Architectural Answers

### 1. Can Synod run entirely without Electron today?
**Partially.** Standalone conversational chat (multi-turn OpenAI-compatible streaming, persistent SQLite history, stop/retry/regenerate, rename/delete, and persistent named model preference) runs natively without Electron or Node.js via `synod ui` (`engine/crates/synod-web` + `apps/web`). However, full multi-agent orchestration, Review Centre over live local repositories, interactive PTY terminals, and encrypted desktop settings **cannot** run in the browser without Electron yet.

### 2. Which features still require Electron?
- **Boss workflow orchestration (`BossHost`)**: Five-question interview, managed `AGENTS.md` boundary installation, isolated Plan/Build/Verify execution against local files, in-place apply/restore recovery, and `.agent/tmp` log redaction ([`apps/electron/main/boss.ts`](../../apps/electron/main/boss.ts)).
- **Browser control of Rust DAG workflows**: Listing runs, inspecting steps/diffs, approving/fixing/steering steps, and streaming `synod-cli` execution in the UI ([`apps/electron/main/synodEngine.ts`](../../apps/electron/main/synodEngine.ts)).
- **Integrated PTY terminal tabs**: `node-pty` shell spawning/resizing ([`apps/electron/main/main.ts`](../../apps/electron/main/main.ts)).
- **Native directory picker & agent binary scan**: `dialog.showOpenDialog` and `installedAgents()` scanning local binaries / Windows Store packages ([`apps/electron/main/agents.ts`](../../apps/electron/main/agents.ts)).
- **Keyring-encrypted defaults**: `safeStorage`-backed `synod-config.json` ([`apps/electron/main/config.ts`](../../apps/electron/main/config.ts)).
- **Node JSON conversation host (legacy desktop)**: `<userData>/conversations/<uuid>.json` ([`apps/electron/main/conversationHost.ts`](../../apps/electron/main/conversationHost.ts)).

### 3. Which Electron features already exist in Rust?
- **Persistent multi-turn OpenAI-compatible conversations & streaming**: Implemented in [`engine/crates/synod-conversation`](../../engine/crates/synod-conversation/src/lib.rs) (SQLite `conversations.sqlite3`) and exposed over HTTP/SSE by [`engine/crates/synod-web`](../../engine/crates/synod-web/src/conversations.rs).
- **Named chat-model preference persistence**: Implemented in [`engine/crates/synod-web/src/model_preference.rs`](../../engine/crates/synod-web/src/model_preference.rs).
- **Workflow DAG engine, SQLite persistence, parallel execution, supervision, and Git rollback**: Implemented in [`engine/crates/synod-core`](../../engine/crates/synod-core/src/lib.rs) and [`engine/crates/synod-runtime`](../../engine/crates/synod-runtime/src/lib.rs) and exposed via [`engine/crates/synod-cli`](../../engine/crates/synod-cli/src/main.rs).

### 4. Which Rust features lack browser integration?
All of `synod-core` and `synod-runtime` (`init`, `runs`, `status`, `show`, `next`, `run --stream-json`, `approve`, `fix`, `steer`, `rollback`, `recover`) are CLI-only today. `synod-web` currently sets `workflows: false`, `terminal: false`, `fileModification: false`, and `workspaceInspection: false` in `/api/v1/capabilities`.

### 5. What prevents complete Electron removal?
- **Workspace security & permission model (`P0-06`)**: `synod ui` intentionally takes no workspace access grant yet; exposing file inspection, modification, or workflow execution over loopback HTTP requires per-operation authorization and workspace scoping.
- **Worktree/revision isolation & immutable proposals (`P0-01`, `P0-02`, `P0-08`)**: Boss currently edits the active checkout in place and `synod-runtime` auto-approves without a dedicated publication gate.
- **Browser execution recovery & reauthorization (`P0-07`)**: Browser refresh invalidates the in-memory bearer token, and mid-task workflow reconciliation over HTTP/SSE is not yet built.
- **Legacy JSON conversation & Boss session import (`P1`)**: No Rust importer exists yet for `<userData>/conversations/*.json` or `<userData>/boss/*`.

### 6. What is the safest removal sequence?
1. **Workspace authorization & isolated execution (`P0-01`, `P0-06`)**: Add scoped workspace registration and immutable candidate revision storage in Rust (`synod-runtime`).
2. **Workflow & Review Centre HTTP/SSE routes**: Expose `synod-runtime` run listing, status, step approval/fix/steer, and unified/split diff payloads via `synod-web` with operation-level origin/auth checks and mid-task reconciliation (`P0-07`).
3. **Runner discovery & publication gate (`P0-08`)**: Port CLI/agent capability detection (`codex`, `claude`) and explicit branch publication approval to Rust.
4. **Legacy data importer & deprecation**: Add opt-in verified import from Electron JSON files to SQLite, switch `apps/web` IDE mode from `Chat-only session` to live workflows/review, and evaluate whether browser PTY (`terminal`) is needed or superseded by CLI/verify commands.
5. **Remove `apps/electron/`**: Delete `apps/electron/`, `electron`, `vite-plugin-electron`, and `node-pty` from `package.json`.

### 7. Which dependencies can eventually be removed?
- **When `apps/electron/` is removed:** `electron`, `vite-plugin-electron`, `node-pty` (unless a Rust PTY WebSocket/SSE route replaces it, in which case `node-pty` still goes away and `@xterm/*` either moves or stays in `packages/ui`).
- **Already excluded from `apps/web` builds (`dist/`):** `apps/electron/*`, `electron`, `node-pty`.

### 8. What is the current production execution path?
- **Primary local web app:** `synod ui` (built with `npm run build:embedded -- --release`) -> Rust Axum/Hyper server (`127.0.0.1:<port>`) -> `#bootstrap=<ticket>` -> `/bootstrap.js` -> `apps/web` (`BrowserWorkspace` + `ChatWorkspace`) -> `/api/v1/conversations/*` -> `synod-conversation` SQLite (`conversations.sqlite3`) -> configured OpenAI-compatible HTTP endpoint (`SYNOD_CHAT_URL` or `127.0.0.1:11434`).
- **Legacy desktop workflows:** `Start Synod.cmd` / `electron` -> `apps/electron/main/main.ts` -> `BossHost` / `SynodEngineManager` (`synod` CLI subprocess) -> `.synod/synod.db` / `<userData>/boss/`.

## Electron Dependency Inventory

```mermaid
flowchart LR
  subgraph Legacy["apps/electron (Legacy Desktop)"]
    Main["main/main.ts"]
    Boss["main/boss.ts + bossMemory.ts"]
    Eng["main/synodEngine.ts"]
    NodeChat["main/conversationHost.ts"]
    Cfg["main/config.ts (safeStorage)"]
    Ag["main/agents.ts"]
    Pty["node-pty Terminals"]
    Pre["preload/preload.ts + bridge.ts"]
    ERun["adapters/electronRuntime.ts"]
  end

  subgraph WebStatus["Web / Rust Replacement Status"]
    RustChat["synod-conversation + synod-web (LIVE)"]
    RustDAG["synod-core + synod-runtime (CLI ONLY)"]
    Missing["No Browser API Yet (MISSING)"]
  end

  NodeChat -. "Replaced in web by" .-> RustChat
  Eng -. "Backend exists, no web API" .-> RustDAG
  Boss -. "Requires P0-01/02/06/08" .-> Missing
  Cfg -. "Model pref only in web" .-> RustChat
  Ag -. "Not yet in Rust" .-> Missing
  Pty -. "Not yet in Rust" .-> Missing
```

| Source file | Responsibility | Web equivalent | Rust equivalent | Missing implementation | Priority | Removal prerequisite |
| --- | --- | --- | --- | --- | --- | --- |
| [`apps/electron/main/main.ts`](../../apps/electron/main/main.ts) | `BrowserWindow`, IPC routing, reload drain, PTY map, quit lifecycle | `apps/web/index.html` + `apps/web/src/runtime/` | `synod-web` server & `shutdown()` | Privileged workspace/workflow routes | P0 | All Electron IPC channels retired |
| [`apps/electron/main/rendererAccess.ts`](../../apps/electron/main/rendererAccess.ts) | Validates main frame & `file://` entry URL | Origin/Host/CSP guard in `http.rs` | `engine/crates/synod-web/src/http.rs` | None (replaced for web) | P2 | Remove with Electron |
| [`apps/electron/main/validation.ts`](../../apps/electron/main/validation.ts) | IPC payload & terminal path validation | Strict JSON deserialization in `conversations.rs` | `synod-web` + `synod-conversation` | Workflow/workspace input schemas | P1 | Remove with Electron |
| [`apps/electron/preload/preload.ts`](../../apps/electron/preload/preload.ts) & [`bridge.ts`](../../apps/electron/preload/bridge.ts) | `contextBridge` exposing `window.electronAPI` | `engine/crates/synod-web/src/bootstrap.js` (`window.synodWeb`) | `synod-web` bootstrap & `/api/v1/*` | Workflow, terminal, folder HTTP helpers | P0 | Full feature parity in `window.synodWeb` |
| [`apps/electron/adapters/electronRuntime.ts`](../../apps/electron/adapters/electronRuntime.ts) & [`createDesktopConnection.ts`](../../apps/electron/adapters/createDesktopConnection.ts) | Validates preload bridge and implements `@synod/shared` `Runtime` | `webRuntime.ts` + `BrowserWorkspace.tsx` | N/A (frontend) | `WebRuntime` extension for workflows/review | P0 | Web covers workflows & Review Centre |
| [`apps/electron/renderer/`](../../apps/electron/renderer/main.tsx) | Desktop React entry mounting `SynodApp` | `apps/web/src/main.tsx` | Embedded via `build.rs` | Unified `BrowserWorkspace` IDE features | P0 | `apps/web` serves all modes |
| [`apps/electron/main/conversationHost.ts`](../../apps/electron/main/conversationHost.ts), [`conversationStore.ts`](../../apps/electron/main/conversationStore.ts), [`conversationProvider.ts`](../../apps/electron/main/conversationProvider.ts) | Node JSON chat persistence & OpenAI SSE streaming | `apps/web/src/adapters/webConversation.ts` | `engine/crates/synod-conversation/` | Optional legacy JSON -> SQLite importer | P1 | Verified migration path for desktop chat history |
| [`apps/electron/main/synodEngine.ts`](../../apps/electron/main/synodEngine.ts) | Spawns `synod` CLI & parses NDJSON streams | None | `synod-core` + `synod-runtime` | Authenticated HTTP/SSE workflow controller + P0-07 recovery | P0 | `synod-web` exposes `synod-runtime` |
| [`apps/electron/main/boss.ts`](../../apps/electron/main/boss.ts) & [`bossMemory.ts`](../../apps/electron/main/bossMemory.ts) | Boss interview, `AGENTS.md` boundary, in-place apply/recovery, `.agent/tmp` redaction | None (Demo simulated only) | Partial (`synod-runtime` snapshots/rollback) | Worktree isolation (P0-01), immutable proposals (P0-02), publication gate (P0-08) | P0 | Isolated Rust workflow/proposal engine + UI wiring |
| [`apps/electron/main/agents.ts`](../../apps/electron/main/agents.ts) | Scans local binaries (`codex`, `claude`, etc.) & `SYNOD_CHAT_URL` origin | `provider` status in `/api/v1/capabilities` | `Provider::status()` in `synod-conversation` | Runner binary discovery in Rust | P1 | Rust runner discovery endpoint |
| [`apps/electron/main/config.ts`](../../apps/electron/main/config.ts) | `safeStorage`-encrypted `synod-config.json` defaults | `/api/v1/preferences/chat-model` (named model only) | `model_preference.rs` | Scoped workspace defaults & secrets strategy in Rust | P1 | Rust preference + workspace config store |
| `node-pty` in [`apps/electron/main/main.ts`](../../apps/electron/main/main.ts) | Interactive integrated shell tabs | None (`terminal: false`) | None (command runner only in `synod-runtime`) | Authenticated PTY stream or explicit deprecation decision | P2 | Rust PTY route or documented CLI workflow |
