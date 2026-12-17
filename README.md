# Synod

Synod is a local-first Windows workspace for **Boss AI**. Give Boss a task, choose the models for your project, and review the proposed change before applying it. The app opens in your browser and keeps conversation history on your computer.

## Download and run on Windows x64

Open [GitHub Releases](https://github.com/dhyairya1710/synod/releases) and choose a **Boss AI** preview that lists the Windows assets below. If the Boss preview is still pending, use the [Windows CI build for `ad886f4`](https://github.com/dhyairya1710/synod/actions/runs/49968073818) and download **synod-v0.1.0-windows-x64** under **Artifacts** while signed in to GitHub. Extract the artifact to get the MSI, portable ZIP, and checksums.

**Install once, then type `synod`.** Download `synod-v0.1.0-windows-x64.msi` and `MSI_SHA256SUMS.txt`. Run the command below from the download folder and confirm the hashes match. Run the MSI, close PowerShell, then open a fresh PowerShell window and type `synod` from any folder.

```powershell
Get-FileHash .\synod-v0.1.0-windows-x64.msi -Algorithm SHA256
Get-Content .\MSI_SHA256SUMS.txt
```

**Portable option.** Download `synod-v0.1.0-windows-x64.zip` and `SHA256SUMS.txt`. Compare the ZIP’s SHA-256 with the checksum, extract all files, open PowerShell in the extracted folder, and run `.\synod.exe`.

Both downloads include the native app and browser UI. They require no Git, Node.js, Rust, or Electron. GitHub’s **Code → Download ZIP** contains the source tree. Keep PowerShell open while using Synod and press **Ctrl+C** to stop it.

## Connect a model

1. Start a trusted local model server such as Ollama with a chat model installed. Synod ships without model weights.
2. In Synod, open **Set up model**, select an available model or enter its exact ID, then choose **Test connection** and **Save model**. The connection check reads provider metadata. Send a chat message to verify generation.
3. For a custom chat provider, see **Advanced setup** and the [Windows guide](docs/release/windows-user-guide.md). Boss AI uses the local OpenAI-compatible server at `http://127.0.0.1:11434/v1/models` for role selection in this preview.

## Run your first Boss AI task

Start Synod with an existing folder you want to authorize. Replace the example with your project path. If Synod is already running, stop it with **Ctrl+C** first.

```powershell
synod ui --workspace "C:\Projects\example"
```

For the portable ZIP, use `.\synod.exe ui --workspace "C:\Projects\example"` from the extracted folder.

1. Open **Boss AI** or **IDE**. Choose a **Boss** and an **Implementer**, then **Save roles**. You can use the same model for both roles. Synod saves your choices for that project.
2. Select one existing UTF-8 file up to 32 KiB. Describe the change. Use **Include AGENTS.md** if you want to share the project instructions shown in the preview. Choose **Ask Boss AI** to generate a plan.
3. Read the plan and select **Start Implementer**. Open **Review Centre** to inspect the diff. Reject to leave the file alone or select **Approve and apply** to save the reviewed change. External edits block stale approvals.
4. Use **Verify changes** to check saved bytes, SHA-256, and JSON syntax for `.json` files. Run any project tests separately.

**Project rules.** Select an existing `AGENTS.md` and choose **Propose rule**. Boss proposes a single addition that you can inspect in Review Centre before applying it. Project instructions cannot grant file permissions.

**Specialists and LLM Council.** Under **Manage agents**, add up to eight specialists with individual models and instructions. You can import a trusted UTF-8 `SKILL.md` as text. To enable peer review, enable at least two specialists and assign **LLM Council** to one or more. The Council compares the first answers before Boss writes its plan. Its advice is separate from post-edit verification. Skills are stored locally in plaintext (16 KiB per agent, 32 KiB total).

## Preview limits

The Windows browser preview supports one request and one file per task. Boss, Implementer, and specialists make model requests through the configured local server. Installed Codex, Claude Code, Antigravity, and Freebuff CLIs are outside this build. Check whether your local server forwards requests to a hosted provider before sharing project data. Original and proposed revisions are stored locally in plaintext. Writes can be interrupted, so keep backups of important files.

[Windows setup and troubleshooting](docs/release/windows-user-guide.md) · [Release notes](RELEASE_NOTES.md) · [Build and verification](docs/release/building-and-packaging.md)

## Build from source

Use Node.js 24, npm and stable Rust with Clippy. On Windows install the MSVC Desktop development with C++ build tools and Windows SDK. A source build also needs Git.

```powershell
git clone https://github.com/dhyairya1710/synod.git
cd synod
git switch release/v0.1.0-boss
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
