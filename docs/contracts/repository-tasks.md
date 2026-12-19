# Repository tasks in the development build

The [Windows v0.1.0 download](https://github.com/dhyairya1710/synod/releases/tag/v0.1.0) supports [one-file proposals](workflow-http-v1.md). This document describes the separate repository task implementation in the source tree.

## Setup

**Chat model** saves the model used for ordinary messages. **Coding agents** checks which tools the host can see without opening any folder. Choose **Open project → New task → Coding agent** to use a CLI runner. Repository tasks keep their own selection. Under **Task settings**, choose the **Custom** execution profile for separate planner, implementer and reviewer assignments. **Project roles · Single file** edits the existing saved Boss, Implementer and specialist settings for that project's single-file workflow.

| Status | Evidence |
| --- | --- |
| Detected | Synod found a native executable. Sign-in and execution are untested. |
| Ready | This tab received the expected test reply for that runner and model or observed a successful single-provider call in an Efficient task. A hosted reply proves access to the configured provider at that time. A local or free endpoint can work without a login. |
| Setup needed | Missing binary, script shim, invalid override, incompatible endpoint or a reported login, model or usage problem. |
| Availability unverified | No valid generation result. Check the model and connection before retrying. |

Discovery uses authenticated `GET /api/v1/workspace/agents`. It never starts a CLI. **Test** sends an authenticated `POST /api/v1/workspace/agents/check` with the runner name and model ID. The host chooses a fixed prompt, runs one adapter at a time and returns a status. Native results also include the runner, validated version when available, stage, elapsed milliseconds, version check duration and process exit code when known. Never return process output. See the [Windows trust boundary](../development/windows-runner-boundary.md). CLI startup and test generation may consume paid tokens. Synod sends no project contents or conversation history in this test. An account check or model listing alone cannot earn Ready. Successful generation does not guarantee a valid plan, applicable edits or a passing test. Use **Refresh discovery** after changing your login or provider.

A missing executable or bad path needs installation or configuration. A launch error means Windows could not start the probe. An unreadable version and an unsuccessful exit are separate from a parsed but unsupported version. Antigravity 1.6.1 has a single 24-second version deadline, other runners have 12 seconds. Timeouts leave readiness unverified. Test again after checking the native command in PowerShell. The setup generation limit is 70 seconds for native CLIs with an overall 110-second host deadline. Guided task turns retain the 180-second generation deadline. No automatic retries of generation are added.

For CLI authentication use `codex login`, `claude auth login`, `agy login` or `opencode auth login` in a terminal. If a custom provider overrides the default model, check its configuration first. To isolate an existing Claude gateway on Windows, set `$env:CLAUDE_CONFIG_DIR = "$HOME\.claude-synod"`, then run `claude auth login` and `synod` from that same shell.

On Windows, run `Get-Command codex -All` in PowerShell. If the result is a .ps1 or .cmd shim, locate the native executable in the installation. Synod does not run script shims. In the same PowerShell session, set the corresponding executable variable below and relaunch Synod. An invalid override takes precedence over automatic discovery. For example, `Remove-Item Env:SYNOD_CODEX_EXE` clears the override for the current shell.

## First task

Open a trusted Git root using **Open project** in Windows, or launch `synod ui --workspace "C:\Projects\example"`. Choose a project with an existing commit and a small, reproducible test suite. Start with **Guided** and **Efficient**. Describe the behavior and relevant test, then inspect the assigned paths and check command before approving.

A task starts from committed HEAD. Uncommitted, staged and untracked changes are excluded. Use a new task if the base moves. Synod prepares a private Git index and a separate copy for checks. A successful run can create a local `synod/<task-id>` branch. It leaves the active checkout and index in place and never pushes.

**Execution boundary.** Use trusted Git configuration, provider settings and native binaries. On Windows, Codex, the local text endpoint and three experimental adapters can receive task context. See the [Windows compatibility and verification guide](../development/phase4-runners.md). Native discovery never starts a process. The host checks each experimental binary’s version before sending a prompt. Unvalidated versions stop with `agent_version`. Agent assignment never changes access to the plan, verification, review or branch controls.

Codex uses ephemeral JSON execution, read-only policy, no approval prompts, disabled command tools and no user configuration. Native runners start in fresh scratch directories with allowlisted environment variables and bounded Windows jobs. Codex, Claude Code and Antigravity get one process each. OpenCode requires a second process for its private server. Cancellation or host exit closes the whole job. The process count limits concurrency and does not whitelist the second executable. Providers use their own accounts and may retain data. The operating system still trusts the installed runner binaries, provider settings and administrative policies. The local endpoint runs outside Synod.

The agent proposes text. Synod checks paths and applies changes to a private Git index. The agent receives no project mount or working directory. CLI tool restrictions are adapter-specific. A job object cannot prevent a malicious executable from accessing user files or the network. The Windows AppContainer applies to Node verification only.

Only approve repositories whose checked-in data and tests you trust to share with the provider. The check can read the entire committed candidate, including tracked configuration, even when edits are pinned. Test output can contain secrets. Providers receive the goal, paths, approved source, instructions, diff and check output as needed. Task journals are plaintext. The host never stores raw CLI diagnostics or returns them to the browser.

## Controls

| Mode | Before work starts |
| --- | --- |
| Ask | Return a plan and stop. |
| Guided | Review the proposed paths and approve the plan and selected checks. |
| Autonomous | Disabled on the server, including for older tasks. Review the paths before execution. |
| Custom | Use explicit plan approval and optionally restrict discovery and edits to the pinned paths. |

**Efficient** runs the planner and implementer with host checks. **Balanced** adds a reviewer after a successful check. **Council** requests advice before editing and review after checks. **Custom** allows distinct planner, implementer and reviewer selections. A separate request to the same model does not establish independent human review.

Windows adapters look for native `codex.exe`, `claude.exe`, `agy.exe` and `opencode.exe`. To specify a trusted absolute path, set the corresponding `SYNOD_CODEX_EXE`, `SYNOD_CLAUDE_EXE`, `SYNOD_AGY_EXE` or `SYNOD_OPENCODE_EXE` before launch. The local adapter uses the configured loopback endpoint and an explicit model ID. Discovery only indicates a matching executable or endpoint. Check each tool’s version, account settings, authentication, provider and permissions separately. Do not assume compatibility with every CLI version.

Synod estimates context per request and tracks usage across the task. The default browser settings are 32,000 tokens per request, a 120,000-token task budget and up to two automatic repairs. Display reported usage separately from estimates. Agents may include hidden instructions or additional calls. Budget checks cannot cap external billing. Synod counts the higher of each request’s estimate and its reported usage, including cached input. After a response it reserves the largest observed extra input for the same runner and model on this task. The first request has no measured overhead.

For the lowest request count choose **Custom** autonomy, **Efficient**, pin your target files and select **Restrict discovery and edits to pinned paths**. Synod prepares this scope locally. One agent call can produce the edit if the first check passes. Pins limit the files Synod supplies directly and the edits it accepts. They do not sandbox a CLI or filter test output.

## Verification

Windows project checks require a system-accessible Node 24 or newer. The only permitted command is `node --test --test-isolation=none --permission --allow-fs-read=. --preserve-symlinks --preserve-symlinks-main --test-reporter=tap`. The host reads raw Git blobs in bounded batches, refuses links, and verifies every file against its object ID before and after execution. It provides no Git metadata, checkout filters or dependency installation. Use a self-contained suite. Individual batches are limited to 4 MiB and the entire snapshot to 128 MiB including framing.

A unique [Windows AppContainer](https://learn.microsoft.com/en-us/windows/win32/secauthz/appcontainer-isolation) receives read and execute access to the candidate with no network capabilities. A Windows job limits the process count to one, caps memory and kills the process when the job closes. Node permissions further restrict file and process APIs. A failed sandbox launch stops the task. No unrestricted fallback exists. The npm, Python and Cargo choices remain readable in historical runs. They cannot start a new check. Other hosts support local plan-only tasks.

The host requires exit zero and completed TAP evidence with a passing test. Review the log and the tests for meaningful coverage. Tests can misreport results. Every attempt retains the base, candidate tree, command, exit and bounded log in the private task journal. Only the latest passing evidence for the reviewed tree can authorize publication. Older reviews without bound evidence need a new run. See the [Windows live gate](../development/phase3-live.md) for the repeatable acceptance test.

## Local HTTP contract

All routes use the [authenticated loopback boundary](web-runtime-v1.md). Requests carry the session bearer. POST requires the exact Origin. Do not log the bootstrap link or Authorization headers.

- `GET /api/v1/workspace/agents` returns runner discovery states and a Windows flag without launching agents, returning host paths or granting folder access.
- `POST /api/v1/workspace/open` requests the native Windows picker without a path in the body. The selected project belongs to the session. Restart to change projects.
- `GET /api/v1/workflows/tasks` returns the task history, detected agents and Git availability.
- `POST /api/v1/workflows/tasks` accepts a tagged JSON operation and returns a task snapshot. Use [the typed client](../../apps/web/src/adapters/webTasks.ts) and [the Rust implementation](../../engine/crates/synod-web/src/workflows/repository.rs) for current fields.

| Action | Inputs in addition to `action` |
| --- | --- |
| `start` | `goal`, `config` with role selections, mode, execution profile, check and limits |
| `get`, `cancel` | `id` |
| `approve`, `reject` | `id`, `version` of the viewed task |
| `revise` | `id`, `version`, `feedback` |
| `publish` | `id`, `version` and the exact candidate `tree` |

Open **Review Centre** in the project sidebar or search for it with **Alt+Shift+K**. Repository proposals open in Changes. Single-file proposals, conflicts and interrupted writes open in Files. Each retains its own approval and recovery checks.

Poll running tasks by ID. Cancellation is a request until a terminal status arrives. On interruption, read saved history and check the proposed branch before starting anything new. Never automatically replay an operation after a lost acknowledgement. A revision invalidates the prior check. Inspect the fresh diff and result before branch creation.

A failed check can trigger an implementation repair without rerunning the approved plan. The retry limit returns control to the user. Inspect **Activity** before revising or rejecting a blocked candidate. A stale base, changed candidate or existing branch must prevent publication.
