# Native project and workflow HTTP v1

This contract covers one-file Boss workflows. See [repository tasks](repository-tasks.md) for multi-file changes, test commands, agent selection and local branches. Both use the same session guard. No generic shell or arbitrary-path write endpoint is available.

## Launch and permissions

Build the [embedded application](web-runtime-v1.md#development-and-release-builds). Run this command in a private terminal, substituting a trusted local project directory.

```powershell
.\synod.exe ui --workspace "C:\Projects\example"
```

The optional flags `--no-open` and `--port 0` work as before. Without a launch grant the session has no project privileges until a user chooses a folder through the Windows picker. A chat label cannot grant them. To switch projects, stop Synod and start it with the new directory. A reload or process restart requires a fresh single-use link. A transient network failure can use **Retry connection** in the original tab.

Configure the team separately from chat. The default server is an OpenAI-compatible endpoint on loopback port 11434. The development build can also use the signed-in Codex provider. Granting a project allows inspection. Starting a Boss task sends the request, selected file and any included guidance to the chosen provider. Enabled specialists receive these inputs and their own skill text. Requests may leave the device or incur charges. Keep credentials and private files out of the prompt.

## Access and limits

All paths below are relative to `/api/v1`. The [session guard](web-runtime-v1.md#security-boundary) applies to every operation, including event subscriptions. Send the bearer in the Authorization header. Every POST requires the exact listener Origin. GET and HEAD validate supplied Origin. No query parameters, encoded file paths in URLs, cross-origin grants or credential storage. JSON POSTs require one application/json content type, no content encoding, and exactly the documented keys. Operations without a specified body reject nonempty bodies. Each successful response or SSE snapshot is an object with integer `version: 1`.

| Method and path | Request and response |
| --- | --- |
| GET `/workspace` | Server-owned SHA-256 identity over canonical path and filesystem identity, plus directory name as `{id,name}`. |
| POST `/workspace/list` | `{path}`, empty string for root. Returns `{entries:[{name,directory}],truncated}`. |
| POST `/workspace/read` | `{path}`. Returns `{path,text,revision}`. The revision is SHA-256 of exact UTF-8 bytes, lowercase hex. |
| POST `/workflows` | `{task,path,revision,model,team,guidance?}`. Returns 201 with the created run. No inference or file writing. |
| GET or POST `/workflows/roles` | Inspect available models and saved roles or save a validated team. GET `/workflows/roles/codex` queries Codex. |
| POST `/workflows/{id}/delegate` | `{plan}`. Delegate the exact stored plan to the Implementer after review. |
| GET `/workflows` | `{runs:[Run]}`, newest 50 plus unresolved recovery, conflict, interruption and pending records, pending first. |
| GET `/workflows/{id}` | Current Run, including final outcome and verification evidence. |
| POST `/workflows/{id}/start` | Start a created run once. Returns its running snapshot. |
| GET `/workflows/{id}/events` | Authenticated fetch SSE. Each `data:` line is one complete Run snapshot. Starts at the latest state, coalesces slow readers and closes at a non-running state. |
| POST `/workflows/{id}/cancel` | Request cancellation of the active run. A running reply acknowledges the request only. Wait for the terminal snapshot or reconcile via GET. |
| GET `/workflows/{id}/proposal` | `{id,path,before,after,revision,digest}`. Digest is SHA-256 of the replacement bytes. Original and proposed bytes remain available after a decision. |
| POST `/workflows/{id}/reject` | `{revision,digest}`. Requires review state and both exact hashes. Retains history without writing the project. |
| POST `/workflows/{id}/approve` | Same body. Windows only. Explicitly authorizes writing exactly the saved proposal and returns the resulting Run. Inspect its status even on HTTP 200. |
| POST `/workflows/{id}/verify` | Reopen and compare the saved bytes and SHA-256, also parse .json files. Returns Run with the outcome of this check. May be repeated after later edits. No shell, project tests or semantic correctness assessment. |

A Run contains `version,id,task,path,revision,model,status,events,error`. The server creates a canonical UUID. The task is nonblank, at most 2,000 UTF-16 units. Model IDs follow the existing named-model contract. The last 16 bounded human-readable events describe actual step lifecycle, received byte counts and decisions. No raw upstream output, request secrets or filesystem diagnostics are streamed. Error is null or a public code. SSE has no execution side effects. EOF alone never confirms success. On a lost acknowledgement read status and history, never automatically repeat a mutation.

* Workspace JSON is capped at 8 KiB, creation at 240 KiB, decisions at 512 bytes. The active stream limit is shared with chat. The provider has a 120-second deadline. Normal HTTP deadlines, CSP and session expiry remain in force.
* Use slash-separated relative components only, up to 32 components, 255 bytes each and 1,024 bytes overall. No absolute paths, empty components, dot components, backslashes, drive names, streams or devices. The browser hides links, reparse points, hard-linked files, special files and selected private names such as .git, .synod and .env*. This is not a secret scanner.
* Listing examines at most 512 entries and returns at most 128. A truncated directory has no pagination in this release. Text inspection and replacements are limited to 32 KiB, valid UTF-8, no control characters except tab, CR and LF. Windows pins traversed directories and checks final handle names. Unix uses descriptor-relative no-follow opens and checks device IDs. Use ordinary local directories. Cloud placeholders, mounts and linked worktrees may be unavailable.
* Errors use `{"error":{"code":"..."}}`. Invalid input or path is 400, unavailable files or unknown IDs 404, unsupported type or binary 415 and excessive size 413. A missing grant, denied access, workspace contention, stale revision, unsupported write or invalid state returns 409. An invalid provider configuration returns 503. Storage or unconfirmed application failures can return 500. Check run status for execution failures, rate limits, malformed output and conflicts. A transport error cannot determine whether a mutation committed.

## Execution, review and recovery

The Boss receives optional specialist advice and plans the edit. The Implementer receives the selected file, exact approved plan, task and guidance, then proposes a replacement through a read-only handoff. A root instructions update uses the special rule proposal flow. The one-file route exposes no command or arbitrary patch endpoint. Closing the tab detaches the observer. Cancelling a request cannot guarantee that the upstream provider stopped computation or billing.

The server keeps engine turns and a review journal in separate SQLite databases under the local Synod web-v1/workflows directory, keyed by project identity. These include task and source content in plaintext. Access is controlled by the OS user profile. Retention is local and unbounded by time. One listener owns a project's journal exclusively. A competing launch fails. Projects must be separate from Synod private data. Workflow creation and start compare live bytes with the selected revision. A run goes from created to running and then review, cancelled, failed or interrupted. Restart reconciles abandoned native turns and marks unfinished generation interrupted without calling the model again.

The [adapter](../../apps/web/src/adapters/webWorkflows.ts) checks both hashes before rendering [ChangeReview](../../packages/ui/review/ChangeReview.tsx). Marking a file reviewed only tracks reading progress. Rejection is terminal. Approval takes the same advisory workspace lock as CLI execution, records applying with both revisions under SQLite FULL synchronization, and opens the target without truncating, with exclusive sharing on Windows. It rechecks the content, writes, flushes and rereads on that same handle. A conflict preserves the external edit. A failed write attempts restoration while still holding the exclusive handle. A confirmed restoration returns to review. An unconfirmed result requires inspection. There is no automatic overwrite after reopening.

In-place writes preserve file permissions but are not atomic across power loss. If the process dies while applying, startup compares the live file with both saved revisions. Original bytes require fresh approval, proposed bytes become applied pending verification, and anything else enters recovery. Inspect the file and download the saved original before manual repair. A later edit can cause verification_failed. A verified status records the last byte and optional JSON checks only. The user can run verification again.

## Verification

Run the standard TypeScript, lint and Vitest checks plus `cargo test --manifest-path engine/Cargo.toml --workspace`. HTTP regression tests create isolated temporary projects and use a loopback provider. On Windows with Git, Edge and Python Playwright available, run the following against the embedded executable. The script creates a private temporary Git repository and profile, captures a one-use ticket in a hidden console, and uses a controlled HTTP provider. It never needs a paid model.

```powershell
$env:SYNOD_BIN = (Resolve-Path .\engine\target\release\synod.exe).Path
$env:SYNOD_SCREENSHOTS = Join-Path $env:TEMP 'synod-workflow-evidence'
python tests/e2e/native-workflows.py
```
