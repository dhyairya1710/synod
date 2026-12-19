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

Discovery uses authenticated `GET /api/v1/workspace/agents`. It never starts a CLI. **Test** sends an authenticated `POST /api/v1/workspace/agents/check` with the runner name and model ID. The host chooses a fixed prompt, runs one isolated adapter at a time and returns only a status. CLI startup and test generation may consume paid tokens. Synod sends no project contents or conversation history in this test. An account check or model listing alone cannot earn Ready. Successful generation does not guarantee a valid plan, applicable edits or a passing test. Use **Refresh discovery** after changing your login or provider.

For CLI authentication use `codex login`, `claude auth login`, `agy login` or `opencode auth login` in a terminal. If a custom provider overrides the default model, check its configuration first. To isolate an existing Claude gateway on Windows, set `$env:CLAUDE_CONFIG_DIR = "$HOME\.claude-synod"`, then run `claude auth login` and `synod` from that same shell.

On Windows, run `Get-Command codex -All` in PowerShell. If the result is a .ps1 or .cmd shim, locate the native executable in the installation. Synod does not run script shims. In the same PowerShell session, set the corresponding executable variable below and relaunch Synod. An invalid override takes precedence over automatic discovery. For example, `Remove-Item Env:SYNOD_CODEX_EXE` clears the override for the current shell.

## First task

Open a trusted Git root using **Open project** in Windows, or launch `synod ui --workspace "C:\Projects\example"`. Choose a project with an existing commit and a small, reproducible test suite. Start with **Guided** and **Efficient**. Describe the behavior and relevant test, then inspect the assigned paths and check command before approving.

A task starts from committed HEAD. Uncommitted, staged and untracked changes are excluded. Use a new task if the base moves. Synod prepares a private Git index and a separate copy for checks. A successful run can create a local `synod/<task-id>` branch. It leaves the active checkout and index in place and never pushes.

**Trust boundary.** Only use repositories, agents and toolchains you trust. A private directory separates test files from your checkout. The test process still has your account privileges and can run generated code, access local resources and use the network. Test output can contain secrets. Providers may receive the goal, paths, file contents, instructions, diff and test evidence. Local task history is plaintext.

## Controls

| Mode | Before work starts |
| --- | --- |
| Ask | Return a plan and stop. |
| Guided | Review the proposed paths and approve the plan and selected checks. |
| Autonomous | Starting the task authorizes the generated plan and selected checks. Creating a local branch remains a separate decision. |
| Custom | Use explicit plan approval and optionally restrict discovery and edits to the pinned paths. |

**Efficient** runs the planner and implementer with host checks. **Balanced** adds a reviewer after a successful check. **Council** requests advice before editing and review after checks. **Custom** allows distinct planner, implementer and reviewer selections. A separate request to the same model does not establish independent human review.

Windows adapters look for native `codex.exe`, `claude.exe`, `agy.exe` and `opencode.exe`. To specify a trusted absolute path, set the corresponding `SYNOD_CODEX_EXE`, `SYNOD_CLAUDE_EXE`, `SYNOD_AGY_EXE` or `SYNOD_OPENCODE_EXE` before launch. The local adapter uses the configured loopback endpoint and an explicit model ID. Discovery only indicates a matching executable or endpoint. Check each tool’s version, account settings, authentication, provider and permissions separately. Do not assume compatibility with every CLI version.

Synod estimates context per request and tracks usage across the task. The default browser settings are 32,000 tokens per request, a 120,000-token task budget and up to two automatic repairs. Display reported usage separately from estimates. Agents may include hidden instructions or additional calls. Budget checks cannot cap external billing. Synod counts the higher of each request’s estimate and its reported usage, including cached input. After a response it reserves the largest observed extra input for the same runner and model on this task. The first request has no measured overhead.

For the lowest request count choose **Custom** autonomy, **Efficient**, pin your target files and select **Restrict discovery and edits to pinned paths**. Synod prepares this scope locally. One agent call can produce the edit if the first check passes. Pins limit the files Synod supplies and the edits it accepts. They do not sandbox a CLI or its local configuration.

| Check | Host commands in the candidate copy |
| --- | --- |
| Node | `node --test` |
| npm | `npm ci --ignore-scripts --no-audit --no-fund`, then `npm test` |
| Cargo | `cargo test --workspace --locked` |
| Python | `python -m unittest discover` |

Read the output and confirm the tests exercised your goal. The npm preset installs dependencies. A model verdict cannot overrule a failing host command.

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
