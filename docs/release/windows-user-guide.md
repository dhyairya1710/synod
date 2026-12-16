# Synod v0.1.0 Developer Preview — Windows User Guide

Synod is a local-first AI chat workspace distributed for Windows x64 as a single native executable (`synod.exe`) with the browser UI embedded inside it. Zero simulated demo entry points exist in the packaged application.

---

## Option 1: Standalone Windows x64 ZIP (No Node.js Required)

### 1. Download & Verify Integrity

Download both release assets from the [GitHub Releases](https://github.com/dhyairya1710/synod/releases) page:
- `synod-v0.1.0-windows-x64.zip`
- `SHA256SUMS.txt`

Before extracting, open **PowerShell** in your `Downloads` folder and confirm the SHA-256 hash matches `SHA256SUMS.txt`:

```powershell
Get-FileHash .\synod-v0.1.0-windows-x64.zip -Algorithm SHA256
Get-Content .\SHA256SUMS.txt
```

### 2. Extract & Launch

1. Right-click `synod-v0.1.0-windows-x64.zip` -> **Extract All...** and choose a permanent folder outside `Downloads`, `Temp`, and `%LOCALAPPDATA%` (for example: `C:\Users\<your-name>\Tools\Synod\`).
2. Verify the extracted folder contains only:
   - `synod.exe`
   - `README.txt`
   - `LICENSE-MIT`
   - `LICENSE-APACHE`
   - `THIRD_PARTY_NOTICES.txt`
3. Open **Windows Terminal** or **PowerShell** inside your install or project folder, set your model provider, and launch:

```powershell
.\synod.exe ui
```

Synod prints a local loopback address (`http://127.0.0.1:<port>/#bootstrap=...`) and opens your default browser automatically.

- Press **`Ctrl+C`** in PowerShell to stop Synod cleanly.
- Use `.\synod.exe ui --port 4310` to pin a fixed loopback port.
- Use `.\synod.exe ui --no-open` to keep the link in your interactive terminal without auto-opening a browser tab.

> **Windows SmartScreen notice:** The v0.1.0 Developer Preview binary is not Authenticode-signed. Verify your `SHA256SUMS.txt` hash first, then select **More info -> Run anyway** if Windows SmartScreen prompts.

---

## Option 2: Global npm Installation (Node.js >= 20, Once Published)

Once `@dhyairya1710/synod` is published to npm:

```powershell
npm install -g @dhyairya1710/synod
synod
```

- `synod` with no arguments launches `synod.exe ui` and opens your browser.
- Arguments pass directly through to `synod.exe` (for example: `synod --help`, `synod ui --no-open`, `synod ui --port 4310`).
- You can run `synod` from any working directory, including paths with spaces.

### PowerShell 5.1 Execution Policy Fallback

Windows PowerShell 5.1 defaults to `Restricted` script execution policy on many systems, which blocks npm's generated `synod.ps1` shim. Instead of changing PowerShell's execution policy, run npm's batch shim directly:

```powershell
synod.cmd
synod.cmd --help
```

---

## Configure an AI Model Provider

Synod connects to any **OpenAI-compatible Chat Completions endpoint** (`POST .../v1/chat/completions`). API keys stay on your host in environment variables and are never sent to browser JavaScript or saved in browser cookies.

### Example A: Local Model via Ollama (Free, Offline, No API Key)

1. Install and start [Ollama](https://ollama.com/) and pull a model (for example `ollama pull llama3.2`).
2. In PowerShell before starting Synod:

```powershell
$env:SYNOD_CHAT_URL = "http://127.0.0.1:11434/v1/chat/completions"
$env:SYNOD_CHAT_MODEL = "llama3.2"
.\synod.exe ui
```

### Example B: Local Model via LM Studio

1. Start LM Studio's **Local Server** on port `1234` and load a chat model.
2. Launch Synod:

```powershell
$env:SYNOD_CHAT_URL = "http://127.0.0.1:1234/v1/chat/completions"
$env:SYNOD_CHAT_MODEL = "local-model"
.\synod.exe ui
```

### Example C: Hosted OpenAI-Compatible API

```powershell
$env:SYNOD_CHAT_URL = "https://api.openai.com/v1/chat/completions"
$env:SYNOD_CHAT_KEY = "sk-your-api-key"
$env:SYNOD_CHAT_MODEL = "gpt-4o-mini"
.\synod.exe ui
```

### Provider Environment Variables

| Environment Variable | Purpose | Default / Notes |
| --- | --- | --- |
| `SYNOD_CHAT_URL` | Full Chat Completions URL | Defaults to local `http://127.0.0.1:11434/v1/chat/completions`; custom URLs require `https://` remotely or loopback `http://127.0.0.1` / `localhost` |
| `SYNOD_CHAT_KEY` | Bearer API key sent by host | Optional for local servers like Ollama / LM Studio |
| `SYNOD_CHAT_MODEL` | Initial chat model ID | Optional; can be set/saved inside the browser UI (**Conversation settings**) |
| `SYNOD_CHAT_STREAM` | Streaming toggle (`1` / `0`) | Set `0` only if a proxy does not support SSE streaming |

Once connected in the browser, you can set or update the **Model ID** in **Conversation settings** (`web-v1` persistence) without restarting `synod.exe`.

---

## Local Data Storage Locations

| Data Type | Windows Path | Notes |
| --- | --- | --- |
| Web conversations & history | `%LOCALAPPDATA%\synod\chat-v1\` | SQLite database + WAL files |
| Web UI model preference | `%LOCALAPPDATA%\synod\web-v1\` | Local preference file |
| CLI run state database (`--db`) | `%XDG_DATA_HOME%\synod\synod.db`, `%HOME%\.local\share\synod\synod.db`, or `.synod\synod.db` | Used by CLI commands |

**Important launch rule:** Never start `synod.exe` from inside `%LOCALAPPDATA%` or an ancestor directory containing `%LOCALAPPDATA%` (such as `C:\Users\<you>\AppData`). Storage safety checks block startup when the working directory contains the data directory.

---

## Troubleshooting

| Symptom | Likely Cause & Fix |
| --- | --- |
| **SmartScreen warning on launch** | Unsigned Developer Preview binary. Verify `SHA256SUMS.txt` first, then choose **More info -> Run anyway**. |
| **PowerShell says `synod.ps1 cannot be loaded`** | PowerShell execution policy blocks `.ps1` shims. Run `synod.cmd` directly instead of changing your execution policy. |
| **"Session not authorized" / HTTP `401`** | One-time `#bootstrap=` URLs expire on first use, server restart, or cookie clear. Close the stale tab, restart `synod.exe ui` (`synod`), and open the fresh URL. |
| **Provider unavailable / auth error** | Confirm `SYNOD_CHAT_URL` ends with `/v1/chat/completions`, your local server is running, and `SYNOD_CHAT_KEY` is valid for remote providers. |
| **"Database busy" / store locked** | Another `synod.exe` instance is holding `%LOCALAPPDATA%\synod\chat-v1\`. Stop the older terminal instance with `Ctrl+C`. |
| **Storage unavailable error on startup** | Launched from inside `AppData` or `Local`. Move/cd to a folder like `C:\Users\<you>\Tools\Synod\` and relaunch. |
| **Port already in use** | Omit `--port` so Synod binds an open ephemeral port automatically, or pick an unused port (`--port 4315`). |

---

## Known Limitations (v0.1.0 Developer Preview)

- **Browser-chat preview scope:** Authenticated local chat, SQLite persistence, streaming, and model preferences are verified. Workspace file workflows (`apps/web` Project Studio / Review Centre file edits) are not included in this build.
- **Zero demo entry points:** Simulated Orbit demo fixtures are excluded from packaged builds.
- **Unsigned Windows binary:** Code signing is not yet configured for v0.1.0.
- **Legacy Electron desktop shell:** Not distributed in the Windows ZIP or `@dhyairya1710/synod` npm package.
