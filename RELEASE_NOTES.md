# Synod v0.1.1 Developer Preview for Windows x64

Run Synod on Windows, chat in your browser and review single-file proposals from Boss AI. No development toolchain or model is included or required to start the app. Connect your own compatible model to get replies.

## Get started

For bare `synod`, check `synod-v0.1.1-windows-x64.msi` against `MSI_SHA256SUMS.txt`, install it and open a new PowerShell window. Type `synod` to launch the browser.

For the portable build download `synod-v0.1.1-windows-x64.zip` and `SHA256SUMS.txt` from this prerelease. Compare the ZIP with the checksum using PowerShell, then extract all files and run `.\synod.exe` in the extracted folder.

```powershell
Get-FileHash .\synod-v0.1.1-windows-x64.zip -Algorithm SHA256
Get-Content .\SHA256SUMS.txt
```

Choose **Set up model** and select OpenAI Codex or a local server. **Test connection** checks metadata without sending a chat. Only a reply confirms generation. Keep PowerShell open and press Ctrl+C to stop. Launch again to reopen your saved conversations.

## Preview scope

- Local authenticated browser sessions, streamed replies, cancellation and SQLite conversation history.
- Separate server and model statuses, manual model setup and model suggestions when supported.
- Normal chat sends messages to your configured provider. It may charge for use. No API key is saved in the browser.

### Choose a provider

Select **Set up model** or **Chat model**. Choose **OpenAI Codex** to load the models available to your signed-in Codex CLI account. Select a model and **Save model**. If needed, run `npm install -g @openai/codex` and `codex login` in PowerShell. For a custom installation set `SYNOD_CODEX_EXE` to the absolute path of your trusted native `codex.exe` before launching Synod.

**Codex sends messages and recent conversation history to OpenAI.** Start a new chat before switching if you want to keep earlier messages private. Codex manages sign-in. Your account limits and charges apply. The model catalog is a metadata check. Send a message to confirm the model can answer. Synod uses the Codex app server in a temporary directory with a read-only sandbox and environment access disabled for the turn.

Choose **Local server** for Ollama or llama.cpp. **Configured server** appears when you provide a custom endpoint. Chat and project provider choices are independent. To enable Codex for a project, choose it under **Team provider** in IDE. This shares the selected file, request, included project guidance and applicable skills with OpenAI when you start work. All roles use one provider per project.

## Experimental Boss AI workflow

Authorize one existing local project explicitly. For the portable ZIP, use `.\synod.exe ui --workspace "C:\Projects\example"` in the extracted folder.

```powershell
synod ui --workspace "C:\Projects\example"
```

1. Open **Boss AI** or **IDE**. Choose **OpenAI Codex** under **Team provider** or start a trusted local OpenAI-compatible model server with a model listed at `http://127.0.0.1:11434/v1/models`. Select **Boss** and **Implementer**, then **Save roles**. One model can serve both roles in separate requests. Choices are saved for this project. **Ready** confirms the server lists both models. Generation can still fail. Check roles or choose again if either becomes unavailable.
2. Optional for larger projects, open **Manage agents** and **Add agent**. Name up to eight specialists and choose their models. Assign Architecture, Compatibility or Test strategy, write instructions, or import a trusted UTF-8 **SKILL.md** as text. Review the instructions before **Save team**. Synod stores them locally in plaintext (16 KiB per agent, 32 KiB total). Scripts and linked files do not run.
3. Browse or enter a project-relative path to one existing UTF-8 file up to 32 KiB. Ask for a change. **Include AGENTS.md** optionally adds the root instructions shown in the preview. **Ask Boss AI** sends the task, selected file and included guidance to the selected provider. A local server can forward requests to a hosted provider. Check its configuration before sharing project data.
4. Each enabled specialist receives the same task, file and included guidance plus its own skills in a separate request. For peer review, enable at least two specialists and assign **LLM Council** to one or more. Each assigned specialist compares the first answers with author labels removed. Boss uses the advice to plan. Requests run in sequence and must fit your model’s context.
5. Read the advice and generated plan. **Start Implementer** sends the same inputs and the plan to the selected model. No agent has tools or direct file access. Cancel to stop generation. In Review Centre, reject to leave the file alone or **Approve and apply** to save the reviewed revision.
6. **Verify changes** reopens the file, compares bytes and SHA-256 and parses JSON files. No project tests run. To update the project rules, select the existing AGENTS.md and use **Propose rule**. Boss alone proposes a single addition for review. Guidance cannot grant permissions.

Ordinary chat stays separate. **Chat label** only labels conversations. Council review happens before planning. No model reviews the proposed diff automatically. This preview supports one request and one file per task.

External changes block stale approvals. Back up important files. Writes are in place and can be interrupted. Reopen the same folder after a crash, inspect uncertain results and use the saved original for manual repair. Original and proposed revisions are stored locally in plaintext.

## Limitations

Windows x64 only. No integrated terminal, autonomous agent execution, cloud sync, bundled AI model or project test runner. A page refresh requires a new launch link. Conversation data is stored locally in plaintext. Back up important files and review provider privacy settings.

See the [Windows guide](https://github.com/dhyairya1710/synod/blob/v0.1.1/docs/release/windows-user-guide.md) for setup and recovery. Licensed under MIT or Apache 2.0.
