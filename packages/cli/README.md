# @dhyairya1710/synod (Windows x64 Preview)

Prebuilt native Windows x64 launcher for **Synod v0.1.0 Developer Preview**. Includes the self-contained Rust executable (`synod.exe`) with the embedded local web UI — no Rust toolchain, Git, Electron, or postinstall binary download required.

> **Platform support:** Prebuilt binaries in this package target **Windows x64 (`win32-x64`)**. For other platforms or building locally, see [Build from source](https://github.com/dhyairya1710/synod#build-from-source).

## Install & Launch

```powershell
npm install -g @dhyairya1710/synod
synod
```

- Running `synod` with no arguments launches the embedded local UI (`synod ui`) and opens a fresh loopback browser session (`http://127.0.0.1:<port>/#bootstrap=...`).
- Explicit Rust CLI arguments pass straight through:
  - `synod --help`
  - `synod ui --no-open`
  - `synod ui --port 4310`
- Press **`Ctrl+C`** in the terminal to stop the server cleanly.

### PowerShell Execution Policy Fallback

If Windows PowerShell 5.1 blocks `npm`'s generated `synod.ps1` shim with a script execution error, invoke npm's generated batch shim instead (no `Set-ExecutionPolicy` change needed):

```powershell
synod.cmd
synod.cmd --help
```

## Configure a Model Provider

Set an OpenAI-compatible Chat Completions endpoint in your host environment before launching `synod`:

```powershell
# Local Ollama example (default local endpoint on port 11434)
$env:SYNOD_CHAT_URL = "http://127.0.0.1:11434/v1/chat/completions"
$env:SYNOD_CHAT_MODEL = "llama3.2"
synod
```

For remote HTTPS endpoints that require a bearer token, set `$env:SYNOD_CHAT_KEY = "sk-..."` before launching. Keys stay on your host and are never exposed to browser JavaScript.

## Local Data Storage

- Web conversations SQLite store: `%LOCALAPPDATA%\synod\chat-v1\`
- Web model preference store: `%LOCALAPPDATA%\synod\web-v1\`

Do not launch `synod` from inside `%LOCALAPPDATA%` or an ancestor directory of `%LOCALAPPDATA%`.

## Known Limitations (v0.1.0 Developer Preview)

- Browser-chat preview only; zero simulated demo entry points.
- Full workspace file/workflow controls require future `synod-web` integration.
- Unsigned Windows binary; verify checksums when using the standalone GitHub Release ZIP.

Dual-licensed under `MIT OR Apache-2.0`. See `LICENSE-MIT`, `LICENSE-APACHE`, and `THIRD_PARTY_NOTICES.txt`.
