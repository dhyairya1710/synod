# Shared Rust execution runtime v1

Phase 02A extracts the synchronous execution path from the `synod` binary. The [CLI contract](../../CONTRACT.md) still governs text, JSON, NDJSON and exit status. Electron continues to invoke that binary. The [Boss host](boss-v1.md) remains separate.

```mermaid
flowchart TD
    Desktop[Electron engine manager] -->|commands| CLI[synod-cli]
    CLI -->|locked operations| RT[synod-runtime]
    Caller[In-process Rust caller] -->|same API| RT
    RT --> Core[synod-core]
    Core --> DB[(SQLite)]
    RT --> Workers[Scoped workers]
    Workers --> Adapters[Providers, Git, shell, handoff]
    RT -. EngineEvent .-> Sink[Caller-owned EventSink]
    Sink -. CLI only .-> Output[NDJSON on stdout]
```

## Ownership

| Location under `engine/crates` | Responsibility |
| --- | --- |
| `synod-cli/src/main.rs` | Parse Clap commands, resolve paths and defaults, translate the built-in workflow and DAG input, open the store, choose interaction and signal policy, present results and map exit codes |
| `synod-runtime/src/lib.rs` | Public types, per-run file lock, recovery, reads and persisted mutations |
| `synod-runtime/src/execution.rs` | Batch selection, preparation, scoped workers, ordered outcome application, auto decisions and typed events |
| `synod-runtime/src/runner.rs` | Provider arguments, sessions, streamed output, shell checks, verdicts, handoff files, Git snapshots, diffs and restoration |
| `synod-runtime/src/process.rs` and `clipboard.rs` | Child supervision, pipe draining, cancellation checks, clipboard backends, parsing, polling and notifications |
| `synod-core` | Domain model, DAG validation and transitions, event schema, SQLite migrations and transactions |

The dependency direction is CLI → runtime → core. The CLI also uses core types for initialization, inspection and formatting. Neither library depends on Clap or the executable. The runtime has no server, asynchronous executor or application startup routine.

## Calling the library

An in-process caller supplies a mutable `SqliteStore`. To seed a workflow, construct a `WorkflowRun`, validate and initialize it with `WorkflowEngine::new`, then save its run through the store. The CLI keeps `build_init_run` because its defaults and three-step template come from command-line policy.

```rust
use std::path::Path;
use std::sync::atomic::{AtomicUsize, Ordering};
use synod_core::{EngineEvent, SqliteStore, WorkflowRun};
use synod_runtime::{EventSink, ExecutionOptions, Handoff, RuntimeError, lock_target_run};

#[derive(Default)]
struct FailedSteps(AtomicUsize);

impl EventSink for FailedSteps {
    fn emit(&self, event: &EngineEvent) {
        if matches!(event, EngineEvent::StepFailed { .. }) {
            self.0.fetch_add(1, Ordering::Relaxed);
        }
    }
}

fn one_batch(store: &mut SqliteStore, id: &str, reply: &Path)
    -> Result<(WorkflowRun, Vec<String>, usize), RuntimeError>
{
    let failed = FailedSteps::default();
    let mut owner = lock_target_run(store, Some(id))?;
    let options = ExecutionOptions {
        handoff: Handoff::File(reply),
        ..Default::default()
    };
    let result = owner.execute(options, Some(&failed))?;
    Ok((result.run.clone(), result.executed_step_ids, failed.0.into_inner()))
}
```

This example assumes a trusted workflow using a handoff runner. The file only supplies handoff replies. Selecting a Codex or Claude step still launches that provider, and configured shell commands still run. See [execution tests](../../engine/crates/synod-runtime/tests/execution.rs) for complete synthetic projects and a test-only collector.

