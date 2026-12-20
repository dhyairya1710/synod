# Getting Started & Development Modes

## Prerequisites

- **Node.js 24+** and **npm**
- **Rust stable toolchain** with `clippy` (`rustup component add clippy`)
- **C toolchain / linker** for compiling `libsqlite3-sys` and `node-pty`:
  - **Linux:** `gcc`/`clang`, OpenSSL development headers (`libssl-dev` / `openssl-devel`), Python/make for `node-pty` if installing Electron dependencies; `wl-clipboard` or `xclip`/`xsel` for CLI clipboard handoffs.
  - **macOS:** Xcode Command Line Tools.
  - **Windows:** Visual Studio C++ Build Tools (MSVC), **or** the GNU Rust toolchain (`stable-x86_64-pc-windows-gnu`) with `zig`/`rust-lld` (opt in using the `--use-temp-zig` flag in [`scripts/build-embedded.mjs`](../../scripts/build-embedded.mjs) when `%TEMP%\synod-tools` is configured).
- **Optional:** Git, `codex` / `claude` CLIs, or a local OpenAI-compatible server (e.g., Ollama on `http://127.0.0.1:11434`).

## Installation

For web and Rust development (skipping Electron binary downloads in CI or headless environments):

```sh
npm ci --ignore-scripts
```

For full legacy Electron desktop development (includes `electron` binary and `node-pty`):

```sh
npm ci
```

## Five Distinct Execution Modes

Synod separates static frontend development, simulated demo previews, native Rust web execution, and legacy Electron desktop execution. **Never treat a standalone Vite page as a connected Rust server.**

### 1. Vite Frontend Development (`npm run dev:web`)

```sh
npm run dev:web
```

- Serves [`apps/web/index.html`](../../apps/web/index.html) at `http://127.0.0.1:5173/` with hot module replacement.
- Has **no Rust backend** (`window.synodWeb` is absent), so it opens on the **Local server unavailable** page (never probing loopback ports). You can test the unavailable screen or click **Open demo**.

### 2. Simulated Browser Demo (`npm run dev:demo`)

```sh
npm run dev:demo
```

- Launches [`apps/web`](../../apps/web) directly in Vite `demo` mode (`packages/demo`).
- Runs the simulated **Orbit** 6-file Review Centre walkthrough, simulated Boss stages, and in-memory chat without disk writes, terminal access, or network calls.
- See [`docs/demo-preview.md`](../demo-preview.md) for the interactive walkthrough script.

### 3. Native Rust-Backed Local Web App (Debug / Dev)

```sh
npm run build:embedded
./engine/target/debug/synod ui        # Windows: .\engine\target\debug\synod.exe ui
```

- Builds `dist/` via `npm run build:web`, embeds those assets into `synod` via `--features embed-ui`, and launches the authenticated loopback server (`http://127.0.0.1:<port>/#bootstrap=<ticket>`).
- Optional flags: `--port <PORT>` (default `0`), `--no-open` (prints the private link to an interactive terminal stderr instead of invoking the OS browser launcher).
- To test the Rust server API without embedding frontend assets, run `cargo run --manifest-path engine/Cargo.toml -p synod-cli -- ui --no-open`.

### 4. Production Embedded Executable

```sh
npm run build:embedded -- --release
./engine/target/release/synod ui     # Windows: .\engine\target\release\synod.exe ui
```

- Produces a standalone binary (`engine/target/release/synod` / `synod.exe`) with **no runtime Node.js or Electron dependency**.

### 5. Legacy Electron Desktop Application

```sh
npm run dev:electron     # Live Vite dev server + Electron main/preload rebuild
npm run build:electron   # Outputs dist-electron/ (main.js, preload.cjs, renderer/)
```

On Windows after `npm run build:electron`, double-click [`Start Synod.cmd`](../../Start%20Synod.cmd) or run `npx electron .`.

## Model & Provider Configuration

The Rust conversation service (`synod-conversation`) and legacy Electron `ConversationHost` read environment variables from the host process before launch:

| Variable | Default | Purpose |
| --- | --- | --- |
| `SYNOD_CHAT_URL` | `http://127.0.0.1:11434/v1/chat/completions` | OpenAI-compatible Chat Completions endpoint (`https://` or loopback `http://127.0.0.1` / `localhost` / `[::1]` only; redirects and URL credentials rejected). |
| `SYNOD_CHAT_KEY` | Unset | Optional bearer token sent only in the `Authorization` header (never exposed to browser storage or renderer). |
| `SYNOD_CHAT_STREAM` | Enabled (`!= "0"`) | Set to `0` for non-streaming JSON-only endpoints. |
| `SYNOD_CONTEXT_TOKENS` | Unset (`max_tokens` up to 4096) | For ordinary chat, a hint of 8,192 tokens or more reserves 15% for output up to 4,096 tokens. The host estimates input as UTF-8 bytes divided by three, plus eight tokens per message. It keeps the 96,000 UTF-16 unit ceiling, drops older complete pairs first and refuses an oversized newest turn. Provider counts can differ. |

## Repository tasks in development builds

Start the embedded binary with `ui --workspace <path>` or choose **Open project** on Windows. Select the root of a trusted Git repository with a commit. Install the command-line tools needed by your selected check. Test commands can run arbitrary project code with your account permissions. See [repository task behavior](../contracts/repository-tasks.md).

## Verification Commands

```sh
npm run typecheck
npm run lint
npm test
npm run build:web
npm run build:electron
npm run verify                   # Runs all JS, boundary, Electron, and Rust checks
node tests/e2e/embedded-web-smoke.mjs
```
