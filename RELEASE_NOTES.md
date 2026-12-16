# Synod v0.1.0 Developer Preview

**Target Release Date:** December 17, 2026
**Platform:** Windows x64 (`synod-v0.1.0-windows-x64.zip` / `@dhyairya1710/synod`)
**License:** MIT OR Apache-2.0

---

## Overview

Synod v0.1.0 Developer Preview delivers the verified local browser-chat runtime as a single self-contained native Windows executable (`synod.exe`) with the pure-browser frontend embedded inside. Launch `synod.exe ui` (or `synod` if using the npm launcher package) to start a loopback-bound local web server backed by SQLite persistence—with no Electron, Git, or Rust toolchain needed at runtime.

---

## Verified in This Release

- **Pure Browser-Chat Build (Zero Demo Entry Points):** `@synod/demo` modules and all `Open demo` / `Open simulated demo` UI actions are excluded from the packaged `dist/` bundle and `synod.exe` executable.
- **Single-Executable Local Web Server (`synod ui`):** Serves embedded browser assets over `127.0.0.1`, supports automatic or explicit `--port`, `--no-open`, and graceful shutdown via `Ctrl+C` / `Ctrl+Break`.
- **Session & Origin Security:** Single-use `#bootstrap=` token exchange into `HttpOnly` session cookies, exact loopback `Origin` and `Sec-Fetch-Site` enforcement, strict `401` unauthenticated API rejection, and host-only `SYNOD_CHAT_KEY` isolation.
- **Persistent AI Conversations:** SQLite-backed conversation storage (`%LOCALAPPDATA%\synod\chat-v1\`), history sidebar, rename/delete, bounded turn context, SSE streaming, cancellation, duplicate request protection, and restart recovery.
- **OpenAI-Compatible & Local Model Support:** Tested with local and OpenAI-compatible `/v1/chat/completions` endpoints via `SYNOD_CHAT_URL`, `SYNOD_CHAT_KEY`, `SYNOD_CHAT_MODEL`, and `SYNOD_CHAT_STREAM`, plus persisted UI model preferences (`%LOCALAPPDATA%\synod\web-v1\`).
- **Windows x64 Release Archives:** Packaged identically from the same MSVC release binary as `synod-v0.1.0-windows-x64.zip` (with `SHA256SUMS.txt`) and the `@dhyairya1710/synod` npm launcher tarball (`dhyairya1710-synod-0.1.0.tgz`).

---

## Install (Windows x64)

### Option A: Standalone Windows x64 ZIP (No Node.js Required)

1. Download `synod-v0.1.0-windows-x64.zip` and `SHA256SUMS.txt` from the release assets below.
2. Verify the SHA-256 hash in PowerShell:
   ```powershell
   Get-FileHash .\synod-v0.1.0-windows-x64.zip -Algorithm SHA256
   Get-Content .\SHA256SUMS.txt
   ```
3. Extract all files (`synod.exe`, `README.txt`, `LICENSE-MIT`, `LICENSE-APACHE`, `THIRD_PARTY_NOTICES.txt`) into a permanent folder outside `Downloads` and `%LOCALAPPDATA%` (such as `C:\Users\<you>\Tools\Synod\`).
4. Set your model endpoint and launch:
   ```powershell
   $env:SYNOD_CHAT_URL = "http://127.0.0.1:11434/v1/chat/completions"
   $env:SYNOD_CHAT_MODEL = "llama3.2"
   .\synod.exe ui
   ```

### Option B: npm Launcher (`@dhyairya1710/synod`, Once Published)

```powershell
npm install -g @dhyairya1710/synod
synod
```

If Windows PowerShell 5.1 execution policy blocks `synod.ps1`, run `synod.cmd` directly instead of weakening PowerShell's execution policy.

See [Windows User Guide](docs/release/windows-user-guide.md) and bundled `README.txt` for complete setup, storage paths, and troubleshooting.

---

## Known Limitations

- **Browser-chat preview scope:** Workspace file workflows, browser Project Studio / single-file workflow execution, and browser Review Centre apply flows are **not** included in this v0.1.0 preview build.
- **Unsigned binary:** `synod.exe` is not Authenticode-signed; Windows SmartScreen may prompt until signed releases are added. Always verify `SHA256SUMS.txt` before choosing **More info -> Run anyway**.
- **Windows x64 binary only:** Prebuilt Linux and macOS binaries are not included in v0.1.0; non-Windows users should build from source.
- **Legacy Electron desktop app excluded:** `apps/electron/` is retained in source only and is not bundled in `synod-v0.1.0-windows-x64.zip` or `@dhyairya1710/synod`.
