# Synod

**Review AI edits before they land.** Synod opens a local workspace in your browser. Choose a file, ask Boss AI for a plan and inspect the Implementer’s diff. You decide whether Synod writes the change.

[**Download for Windows x64**](https://github.com/dhyairya1710/synod/releases/download/v0.1.0/synod-v0.1.0-windows-x64.msi) · [SHA-256](https://github.com/dhyairya1710/synod/releases/download/v0.1.0/MSI_SHA256SUMS.txt) · [Walkthrough](https://dhyairya1710.github.io/synod/#tour) · [Release notes](https://github.com/dhyairya1710/synod/releases/tag/v0.1.0)

[![Synod v0.1.0 showing a split diff in Review Centre. The proposed edit changes pageSize from 10 to 24.](site/assets/review.png)](https://dhyairya1710.github.io/synod/#tour)

*Captured in the Windows developer preview with a [controlled test provider](https://github.com/dhyairya1710/synod/blob/v0.1.0/tests/e2e/native-workflows.py).*

## Download for Windows x64

The [v0.1.0 Developer Preview](https://github.com/dhyairya1710/synod/releases/tag/v0.1.0) supports **one existing UTF-8 file up to 32 KiB per task**. Bring a compatible model server. The installer and portable app are unsigned. Back up your project before applying edits.

| Choose one | Installation |
| --- | --- |
| [Windows installer](https://github.com/dhyairya1710/synod/releases/download/v0.1.0/synod-v0.1.0-windows-x64.msi) | Compare `Get-FileHash .\synod-v0.1.0-windows-x64.msi` with [MSI_SHA256SUMS.txt](https://github.com/dhyairya1710/synod/releases/download/v0.1.0/MSI_SHA256SUMS.txt), install it and open a fresh PowerShell window. |
| [Portable ZIP](https://github.com/dhyairya1710/synod/releases/download/v0.1.0/synod-v0.1.0-windows-x64.zip) | Compare `Get-FileHash .\synod-v0.1.0-windows-x64.zip` with [SHA256SUMS.txt](https://github.com/dhyairya1710/synod/releases/download/v0.1.0/SHA256SUMS.txt). Extract all files and use `.\synod.exe` in place of `synod` below. |
| [npm launcher](https://www.npmjs.com/package/@dhyairya1710/synod) | With x64 Node.js 20 or newer on Windows, run `npm install -g @dhyairya1710/synod@0.1.0` and open a fresh PowerShell window. |

For chat, type `synod`. Choose **Set up model**, select a model and send a message. Keep PowerShell open while using Synod. Press **Ctrl+C** to stop. A browser refresh requires a fresh launch link.

## Try a change without risking your project

1. Start a trusted local OpenAI-compatible server such as Ollama. Make sure at least one model is listed at `http://127.0.0.1:11434/v1/models`. Stop any running Synod session.
2. Run this in PowerShell to create a new scratch folder and open it in Synod.

   ```powershell
   $demo = New-Item -ItemType Directory -Path (Join-Path $env:TEMP ([guid]::NewGuid().ToString()))
   '{"title":"Field notes","pageSize":10,"showDates":true}' |
     Set-Content -LiteralPath (Join-Path $demo.FullName 'settings.json') -Encoding ascii
   synod ui --workspace $demo.FullName
   ```

3. Open **Boss AI** or **IDE**. Select a model for both **Boss** and **Implementer** and choose **Save roles**. One model can handle both requests.
4. Choose `settings.json`. Ask “Show 24 entries per page and keep the other settings unchanged.” Select **Ask Boss AI**, [read the plan](site/assets/plan.png) and select **Start Implementer**.
5. Inspect the [diff](site/assets/review.png). **Reject changes** leaves the file alone. **Approve and apply** writes the proposed contents immediately. A stale revision blocks approval.
6. After saving, **Verify changes** compares the bytes and checks JSON syntax. Run your project tests separately.

You can add specialist advice under **Manage agents** and ask the **LLM Council** to compare recommendations before planning. Each specialist makes a separate model request.

## What stays local

Synod stores chat history, instructions and file revisions in plaintext under `%LOCALAPPDATA%\synod`. Chat alone grants no project access. A Boss request shares the selected file, task and included guidance with the chosen provider. Check whether your local server forwards data to a hosted model.

An interrupted write may require manual recovery. Reopen the same project, inspect the saved proposal and use **Download original** before repairing a file. [Windows guide and troubleshooting](https://github.com/dhyairya1710/synod/blob/v0.1.0/docs/release/windows-user-guide.md)

## Build from source

The commands below build the **published preview**. The default branch may include unreleased changes. On Windows, install Git, Node.js 24, stable Rust with Clippy, the MSVC C++ build tools and Windows SDK.

```powershell
git clone --branch v0.1.0 https://github.com/dhyairya1710/synod.git
cd synod
npm.cmd ci --ignore-scripts
npm.cmd run verify
npm.cmd run build:embedded -- --release
.\engine\target\release\synod.exe
```

The [browser UI](apps/web) and [shared components](packages/ui) connect to a [Rust loopback server](engine/crates/synod-web). The separate [CLI](engine/crates/synod-cli) exposes the [workflow engine](engine/crates/synod-core). The released browser workflow has no repository-wide editing, CLI-agent execution or project test runner.

[Contribute](CONTRIBUTING.md) · [Report a security issue](SECURITY.md) · [Build and packaging](docs/release/building-and-packaging.md) · [Open pull requests](https://github.com/dhyairya1710/synod/pulls)

## License

Available under [MIT](LICENSE-MIT) or [Apache 2.0](LICENSE-APACHE).
