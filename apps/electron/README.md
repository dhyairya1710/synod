# Synod Legacy Electron Desktop Application

> **Status:** Legacy desktop shell retained temporarily for migration compatibility and reference.
> The Rust-powered local web application ([`apps/web`](../web)) is Synod's permanent production target. Do not add new product features to Electron.

## Responsibilities

| Layer | Location | Responsibility |
|---|---|---|
| **Main process** | [`main/`](main) | `BrowserWindow` lifecycle, main-frame IPC gating (`rendererAccess.ts`), `BossHost` file/workflow orchestration (`boss.ts`, `bossMemory.ts`), Node `ConversationHost` (`conversationHost.ts`, `conversationStore.ts`, `conversationProvider.ts`), `synod-cli` child process supervision (`synodEngine.ts`), encrypted workspace config (`config.ts`), `node-pty` terminal sessions, native folder picker, agent binary discovery (`agents.ts`). |
| **Preload bridge** | [`preload/`](preload) | `contextBridge.exposeInMainWorld('electronAPI', ...)` (`preload.ts`) and typed `IElectronAPI` contract (`bridge.ts`). |
| **Runtime adapter** | [`adapters/`](adapters) | Validates `window.electronAPI`, adapts IPC channels into the shared `@synod/shared` `Runtime` interface (`electronRuntime.ts`, `createDesktopConnection.ts`). |
| **Renderer entry** | [`renderer/`](renderer) | Desktop-only React entry mounting `@synod/ui/workspace/SynodApp` via `DesktopProvider`. |

## Why Electron Still Exists

The browser application (`apps/web` + `engine/crates/synod-web`) currently exposes authenticated native conversations and model preferences (`conversation: true`, `streaming: true`), while desktop-only capabilities (`workflows`, `terminal`, `fileModification`, `workspaceInspection`, `BossHost`, native folder selection, encrypted OS keyring config) remain Electron-only until ported to Rust under the migration roadmap in [`docs/migration/electron-to-web.md`](../../docs/migration/electron-to-web.md).

## Commands

```sh
npm run dev:electron     # Vite dev server + Electron main/preload watch
npm run build:electron   # Outputs dist-electron/ (main.js, preload.cjs, renderer/)
```
