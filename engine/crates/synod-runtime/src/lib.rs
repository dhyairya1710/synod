//! Synchronous execution of stored SYNOD workflows. No application startup or signal setup.
mod cancellation;
mod clipboard;
mod execution;
mod process;
mod runner;
mod workspace;

use std::path::{Path, PathBuf};
use synod_core::{
    EngineEvent, RunSummary, SqliteStore, StepNode, SynodError, WorkflowEngine, WorkflowRun,
};

pub use cancellation::{CancellationToken, Cancelled};
pub use process::{ProcessError, private_server_output, single_process_output, supervised_output};
pub use runner::RunnerError;
use runner::{GitSnapshot, rollback_git_snapshot};
use workspace::WorkspaceGuard;
pub use workspace::WorkspaceLockError;

/// Coordinate host-side file operations with DAG execution and rollback.
/// This advisory lease does not authorize paths or exclude external editors.
pub fn with_workspace_lock<T>(
    root: &Path,
    work: impl FnOnce() -> T,
) -> Result<T, WorkspaceLockError> {
    let _guard = WorkspaceGuard::acquire(root)?;
    Ok(work())
}

/// Called synchronously from the coordinator and scoped workers, outside SQLite transactions.
/// Implementations must tolerate concurrent calls and should neither panic nor re-enter execution.
pub trait EventSink: Send + Sync {
    fn emit(&self, event: &EngineEvent);
}

/// Explicit terminal policy. Only interactive callers opt into system clipboard access.
pub trait Interaction: Sync {
    fn manual(&self, step: &StepNode, prompt: &str) -> Result<String, RunnerError>;
    /// Override for long waits. Legacy callbacks are checked on entry and return.
    fn manual_cancellable(
        &self,
        step: &StepNode,
        prompt: &str,
        cancel: &CancellationToken,
    ) -> Result<String, RunnerError> {
        cancel.check()?;
        self.manual(step, prompt)
    }

    fn waiting(&self, message: &str);
}

#[derive(Clone, Copy, Default)]
pub enum Handoff<'a> {
    #[default]
    Disabled,
    File(&'a Path),
    Interactive(&'a dyn Interaction),
}

/// By default run one ready batch. A specific step never advances automatically.
#[derive(Default)]
pub struct ExecutionOptions<'a> {
    pub step: Option<&'a str>,
    pub directive: Option<&'a str>,
    pub handoff: Handoff<'a>,
    pub auto_turns: Option<usize>,
}

#[derive(Debug)]
pub struct ExecutionResult<'a> {
    pub run: &'a WorkflowRun,
    pub executed_step_ids: Vec<String>,
    /// Untargeted automatic execution stopped before completing the workflow.
    pub incomplete: bool,
}

