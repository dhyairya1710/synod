# Browser shell and Windows walkthrough

## Entry points and cleanup

Vite's browser build starts in [main.tsx](../../apps/web/src/main.tsx). BrowserRoot accepts the authenticated web session or shows recovery guidance. It has no desktop workspace fallback. WebSessionView preserves the mounted chat across a temporary disconnect. BrowserWorkspace owns Setup, the task composer and the review queue.

The [Electron renderer](../../apps/electron/renderer/main.tsx) and [demo](../../apps/web/src/demo.tsx) still use SynodApp and their own runtime providers. They need the orchestrator, terminal, first-run UI, desktop controls and preview fixtures. The production browser entry no longer imports those screens. WorkspaceBase.css holds shared layout, sidebar, composer and message actions. The browser uses BrowserWorkspace.css, Tasks.css and ProjectStudio.css for its own screens. WorkspaceShell.css remains shared.

Removed the obsolete connected capability dashboard, its styles, the unused runtime wrapper, duplicate setup and task actions, a second recent-task list, and 11 unreferenced phase-05 captures. The embedded favicon is part of the Rust asset contract. Site images and fonts serve the public walkthrough. The original chat store, native workflow journal, proposal viewer, single-file approvals and recovery paths remain in use. No storage migration or new folder permission is required for setup.

## Reproduce on Windows x64

Install Edge, Python Playwright, Git and Node. Set `SYNOD_BIN` to the installed native executable and `SYNOD_SCREENSHOTS` to a temporary folder. Each test uses a disposable profile. Only the folder picker test interacts with a visible native dialog.

| Test under tests/e2e | What to check |
| --- | --- |
| windows-first-run.py | Set SYNOD_TEST_MODEL to an available local ID. This test also accepts the installed synod.cmd. Check focus, keyboard shortcuts, local reply and history after restart. |
| agent-setup.py | Requires the local model and signed-in Codex. Sends fixed generation probes. Verify no project access before authorization, remembered roles, a script-only PATH, bad override and missing CLI. |
| repository-workflows.py | The default uses a loopback fixture. Check stop, plan, repair, revision, reopening Review Centre by keyboard, branch approval, unchanged checkout and index. Set SYNOD_TEST_PICKER=1 for the native folder chooser. |
| native-workflows.py | Leave SYNOD_TEST_MODEL unset for the controlled single-file fixture. Check cancellation, reconnect, review, rejection, conflict, apply, verification and recovery. |

For the full [Windows agent gate](phase4-runners.md), use the shared discovery and repair test. For a pinned smoke test, set `SYNOD_LIVE_RUNNER` to a supported runner, set `SYNOD_LIVE_EDIT=1` and run repository-workflows.py. Optionally specify `SYNOD_LIVE_MODEL`. The test limits edits to a JSON setting and runs a fixed Node test before creating a disposable local branch. The pinned plan is prepared locally. This does not exercise autonomous file discovery. With the picker enabled and the default model, a separate generation probe runs before folder selection. Provider calls may incur charges.

## Optional local providers

The [local agents launcher](../../scripts/synod-local-agents.ps1) expects an existing llama.cpp Windows distribution in `llama` and [Qwen2.5-Coder 1.5B Instruct Q4_K_M](https://huggingface.co/Qwen/Qwen2.5-Coder-1.5B-Instruct-GGUF) saved as `qwen.gguf` under its home directory. Launch it in a separate PowerShell process with `powershell.exe -NoProfile -File scripts\synod-local-agents.ps1`. Use `-CheckOnly` to check the model catalog and installed Synod version without generating a reply.

Use `-OpenCodeOnly` to keep the configured Claude provider and connect only OpenCode to the local model. The [Phase 4 walkthrough](phase4-runners.md) uses this combination. By default the launcher starts a loopback model on port 11436, uses an isolated Claude configuration and supplies a provider file for OpenCode. It leaves Synod chat preferences, Codex and Antigravity settings alone. Other providers and CLI plugins may still contact their own services. To explicitly select the local endpoint in Task settings, use `qwen2.5-coder:1.5b` for Claude Code and `synod/qwen2.5-coder:1.5b` for OpenCode. A local response does not verify a cloud account. See the [task contract](../contracts/repository-tasks.md) for permission and verification limits.
