# SYNOD

SYNOD is a local-first AI conversation and multi-agent workflow platform built around a **Rust-powered local web application** (`synod ui`) with SQLite persistence, strict loopback security, and a Matte Obsidian Chat/IDE interface.

> **Current Status:** Standalone authenticated browser chat (`synod ui` + `apps/web`) is implemented and verified end-to-end. Multi-agent workflows, live workspace Review Centre, and integrated terminal tabs currently remain in the **legacy Electron desktop shell** (`apps/electron`) and the Rust CLI (`synod-cli`) while migrating to `synod-web`. See the [Architecture & Capability Audit](docs/architecture/SYNOD_ARCHITECTURE_AUDIT.md).

## Architecture

```mermaid
flowchart LR
  Browser["Browser (apps/web)"] -- "Bootstrap + Bearer + SSE (/api/v1/*)" --> WebSrv["synod-web (127.0.0.1)"]
  WebSrv --> Conv["synod-conversation (SQLite)"]
  Conv --> Provider["OpenAI-compatible LLM Endpoint"]

  UI["packages/ui + packages/shared"] --> Browser
  UI --> Electron["Legacy Electron (apps/electron)"]
  Demo["packages/demo (Orbit Walkthrough)"] -. "Explicit demo only" .-> Browser

  Electron -- "IPC + CLI" --> CLI["synod-cli -> synod-runtime -> synod-core"]
```

- **Primary Web UI ([`apps/web`](apps/web)):** Pure browser React application communicating with `synod-web` over single-use bootstrap exchange + memory-only bearer authentication (`Host`/`Origin`/CSP locked). Contains zero Electron or Node.js dependencies.
- **Native Rust Engine ([`engine/`](engine/Cargo.toml)):**
  - `synod-web`: Loopback HTTP/1 server, auth tickets, SSE streaming, embedded browser UI (`embed-ui`).
  - `synod-conversation`: SQLite-backed conversation store (`conversations.sqlite3`), duplicate-safe request IDs, checkpoints, OpenAI-compatible SSE client.
  - `synod-core` & `synod-runtime`: Workflow DAG state machine, parallel execution, Job Object / Unix process-group supervision, workspace locking, Git snapshots & rollback.
  - `synod-cli`: CLI runner (`init`, `runs`, `status`, `run`, `approve`, `fix`, `steer`, `rollback`, `recover`, `ui`).
- **Shared Frontend ([`packages/ui`](packages/ui), [`packages/shared`](packages/shared)):** Runtime-agnostic workspace shell (Chat & IDE modes, Command Palette, Markdown/code viewer, Review Centre split diffs), contracts, and pure workflow/conversation reducers.
- **Isolated Demo ([`packages/demo`](packages/demo)):** In-memory Orbit 6-file Review Centre walkthrough and simulated preview adapters, never activated silently in production.
- **Legacy Electron ([`apps/electron`](apps/electron)):** Temporary desktop wrapper for Boss file-editing sessions, `synod-cli` workflow UI, `node-pty` terminals, and `safeStorage` defaults.

## Repository Structure

```text
synod/
├── apps/
│   ├── web/                # Primary browser application (HTML, runtime, HTTP/SSE adapters)
│   └── electron/           # Legacy desktop application (main, preload, adapters, renderer)
├── packages/
│   ├── ui/                 # Shared React UI (chat, review, workspace, components, styles, assets)
│   ├── shared/             # Shared types, runtime contracts, conversation & workflow logic, utils
│   └── demo/               # Isolated in-memory demo fixtures & Orbit walkthrough
├── engine/
│   ├── Cargo.toml          # Rust workspace
│   └── crates/             # synod-cli, synod-core, synod-runtime, synod-web, synod-conversation
├── docs/                   # Architecture, contracts, migration, development, release, UI screenshots
├── tests/                  # Fixtures, architectural boundary tests, E2E smoke tests
├── scripts/                # Embedded build & verification runners
└── boss/                   # Boss system prompt, plugin policy, AGENTS boundary template
```

## Quick Start

### Prerequisites
- **Node.js 24+** and **npm**
- **Rust stable** + `clippy` + C linker (`gcc`/`clang` on Linux, Xcode CLT on macOS, MSVC or `stable-gnu` + `zig` on Windows)

