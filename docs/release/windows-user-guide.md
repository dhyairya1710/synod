# Windows x64 guide

[Download and verify the Windows installer](../../README.md#download-for-windows-x64). Run it, close all terminal windows and open a new Windows PowerShell window. Type `synod` from any folder. The server listens only on this computer and opens a private browser session. Keep that window open. Press **Ctrl+C** to stop or run `synod --help` for commands.

The installer puts `synod.exe` in `%LOCALAPPDATA%\synod\bin` and adds the folder to your user PATH. It works when an npm script is blocked or missing from PATH. Use `Get-Command synod` to check which install is active. Leave PowerShell execution policy unchanged. Remove Synod through **Settings → Apps → Installed apps**. This removes the native launcher and its PATH entry and preserves your data.

For portable use, verify the ZIP, extract all five files and run `.\synod.exe` from the extracted folder. For the commands below, replace `synod` with `.\synod.exe` when using the portable copy.

## First conversation

1. Start a local model server such as Ollama with a chat model installed. Synod includes no model weights.
2. Select **Set up model** or the **Chat model** status. Select an available model or enter the exact model ID.
3. Select **Test connection**. A listed model passed the metadata check. A reachable provider may be unable to confirm the model. Neither check generates text. You can still type a model ID manually.
4. Select **Save model**, type a short question and press Enter. A reply confirms generation. Shift+Enter adds a line. Esc closes a dialog.
5. Press Ctrl+C in PowerShell to shut down. Run the same command to resume, then select a saved conversation. **Chat label** is optional text for new conversations.

**Synod server** describes the local application. **Chat model** describes your provider. If the provider is unreachable, start it and check the endpoint. If a model is missing, copy the exact ID from your provider. For an authentication error, check the key in the launching environment.

## Advanced setup

The default chat endpoint is `http://127.0.0.1:11434/v1/chat/completions`. For another OpenAI-compatible server, set the full endpoint in PowerShell before starting Synod. For example, a local server listening on port 1234 might use

```powershell
$env:SYNOD_CHAT_URL = "http://127.0.0.1:1234/v1/chat/completions"
synod
```

Use HTTPS for remote providers. If required, supply `SYNOD_CHAT_KEY` privately in the launching environment. Restart after changing settings. Synod keeps the key out of browser storage. Your provider receives the messages and may charge for requests. To request a single completion from a provider without streaming, set `SYNOD_CHAT_STREAM` to `0`.

## Experimental single-file workflow

To grant folder access, run `synod ui --workspace "C:\Projects\example"` with an existing local folder. Open **IDE**, select one existing UTF-8 text file up to 32 KiB and describe a change. Starting sends the relative path, task and whole file to the configured model. Review the diff. Reject to leave the file alone or choose **Approve and apply** to replace it on Windows. **Verify changes** checks bytes and SHA-256 and parses JSON for .json files. No project tests run.

External changes block stale approvals. Back up important files. Writes are in place and can be interrupted. Reopen the same folder after a crash, inspect uncertain results and use the saved original for manual repair. Original and proposed revisions are stored locally in plaintext.

## Recovery and storage

- If the browser did not open, stop the server and run `synod ui --no-open` in an interactive PowerShell window. Use the private link once within two minutes and keep it out of logs. Refreshing the page requires a new launch link. A temporary network interruption can use **Retry connection** in the same tab.
- Use `--port 0` for an available port. If the database is busy, close the other Synod process using that profile.
- Local records include plaintext chat history under `%LOCALAPPDATA%\synod\chat-v1\` and preferences under `%LOCALAPPDATA%\synod\web-v1\`. Protect the profile and avoid placing private data inside a project. Removing the extracted files leaves the profile in place.
