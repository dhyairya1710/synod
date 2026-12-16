# Legacy Electron Architecture

> **Status:** Temporary legacy runtime retained for workflows, integrated terminal, and local repo review until migrated to the Rust web server. Do not implement new product features here.

## Directory Layout

- [`apps/electron/main/`](../../apps/electron/main) — Electron main process, security boundary, IPC handlers, host-side Boss & Node conversation managers, `node-pty`, and `synod` CLI subprocess orchestration.
- [`apps/electron/preload/`](../../apps/electron/preload) — `contextBridge` exposure (`preload.ts`) and typed `IElectronAPI` contract (`bridge.ts`).
- [`apps/electron/adapters/`](../../apps/electron/adapters) — Validates the preload bridge (`electronRuntime.ts`, `createDesktopConnection.ts`) and projects it onto `@synod/shared`'s `Runtime` contract.
- [`apps/electron/renderer/`](../../apps/electron/renderer) — Desktop-only HTML (`index.html`), `DesktopProvider.tsx`, and `main.tsx` mounting `@synod/ui/workspace/SynodApp`.

## Security & Isolation Controls in Electron

1. **Sandboxed renderer:** `BrowserWindow` runs with `sandbox: true`, `nodeIntegration: false`, and `contextIsolation: true` ([`main.ts`](../../apps/electron/main/main.ts)).
2. **Main-frame URL check:** `isAppDocument` ([`rendererAccess.ts`](../../apps/electron/main/rendererAccess.ts)) strips hashes and compares exact document URLs so `file://` opaque-origin confusion cannot grant IPC access to secondary frames or unexpected navigations.
3. **IPC argument & generation guards:** `validation.ts` validates arguments before handlers execute, and `generation` invalidates in-flight operations across renderer reloads (`drain` waits for `synod:*` and `save-config` work).
4. **Encrypted settings:** `config.ts` uses Electron `safeStorage` (refusing `basic_text` fallback) to persist `default_verify_command` and workspace defaults in `<userData>/synod-config.json`.

## Legacy Desktop Modules Retained Until Migration

| Module | Purpose | Target replacement |
| --- | --- | --- |
| `main/boss.ts`, `main/bossMemory.ts` | Interview state machine, `AGENTS.md` boundary writer, snapshot/proposal apply/restore, `.agent/tmp` log redaction | Rust workflow/proposal isolation + `synod-web` routes |
| `main/synodEngine.ts` | Spawns `synod` CLI for `runs`, `status`, `approve`, `fix`, `steer`, `run --stream-json`, `cancel` | Direct `synod-web` HTTP/SSE integration over `synod-runtime` |
| `main/conversationHost.ts`, `conversationStore.ts`, `conversationProvider.ts` | Node-side JSON file chat (`<userData>/conversations/<uuid>.json`) | Already replaced for web by `synod-conversation` SQLite service |
| `main/agents.ts` | Detects installed local CLIs/apps (`codex`, `claude`, `antigravity`, `chatgpt`, `cursor`) | Server-side runner capability discovery in Rust |
| `main/config.ts` + `dialog.showOpenDialog` | Native folder picker + OS keyring-backed defaults | Explicit scoped workspace authorization in `synod-web` |
| `node-pty` terminals in `main/main.ts` | Interactive PTY shell tabs (`terminal-*` IPC) | Optional authenticated PTY/command stream or CLI-only execution |
