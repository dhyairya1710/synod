# Release verification checklist

These steps define the evidence needed for a candidate. A successful run for an earlier SHA does not verify a new candidate.

1. Confirm Git status is clean and record `git rev-parse HEAD`. Match that SHA to the MSVC run. Validate [build and packaging](building-and-packaging.md) using the locked dependencies.
2. Compare SHA-256 for the ZIP, MSI and launcher tarball with their separate checksum files. Extract the ZIP outside the checkout. Expect only synod.exe, README.txt, LICENSE-MIT, LICENSE-APACHE and THIRD_PARTY_NOTICES.txt. Verify the unpacked executable matches the one in the npm package.
3. On a new profile, launch the extracted executable with `.\synod.exe`. Check the browser opens, the interface contains no demo option, and **Set up model** accepts keyboard navigation. Test Esc, focus restoration, manual entry, model listing, provider errors and a 360 px viewport.
4. Use a real local model. Confirm multiple streamed deltas and a completed answer. Shut down with Ctrl+C. Start the app again and open the saved conversation.
5. From the verified archive folder on a Windows test account, run `npm install -g .\dhyairya1710-synod-0.1.1.tgz`. Use the default global prefix. Close the terminal. Open fresh Windows PowerShell 5.1 in the user's home directory and type only `synod`. Verify automatic browser authentication, Ctrl+C shutdown and `synod --help`. Repeat from an unrelated folder containing spaces. Record any shim failures. Do not edit the session PATH or relax execution policy.
6. Install the verified MSI. Repeat the same checks with the npm shims still present, then after `npm uninstall -g @dhyairya1710/synod`. Check that the native executable matches the ZIP, the saved user PATH contains one Synod entry and uninstall restores the previous value while preserving chat history.

For an automated check on a Windows desktop with Python, pywin32 and psutil, run `python tests/e2e/windows-bare-launch.py npm` after npm install, then `python tests/e2e/windows-bare-launch.py msi` and `python tests/e2e/windows-bare-launch.py msi --restricted` after MSI installation. Each run uses fresh interactive consoles with the environment supplied by Windows. It checks the listener and authenticated opening of the conversation store by the actual server process. The additional restricted check tightens policy for those test processes only.

## Reproducible browser checks

Use Edge, Python with Playwright and a local OpenAI-compatible server on 127.0.0.1 port 11434 with a chat model that supports streaming. These checks send real prompts and create temporary profiles. Set the model ID to the local model under test. The optional explicit-shim walkthrough checks the private manual opening flow separately from bare launch.

```powershell
$env:SYNOD_BIN = "C:\Tests\Synod preview\synod.exe"
$env:SYNOD_SCREENSHOTS = Join-Path $env:TEMP "synod-preview-screens"
$env:SYNOD_TEST_MODEL = "qwen2.5-coder:0.5b"
python tests/e2e/windows-first-run.py
```

Run `python tests/e2e/native-workflows.py` with Git available and SYNOD_TEST_MODEL set for a live one-file review in a temporary Git repository. For the live approval test obtain human approval for the exact temporary changes first. Append `- The Implementer should always preserve the newline on edits.` to AGENTS.md and replace `{"pageSize":10}` with `{"pageSize":24}` with the final newline preserved. Only then set SYNOD_APPROVED_TEST_DIFFS=1 for that run. Repeat with SYNOD_TEST_TEAM=1 to test two saved specialists, Markdown skill import, a directory with 600 extra files and Council planning. Unset all three variables for the deterministic provider fixture. Test rejection, external changes, approval, verification, cancellation and restart.

Keep logs free of bootstrap links, tokens and secrets. Record provider fixtures separately from actual model results. Before announcing a public download, repeat checksum verification on a signed-out download of the published asset.


## Repository task evidence

Run the Windows repository workflow per the [build guide](building-and-packaging.md) using a disposable local profile and test repository. Leave SYNOD_LIVE_RUNNER unset for deterministic testing. Record the actual version and supported capabilities of each CLI tested separately. Do not advertise live compatibility from fixture results alone. Verify that rejected, interrupted and failed candidates leave the working tree, index and branch unchanged. Compare the published branch with the reviewed diff and retain the command output and exit codes.