#[derive(Debug, thiserror::Error)]
pub enum RuntimeError {
    #[error(transparent)]
    Cancelled(#[from] Cancelled),
    #[error(transparent)]
    Core(#[from] SynodError),
    #[error(transparent)]
    Io(#[from] std::io::Error),
    #[error(transparent)]
    InvalidId(#[from] uuid::Error),
    #[error(transparent)]
    Snapshot(#[from] serde_json::Error),
    #[error(transparent)]
    Runner(#[from] RunnerError),
    #[error("{source}")]
    Worker {
        step_id: String,
        source: RunnerError,
    },
    #[error("worker thread for step `{0}` panicked")]
    WorkerPanic(String),
    #[error(transparent)]
    Workspace(#[from] WorkspaceLockError),
    #[error(
        "process cleanup unconfirmed. Workspace locked until host exit. Inspect remaining processes before retrying. {0}"
    )]
    WorkspaceQuarantined(#[source] Box<RuntimeError>),
    #[error("cannot lock workflow {0}: busy")]
    Busy(String),
    #[error("no workflow runs found in database; run `synod init` first")]
    NoRuns,
    #[error("step '{0}' not found")]
    MissingStep(String),
    #[error("step '{0}' has no recorded git snapshot")]
    MissingSnapshot(String),
}

impl RuntimeError {
    /// Covers cancellation at the coordinator, during preparation, or inside a worker.
    pub fn is_cancelled(&self) -> bool {
        matches!(
            self,
            Self::Cancelled(_)
                | Self::Runner(RunnerError::Cancelled(_))
                | Self::Worker {
                    source: RunnerError::Cancelled(_),
                    ..
                }
        )
    }
}

/// Holds the per-database, per-run file lock until dropped. No SQLite transaction spans a turn.
/// After an error drop the guard and reload before issuing another mutation.
pub struct LockedRun<'a> {
    _lock: std::fs::File,
    store: &'a mut SqliteStore,
    engine: WorkflowEngine,
}

impl LockedRun<'_> {
    pub fn run(&self) -> &WorkflowRun {
        self.engine.run()
    }

    pub fn approve(&mut self, step: &str) -> Result<(), RuntimeError> {
        self.engine.approve_step(step)?;
        self.store.save_run(self.engine.run())?;
        Ok(())
    }

    /// The inner decision (including retry exhaustion) is returned only after saving its state.
    pub fn fix(
        &mut self,
        step: &str,
        reason: &str,
    ) -> Result<synod_core::Result<u32>, RuntimeError> {
        let decision = self.engine.request_bug_fix(step, reason);
        self.store.save_run(self.engine.run())?;
        Ok(decision)
    }

    pub fn steer(&mut self, step: &str, directive: &str) -> Result<u32, RuntimeError> {
        let revision = self.engine.steer_step(step, directive)?;
        self.store.save_run(self.engine.run())?;
        Ok(revision)
    }

    pub fn rollback(&mut self, step: &str) -> Result<(), RuntimeError> {
        let node = self
            .run()
            .step(step)
            .ok_or_else(|| RuntimeError::MissingStep(step.into()))?;
        let json = node
            .last_snapshot
            .as_deref()
            .ok_or_else(|| RuntimeError::MissingSnapshot(step.into()))?;
        let snapshot: GitSnapshot = serde_json::from_str(json)?;
        let mut workspace = WorkspaceGuard::acquire(Path::new(&self.run().repo_path))?;
        self.engine.rollback_step(step)?;
        // Rollback is a separate explicit mutation, never part of a cancelled execution.
        rollback_git_snapshot(
            &CancellationToken::new(),
            workspace.directory(),
            &snapshot,
            Some(self.store.path()),
        )
        .map_err(|error| workspace.failure(error.into()))?;
        self.store.save_run(self.engine.run())?;
        Ok(())
    }
}

fn load_target_run(store: &SqliteStore, run_id: Option<&str>) -> Result<WorkflowRun, RuntimeError> {
    match run_id {
        Some(id) => Ok(store.load_run(id)?),
        None => store.latest_run()?.ok_or(RuntimeError::NoRuns),
    }
}

// Keep a run's read/execute/save sequence exclusive without holding a SQLite
// write transaction while waiting for a model or a human.
fn try_run_lock(store: &SqliteStore, id: &str) -> Result<Option<std::fs::File>, RuntimeError> {
    let suffix = uuid::Uuid::parse_str(id)?;
    let mut lock_path = store.path().canonicalize()?.into_os_string();
    lock_path.push(".locks");
    std::fs::create_dir_all(&lock_path)?;
    let lock_path = PathBuf::from(lock_path).join(suffix.to_string());
    let file = std::fs::OpenOptions::new()
        .create(true)
        .truncate(false)
        .write(true)
        .open(lock_path)?;
    match file.try_lock() {
        Ok(()) => Ok(Some(file)),
        Err(std::fs::TryLockError::WouldBlock) => Ok(None),
        Err(std::fs::TryLockError::Error(err)) => Err(err.into()),
    }
}

fn recover_locked(store: &mut SqliteStore, id: &str) -> Result<WorkflowEngine, RuntimeError> {
    let mut engine = WorkflowEngine::from_existing(store.load_run(id)?)?;
    if engine.recover_interrupted_steps()? > 0 {
        store.save_run(engine.run())?;
    }
    Ok(engine)
}

/// Recover abandoned work on reads, leaving a live owner undisturbed.
pub fn read_target_run(
    store: &mut SqliteStore,
    run_id: Option<&str>,
) -> Result<WorkflowRun, RuntimeError> {
    let run = load_target_run(store, run_id)?;
    if run.steps.iter().any(|s| s.status.is_running())
        && let Some(_lock) = try_run_lock(store, &run.id)?
    {
        return Ok(recover_locked(store, &run.id)?.into_run());
    }
    Ok(run)
}

/// Acquire ownership and reload under the lock. Acquisition also performs explicit recovery.
pub fn lock_target_run<'a>(
    store: &'a mut SqliteStore,
    run_id: Option<&str>,
) -> Result<LockedRun<'a>, RuntimeError> {
    let id = match run_id {
        Some(id) => id.to_owned(),
        None => load_target_run(store, None)?.id,
    };
    let file = try_run_lock(store, &id)?.ok_or_else(|| RuntimeError::Busy(id.clone()))?;
    let engine = recover_locked(store, &id)?;
    Ok(LockedRun {
        _lock: file,
        store,
        engine,
    })
}

/// Nonempty listings reconcile interrupted runs before reading summaries.
pub fn list_runs(store: &mut SqliteStore, limit: usize) -> Result<Vec<RunSummary>, RuntimeError> {
    if limit > 0 {
        for id in store.running_run_ids()? {
            if let Some(_lock) = try_run_lock(store, &id)? {
                recover_locked(store, &id)?;
            }
        }
    }
    Ok(store.list_runs(limit)?)
}
