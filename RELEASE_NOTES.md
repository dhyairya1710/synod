# Synod v0.1.0 Developer Preview for Windows x64

Run Synod from a ZIP and chat in your browser. No development toolchain or model is included or required to start the app. Connect your own compatible model to get replies.

## Get started

Download `synod-v0.1.0-windows-x64.zip` and `SHA256SUMS.txt` from this prerelease. Compare the ZIP with the checksum using PowerShell, then extract all files and run `.\synod.exe ui` in the extracted folder.

```powershell
Get-FileHash .\synod-v0.1.0-windows-x64.zip -Algorithm SHA256
Get-Content .\SHA256SUMS.txt
```

Choose **Set up model** and select a model from your local server or enter its exact ID. **Test connection** checks metadata without sending a chat. Only a reply confirms generation. Keep PowerShell open and press Ctrl+C to stop. Launch again to reopen your saved conversations.

## Preview scope

- Local authenticated browser sessions, streamed replies, cancellation and SQLite conversation history.
- Separate server and model statuses, manual model setup and model suggestions when supported.
- Normal chat sends messages to your configured provider. It may charge for use. No API key is saved in the browser.

## Experimental single-file workflow

To grant folder access, run `.\synod.exe ui --workspace "C:\Projects\example"` with an existing local folder. Open **IDE**, select one existing UTF-8 text file up to 32 KiB and describe a change. Starting sends the relative path, task and whole file to the configured model. Review the diff. Reject to leave the file alone or choose **Approve and apply** to replace it on Windows. **Verify changes** checks bytes and SHA-256 and parses JSON for .json files. No project tests run.

External changes block stale approvals. Back up important files. Writes are in place and can be interrupted. Reopen the same folder after a crash, inspect uncertain results and use the saved original for manual repair. Original and proposed revisions are stored locally in plaintext.

## Limitations

Windows x64 only. No integrated terminal, multi-agent orchestration, cloud sync, bundled AI model or project test runner. A page refresh requires a new launch link. Conversation data is stored locally in plaintext. Back up important files and review provider privacy settings.

See the [Windows guide](https://github.com/dhyairya1710/synod/blob/v0.1.0-preview/docs/release/windows-user-guide.md) for setup and recovery. Licensed under MIT or Apache 2.0.
