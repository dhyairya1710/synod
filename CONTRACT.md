# SYNOD 0.1 CLI contract

The executable is `synod [--db PATH] COMMAND`. The global database option also works after the command. Defaults, in order, are `$XDG_DATA_HOME/synod/synod.db`, `$HOME/.local/share/synod/synod.db`, and `.synod/synod.db`. Relative paths use the invocation directory. Database, repo, DAG and handoff paths accept a leading standalone `~` component. Blank paths fail. The repo must resolve to a directory.

## Commands

`RUN` below means optional `--run-id UUID`, defaulting to the most recently updated run. `STEP` means a positional ID or `--step ID` (alias `--step-id`). Commands with STEP also accept `--run UUID`. The option wins over a positional ID. Use `--flag=value` for values starting with a hyphen.

| Invocation | Result with `--json` |
| --- | --- |
| `init --goal TEXT [options]` | New Run |
| `runs [--limit N]` | Summary array in descending update order, default 20, zero returns [] |
| `status RUN` | Run |
| `show STEP RUN` | Step |
| `next RUN` | Step array for the next batch |
| `prompt STEP RUN [--directive TEXT]` | Text only, no JSON flag |
| `run RUN [--step ID] [--directive TEXT] [--handoff-file PATH] [--auto] [--max-turns N] [--stream-json]` | Final Run or NDJSON |
| `approve STEP RUN` | Updated Run |
| `fix STEP RUN --reason TEXT` | Updated Run, including blocked state on retry exhaustion |
| `steer STEP RUN --directive TEXT` | Updated Run |
| `rollback STEP RUN` | Text only, no JSON flag. Restores workspace and index from the recorded snapshot when available and resets the step |
| `recover RUN` | Updated Run, unchanged if no interruption |

Without JSON flags the CLI emits human-readable text. `--help` and `--version` exit successfully. Diagnostics go to stderr.

### Initialization

Options are `--repo PATH` (default `.`), `--runner NAME` (codex), `--model NAME`, `--max-concurrency N` (positive, default 1), `--max-retries N` (default 2), `--verify-cmd TEXT`, `--dag-file PATH` and `--json`. The built-in workflow accepts `--plan-runner`, `--implement-runner`, `--verify-runner`, `--plan-instructions`, `--implement-instructions`, `--verify-instructions`. It uses plan → implement → verify, the retry override on implement, and the shell check on verify.

| CLI name and aliases | Stored Runner |
| --- | --- |
| codex, codex_cli | codex_cli |
| claude, claude_cli | claude_cli |
| manual, manual_handoff | manual_handoff |
| browser_handoff, browser-handoff, clipboard, browser | browser_handoff |

A DAG is a nonempty array of step specs or an object with `steps` and optional `goal`, `max_concurrency`. A file goal fills a blank CLI goal. File concurrency overrides the flag. Each spec requires unique nonblank string `id` and `role` (role object or name). Optional fields are `title`, `runner`, `deps` (alias `depends_on`, array of IDs), `instructions` (aliases `prompt`, `prompt_override`), `model` (alias `model_override`), `max_retries`, `verify_command` (alias `verify_cmd`) and boolean `requires_verification`. Missing dependencies and cycles fail. Per-step values override run defaults. The shell flag supplies the default for verifier nodes. Shell commands execute with `sh -c` in the workspace. Use only trusted DAGs and commands.

## JSON schema

Fields are required in emitted objects. Unmarked scalar fields are strings. `?` means nullable, `#` integer, `!` boolean and brackets mean arrays. Times are RFC 3339 UTC. Run IDs and turn IDs are UUIDs. Step IDs are opaque strings scoped to a run.

~~~text
Run      id goal repo_path default_runner:Runner default_model? max_concurrency#
         steps:[Step] turns:[Turn] created_at updated_at
Summary  id goal repo_path default_runner:Runner max_concurrency# total_steps#
         approved_steps# active_status? created_at updated_at
Step     id title role:Role runner:Runner model_override? instructions depends_on:[string]
         status:Status revision# retry_count# max_retries# verify_command?
         requires_verification! session_id? last_snapshot? last_output? last_diff?
         last_verifier_log? last_verifier_exit_code#? pending_directive?
Turn     id run_id step_id turn_index# revision# role:Role runner:Runner model?
         session_id? boss_directive? prompt output git_snapshot? git_diff?
         verifier_exit_code#? verifier_log? passed!? created_at
~~~

Role is `{"kind":"boss|planner|implementer|ui_bot|verifier|custom"}` with `name` only for custom. Status is `{"state":"pending|ready|running|needs_verification|needs_approval|approved|stale|blocked|failed"}` with string `reason` only for blocked or failed. Alternatives are separated by pipes. Snapshots are opaque serialized strings. Turn indices start at one and can have gaps. A completed run has at least one step and all steps approved. Summary `active_status` is null or `ID: state`, prioritized running, blocked, failed, needs_verification, needs_approval, ready, stale.

## Streaming and state

`run --stream-json` takes precedence over `--json`. Each stdout line is a UTF-8 JSON object with `type`, `timestamp`, `run_id`, `step_id` and the following fields. Steps can interleave.

| type | Additional fields |
| --- | --- |
| step_started | role:Role, runner:Runner, revision# |
| runner_chunk | stream (stdout or stderr), text |
| verify_shell_started | command |
| verify_shell_finished | command, exit_code#, output |
| step_finished | status:Status, revision#, retries#, output_preview |
| step_failed | error |

Stream termination is process close. Electron adds a stream ID outside the event. Auto notes are chunks. Refresh status after close for the authoritative state, including changes to dependencies, approvals and full output. A killed process may have no terminal event.

- A batch respects concurrency, permits one writer and one manual or clipboard handoff at most, and follows stored step order. Ordinary dependencies require approval. Reviewers can also consume work awaiting verification. An explicit `--step` runs only that step.
- Verifiers must end with one verdict line. Use `VERDICT: PASS` or `VERDICT: FAIL reason`. Approval also accepts APPROVE, APPROVED, PASSED and YES, case insensitive. Missing, conflicting or malformed verdicts fail. A configured shell check must exit zero. Passing reviewers become approved. Required sibling reviews must all pass before the worker becomes approvable.
- `fix` spends a retry and increments revision. Exhaustion blocks the target. `steer` increments revision without spending a retry. Both invalidate dependent results. Automatic execution approves eligible steps and queues bounded fixes after failed verification. Its default budget is six batches. Manual input ends with a line containing `<<<END_SYNOD>>>` or EOF. Clipboard responses begin with `SYNOD_REPLY:ID`. A handoff file supplies a response without interactive input.
- Exit 0 means successful command. A single batch can record failed verification or find no ready steps and still return 0. Inspect status. Exit 1 covers runtime errors, caught cancellation, lock contention, exhausted fixes and incomplete untargeted automatic execution. Exit 2 indicates CLI syntax errors. Some failures also print JSON. Forced termination has the OS signal status.
- Mutations hold a nonblocking exclusive lock per canonical database and run UUID. The owner reloads under lock and transactionally fails abandoned running steps, clears pending directives and invalidates descendants. Explicit recovery is idempotent and refuses a busy lock. Reads of a running workflow and nonzero run listings also attempt recovery, skipping live owners. Batch errors reconcile persisted running state before unlocking when storage is writable.
- SIGINT/SIGTERM during Unix execution request cancellation. Child commands run in separate process groups. SIGKILL cannot update SQLite. Repair occurs at the next successful recovery or lock acquisition. A detached process outside its group, disk failure or a workspace shared across runs requires operator attention. Recovery never replays a write or rolls back files. Inspect partial changes before retrying.
