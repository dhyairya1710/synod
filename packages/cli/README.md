# Synod for Windows x64

The Windows preview bundles the native Rust server and its browser UI. The npm package requires x64 Node.js 20 or newer. The Windows installer works without Node.js. See [Build from source](https://github.com/dhyairya1710/synod#build-from-source) for other platforms.

## Install from a verified tarball

Compare the tarball's SHA-256 with NPM_SHA256SUMS.txt. In the folder containing the file, run

```powershell
npm.cmd install -g .\dhyairya1710-synod-0.1.1.tgz
```

Close the terminal. Open a fresh Windows PowerShell window in your home folder or any other folder and run

```powershell
synod
```

Synod starts a local server and opens your browser. Keep the window open. Press **Ctrl+C** to stop the server. Use `synod --help` for commands. Launching without arguments grants no project access.

If PowerShell blocks the npm script, use `synod.cmd` and leave your execution policy unchanged. If Windows cannot find either command, verify and run `synod-v0.1.1-windows-x64.msi` from the same preview. It registers the native executable on your user PATH. Reopen the terminal and run `synod`. Leave your execution policy unchanged.

Choose **Set up model** and select an available model. The default endpoint is a local Ollama server. Your provider receives your prompts and may charge for use. To open a session manually, use `synod ui --no-open` and keep the private link to yourself.

### Choose a provider

Select **Set up model** or **Chat model**. Choose **OpenAI Codex** to load the models available to your signed-in Codex CLI account. Select a model and **Save model**. If needed, run `npm install -g @openai/codex` and `codex login` in PowerShell. For a custom installation set `SYNOD_CODEX_EXE` to the absolute path of your trusted native `codex.exe` before launching Synod.

**Codex sends messages and recent conversation history to OpenAI.** Start a new chat before switching if you want to keep earlier messages private. Codex manages sign-in. Your account limits and charges apply. The model catalog is a metadata check. Send a message to confirm the model can answer. Synod uses the Codex app server in a temporary directory with a read-only sandbox and environment access disabled for the turn.

Choose **Local server** for Ollama or llama.cpp. **Configured server** appears when you provide a custom endpoint. Chat and project provider choices are independent. To enable Codex for a project, choose it under **Team provider** in Single file. This shares the selected file, request, included project guidance and applicable skills with OpenAI when you start work. All roles use one provider per project.

Remove the npm package with `npm.cmd uninstall -g @dhyairya1710/synod`. Remove the MSI through **Settings → Apps → Installed apps**. Each uninstall leaves your data under `%LOCALAPPDATA%\synod` in place.

See `LICENSE-MIT`, `LICENSE-APACHE` and `THIRD_PARTY_NOTICES.txt` for licensing.
