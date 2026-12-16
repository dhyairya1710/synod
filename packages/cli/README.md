# Synod for Windows x64

This Developer Preview packages the Rust executable and embedded browser UI with a small Node.js launcher. It requires Windows and x64 Node.js 20 or newer. It does not download executables during installation. For other platforms see [Build from source](https://github.com/dhyairya1710/synod#build-from-source).

## Install from a verified tarball

In PowerShell, compare the tarball's SHA-256 with the hash supplied by the release owner. From the folder containing that file, run

```powershell
npm.cmd install -g .\dhyairya1710-synod-0.1.0.tgz
synod
```

A bare `synod` runs `synod ui`. It opens a local browser session. Keep the terminal open. If PowerShell blocks the script shim, use `synod.cmd` with the same arguments. Leave your execution policy unchanged.

Choose **Connect a chat model** and enter a model available to your provider. The default endpoint is a local Ollama server. No model is bundled. See advanced setup before using a different provider. Prompts are sent to the configured provider and may incur charges.

The launcher passes explicit arguments through to the Rust CLI and preserves your current directory. Use `synod.cmd --help` for commands or `synod.cmd ui --no-open` to open the private launch link manually. Keep the link private. Press **Ctrl+C** in the terminal to stop Synod. Start it again to reopen saved conversations.

Synod keeps local data under `%LOCALAPPDATA%\synod`. Uninstall the launcher with `npm.cmd uninstall -g @dhyairya1710/synod`. Uninstalling leaves that data in place.

See `LICENSE-MIT`, `LICENSE-APACHE` and `THIRD_PARTY_NOTICES.txt` for licensing.
