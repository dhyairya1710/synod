# Shared Rust execution runtime v1

Phase 02A extracted synchronous execution from the `synod` binary. Phase 02B.1 scopes cancellation to an execution. The [CLI contract](../../CONTRACT.md) still governs text, JSON, NDJSON and exit status. Electron continues to invoke that binary. The [Boss host](boss-v1.md) remains separate.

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
| `synod-runtime/src/cancellation.rs` | Independent cancellation tokens and a typed cancellation error |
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

## Requesting a stop

`LockedRun::execute(options, sink)` creates a fresh token per invocation. Use `LockedRun::execute_cancellable(options, sink, &token)` to let another thread stop work. The caller can retain a clone without borrowing the guard. The following example waits for an external stop request on a channel. Dropping the sender also lets execution finish normally.

```rust
use std::sync::mpsc::Receiver;
use synod_runtime::{CancellationToken, ExecutionOptions, LockedRun, RuntimeError};

fn run_until_stopped(
    owner: &mut LockedRun<'_>,
    options: ExecutionOptions<'_>,
    stop: Receiver<()>,
) -> Result<(), RuntimeError> {
    let token = CancellationToken::new();
    let controller = token.clone();
    std::thread::scope(|scope| {
        let job = scope.spawn(move || {
            owner.execute_cancellable(options, None, &token).map(|_| ())
        });
        while !job.is_finished() {
            match stop.recv_timeout(std::time::Duration::from_millis(20)) {
                Ok(()) => { controller.cancel(); break; }
                Err(std::sync::mpsc::RecvTimeoutError::Disconnected) => break,
                Err(std::sync::mpsc::RecvTimeoutError::Timeout) => continue,
            }
        }
        job.join().expect("execution thread panicked")
    })
}
```

Each `CancellationToken::new()` or `default()` owns an independent `Arc<AtomicBool>`. Clones are thread-safe and share one permanent bit. Reusing a token deliberately couples all operations given that token. Repeated `cancel()` calls are harmless. Dropping a handle has no effect on the bit. There is no reset. Relaxed loads and stores suffice because the bit carries no related data. Wait for execution to return for worker cleanup and persisted outcomes. A true `is_cancelled()` reports the request alone.

`check()` returns `Result<(), Cancelled>`. Use `RuntimeError::is_cancelled()` to recognize coordinator cancellation, preparation errors and per-step `RunnerError::Cancelled` wrapped in a worker error. The I/O adapters preserve a typed marker so an unrelated interrupted system call remains an I/O error. Ordinary worker or persistence errors take precedence over cancellation. The process-wide request and check functions have been removed.

The coordinator borrows the same token for turn selection, step preparation, snapshots, starting workers and automatic decisions. Scoped workers pass it to Git diffs, verifier commands, provider streaming, both handoffs and clipboard commands. The process helpers check before each spawn attempt, immediately after acquiring the child and during waits. Standalone rollback owns a separate token. It runs outside execution.

## Ordering, persistence and event delivery

The guard borrows one mutable store and owns one engine. It keeps the file lock through provider calls and CLI presentation. The coordinator selects steps using the existing core scheduler, reserves turn indices in stored order and prepares prompts, directives and snapshots. The concurrency cap, single writer, single handoff and dependency rules still apply. Explicit targets go through core transition checks.

1. Persist all prepared steps as running. Emit their start events after the transaction commits.
2. Spawn scoped workers with owned step data. Workers receive no mutable store or engine. Shell and provider chunks may interleave across steps.
3. Join in preparation order. Apply outcomes and record turns on the coordinator. A failed worker can leave a gap in turn indices. Persist the batch, then emit terminal step events in order.
4. On a batch error, reload and reconcile abandoned running steps under the same file lock. A storage failure can also prevent recovery. Never replay a provider call as recovery.
5. In automatic mode, process verifier rejections, inline command failures and eligible approvals in the existing order. Auto notes are stdout chunks and can precede the subsequent save. Reload the run for authoritative state.

### When cancellation races completion

