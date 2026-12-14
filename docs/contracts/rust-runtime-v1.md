# Shared Rust execution runtime v1

Phase 02A extracted synchronous execution from the `synod` binary. Phase 02B.1 scopes cancellation to an execution. Phase 02B.2 supervises each managed process tree. Phase 02C coordinates execution and rollback by workspace. The [CLI contract](../../CONTRACT.md) still governs text, JSON, NDJSON and exit status. Electron continues to invoke that binary. The [Boss host](boss-v1.md) remains separate.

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
- `RuntimeError` preserves core, I/O, UUID, snapshot, lock, runner and worker failures. A worker failure retains its step ID and `RunnerError`. A worker panic is reported with its step ID. The CLI retains its top-level error presentation. After an ordinary error, release the run guard and reload before further mutation. See [workspace coordination](#workspace-coordination) for exceptional cleanup failures. A failed verification can be a successfully recorded turn. Inspect step state and turn evidence even on success.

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

## Managed process lifecycle

Phase 02B.2 gives each command a private `ManagedChild` in [process.rs](../../engine/crates/synod-runtime/src/process.rs). One execution token may cover several concurrent commands. Each guard owns one Rust child, its platform resources and any pipes still attached to it. Successful finalization caches the direct exit status. Repeated termination returns that status. A failed cleanup is never retried against a potentially recycled Unix group ID. Drop is a best-effort fallback for early returns and unwinding.

| Creation path | Class and lifetime |
| --- | --- |
| Codex, Claude and verifier `sh -c` via `runner::spawn_and_stream` | Managed execution. Close the tree on success, failure or cancellation. |
| Git probes, snapshots, diffs, rollback and file enumeration via `process::output` | Short-lived managed helpers. Drain stdout and stderr concurrently. |
| Clipboard paste and non-retained copies, including `pbcopy` | Managed helpers with a command timeout of at most five seconds. |
| Successful `wl-copy`, `xclip` and `xsel` writes | Explicit clipboard owner exception. Finish the writer and verify a successful launcher before relinquishing ownership. On Windows this clears kill-on-close. Failure, timeout or cancellation before release takes the normal termination path. |
| `notify-send` | Optional managed helper with a 500 ms timeout. Missing executables and notification timeouts are best effort. Supervision and cleanup errors propagate. |
| Manual input, file replies and the file-backed clipboard | In-process I/O. Interactive browser handoff calls the above clipboard and notification helpers. |
| Git fixture setup, CLI regression launches and the self-spawning tree harness | Test-only direct commands in temporary workspaces. |

Production command creation goes through `process::launch`. Check the token before creation and after acquiring ownership. Startup failures clean up the actual child before returning. `RunnerError::Process(ProcessError)` distinguishes initialization, spawn, assignment, resume, wait, timeout, pipe and cleanup errors. A failed cleanup takes precedence over a stop request. Ordinary provider exits retain their existing status and diagnostics. The Phase 02B.1 persistence and completion rules still apply.

### Windows

[The Windows implementation](../../engine/crates/synod-runtime/src/process/windows.rs) creates an anonymous non-inheritable [Job Object](https://learn.microsoft.com/en-us/windows/win32/procthread/job-objects) with kill-on-close for each command. Stable Rust's raw process-attribute interface is unavailable on the verified toolchain. The existing Rust command builder creates the child with [CREATE_SUSPENDED](https://learn.microsoft.com/en-us/windows/win32/procthread/process-creation-flags) and a new console process group. This preserves argument quoting, environment, Unicode paths, working directory and redirected handles.

The runtime [assigns the suspended child](https://learn.microsoft.com/en-us/windows/win32/api/jobapi2/nf-jobapi2-assignprocesstojobobject) before resuming the exact primary thread borrowed from Rust's child handle. It never requests breakaway. A restrictive parent job can refuse nesting. In that case SYNOD terminates and waits for the suspended child and reports the assignment error. A cancellation after assignment stops the entire new job. Rust owns the process and primary-thread handles. An owned handle closes the job once.

The child cannot execute provider code before assignment. This sequence has a residual owner-death window between OS creation and assignment. Abrupt death in that interval may leave a suspended process. After assignment, owner death closes the job handle. Explicit shutdown uses `TerminateJobObject`, polls job accounting until active membership reaches zero and checks the direct child status. The tests additionally open independent synchronization handles for all three generations before termination.

### Unix and Linux

[The Unix implementation](../../engine/crates/synod-runtime/src/process/unix.rs) creates a separate group before exec. Non-consuming `waitid` with `WNOWAIT` keeps the leader unreaped until the group has been signalled. Cleanup sends SIGKILL only to that group and then collects the leader. The host must leave managed child statuses to the runtime. An external SIGCHLD reaper or automatic reaping can defeat that ownership assumption.

Linux retains its process-wide subreaper setting and child-side parent-death supervisor. The supervisor waits for its own command. The parent collects adopted descendants only with group-specific `waitpid`, including retries for EINTR. Other Unix systems rely on OS reparenting for orphan reaping. Deliberate group escape, detached processes and unrelated agents holding duplicate descriptors are outside this guarantee.

### Pipes, deadlines and interrupts

The streaming coordinator checks the child during output and idle periods, including while a descendant still holds a pipe. When the direct command exits it terminates the owned remainder before waiting for EOF. Scoped readers continue draining buffered output. Writers run alongside readers. A broken input pipe on a successful command reports a pipe error. On a non-zero exit the provider diagnostic takes precedence. Returning or unwinding drops the guard inside the thread scope before joining blocked I/O workers. The existing output channel and aggregate response sizes remain unbounded.

Poll intervals are normally 20 ms. Explicit cleanup has a five-second verification deadline. The timeout reports unconfirmed cleanup. It cannot bound OS calls, uninterruptible I/O, escaped pipe holders, synchronous event callbacks or the resulting thread joins. Command timeouts apply to clipboard and notification helpers. Providers have no new wall-clock limit.

Only CLI `run` installs application handlers. Unix SIGINT and SIGTERM and Windows Ctrl+C and Ctrl+Break set a CLI-local notification bit. A scoped relay checks that bit every 10 ms and requests cancellation on the active token. Console-less Windows launches skip installation. The [Windows input adapter](../../engine/crates/synod-cli/src/windows.rs) targets [CancelSynchronousIo](https://learn.microsoft.com/en-us/windows/win32/fileio/cancelsynchronousio-func) at its dedicated input thread and joins it. Completion depends on the input device supporting cancellation. Unix polls input at 50 ms intervals. No reader is detached.

### Verification boundary

[Native Windows tests](../../engine/crates/synod-runtime/src/process/tests.rs) exercise isolated trees, assignment denial, owner death after assignment, retained pipes, blocked writes, helper timeouts, independent cancellation and repeated handle sampling. The CLI test invokes the control callback with a blocked pipe. Physical keyboard delivery and every console host remain unverified. Linux-target checks compile the Unix and Linux paths. Native Linux and macOS execution still require their respective hosts.

## Workspace coordination

Phase 02C gives participating Rust CLI processes and library callers one writer per workspace across run IDs and SQLite databases on a single host. The [workspace guard](../../engine/crates/synod-runtime/src/workspace.rs) belongs to the coordinator. Callers can match `RuntimeError::Workspace(WorkspaceLockError::Busy)` for contention. `Identity`, `Initialize` and `Unsupported` distinguish resolution errors, resource failures and unsupported environments. The existing `RuntimeError::Busy(id)` means the run itself is locked. A rejected CLI run reports the error on stderr and exits with failure without emitting a start event or recording a turn.

### Identity and namespace

1. Canonicalize the existing project directory. Keep that directory as the command working directory and leave the stored path untouched. Walk upward to the nearest `.git` directory or gitfile. Resolve relative `gitdir: ` and `commondir` pointers from their containing directories. Check for an administrative HEAD and common objects and refs directories. This supports conventional local [Git layouts](https://git-scm.com/docs/gitrepository-layout). Missing targets, unreadable or invalid markers and pointers over 64 KiB fail closed. Select a working tree outside bare metadata. Unset inherited `GIT_DIR`, `GIT_COMMON_DIR`, `GIT_WORK_TREE`, `GIT_INDEX_FILE` and `GIT_OBJECT_DIRECTORY` overrides before execution.
2. Own both the working-tree root and the canonical common Git directory. Subdirectories of one tree share its root. Linked trees sharing metadata serialize even if their roots differ. An independent nested repository has its own identity. When no Git marker is present, own exactly the canonical project directory. Use one consistent root for non-Git projects. Overlapping parent and child roots, writes across repository boundaries, unusual Git configuration, concurrent renames and metadata replacement are outside this guarantee.
3. Use actual directory objects. Equivalent spellings, filesystem-recognized case variants and aliases converge without manual case folding. Separate directories with the same basename remain independent.

On Unix the runtime opens each directory read-only with close-on-exec, `O_DIRECTORY` and `O_NOFOLLOW`, then calls `File::try_lock`. This requires a filesystem and OS with exclusive directory locks that contend across separate opens, including in one process. See [flock](https://man7.org/linux/man-pages/man2/flock.2.html). Native Unix contention still needs verification.

On [Windows](../../engine/crates/synod-runtime/src/workspace/windows.rs) the runtime holds a non-inheritable directory handle and uses its [volume serial and 128-bit file ID](https://learn.microsoft.com/en-us/windows/win32/api/winbase/ns-winbase-file_id_info) to name a kernel event, `Global\Synod.Workspace.v1.<volume>.<directory-id>`. [CreateEventW](https://learn.microsoft.com/en-us/windows/win32/api/synchapi/nf-synchapi-createeventw) atomically creates or opens that name. An existing event means busy, including for the same thread. The contender closes its temporary reference immediately. Nothing waits on or signals the event. Null security attributes prevent handle inheritance. The global namespace spans local sessions subject to access controls. Access denial, incompatible objects and unavailable IDs fail closed. Duplicate volume identifiers can cause false contention.

Neither backend writes a workspace lock file. No PID tracking, file deletion or stale-lock timer is needed. Existing SQLite files and per-run sidecars still live at the configured database location. Keep them outside the project when a pristine checkout is required. Use local filesystems with stable identities and compatible lock semantics. Separate hosts, network shares, isolated kernel namespaces and mixed Windows/Unix backends have no shared guarantee.

### Order and lifetime

1. Resolve the run ID, try the canonical database's `.locks/<run UUID>` lock, reload the run and finish any required abandoned-step recovery. SQLite transactions end before workspace acquisition or callbacks.
2. For execution, check cancellation, resolve identity, try root then common directory once each, and check cancellation again. A failed second try releases the first lease. Rollback parses its stored snapshot and acquires the same resources before changing the engine or Git. There is no wait loop, global coordinator or nested acquisition by a worker.
3. Keep one guard through all automatic batches, preparation, Running persistence, start events, manual handoffs, providers, shell checks, diff capture, scoped worker joins, managed process cleanup, outcome persistence, terminal events and any required recovery. Existing within-run parallel scheduling continues. Rollback holds ownership through its save. Busy or failed acquisition leaves the workflow and checkout alone apart from independently required database recovery.
4. Release workspace resources on return, including after ordinary cancellation cleanup. The caller still holds the run guard. A stop during persistence follows the existing completion rules. A synchronous callback or filesystem operation can delay release.

The coordinator checks all joined results before applying them. If a worker panics or managed cleanup reports `ProcessError::Cleanup`, the runtime reports `RuntimeError::WorkspaceQuarantined` and retains the affected OS leases until host exit, even if a separate transition or save also fails. This prevents automatic reuse while the host cannot confirm cleanup. Inspect remaining processes and checkout changes before restarting. On a crash the OS closes the host's resources. An available lock proves nothing about orphaned or detached processes or partial writes. Recovery reconciles database state only.

### Operations

| Class | Operations | Coordination |
|---|---|---|
| A · Metadata reads | `status`, history (`runs`), list and read APIs | Read persisted state. If the per-run lock is busy, skip recovery of that run. |
| B · Database changes | `init`, explicit `recover`, read-triggered recovery, `approve`, `fix`, `steer` | Initialization records a path and may read a supplied DAG. Existing-run changes require the run lock. None need a consistent checkout. |
| C · Consistent repository reads | HEAD and tree lookups, untracked file enumeration and reading a diff | Covered by the enclosing exclusive operation. |
| D · Possible repository writes | `run` including automatic and cancellable modes, any provider role, handoffs, verifier shell commands, snapshot creation, diff preparation and `rollback` | Require run and workspace ownership. A verifier can write files. Even with a temporary index, preparing trees can write Git objects. Snapshots also update refs. |

[Identity tests](../../engine/crates/synod-runtime/src/workspace/tests.rs), [library races](../../engine/crates/synod-runtime/tests/workspace.rs) and [CLI races](../../engine/crates/synod-cli/tests/workspace.rs) exercise temporary projects, separate databases, process exit and retry. External editors, standalone Git commands, older clients, the separate Boss host and unrelated tools can still modify files. This is advisory coordination. It provides no filesystem sandbox or transactional approval check.

## Open limitations

- **P0-04, partially resolved in Phase 02B.2.** Windows-native tree cleanup has regression coverage. Native Unix verification, forced host exit during suspended startup and external pipe ownership remain limitations.
- **P0-05, partially resolved in Phase 02C.** The Windows tests demonstrate exclusion across participating Rust processes and databases. Native Unix validation, Boss participation and stale approval protection remain open.
- **Workspace safety.** Writers still operate in place. Snapshot rollback checks HEAD and can overwrite later edits at that HEAD. Recovery changes workflow state only. It does not undo partial repository writes. See [migration gaps](boss-migration-gaps.md).

The synchronous library isolates cancellation and supervises managed commands. Workspace isolation, service job management, HTTP transport and reconnection remain separate work.
