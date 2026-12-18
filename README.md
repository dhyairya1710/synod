# Synod

Synod runs locally on Windows and opens chat in your browser. The app stores conversations on your computer. Your chosen model provider processes the messages you send.

## Download for Windows x64

Look for **v0.1.1 Developer Preview** on [GitHub Releases](https://github.com/dhyairya1710/synod/releases/tag/v0.1.1). If the preview is not listed, the public download is pending. The Windows installer and portable ZIP each include the native application and browser interface. Neither requires Git, Rust, Node.js or Electron. Bring a compatible model.

### Install and launch

Download `synod-v0.1.1-windows-x64.msi` and `MSI_SHA256SUMS.txt` from the same release. Compare the output of `Get-FileHash .\synod-v0.1.1-windows-x64.msi` with the checksum before running the installer. It adds the native launcher to your user PATH.

Close the terminal. Open a new Windows PowerShell window in any folder and type

```powershell
synod
```

Keep PowerShell open while using the browser. Press **Ctrl+C** to stop. Use `synod --help` for commands.

### Portable ZIP

1. Save `synod-v0.1.1-windows-x64.zip` and `SHA256SUMS.txt` in the same folder.
2. Open PowerShell in that folder. Check that these hashes match before extracting.

   ```powershell
   Get-FileHash .\synod-v0.1.1-windows-x64.zip -Algorithm SHA256
   Get-Content .\SHA256SUMS.txt
   ```

3. Extract the ZIP. In the extracted folder, run

   ```powershell
   .\synod.exe
   ```

4. Choose **Set up model**. Choose OpenAI Codex or a local server, then select a model. Use **Test connection** and **Save model**. For other providers, open **Advanced setup**.
5. Send a message. Press **Ctrl+C** in PowerShell to stop the app. Run the same command again and select your chat in the sidebar.

[Windows guide](docs/release/windows-user-guide.md) · [Preview scope](RELEASE_NOTES.md) · [Build and verification](docs/release/building-and-packaging.md)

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

## Build from source

Use Node.js 24, npm and stable Rust with Clippy. On Windows install the MSVC Desktop development with C++ build tools and Windows SDK. A source build also needs Git.

```powershell
git clone https://github.com/dhyairya1710/synod.git
cd synod
npm.cmd ci --ignore-scripts
npm.cmd run verify
npm.cmd run build:embedded -- --release
.\engine\target\release\synod.exe
```

These commands build the checked-out revision. For a published preview, check out its release tag before installing dependencies. The [release build guide](docs/release/building-and-packaging.md) covers checksums, browser testing and packaging.

## Source guide

- [Browser app](apps/web) and [shared components](packages/ui) use [typed adapters](packages/shared) to communicate with the [Rust loopback server](engine/crates/synod-web).
- The [conversation service](engine/crates/synod-conversation) handles streaming, local SQLite history and provider requests. The [CLI](engine/crates/synod-cli) also exposes the [runtime](engine/crates/synod-runtime) and [core](engine/crates/synod-core).
- [API contracts](docs/contracts) describe capabilities and authentication. Earlier architecture audits are historical.
- [Electron](apps/electron) and [development fixtures](packages/demo) remain in the source tree. The Windows preview uses the embedded browser build.

Licensed under [MIT](LICENSE-MIT) or [Apache 2.0](LICENSE-APACHE).
