# Synod v0.1.0 Developer Preview — Windows User Guide

Synod is a local-first AI workspace distributed for Windows x64 as a single native executable (`synod.exe`) with the browser UI embedded inside it. You do **not** need Node.js, Electron, Python, or Rust installed to run the release package.

---

## 1. Download & Verify Integrity

Download both files from the GitHub release:
- `synod-v0.1.0-windows-x64.zip`
- `SHA256SUMS.txt`

Before extracting, open **PowerShell** in your `Downloads` folder and verify the SHA-256 hash matches `SHA256SUMS.txt`:

```powershell
Get-FileHash .\synod-v0.1.0-windows-x64.zip -Algorithm SHA256
Get-Content .\SHA256SUMS.txt
```

Confirm the printed 64-character hexadecimal digest matches `SHA256SUMS.txt` exactly before running anything.

---

## 2. Install & Launch

1. Right-click `synod-v0.1.0-windows-x64.zip` -> **Extract All...** and choose a permanent folder outside `Downloads`, `Temp`, and `%LOCALAPPDATA%` (for example: `C:\Users\<your-name>\Tools\Synod\`).
2. Verify the extracted folder contains:
   - `synod.exe`
   - `README.txt`
   - `LICENSE-MIT`
   - `LICENSE-APACHE`
   - `THIRD_PARTY_NOTICES.txt`
3. Open **Windows Terminal** or **PowerShell** inside that folder (or any project folder), configure your model provider (see below), and launch:

```powershell
.\synod.exe ui
```

Synod prints a local loopback address (`http://127.0.0.1:<port>/?ticket=...`) and opens your default browser automatically.

- Press **`Ctrl+C`** in the PowerShell window when you want to shut Synod down.
- Use `.\synod.exe ui --port 4310` to pin a fixed loopback port.
- Use `.\synod.exe ui --no-open` if you want to copy and open the link manually without auto-launching the browser.

> **Windows SmartScreen notice:** The v0.1.0 Developer Preview binary is not code-signed with an EV certificate. If Microsoft Defender SmartScreen prompts on first launch, verify your `SHA256SUMS.txt` hash first, then select **More info -> Run anyway**.

---

## 3. Configure an AI Model Provider

Synod communicates with any **OpenAI-compatible Chat Completions endpoint** (`POST .../v1/chat/completions`). API keys stay on your local host in environment variables and are never sent to browser JavaScript or saved in browser cookies.

### Option A: Local Model via Ollama (Free, Offline, No API Key)

1. Install and start [Ollama](https://ollama.com/) and pull a model (for example `ollama pull llama3.2`).
2. In PowerShell before starting Synod:

```powershell
$env:SYNOD_CHAT_URL = "http://127.0.0.1:11434/v1/chat/completions"
$env:SYNOD_CHAT_MODEL = "llama3.2"
.\synod.exe ui
```

### Option B: Local Model via LM Studio

1. Start LM Studio's **Local Server** on port `1234` and load a chat model.
2. Launch Synod:

```powershell
$env:SYNOD_CHAT_URL = "http://127.0.0.1:1234/v1/chat/completions"
$env:SYNOD_CHAT_MODEL = "local-model"
.\synod.exe ui
```

### Option C: Hosted OpenAI-Compatible API

```powershell
$env:SYNOD_CHAT_URL = "https://api.openai.com/v1/chat/completions"
$env:SYNOD_CHAT_KEY = "sk-your-api-key"
$env:SYNOD_CHAT_MODEL = "gpt-4o-mini"
.\synod.exe ui
```

### Optional Provider Settings

| Environment Variable | Purpose | Default / Notes |
| --- | --- | --- |
| `SYNOD_CHAT_URL` | Full Chat Completions URL | Must use `https://` for remote hosts or `http://127.0.0.1` / `localhost` locally |
| `SYNOD_CHAT_KEY` | Bearer API key sent by host | Optional for local servers like Ollama / LM Studio |
| `SYNOD_CHAT_MODEL` | Initial chat model ID | Can also be changed inside the web UI **Settings** modal |
| `SYNOD_CHAT_STREAM` | Streaming toggle (`1` / `0`) | Set `0` only if your local proxy does not support SSE streaming |

Once connected in the browser, you can update the preferred **Model ID** in **Settings** (`web-v1` persistence) without restarting `synod.exe`.

---

## 4. Local Data Storage Locations

Synod stores persistent state locally on your machine:

| Data Type | Windows Path | Notes |
| --- | --- | --- |
| Web conversations & message history | `%LOCALAPPDATA%\synod\chat-v1\` | SQLite database + WAL sidecar files |
| Web UI model preference | `%LOCALAPPDATA%\synod\web-v1\` | Local preference storage |
| CLI workflow run database (`--db`) | `%XDG_DATA_HOME%\synod\synod.db`, `%HOME%\.local\share\synod\synod.db`, or `.synod\synod.db` | Used by CLI/orchestration runs |

**Important launch rule:** Never start `synod.exe ui` from inside `%LOCALAPPDATA%` or an ancestor directory of `%LOCALAPPDATA%` (such as `C:\Users\<you>\AppData`). Storage safety checks block startup when the working directory contains the data directory.

---

## 5. Troubleshooting

| Symptom | Likely Cause & Fix |
| --- | --- |
| **SmartScreen warning on launch** | Unsigned Developer Preview build. Verify `SHA256SUMS.txt` first, then choose **More info -> Run anyway**. |
| **"Session not authorized" / HTTP `401`** | One-time `?ticket=` URLs expire immediately after first exchange, server restart, or clearing cookies. Close the stale tab, restart `synod.exe ui`, and open the newly printed URL. |
| **Provider configuration / unavailable error** | Verify `SYNOD_CHAT_URL` points to `/v1/chat/completions`, your local model server (Ollama/LM Studio) is running, and `SYNOD_CHAT_KEY` is valid for hosted providers. |
| **"Database busy" / store locked** | Another `synod.exe` process is currently using `%LOCALAPPDATA%\synod\chat-v1\`. Close the older terminal instance cleanly with `Ctrl+C`. |
| **Storage unavailable error on startup** | You ran `synod.exe ui` from inside `AppData` or `Local`. Move `synod.exe` to a normal folder like `C:\Users\<you>\Tools\Synod\` and run it from there. |
| **Port already in use** | Omit `--port` so Synod picks an open loopback port automatically, or pick an unused port (`--port 4315`). |

---

## 6. Known Limitations (v0.1.0 Developer Preview)

- **Developer Preview scope:** Native standalone web chat, authenticated bootstrap tickets, `HttpOnly` session cookies, SQLite conversation persistence, streaming responses, and model preferences are functional and verified.
- **Native browser multi-agent & IDE features:** Full browser workspace orchestration (`synod-runtime` / Project Studio / Review Centre file apply flows) is under active implementation and will ship only after integrated end-to-end verification passes.
- **Unsigned Windows binary:** Authenticode code signing is not yet configured for v0.1.0 Developer Preview.
- **Legacy Electron desktop app:** Not bundled in `synod-v0.1.0-windows-x64.zip`.
