use std::path::Path;
use std::sync::{Mutex, mpsc};
use std::time::{Duration, Instant};
use synod_core::{
    EngineEvent, RoleKind, RunnerKind, SqliteStore, StepNode, StepStatus, WorkflowEngine,
    WorkflowRun,
};
use synod_runtime::{CancellationToken, EventSink, RuntimeError, lock_target_run};
use synod_runtime::{ExecutionOptions, Handoff, Interaction, RunnerError};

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

struct CancelOnStart(CancellationToken);
impl EventSink for CancelOnStart {
    fn emit(&self, event: &EngineEvent) {
        if matches!(event, EngineEvent::StepStarted { .. }) {
            self.0.cancel();
            self.0.cancel();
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
    let token = CancellationToken::new();
    let error = lock_target_run(&mut store, None)
        .unwrap()
        .execute_cancellable(
            Default::default(),
            Some(&CancelOnStart(token.clone())),
            &token,
        )
        .unwrap_err();
    assert!(error.is_cancelled());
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

const LIMIT: Duration = Duration::from_secs(10);

fn plan(id: &str) -> StepNode {
    StepNode::new(id, id, RoleKind::Planner, RunnerKind::ManualHandoff, "test")
}

fn workflow(root: &Path, steps: Vec<StepNode>) -> SqliteStore {
    let mut store = SqliteStore::open(root.join("state.db")).unwrap();
    let run = WorkflowRun::new(
        "test",
        root.to_string_lossy(),
        RunnerKind::ManualHandoff,
        None,
        2,
        steps,
    );
    store
        .save_run(WorkflowEngine::new(run).unwrap().run())
        .unwrap();
    store
}

struct Observe<F>(F);
impl<F: Fn(&EngineEvent) + Send + Sync> EventSink for Observe<F> {
    fn emit(&self, event: &EngineEvent) {
        (self.0)(event);
    }
}

struct Gate {
    entered: mpsc::SyncSender<()>,
    release: Mutex<mpsc::Receiver<()>>,
}

impl Interaction for Gate {
    fn manual(&self, _: &StepNode, _: &str) -> Result<String, RunnerError> {
        panic!("expected the cancellable callback");
    }

    fn manual_cancellable(
        &self,
        _: &StepNode,
        _: &str,
        token: &CancellationToken,
    ) -> Result<String, RunnerError> {
        let deadline = Instant::now() + LIMIT;
        self.entered.try_send(()).unwrap();
        let release = self.release.lock().unwrap();
        loop {
            token.check()?;
            assert!(
                Instant::now() < deadline,
                "interaction was neither released nor cancelled"
            );
            match release.recv_timeout(Duration::from_millis(10)) {
                Ok(()) => return Ok("answer".into()),
                Err(mpsc::RecvTimeoutError::Timeout) => continue,
                Err(e) => panic!("{e}"),
            }
        }
    }

    fn waiting(&self, _: &str) {
        unreachable!()
    }
}

fn gate() -> (Gate, mpsc::Receiver<()>, mpsc::SyncSender<()>) {
    let (entered, ready) = mpsc::sync_channel(1);
    let (release, wait) = mpsc::sync_channel(1);
    (
        Gate {
            entered,
            release: Mutex::new(wait),
        },
        ready,
        release,
    )
}

fn execute_job(
    root: &Path,
    token: &CancellationToken,
    ui: &Gate,
    sink: Option<&dyn EventSink>,
) -> Result<(), RuntimeError> {
    let mut store = SqliteStore::open(root.join("state.db"))?;
    let mut owner = lock_target_run(&mut store, None)?;
    let result = owner.execute_cancellable(
        ExecutionOptions {
            handoff: Handoff::Interactive(ui),
            auto_turns: Some(3),
            ..Default::default()
        },
        sink,
        token,
    )?;
    assert!(!result.incomplete);
    Ok(())
}

#[test]
fn same_process_cancel_a_while_b_runs_then_complete_c_without_reset() {
    let a = tempfile::tempdir().unwrap();
    let b = tempfile::tempdir().unwrap();
    let c = tempfile::tempdir().unwrap();
    for dir in [&a, &b, &c] {
        assert!(
            std::process::Command::new("git")
                .current_dir(dir.path())
                .args(["init", "-q"])
                .status()
                .unwrap()
                .success()
        );
    }
    let mut store_a = workflow(
        a.path(),
        vec![plan("a"), plan("next").with_depends_on(["a"])],
    );
    let store_b = workflow(b.path(), vec![plan("b")]);
    let token_a = CancellationToken::new();
    let token_b = CancellationToken::new();
    let controller = token_a.clone();
    let (ui_a, ready_a, _hold_a) = gate();
    let (ui_b, ready_b, release_b) = gate();
    let events = Mutex::new(Vec::new());
    let log = Observe(|event: &EngineEvent| events.lock().unwrap().push(event.clone()));

    std::thread::scope(|scope| {
        let job_a = scope.spawn(|| execute_job(a.path(), &token_a, &ui_a, Some(&log)));
        let job_b = scope.spawn(|| execute_job(b.path(), &token_b, &ui_b, None));
        ready_a.recv_timeout(LIMIT).unwrap();
        ready_b.recv_timeout(LIMIT).unwrap();
        assert!(
            store_a.latest_run().unwrap().unwrap().steps[0]
                .status
                .is_running()
        );
        let before_b = store_b.latest_run().unwrap().unwrap();
        assert!(before_b.steps[0].status.is_running());

        controller.cancel();
        controller.cancel();
        assert!(job_a.join().unwrap().unwrap_err().is_cancelled());
        // Read before reacquiring the guard so recovery cannot mask a leaked Running state.
        let saved_a = store_a.latest_run().unwrap().unwrap();
        assert!(
            matches!(&saved_a.steps[0].status, StepStatus::Failed(reason) if reason.contains("execution cancelled"))
        );
        let recovered = lock_target_run(&mut store_a, None).unwrap();
        assert!(matches!(
            recovered.run().steps[0].status,
            StepStatus::Failed(_)
        ));
        assert_eq!(recovered.run().steps[1].status, StepStatus::Pending);
        assert!(recovered.run().turns.is_empty());
        drop(recovered);
        assert!(!job_b.is_finished());
        assert!(token_b.check().is_ok());
        let during_b = store_b.latest_run().unwrap().unwrap();
        assert_eq!(during_b.updated_at, before_b.updated_at);
        assert!(during_b.steps[0].status.is_running());
        assert!(during_b.turns.is_empty());
        release_b.try_send(()).unwrap();
        job_b.join().unwrap().unwrap();
    });
    assert!(matches!(
        events.into_inner().unwrap().as_slice(),
        [
            EngineEvent::StepStarted { .. },
            EngineEvent::StepFailed { .. }
        ]
    ));
    let saved_b = store_b.latest_run().unwrap().unwrap();
    assert_eq!(saved_b.steps[0].status, StepStatus::Approved);
    assert_eq!(saved_b.turns.len(), 1);

    let store_c = workflow(c.path(), vec![plan("c")]);
    let (ui_c, _ready_c, release_c) = gate();
    release_c.try_send(()).unwrap();
    execute_job(c.path(), &CancellationToken::new(), &ui_c, None).unwrap();
    assert_eq!(
        store_c.latest_run().unwrap().unwrap().steps[0].status,
        StepStatus::Approved
    );
    assert!(controller.is_cancelled());
}

#[test]
fn pre_cancelled_execution_neither_starts_nor_changes_a_step() {
    let root = tempfile::tempdir().unwrap();
    let mut store = workflow(root.path(), vec![plan("start")]);
    let before = store.latest_run().unwrap().unwrap();
    let token = CancellationToken::new();
    token.cancel();
    let sink = Observe(|_: &EngineEvent| panic!("unexpected execution event"));
    let mut owner = lock_target_run(&mut store, None).unwrap();
    let error = owner
        .execute_cancellable(Default::default(), Some(&sink), &token)
        .unwrap_err();
    assert!(matches!(error, RuntimeError::Cancelled(_)));
    assert_eq!(owner.run().updated_at, before.updated_at);
    assert_eq!(owner.run().steps[0].status, StepStatus::Ready);
    assert!(owner.run().turns.is_empty());
}

#[test]
fn both_workers_observe_one_request_before_shell_launch() {
    let root = tempfile::tempdir().unwrap();
    let steps = ["left", "right"].map(|id| {
        StepNode::new(id, id, RoleKind::Verifier, RunnerKind::CodexCli, "test")
            .with_verify_command("echo unexpected > launched")
            // An invalid OS argument also prevents a real provider spawn on regression.
            .with_model("test\0only")
    });
    let mut store = workflow(root.path(), steps.into());
    let token = CancellationToken::new();
    let (ready, entered) = mpsc::sync_channel(2);
    let events = Mutex::new(Vec::new());
    let sink = Observe(|event: &EngineEvent| {
        events.lock().unwrap().push(event.clone());
        if matches!(event, EngineEvent::VerifyShellStarted { .. }) {
            ready.try_send(std::thread::current()).unwrap();
            let deadline = Instant::now() + LIMIT;
            while !token.is_cancelled() {
                assert!(Instant::now() < deadline);
                std::thread::park_timeout(deadline.saturating_duration_since(Instant::now()));
            }
        }
    });
    std::thread::scope(|scope| {
        let controller = token.clone();
        scope.spawn(move || {
            let left = entered.recv_timeout(LIMIT).unwrap();
            let right = entered.recv_timeout(LIMIT).unwrap();
            assert_ne!(left.id(), right.id());
            controller.cancel();
            left.unpark();
            right.unpark();
        });
        let error = lock_target_run(&mut store, None)
            .unwrap()
            .execute_cancellable(Default::default(), Some(&sink), &token)
            .unwrap_err();
        assert!(error.is_cancelled());
    });
    assert!(!root.path().join("launched").exists());
    let saved = store.latest_run().unwrap().unwrap();
    assert!(saved.turns.is_empty());
    let events = events.into_inner().unwrap();
    for step in saved.steps {
        assert!(
            matches!(step.status, StepStatus::Failed(reason) if reason.contains("execution cancelled"))
        );
        let step_events: Vec<_> = events
            .iter()
            .filter(|e| e.step_id() == Some(step.id.as_str()))
            .collect();
        assert!(matches!(
            step_events.as_slice(),
            [
                EngineEvent::StepStarted { .. },
                EngineEvent::VerifyShellStarted { .. },
                EngineEvent::StepFailed { .. }
            ]
        ));
    }
}

#[test]
fn cancel_on_durable_completion_preserves_the_turn_and_vetoes_pending_auto_approval() {
    for auto_turns in [None, Some(2)] {
        let root = tempfile::tempdir().unwrap();
        let mut store = workflow(
            root.path(),
            vec![plan("plan"), plan("next").with_depends_on(["plan"])],
        );
        let file = root.path().join("answer");
        std::fs::write(&file, "complete").unwrap();
        let token = CancellationToken::new();
        let events = Mutex::new(Vec::new());
        let sink = Observe(|event: &EngineEvent| {
            events.lock().unwrap().push(event.clone());
            if matches!(event, EngineEvent::StepFinished { .. }) {
                let snapshot = SqliteStore::open(root.path().join("state.db"))
                    .unwrap()
                    .latest_run()
                    .unwrap()
                    .unwrap();
                assert_eq!(snapshot.turns.len(), 1);
                token.cancel();
                token.cancel();
            }
        });
        {
            let mut owner = lock_target_run(&mut store, None).unwrap();
            let result = owner.execute_cancellable(
                ExecutionOptions {
                    handoff: Handoff::File(&file),
                    auto_turns,
                    ..Default::default()
                },
                Some(&sink),
                &token,
            );
            if auto_turns.is_some() {
                assert!(result.unwrap_err().is_cancelled());
            } else {
                assert_eq!(result.unwrap().executed_step_ids, ["plan"]);
            }
        }
        let saved = store.latest_run().unwrap().unwrap();
        assert_eq!(saved.turns.len(), 1);
        assert_eq!(saved.turns[0].output, "complete");
        assert_eq!(saved.steps[0].status, StepStatus::NeedsApproval);
        assert_eq!(saved.steps[1].status, StepStatus::Pending);
        assert!(matches!(
            events.into_inner().unwrap().as_slice(),
            [
                EngineEvent::StepStarted { .. },
                EngineEvent::StepFinished { .. }
            ]
        ));
    }
}

#[test]
fn cancelling_a_failed_check_preserves_evidence_without_queuing_a_repair() {
    let root = tempfile::tempdir().unwrap();
    let step = StepNode::new(
        "work",
        "work",
        RoleKind::Implementer,
        RunnerKind::ManualHandoff,
        "test",
    )
    .with_verify_command("exit 7")
    .with_max_retries(2);
    let mut store = workflow(root.path(), vec![step]);
    let token = CancellationToken::new();
    let file = root.path().join("answer");
    std::fs::write(&file, "work").unwrap();
    let sink = Observe(|event: &EngineEvent| {
        if matches!(event, EngineEvent::StepFailed { .. }) {
            token.cancel();
        }
    });
    let error = lock_target_run(&mut store, None)
        .unwrap()
        .execute_cancellable(
            ExecutionOptions {
                handoff: Handoff::File(&file),
                auto_turns: Some(3),
                ..Default::default()
            },
            Some(&sink),
            &token,
        )
        .unwrap_err();
    assert!(error.is_cancelled());
    let saved = store.latest_run().unwrap().unwrap();
    assert_eq!(saved.turns.len(), 1);
    assert_eq!(saved.turns[0].verifier_exit_code, Some(7));
    assert_eq!(saved.steps[0].retry_count, 0);
    assert!(matches!(saved.steps[0].status, StepStatus::Failed(_)));
}

#[test]
fn cancellation_during_auto_note_saves_the_approval_but_stops_the_next_batch() {
    let root = tempfile::tempdir().unwrap();
    let mut store = workflow(
        root.path(),
        vec![plan("a"), plan("b").with_depends_on(["a"])],
    );
    let file = root.path().join("answer");
    std::fs::write(&file, "answer").unwrap();
    let token = CancellationToken::new();
    let sink = Observe(|event: &EngineEvent| {
        if matches!(event, EngineEvent::RunnerChunk { text, .. } if text.starts_with("[auto] approved"))
        {
            token.cancel();
        }
    });
    let error = lock_target_run(&mut store, None)
        .unwrap()
        .execute_cancellable(
            ExecutionOptions {
                handoff: Handoff::File(&file),
                auto_turns: Some(3),
                ..Default::default()
            },
            Some(&sink),
            &token,
        )
        .unwrap_err();
    assert!(error.is_cancelled());
    let saved = store.latest_run().unwrap().unwrap();
    assert_eq!(saved.turns.len(), 1);
    assert_eq!(saved.steps[0].status, StepStatus::Approved);
    assert_eq!(saved.steps[1].status, StepStatus::Ready);
}

#[test]
fn browser_file_reply_cancelled_during_delivery_does_not_become_a_turn() {
    let root = tempfile::tempdir().unwrap();
    let step = StepNode::new(
        "plan",
        "plan",
        RoleKind::Planner,
        RunnerKind::BrowserHandoff,
        "test",
    );
    let mut store = workflow(root.path(), vec![step]);
    let file = root.path().join("answer");
    std::fs::write(&file, "SYNOD_REPLY:plan\ntext").unwrap();
    let token = CancellationToken::new();
    let sink = Observe(|event: &EngineEvent| {
        if matches!(event, EngineEvent::RunnerChunk { text, .. } if text == "text") {
            token.cancel();
        }
    });
    let error = lock_target_run(&mut store, None)
        .unwrap()
        .execute_cancellable(
            ExecutionOptions {
                handoff: Handoff::File(&file),
                ..Default::default()
            },
            Some(&sink),
            &token,
        )
        .unwrap_err();
    assert!(error.is_cancelled());
    let saved = store.latest_run().unwrap().unwrap();
    assert!(saved.turns.is_empty());
    assert!(matches!(saved.steps[0].status, StepStatus::Failed(_)));
}

#[test]
fn live_jobs_accept_separate_cancellation_requests() {
    let a = tempfile::tempdir().unwrap();
    let b = tempfile::tempdir().unwrap();
    let store_a = workflow(a.path(), vec![plan("a")]);
    let store_b = workflow(b.path(), vec![plan("b")]);
    let token_a = CancellationToken::new();
    let token_b = CancellationToken::new();
    let (ui_a, ready_a, _hold_a) = gate();
    let (ui_b, ready_b, _hold_b) = gate();

    std::thread::scope(|scope| {
        let job_a = scope.spawn(|| execute_job(a.path(), &token_a, &ui_a, None));
        let job_b = scope.spawn(|| execute_job(b.path(), &token_b, &ui_b, None));
        ready_a.recv_timeout(LIMIT).unwrap();
        ready_b.recv_timeout(LIMIT).unwrap();
        token_b.cancel();
        assert!(job_b.join().unwrap().unwrap_err().is_cancelled());
        assert!(!token_a.is_cancelled());
        assert!(!job_a.is_finished());
        token_a.cancel();
        assert!(job_a.join().unwrap().unwrap_err().is_cancelled());
    });
    for store in [store_a, store_b] {
        let saved = store.latest_run().unwrap().unwrap();
        assert!(matches!(saved.steps[0].status, StepStatus::Failed(_)));
        assert!(saved.turns.is_empty());
    }
}

#[test]
fn completed_inline_check_survives_cancellation_of_its_sibling() {
    let root = tempfile::tempdir().unwrap();
    let work = StepNode::new(
        "work",
        "work",
        RoleKind::Implementer,
        RunnerKind::ManualHandoff,
        "test",
    )
    .with_verify_command("exit 0");
    let other = StepNode::new(
        "other",
        "other",
        RoleKind::Verifier,
        RunnerKind::CodexCli,
        "test",
    )
    .with_verify_command("echo unexpected > launched")
    .with_model("test\0only");
    let mut store = workflow(root.path(), vec![work, other]);
    let file = root.path().join("answer");
    std::fs::write(&file, "done").unwrap();
    let token = CancellationToken::new();
    let (completed, wait) = mpsc::sync_channel(1);
    let wait = Mutex::new(wait);
    let sink = Observe(|event: &EngineEvent| match event {
        EngineEvent::VerifyShellStarted { step_id, .. } if step_id == "other" => {
            wait.lock().unwrap().recv_timeout(LIMIT).unwrap();
        }
        EngineEvent::VerifyShellFinished { step_id, .. } if step_id == "work" => {
            token.cancel();
            completed.try_send(()).unwrap();
        }
        _ => {}
    });
    let error = lock_target_run(&mut store, None)
        .unwrap()
        .execute_cancellable(
            ExecutionOptions {
                handoff: Handoff::File(&file),
                auto_turns: Some(2),
                ..Default::default()
            },
            Some(&sink),
            &token,
        )
        .unwrap_err();
    assert!(error.is_cancelled());
    assert!(!root.path().join("launched").exists());
    let saved = store.latest_run().unwrap().unwrap();
    assert_eq!(saved.turns.len(), 1);
    assert_eq!(saved.turns[0].output, "done");
    assert_eq!(saved.turns[0].verifier_exit_code, Some(0));
    assert_eq!(saved.steps[0].status, StepStatus::NeedsApproval);
    assert!(matches!(saved.steps[1].status, StepStatus::Failed(_)));
}