- `lock_target_run(store, id)` resolves a supplied UUID or the latest run, takes the nonblocking exclusive lock, reloads the record and recovers abandoned steps. Acquiring and releasing this guard implements explicit recovery. `LockedRun::run()` borrows the current state.
- `read_target_run` tries to recover an interrupted run and skips a busy owner. `list_runs` checks running candidates before nonzero listings. Zero retains the existing empty-list behaviour.
- `LockedRun::execute` accepts a step ID and directive when supplied. The default executes one ready batch. `auto_turns: Some(n)` permits up to n batches. A specific step stops after its own batch. The CLI passes the existing six-batch default only for automatic runs.
- `ExecutionResult` borrows the final run and includes the distinct executed step IDs in first-execution order. `incomplete` reports unfinished untargeted automatic execution. The CLI can print the final run before returning exit 1.
- `approve`, `steer`, `fix` and `rollback` mutate under the same guard. For `fix`, the outer result covers persistence and the inner result carries the core decision. Retry exhaustion saves the blocked run before the CLI emits JSON and reports the error.
- `RuntimeError` preserves core, I/O, UUID, snapshot, lock, runner and worker failures. A worker failure retains its step ID and `RunnerError`. A worker panic is reported with its step ID. The CLI retains its top-level error presentation. After an error, release ownership and reload before further mutation. A failed verification can be a successfully recorded turn. Inspect step state and turn evidence even on success.

## Ordering, persistence and event delivery

The guard borrows one mutable store and owns one engine. It keeps the file lock through provider calls and CLI presentation. The coordinator selects steps using the existing core scheduler, reserves turn indices in stored order and prepares prompts, directives and snapshots. The concurrency cap, single writer, single handoff and dependency rules still apply. Explicit targets go through core transition checks.

1. Persist all prepared steps as running. Emit their start events after the transaction commits.
2. Spawn scoped workers with owned step data. Workers receive no mutable store or engine. Shell and provider chunks may interleave across steps.
3. Join in preparation order. Apply outcomes and record turns on the coordinator. A failed worker can leave a gap in turn indices. Persist the batch, then emit terminal step events in order.
4. On a batch error, reload and reconcile abandoned running steps under the same file lock. A storage failure can also prevent recovery. Never replay a provider call as recovery.
5. In automatic mode, process verifier rejections, inline command failures and eligible approvals in the existing order. Auto notes are stdout chunks and can precede the subsequent save. Reload the run for authoritative state.

`EventSink: Send + Sync` borrows each core `EngineEvent` synchronously. Pass `None` for execution without streaming. The sink can be called from several threads and must return promptly, avoid re-entry and avoid panics. A slow sink can delay execution while the file lock is held. SQLite transactions end before callbacks. No production event registry, replay log, sequence number or event queue was added. The existing provider pipe channel and accumulated output still have no size bound.

Only the CLI serializes events, locks its writer and flushes each NDJSON line. Streaming takes precedence over JSON. Electron continues to use process close as the stream boundary. There is no new completion event. SQLite tables, migrations, stored turn fields, snapshot representation and serialized event tags are unchanged.

## Interaction and process boundaries

`Handoff::Disabled` is the library default. A handoff attempt fails through the normal worker path without reading stdin or accessing the system clipboard. This policy does not sandbox a workflow or prevent a verifier's earlier shell check. `Handoff::File` reads the specified response, including the existing browser reply header rules. `Handoff::Interactive` explicitly enables the interactive adapter. The CLI implements `Interaction::manual` using stderr and stdin, and `waiting` for clipboard notices without a stream. Clipboard polling, OS backends and the optional clipboard file remain in the runtime.

The CLI explicitly installs SIGINT and SIGTERM handlers on Unix for `run`. The library installs no application handlers on import, acquisition or execution. Unix children retain separate groups. Linux still sets the parent process's child-subreaper attribute when spawning and uses a child-side supervisor with a parent-death signal. Windows cleanup still targets the immediate child. The CLI's blocked stdin reader can outlive a cancelled request until input ends or the executable exits.

## Open limitations

- **P0-04, Phase 02B.** One process-wide `process::CANCELLED: AtomicBool` starts false. `request_cancellation()` stores true with relaxed ordering. `check_cancelled()` and clipboard polling observe the same flag. It has no reset or job identity. Cancellation can affect unrelated and subsequent executions in a long-lived process. Introduce scoped cancellation and test independent jobs, blocked I/O and descendant cleanup before relying on concurrent service jobs.
- **P0-05, Phase 02C.** The lock key is the canonical database path plus `.locks/<run UUID>`. Separate runs or databases can still target one checkout. Coordinate canonical workspaces and stale writes in a later phase.
- **Workspace safety.** Writers still operate in place. Snapshot rollback checks HEAD and can overwrite later edits at that HEAD. Recovery changes workflow state only. It does not undo partial repository writes. See [migration gaps](boss-migration-gaps.md).

The extraction provides a synchronous library boundary. It adds no job isolation, worktrees, HTTP transport or reconnection support.
