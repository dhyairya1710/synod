# Synod for Windows x64

The Windows preview bundles the native Rust server and its browser UI. The npm package requires x64 Node.js 20 or newer. The Windows installer works without Node.js. See [Build from source](https://github.com/dhyairya1710/synod#build-from-source) for other platforms.

## Install from a verified tarball

Compare the tarball's SHA-256 with NPM_SHA256SUMS.txt. In the folder containing the file, run

```powershell
npm install -g .\dhyairya1710-synod-0.1.0.tgz
```

Close the terminal. Open a fresh Windows PowerShell window in your home folder or any other folder and run

```powershell
synod
```

Synod starts a local server and opens your browser. Keep the window open. Press **Ctrl+C** to stop the server. Use `synod --help` for commands. Launching without arguments grants no project access.

If PowerShell blocks npm scripts or cannot find the command, verify and run `synod-v0.1.0-windows-x64.msi` from the same preview. It registers the native executable on your user PATH. Reopen the terminal and run `synod`. Leave your execution policy unchanged.

Choose **Set up model** and select an available model. The default endpoint is a local Ollama server. Your provider receives your prompts and may charge for use. To open a session manually, use `synod ui --no-open` and keep the private link to yourself.

Remove the npm package with `npm uninstall -g @dhyairya1710/synod`. Remove the MSI through **Settings → Apps → Installed apps**. Each uninstall leaves your data under `%LOCALAPPDATA%\synod` in place.

See `LICENSE-MIT`, `LICENSE-APACHE` and `THIRD_PARTY_NOTICES.txt` for licensing.
