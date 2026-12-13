//! Keep the sticky process-wide flag isolated in this single-test executable.
use synod_core::{
    EngineEvent, RoleKind, RunnerKind, SqliteStore, StepNode, StepStatus, WorkflowEngine,
    WorkflowRun,
};
use synod_runtime::{EventSink, RuntimeError, lock_target_run, request_cancellation};

#[cfg(unix)]
fn signal_handlers() -> [libc::sighandler_t; 2] {
    [libc::SIGINT, libc::SIGTERM].map(|signal| {
        let mut action = std::mem::MaybeUninit::uninit();
        // SAFETY: a null new action only queries the handler. Read the result after success.
        unsafe {
            assert_eq!(
                libc::sigaction(signal, std::ptr::null(), action.as_mut_ptr()),
                0
            );
            action.assume_init().sa_sigaction
        }
    })
}

struct CancelOnStart;
impl EventSink for CancelOnStart {
    fn emit(&self, event: &EngineEvent) {
        if matches!(event, EngineEvent::StepStarted { .. }) {
            request_cancellation();
        }
    }
}

#[test]
fn cancellation_after_running_commit_records_failure_and_releases_ownership() {
    #[cfg(unix)]
    let before = signal_handlers();
    let dir = tempfile::tempdir().unwrap();
    let mut store = SqliteStore::open(dir.path().join("state.db")).unwrap();
    let step = StepNode::new(
        "review",
        "Review",
        RoleKind::Verifier,
        RunnerKind::ManualHandoff,
        "check",
    )
    .with_verify_command("echo should-not-run");
    let run = WorkflowRun::new(
        "test",
        dir.path().to_string_lossy(),
        RunnerKind::ManualHandoff,
        None,
        1,
        vec![step],
    );
    store
        .save_run(WorkflowEngine::new(run).unwrap().run())
        .unwrap();
    let error = lock_target_run(&mut store, None)
        .unwrap()
        .execute(Default::default(), Some(&CancelOnStart))
        .unwrap_err();
    assert!(
        matches!(error, RuntimeError::Worker{step_id,source} if step_id=="review" && source.to_string().contains("execution cancelled"))
    );
    let owner = lock_target_run(&mut store, None).unwrap();
    assert!(
        matches!(&owner.run().steps[0].status, StepStatus::Failed(reason) if reason.contains("execution cancelled"))
    );
    assert!(owner.run().turns.is_empty());
    #[cfg(unix)]
    assert_eq!(before, signal_handlers());
}
