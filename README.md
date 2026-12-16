# SYNOD

SYNOD is a local-first AI chat workspace powered by a **native Rust local web server** (`synod.exe`) with SQLite persistence, strict loopback session security, and an embedded browser UI.

> **v0.1.0 Developer Preview Scope:** This Windows x64 preview ships the authenticated standalone browser chat (`synod ui`) with OpenAI-compatible and local model support, SQLite persistence, and **zero simulated demo entry points**. Full multi-agent orchestration, live workspace Review Centre, and terminals remain under development in source (`apps/electron` and `synod-cli`).

---

## Install on Windows x64

### Option 1: Direct Windows x64 ZIP (Recommended — No Node.js or Rust Required)

1. Download **`synod-v0.1.0-windows-x64.zip`** and **`SHA256SUMS.txt`** from the [**GitHub Releases**](https://github.com/dhyairya1710/synod/releases) page (prerelease **`v0.1.0-preview`**).
2. Verify the download in PowerShell:
   ```powershell
   Get-FileHash .\synod-v0.1.0-windows-x64.zip -Algorithm SHA256
   Get-Content .\SHA256SUMS.txt
   ```
3. Extract all files into a permanent folder outside `Downloads` and `%LOCALAPPDATA%` (for example `C:\Users\<you>\Tools\Synod\`).
4. Configure an OpenAI-compatible or local model endpoint (see below) and launch:
   ```powershell
   .\synod.exe ui
   ```

### Option 2: npm Global Package (Windows x64 with Node.js >= 20)

Once **`@dhyairya1710/synod`** is published to npm:

```powershell
npm install -g @dhyairya1710/synod
synod
```

- Running `synod` with no arguments starts the embedded web UI (`synod ui`) and opens your browser.
- Explicit Rust CLI arguments pass straight through (for example `synod --help`, `synod ui --no-open`, `synod ui --port 4310`).
- **PowerShell 5.1 script-policy fallback:** If Windows PowerShell blocks `synod.ps1` because script execution is restricted, run npm's batch shim directly without changing your PowerShell execution policy:
  ```powershell
  synod.cmd
  synod.cmd --help
  ```

### Quick Model Setup (Ollama, LM Studio, or Hosted API)

Configure your OpenAI-compatible Chat Completions endpoint in PowerShell before launching `synod.exe ui` (or `synod`):

```powershell
# Local Ollama (port 11434, no API key needed)
$env:SYNOD_CHAT_URL = "http://127.0.0.1:11434/v1/chat/completions"
$env:SYNOD_CHAT_MODEL = "llama3.2"
.\synod.exe ui
```

For full instructions, storage paths (`%LOCALAPPDATA%\synod\chat-v1\` and `%LOCALAPPDATA%\synod\web-v1\`), and troubleshooting, see the [**Windows User Guide**](docs/release/windows-user-guide.md).

---

## Architecture

```mermaid
flowchart LR
  Browser["Browser (apps/web)"] -- "Bootstrap + Cookie/Bearer + SSE (/api/v1/*)" --> WebSrv["synod-web (127.0.0.1)"]
  WebSrv --> Conv["synod-conversation (SQLite)"]
  Conv --> Provider["OpenAI-compatible LLM Endpoint"]

  UI["packages/ui + packages/shared"] --> Browser
  UI --> Electron["Legacy Electron (apps/electron)"]
  Launcher["packages/cli (@dhyairya1710/synod)"] --> WebSrv

  Electron -- "IPC + CLI" --> CLI["synod-cli -> synod-runtime -> synod-core"]
```

- **Primary Web UI ([`apps/web`](apps/web)):** Pure browser React application communicating with `synod-web` over single-use `#bootstrap=` exchange (`HttpOnly` session cookies, exact `Origin`, strict CSP). Packaged builds exclude all Electron, Node.js, and `@synod/demo` modules.
- **Publishable npm Launcher ([`packages/cli`](packages/cli)):** `@dhyairya1710/synod` launcher bundling the prebuilt Windows x64 `synod.exe` executable and forwarding `synod` CLI invocations cleanly.
- **Native Rust Engine ([`engine/`](engine/Cargo.toml)):** `synod-web` (loopback HTTP/1 server + SSE + `embed-ui`), `synod-conversation` (SQLite store + OpenAI-compatible client), `synod-core` & `synod-runtime` (workflow DAG runtime), and `synod-cli`.
- **Shared Frontend ([`packages/ui`](packages/ui), [`packages/shared`](packages/shared)):** Runtime-agnostic workspace shell, Markdown/code viewer, Review Centre components, contracts, and reducers.
- **Isolated Demo ([`packages/demo`](packages/demo)):** In-memory Orbit preview used strictly via `npm run dev:demo` during local development; excluded from packaged `synod.exe` builds.
- **Legacy Electron ([`apps/electron`](apps/electron)):** Retained in source during migration for legacy desktop Boss/PTY workflows.

## Repository Structure

```text
synod/
├── apps/
│   ├── web/                # Primary browser application (HTML, runtime, HTTP/SSE adapters)
│   └── electron/           # Legacy desktop application (main, preload, adapters, renderer)
├── packages/
│   ├── cli/                # Publishable @dhyairya1710/synod npm launcher package
│   ├── ui/                 # Shared React UI (chat, review, workspace, components, styles, assets)
│   ├── shared/             # Shared types, runtime contracts, conversation & workflow logic, utils
│   └── demo/               # Isolated in-memory demo fixtures (dev:demo only; excluded from dist/)
├── engine/
│   ├── Cargo.toml          # Rust workspace
│   └── crates/             # synod-cli, synod-core, synod-runtime, synod-web, synod-conversation
├── docs/                   # Architecture, contracts, migration, development, release, UI screenshots
├── tests/                  # Fixtures, architectural boundary tests, E2E smoke & packaging tests
└── scripts/                # Embedded build, verification, and release packaging scripts
```

---

## Build from Source

### Prerequisites
- **Git**
- **Node.js 24+** and **npm**
- **Rust stable** + `clippy` + C compiler/linker (on Windows: Visual Studio Build Tools "Desktop development with C++" for MSVC, or MinGW-w64 `gcc.exe` + `ar.exe` for GNU)

### Clone, Verify, and Build

```sh
git clone https://github.com/dhyairya1710/synod.git
cd synod
npm ci --ignore-scripts
npm run verify
npm run build:embedded -- --release
```

Run the compiled executable:

```powershell
.\engine\target\release\synod.exe ui
```

Package both the Windows x64 ZIP (`synod-v0.1.0-windows-x64.zip` + `SHA256SUMS.txt`) and the npm tarball (`dhyairya1710-synod-0.1.0.tgz`) from the compiled release binary:

```sh
node scripts/package-release.mjs
```

### Development Commands

| Command | Purpose |
| --- | --- |
| `npm run dev:web` | Vite dev server for `apps/web` (connects to local backend; shows unavailable screen standalone). |
| `npm run dev:demo` | Simulated Orbit browser preview (`packages/demo`, dev-only). |
| `npm run build:web` | Build pure browser bundle into `dist/` (zero Electron and zero demo modules). |
| `npm run build:embedded` | Build `dist/` + debug `synod` binary with embedded web UI. |
| `npm run build:embedded -- --release` | Build release embedded binary (`engine/target/release/synod.exe`). |
| `npm run dev:electron` | Run legacy Electron desktop app in dev mode. |
| `npm run build:electron` | Build legacy Electron into `dist-electron/`. Double-click `Start Synod.cmd` on Windows. |
| `npm run verify` | Run TypeScript check, `oxlint`, Vitest, Web & Electron builds, Cargo tests & Clippy. |

## Security & Known Limitations

- **Loopback-only auth boundary:** `synod ui` binds only to `127.0.0.1`, exchanges a single-use `#bootstrap=` token for an `HttpOnly` session cookie, and enforces exact `Origin`, `Sec-Fetch-Site`, and strict CSP headers.
- **Session refresh limitation:** One-time launch links cannot be reused; after restarting Synod or clearing browser cookies, open the newly printed `#bootstrap=` link.
- **Preview scope:** Only standalone AI chat (`synod ui`) and model preferences are exposed in the packaged v0.1.0 browser build; workspace file workflows are not included in this build.

## Documentation

- [Windows User Guide](docs/release/windows-user-guide.md)
- [Release Notes (v0.1.0 Developer Preview)](RELEASE_NOTES.md)
- [Building & Packaging](docs/release/building-and-packaging.md)
- [Clean-Checkout Release Verification](docs/release/clean-checkout-verification.md)
- [Architecture Overview](docs/architecture/overview.md) & [Capability Audit](docs/architecture/SYNOD_ARCHITECTURE_AUDIT.md)
- [Getting Started](docs/development/getting-started.md)

Dual-licensed under [MIT](LICENSE-MIT) or [Apache-2.0](LICENSE-APACHE).
