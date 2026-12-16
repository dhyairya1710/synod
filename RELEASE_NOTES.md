# Synod v0.1.0 Developer Preview

**Target Release Date:** December 17, 2026
**Platform:** Windows x64 (`synod-v0.1.0-windows-x64.zip`)
**License:** MIT OR Apache-2.0

---

## Overview

Synod v0.1.0 Developer Preview packages the native Rust server (`synod.exe`) together with the pure-browser frontend in a single self-contained Windows executable. Launch `synod.exe ui` from any terminal to start a loopback-bound local web session authenticated with one-time bootstrap tickets and `HttpOnly` session cookies—no Node.js or Electron required at runtime.

---

## Verified in This Developer Preview

- **Single-Executable Local Web Server (`synod.exe ui`):** Serves embedded browser assets over loopback (`127.0.0.1`), binds dynamic or fixed (`--port`) ports, supports `--no-open`, and shuts down cleanly on `Ctrl+C`/`Ctrl+Break`.
- **Session & Origin Security:** Single-use `?ticket=` exchange into `HttpOnly` session cookies, exact loopback `Origin` and `Sec-Fetch-Site` enforcement, strict `401` unauthenticated API rejection, and host-side `SYNOD_CHAT_KEY` isolation.
- **Persistent AI Conversations:** SQLite-backed conversation creation, history, rename/delete, bounded context turns, per-request cancellation, duplicate request protection (`clientRequestId`), and interrupted-response recovery.
- **OpenAI-Compatible & Local Model Support:** Works with Ollama, LM Studio, or any `/v1/chat/completions` provider configured via `SYNOD_CHAT_URL`, `SYNOD_CHAT_KEY`, `SYNOD_CHAT_MODEL`, and `SYNOD_CHAT_STREAM`, plus in-app model ID switching.
- **Unified Chat / IDE Frontend Shell:** Keyboard shortcuts (`Ctrl/Cmd+1/2`), Markdown & code rendering, responsive layouts, and strict separation from simulated demo fixtures.
- **Windows Build & Release Packaging Pipeline:** Case-insensitive Windows `Path`/`PATH` and `CARGO_HOME` resolution, reproducible MSVC/GNU toolchain handling without silent temporary-tool reliance, clean `.zip` staging (`synod.exe`, `README.txt`, `LICENSE-MIT`, `LICENSE-APACHE`, `THIRD_PARTY_NOTICES.txt`), and `SHA256SUMS.txt` generation.

---

## Pending Final Pre-Release Integration

The following capabilities are **currently under active integration** and remain marked **`[PENDING]`** until final verification passes on the integrated codebase before building the December 17, 2026 release binary:

- **`[PENDING]` Native Browser Orchestration & Project Studio (`apps/web/`, `synod-web`):** Browser-driven workspace selection, file inspection, native DAG execution, and Review Centre diff/apply/restore endpoints are actively being completed and verified.
- **`[PENDING]` Integrated Final Release Build & Packaging:** Final `npm run verify`, `npm run build:embedded -- --release`, `node tests/e2e/embedded-web-smoke.mjs`, and `node scripts/package-release.mjs` must all pass together on a clean checkout after native web orchestration integration finishes.

---

## Quick Start (Windows x64)

1. Verify the checksum:
   ```powershell
   Get-FileHash .\synod-v0.1.0-windows-x64.zip -Algorithm SHA256
   Get-Content .\SHA256SUMS.txt
   ```
2. Extract `synod-v0.1.0-windows-x64.zip` to a permanent folder (outside `Downloads` and `%LOCALAPPDATA%`), such as `C:\Users\<you>\Tools\Synod\`.
3. Configure your local or hosted OpenAI-compatible model endpoint and launch:
   ```powershell
   $env:SYNOD_CHAT_URL = "http://127.0.0.1:11434/v1/chat/completions"
   $env:SYNOD_CHAT_MODEL = "llama3.2"
   .\synod.exe ui
   ```

See [Windows User Guide](docs/release/windows-user-guide.md) and bundled `README.txt` for full setup, local storage paths (`%LOCALAPPDATA%\synod\chat-v1\` and `%LOCALAPPDATA%\synod\web-v1\`), and troubleshooting steps.

---

## Known Limitations

- **Developer Preview stability:** Expect breaking schema or CLI adjustments prior to v0.2.0.
- **Unsigned binary:** `synod.exe` is not Authenticode-signed; Windows SmartScreen may prompt until signed releases are added.
- **Windows x64 release archive only:** Linux and macOS release archives are not published for v0.1.0 (native Unix/macOS execution remains unverified in this Windows release pipeline).
- **Electron desktop app excluded:** The legacy Electron shell (`apps/electron/`) is retained in source for compatibility reference only and is not included in `synod-v0.1.0-windows-x64.zip`.
