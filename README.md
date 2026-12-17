# Synod

Synod runs locally on Windows and opens chat in your browser. The app stores conversations on your computer. Your chosen model provider processes the messages you send.

## Download for Windows x64

Look for **v0.1.0 Developer Preview** on [GitHub Releases](https://github.com/dhyairya1710/synod/releases). If the preview is not listed, the public download is pending. The Windows installer and portable ZIP each include the native application and browser interface. Neither requires Git, Rust, Node.js or Electron. Bring a compatible model.

### Install and launch

Download `synod-v0.1.0-windows-x64.msi` and `MSI_SHA256SUMS.txt` from the same release. Compare the output of `Get-FileHash .\synod-v0.1.0-windows-x64.msi` with the checksum before running the installer. It adds the native launcher to your user PATH.

Close the terminal. Open a new Windows PowerShell window in any folder and type

```powershell
synod
```

Keep PowerShell open while using the browser. Press **Ctrl+C** to stop. Use `synod --help` for commands.

### Portable ZIP

1. Save `synod-v0.1.0-windows-x64.zip` and `SHA256SUMS.txt` in the same folder.
2. Open PowerShell in that folder. Check that these hashes match before extracting.

   ```powershell
   Get-FileHash .\synod-v0.1.0-windows-x64.zip -Algorithm SHA256
   Get-Content .\SHA256SUMS.txt
   ```

3. Extract the ZIP. In the extracted folder, run

   ```powershell
   .\synod.exe
   ```

4. Choose **Set up model**. Start Ollama with a model installed, then select the model or type its ID. Use **Test connection** and **Save model**. For other providers, open **Advanced setup**.
5. Send a message. Press **Ctrl+C** in PowerShell to stop the app. Run the same command again and select your chat in the sidebar.

[Windows guide](docs/release/windows-user-guide.md) · [Preview scope](RELEASE_NOTES.md) · [Build and verification](docs/release/building-and-packaging.md)

## Experimental single-file workflow

To grant folder access, run `synod ui --workspace "C:\Projects\example"` with an existing local folder. Open **IDE**, select one existing UTF-8 text file up to 32 KiB and describe a change. Starting sends the relative path, task and whole file to the configured model. Review the diff. Reject to leave the file alone or choose **Approve and apply** to replace it on Windows. **Verify changes** checks bytes and SHA-256 and parses JSON for .json files. No project tests run.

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