### Run the Native Rust Web App (`synod ui`)

```sh
npm ci --ignore-scripts
npm run build:embedded -- --release
./engine/target/release/synod ui      # Windows: .\engine\target\release\synod.exe ui
```

Configure a local or remote OpenAI-compatible provider in the host environment before running `synod ui`:

```sh
# Defaults to http://127.0.0.1:11434/v1/chat/completions (Ollama)
export SYNOD_CHAT_URL="https://api.example.com/v1/chat/completions"
export SYNOD_CHAT_KEY="your-secret-key"
```

### Development Modes

| Command | Purpose |
| --- | --- |
| `npm run dev:web` | Vite dev server for `apps/web` (no Rust backend; displays unavailable view with **Open demo**). |
| `npm run dev:demo` | Direct simulated browser preview with the guided 6-file **Orbit** walkthrough. |
| `npm run build:web` | Build pure browser bundle into `dist/` (used by `synod-web --features embed-ui`). |
| `npm run build:embedded` | Build `dist/` + debug `synod` binary with embedded web UI. |
| `npm run dev:electron` | Run legacy Electron desktop app in dev mode (requires `npm ci` without `--ignore-scripts`). |
| `npm run build:electron` | Build legacy Electron into `dist-electron/`. Double-click `Start Synod.cmd` on Windows. |
| `npm run verify` | Run TypeScript check, `oxlint`, Vitest, Web & Electron builds, Cargo tests & Clippy. |

## Web vs. Legacy Electron Capabilities

| Capability | Native Web (`synod ui`) | Legacy Electron (`apps/electron`) | Rust CLI (`synod`) |
| --- | --- | --- | --- |
| Multi-turn OpenAI-compatible streaming chat | Yes (SQLite) | Yes (JSON files) | No |
| Persistent named chat model preference | Yes (`web-v1/chat-model`) | Yes (`synod-config.json`) | `--model` flag |
| Multi-agent Boss interview & `AGENTS.md` lock | No (`workflows: false`) | Yes | No (DAG JSON / built-in) |
| Parallel DAG workflow execution & supervision | No | Yes (via `synod` subprocess) | Yes |
| Live Review Centre diffs, apply & restore | No (`fileModification: false`) | Yes (`BossHost` / CLI diffs) | CLI `rollback` / `recover` |
| Integrated terminal (`node-pty`) | No (`terminal: false`) | Yes | Host shell |

## Security & Known Limitations

- **Loopback-only auth boundary:** `synod ui` binds only to `127.0.0.1`, exchanges a single-use 256-bit `#bootstrap=` ticket for an in-memory 256-bit bearer token, and enforces literal `Host`, exact `Origin`, `Cache-Control: no-store`, and strict CSP headers.
- **Session refresh limitation:** Reloading a browser tab discards the in-memory bearer token and requires restarting `synod ui` for a fresh launch link.
- **No browser workspace permissions yet:** `apps/web` cannot inspect, read, or edit repository files; `/api/v1/conversations` treats workspace strings strictly as labels.
- **Migration gaps:** See [`docs/contracts/boss-migration-gaps.md`](docs/contracts/boss-migration-gaps.md) (`P0-01` through `P0-08`) and [`docs/migration/electron-to-web.md`](docs/migration/electron-to-web.md).

## Documentation

- [Architecture Overview](docs/architecture/overview.md)
- [Web Runtime Architecture](docs/architecture/web-runtime.md)
- [Legacy Electron Architecture](docs/architecture/electron-legacy.md)
- [Shared Frontend (`packages/`)](docs/architecture/shared-frontend.md)
- [Architecture & Capability Audit](docs/architecture/SYNOD_ARCHITECTURE_AUDIT.md)
- [Electron-to-Web Migration](docs/migration/electron-to-web.md)
- [Getting Started](docs/development/getting-started.md)
- [Building & Packaging](docs/release/building-and-packaging.md)
- [Interactive Demo Guide](docs/demo-preview.md) & [Contracts](docs/contracts/web-runtime-v1.md)

Dual-licensed under [MIT](LICENSE-MIT) or [Apache-2.0](LICENSE-APACHE).
