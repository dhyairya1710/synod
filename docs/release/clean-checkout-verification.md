# Release verification checklist

These steps define the evidence needed for a candidate. A successful run for an earlier SHA does not verify a new candidate.

1. Confirm Git status is clean and record `git rev-parse HEAD`. Match that SHA to the MSVC run. Validate [build and packaging](building-and-packaging.md) using the locked dependencies.
2. Compare SHA-256 for the ZIP and launcher tarball with their separate checksum files. Extract the ZIP outside the checkout. Expect only synod.exe, README.txt, LICENSE-MIT, LICENSE-APACHE and THIRD_PARTY_NOTICES.txt. Verify the unpacked executable matches the one in the npm package.
3. On a new profile, launch the extracted executable with `ui`. Check the browser opens, the interface contains no demo option, and **Set up model** accepts keyboard navigation. Test Esc, focus restoration, manual entry, model listing, provider errors and a 360 px viewport.
4. Use a real local model. Confirm multiple streamed deltas and a completed answer. Shut down with Ctrl+C. Start the app again and open the saved conversation.
5. With Windows PowerShell, install the tested local tarball globally in a fresh temporary prefix. Put the prefix first in PATH and launch `synod`. If policy blocks the script shim, run `synod.cmd` without changing policy. Compare explicit arguments with the native CLI, including a path containing spaces, help and invalid-argument exit codes. Repeat the browser checks. Uninstall and verify the shims disappear.

## Reproducible browser checks

Use Edge, Python with Playwright and a local OpenAI-compatible server on 127.0.0.1 port 11434 with a chat model that supports streaming. These checks send real prompts and create temporary profiles. Set the model ID to the local model under test. Run the first check again with SYNOD_BIN pointing to the installed synod.cmd.

```powershell
$env:SYNOD_BIN = "C:\Tests\Synod preview\synod.exe"
$env:SYNOD_SCREENSHOTS = Join-Path $env:TEMP "synod-preview-screens"
$env:SYNOD_TEST_MODEL = "qwen2.5-coder:0.5b"
python tests/e2e/windows-first-run.py
```

Run `python tests/e2e/native-workflows.py` with Git available and SYNOD_TEST_MODEL set for a live one-file review in a temporary Git repository. Run it again with the variable unset for the deterministic provider fixture. Test rejection, external changes, approval, verification, cancellation and restart.

Keep logs free of bootstrap links, tokens and secrets. Record provider fixtures separately from actual model results. Before announcing a public download, repeat checksum verification on a signed-out download of the published asset.