- Before the running transaction, a cancelled batch leaves the last saved state intact. A pre-cancelled token starts no provider. Preparation errors reload the guard from storage.
- After the running transaction, each selected step gets one start and one terminal event on successful reconciliation. A worker skipped or interrupted by cancellation becomes `Failed` with the cancellation diagnostic and no fabricated turn. All started workers join. The coordinator keeps valid completed outcomes in preparation order even when a sibling stops.
- A committed batch remains valid. Late cancellation during its terminal events leaves a finished single batch or targeted execution successful. For pending automatic work, the coordinator checks before each repair, approval and subsequent turn. Cancellation stops the remaining decisions and returns a typed error. Decisions already made are saved, including when an auto note triggers the stop. A fully completed workflow keeps its result.
- A save or recovery failure is surfaced to the caller. Drop the guard to release the lock. The next owner reconciles abandoned running records using the existing recovery path. No new SQLite status, migration or event type is required.

The [cancellation suite](../../engine/crates/synod-runtime/tests/cancellation.rs) overlaps two running jobs in one process with separate temporary repositories and databases. It checks saved state before recovery, reacquires the cancelled run's lock while the other job is active, then finishes that job and a fresh third job. Other cases cover shared cancellation in a parallel batch, mixed results and cancellation from event callbacks.

`EventSink: Send + Sync` borrows each core `EngineEvent` synchronously. Pass `None` for execution without streaming. The sink can be called from several threads and must return promptly, avoid re-entry and avoid panics. A slow sink can delay execution while the file lock is held. SQLite transactions end before callbacks. No production event registry, replay log, sequence number or event queue was added. The existing provider pipe channel and accumulated output still have no size bound.

Only the CLI serializes events, locks its writer and flushes each NDJSON line. Streaming takes precedence over JSON. Electron continues to use process close as the stream boundary. There is no new completion event. SQLite tables, migrations, stored turn fields, snapshot representation and serialized event tags are unchanged.

## Interaction and process boundaries

`Handoff::Disabled` is the library default. A handoff attempt fails through the normal worker path without reading stdin or accessing the system clipboard. This policy does not sandbox a workflow or prevent a verifier's earlier shell check. `Handoff::File` reads the specified response, including the existing browser reply header rules. `Handoff::Interactive` explicitly enables the interactive adapter. The CLI implements `Interaction::manual` using stderr and stdin, and `waiting` for clipboard notices without a stream. Clipboard polling, OS backends and the optional clipboard file remain in the runtime.

Long-running adapters can override `Interaction::manual_cancellable` and call `cancel.check()?` between bounded waits. The default delegates to the existing `manual` method. The runtime checks on entry and after a successful reply. A blocking callback, event sink or synchronous file operation can delay cancellation until it returns. Clipboard polling checks around each read and splits its normal polling interval into waits of at most 20 ms. A shared system clipboard still needs external coordination.

Only Unix CLI `run` installs application SIGINT and SIGTERM handlers. The handler stores one CLI-local notification bit. A scoped relay checks it every 10 ms and requests cancellation on the active token. Dropping the shutdown sender wakes the relay on return. The single-command CLI exits after the command. The library installs no application signal handlers. Unix terminal input polls at 50 ms intervals, including during partial lines, and preserves buffered input for later handoffs. No detached stdin thread remains. Windows keeps synchronous console input and has no equivalent cooperative Ctrl+C relay.

The existing process waiter polls at 20 ms intervals. Cancellation uses the existing stop and reap path. Scoped pipe readers, writers and waiters finish before control returns. A successful clipboard owner may intentionally outlive its launcher. Unix children retain separate process groups. Linux still sets the parent process's child-subreaper attribute and uses a child-side supervisor with a parent-death signal. These intervals describe polling, without a bound on OS scheduling, callbacks or cleanup.

## Open limitations

- **P0-04, partially resolved in Phase 02B.1.** Execution cancellation is isolated. Windows cleanup still targets the immediate child. Descendants can survive or retain pipes and delay joins. Phase 02B.2 must address process-tree ownership, including Windows Job Objects, and verify blocked I/O, descendant cleanup and owner death on the relevant platforms.
- **P0-05, Phase 02C.** The lock key is the canonical database path plus `.locks/<run UUID>`. Separate runs or databases can still target one checkout. Coordinate canonical workspaces and stale writes in a later phase.
- **Workspace safety.** Writers still operate in place. Snapshot rollback checks HEAD and can overwrite later edits at that HEAD. Recovery changes workflow state only. It does not undo partial repository writes. See [migration gaps](boss-migration-gaps.md).

The synchronous library isolates cancellation only. Workspace isolation, service job management, HTTP transport and reconnection remain separate work.
