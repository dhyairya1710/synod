# SYNOD Architecture Overview

SYNOD is a local-first AI workflow and conversation platform structured around a **Rust-powered local web application** (`synod ui` + `apps/web`), with a **legacy Electron desktop shell** (`apps/electron`) retained temporarily for compatibility while workflow, terminal, and file-review capabilities migrate out of Node.js/Electron.

## Architectural Separation

```mermaid
flowchart TB
  subgraph Clients["Application Entry Points"]
    Web["apps/web\nPrimary Browser App"]
    Electron["apps/electron\nLegacy Desktop App"]
  end

  subgraph Shared["Reusable Packages"]
    UI["packages/ui\nChat, Review, Workspace, Styles"]
    SharedPkg["packages/shared\nTypes, Contracts, Workflows, Utils"]
    Demo["packages/demo\nSimulated Orbit & Preview Fixtures"]
  end

  subgraph Engine["engine/ (Rust Workspace)"]
    Cli["synod-cli\nCLI + synod ui Entry"]
    WebSrv["synod-web\nLoopback Auth + HTTP/SSE + Embedded UI"]
    Conv["synod-conversation\nSQLite Chat + OpenAI Provider"]
    Runtime["synod-runtime\nDAG Execution + Process & Workspace Locks"]
    Core["synod-core\nWorkflow State Machine + SQLite Store"]
  end

  Web --> UI
  Web --> SharedPkg
  Web -. "Explicit demo mode only" .-> Demo

  Electron --> UI
  Electron --> SharedPkg
  Electron -- "Spawns synod CLI" --> Cli

  UI --> SharedPkg
  Demo --> SharedPkg

  Web -- "window.synodWeb -> /api/v1/*" --> WebSrv
  Cli --> WebSrv
  Cli --> Runtime
  WebSrv --> Conv
  WebSrv --> Runtime
  WebSrv --> Core
  Runtime --> Core
```

## Runtime Execution Modes

| Mode | Entry point | Backend | Live capabilities |
| --- | --- | --- | --- |
| **Native Web (`synod ui`)** | `apps/web/index.html`, `apps/web/src/main.tsx` | `engine/crates/synod-web` + `synod-conversation` | Authenticated loopback HTTP/SSE chat, persistent SQLite conversation history, persistent non-secret model preference, approved single-file edits and [project tasks](../contracts/repository-tasks.md) with checks and explicit local branch creation. |
| **Vite Browser Dev (`npm run dev:web`)** | `apps/web/index.html` via Vite | None (standalone browser) | Renders the unavailable status page with an explicit **Open demo** entry; never probes local ports. |
| **Simulated Demo (`npm run dev:demo`)** | `apps/web/index.html` (`--mode demo`) | `packages/demo` in-memory adapters | Simulated multi-turn chat, Orbit 6-file Review Centre walkthrough, simulated Boss stages, zero disk/network side effects. |
| **Legacy Electron (`npm run dev:electron`)** | `apps/electron/main/main.ts` + `apps/electron/renderer/main.tsx` | Electron main process (`BossHost`, `ConversationHost`, `node-pty`) + `synod` CLI subprocess | Full desktop Boss interview/apply/recovery, `synod-cli` DAG runs, integrated terminal, native folder picker, encrypted keyring defaults. |

## Enforced Dependency Rules

Automated boundary checks in [`tests/integration/architectureBoundaries.test.ts`](../../tests/integration/architectureBoundaries.test.ts) verify:

1. `packages/shared/` imports nothing from `packages/ui/`, `packages/demo/`, `apps/web/`, `apps/electron/`, `electron`, or `node:*`.
2. `packages/ui/` imports nothing from `packages/demo/`, `apps/web/`, `apps/electron/`, `electron`, or `node:*`.
3. `packages/demo/` imports nothing from `apps/web/`, `apps/electron/`, `electron`, or `node:*` outside test suites.
4. `apps/web/` imports nothing from `apps/electron/`, `electron`, or `node:*`.
5. Production `dist/synod.js` contains zero Electron runtime adapters or IPC channel strings.

## Further Reading

- [Web Runtime Architecture](web-runtime.md)
- [Legacy Electron Architecture](electron-legacy.md)
- [Shared Frontend & Packages](shared-frontend.md)
- [Electron-to-Web Migration Plan](../migration/electron-to-web.md)
- [Historical architecture audit](SYNOD_ARCHITECTURE_AUDIT.md)
