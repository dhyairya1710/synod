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

## Experimental Boss AI workflow

Authorize one existing local project explicitly. For the portable ZIP, use `.\synod.exe ui --workspace "C:\Projects\example"` in the extracted folder.

```powershell
synod ui --workspace "C:\Projects\example"
```

1. Open **Boss AI** or **IDE**. Start a trusted local OpenAI-compatible model server with a model listed at `http://127.0.0.1:11434/v1/models`. Select **Boss** and **Implementer**, then **Save roles**. One model can serve both roles in separate requests. Choices are saved for this project. **Ready** confirms the server lists both models. Generation can still fail. Check roles or choose again if either becomes unavailable.
2. Optional for larger projects, open **Manage agents** and **Add agent**. Name up to eight specialists and choose their models. Assign Architecture, Compatibility or Test strategy, write instructions, or import a trusted UTF-8 **SKILL.md** as text. Review the instructions before **Save team**. Synod stores them locally in plaintext (16 KiB per agent, 32 KiB total). Scripts and linked files do not run.
3. Browse or enter a project-relative path to one existing UTF-8 file up to 32 KiB. Ask for a change. **Include AGENTS.md** optionally adds the root instructions shown in the preview. **Ask Boss AI** sends the task, selected file and included guidance to the local server. A local server can forward requests to a hosted provider. Check its configuration before sharing project data.
4. Each enabled specialist receives the same task, file and included guidance plus its own skills in a separate request. For peer review, enable at least two specialists and assign **LLM Council** to one or more. Each assigned specialist compares the first answers with author labels removed. Boss uses the advice to plan. Requests run in sequence and must fit your model’s context.
5. Read the advice and generated plan. **Start Implementer** sends the same inputs and the plan to the selected model. No agent has tools or direct file access. Cancel to stop generation. In Review Centre, reject to leave the file alone or **Approve and apply** to save the reviewed revision.
6. **Verify changes** reopens the file, compares bytes and SHA-256 and parses JSON files. No project tests run. To update the project rules, select the existing AGENTS.md and use **Propose rule**. Boss alone proposes a single addition for review. Guidance cannot grant permissions.

Ordinary chat stays separate. **Chat label** only labels conversations. The browser workflow has no CLI agents or post-edit model reviewer. This preview supports one request and one file per task.

External changes block stale approvals. Back up important files. Writes are in place and can be interrupted. Reopen the same folder after a crash, inspect uncertain results and use the saved original for manual repair. Original and proposed revisions are stored locally in plaintext.

## Recovery and storage

- If the browser did not open, stop the server and run `synod ui --no-open` in an interactive PowerShell window. Use the private link once within two minutes and keep it out of logs. Refreshing the page requires a new launch link. A temporary network interruption can use **Retry connection** in the same tab.
- Use `--port 0` for an available port. If the database is busy, close the other Synod process using that profile.
- Local records include plaintext chat history under `%LOCALAPPDATA%\synod\chat-v1\` and preferences under `%LOCALAPPDATA%\synod\web-v1\`. Protect the profile and avoid placing private data inside a project. Removing the extracted files leaves the profile in place.
