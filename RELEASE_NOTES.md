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

## Scope

This preview provides browser chat only. Chat labels grant no folder access. File changes, project tests and multi-agent execution are outside this build.

## Limitations

Windows x64 only. No integrated terminal, multi-agent orchestration, cloud sync, bundled AI model or project test runner. A page refresh requires a new launch link. Conversation data is stored locally in plaintext. Back up important files and review provider privacy settings.

See the [Windows guide](https://github.com/dhyairya1710/synod/blob/v0.1.0-preview/docs/release/windows-user-guide.md) for setup and recovery. Licensed under MIT or Apache 2.0.
