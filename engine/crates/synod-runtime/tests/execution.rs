use std::fs;
use std::path::Path;
use std::sync::Mutex;
use synod_core::{
    EngineEvent, RoleKind, RunnerKind, SqliteStore, StepNode, StepStatus, SynodError,
    WorkflowEngine, WorkflowRun,
};
use synod_runtime::{
    EventSink, ExecutionOptions, Handoff, Interaction, RunnerError, RuntimeError, lock_target_run,
    read_target_run,
};

#[derive(Default)]
struct Collector(Mutex<Vec<EngineEvent>>);

impl EventSink for Collector {
    fn emit(&self, event: &EngineEvent) {
        self.0.lock().unwrap().push(event.clone());
    }
}

struct ObserveCommits<'a> {
    database: &'a Path,
    events: &'a Collector,
}

impl EventSink for ObserveCommits<'_> {
    fn emit(&self, event: &EngineEvent) {
        // A separate connection must see the committed state during delivery.
        let store = SqliteStore::open(self.database).unwrap();
        let run = store.load_run(event.run_id()).unwrap();
        let step = run.step(event.step_id().unwrap()).unwrap();
        match event {
            EngineEvent::StepStarted { .. } | EngineEvent::RunnerChunk { .. } => {
                assert!(step.status.is_running());
                assert!(run.turns.is_empty());
            }
            EngineEvent::StepFinished { status, .. } => {
                assert_eq!(status, &step.status);
                assert_eq!(run.turns.len(), 1);
            }
            _ => panic!("unexpected event {event:?}"),
        }
        self.events.emit(event);
    }
}

fn manual(id: &str, role: RoleKind) -> StepNode {
    StepNode::new(id, id, role, RunnerKind::ManualHandoff, "test")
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
    let engine = WorkflowEngine::new(run).unwrap();
    store.save_run(engine.run()).unwrap();
    store
}

#[test]
fn typed_events_bracket_persistence_and_approval_unblocks_the_next_batch() {
    let dir = tempfile::tempdir().unwrap();
    let mut store = workflow(
        dir.path(),
        vec![
            StepNode::new(
                "a",
                "A",
                RoleKind::Planner,
                RunnerKind::BrowserHandoff,
                "test",
            ),
            manual("b", RoleKind::Planner).with_depends_on(["a"]),
        ],
    );
    let file = dir.path().join("reply");
    fs::write(&file, "SYNOD_REPLY:a\nfolded\nanswer").unwrap();
    let mut locked = lock_target_run(&mut store, None).unwrap();
    let events = Collector::default();
    let result = locked
        .execute(
            ExecutionOptions {
                directive: Some("new goal"),
                handoff: Handoff::File(&file),
                ..Default::default()
            },
            Some(&ObserveCommits {
                database: &dir.path().join("state.db"),
                events: &events,
            }),
        )
        .unwrap();
    assert_eq!(result.executed_step_ids, ["a"]);
    let id = result.run.id.clone();
    let captured = events.0.into_inner().unwrap();
    assert!(
        captured
            .iter()
            .all(|e| e.run_id() == id && e.step_id() == Some("a"))
    );
    assert!(matches!(captured.as_slice(), [
        EngineEvent::StepStarted { .. },
        EngineEvent::RunnerChunk { text, .. },
        EngineEvent::StepFinished {status: StepStatus::NeedsApproval, output_preview, ..},
    ] if text == "folded\nanswer" && output_preview == "folded answer"));

    let mut other = SqliteStore::open(dir.path().join("state.db")).unwrap();
    let persisted = read_target_run(&mut other, Some(&id)).unwrap();
    assert_eq!(
        persisted.turns[0].boss_directive.as_deref(),
        Some("new goal")
    );
    assert_eq!(persisted.steps[1].status, StepStatus::Pending);
    assert!(matches!(
        lock_target_run(&mut other, Some(&id)),
        Err(RuntimeError::Busy(_))
    ));
    assert!(
        locked
            .execute(Default::default(), None)
            .unwrap()
            .executed_step_ids
            .is_empty()
    );
    locked.approve("a").unwrap();
    fs::write(&file, "second").unwrap();
    let last = locked
        .execute(
            ExecutionOptions {
                handoff: Handoff::File(&file),
                auto_turns: Some(1),
                ..Default::default()
            },
            None,
        )
        .unwrap();
    assert!(!last.incomplete);
    let saved = other.load_run(&id).unwrap();
    assert!(saved.steps.iter().all(|s| s.status.is_approved()));
    assert_eq!(saved.turns.len(), 2);
    assert_eq!(saved.turns[1].output, "second");
}

#[test]
fn default_handoffs_fail_without_requesting_stdin_or_clipboard() {
    for runner in [RunnerKind::ManualHandoff, RunnerKind::BrowserHandoff] {
        let dir = tempfile::tempdir().unwrap();
        let mut store = workflow(
            dir.path(),
            vec![StepNode::new("a", "A", RoleKind::Planner, runner, "test")],
        );
        let events = Collector::default();
        let error = lock_target_run(&mut store, None)
            .unwrap()
            .execute(Default::default(), Some(&events))
            .unwrap_err();
        assert!(matches!(error, RuntimeError::Worker {ref step_id,..} if step_id == "a"));
        let run = store.latest_run().unwrap().unwrap();
        assert!(
            matches!(&run.steps[0].status, StepStatus::Failed(s) if s.contains("interactive handoff disabled"))
        );
        assert!(run.turns.is_empty());
        assert!(matches!(events.0.into_inner().unwrap().as_slice(), [
            EngineEvent::StepStarted{..}, EngineEvent::StepFailed{error: reason,..}
        ] if reason == &error.to_string()));
    }
}

#[test]
fn shell_failure_overrides_verdict_and_preserves_verifier_evidence() {
    let dir = tempfile::tempdir().unwrap();
    let mut store = workflow(
        dir.path(),
        vec![manual("check", RoleKind::Verifier).with_verify_command("echo synthetic; exit 17")],
    );
    let file = dir.path().join("reply");
    fs::write(&file, "VERDICT: PASS").unwrap();
    let events = Collector::default();
    let mut owner = lock_target_run(&mut store, None).unwrap();
    let result = owner
        .execute(
            ExecutionOptions {
                handoff: Handoff::File(&file),
                ..Default::default()
            },
            Some(&events),
        )
        .unwrap();
    assert!(!result.incomplete);
    assert!(matches!(result.run.steps[0].status, StepStatus::Failed(_)));
    let turn = &result.run.turns[0];
    assert_eq!(turn.passed, Some(false));
    assert_eq!(turn.verifier_exit_code, Some(17));
    assert!(turn.verifier_log.as_deref().unwrap().contains("synthetic"));
    assert!(matches!(events.0.into_inner().unwrap().as_slice(), [
        EngineEvent::StepStarted{..}, EngineEvent::VerifyShellStarted{..},
        EngineEvent::RunnerChunk{text,..}, EngineEvent::VerifyShellFinished{exit_code:17,..},
        EngineEvent::StepFailed{..}
    ] if text == "synthetic"));
}

#[derive(Default)]
struct Review(Mutex<usize>);
impl Interaction for Review {
    fn manual(&self, step: &StepNode, prompt: &str) -> Result<String, RunnerError> {
        Ok(match (step.id.as_str(), step.revision) {
            ("work", 1) => "draft",
            ("work", 2) if prompt.contains("fix edge case") => "revised",
            ("check", _) => {
                let mut reviews = self.0.lock().unwrap();
                *reviews += 1;
                match *reviews {
                    1 => "VERDICT: FAIL fix edge case",
                    2 => "VERDICT: PASS",
                    _ => panic!("unexpected review"),
                }
            }
            _ => panic!("unexpected turn"),
        }
        .into())
    }
    fn waiting(&self, _: &str) {
        panic!("unexpected clipboard handoff");
    }
}

#[test]
fn auto_repair_consumes_one_retry_then_passes_the_review() {
    let dir = tempfile::tempdir().unwrap();
    let mut store = workflow(
        dir.path(),
        vec![
            manual("work", RoleKind::Implementer).with_max_retries(1),
            manual("check", RoleKind::Verifier).with_depends_on(["work"]),
        ],
    );
    let events = Collector::default();
    let mut owner = lock_target_run(&mut store, None).unwrap();
    let result = owner
        .execute(
            ExecutionOptions {
                auto_turns: Some(4),
                handoff: Handoff::Interactive(&Review::default()),
                ..Default::default()
            },
            Some(&events),
        )
        .unwrap();
    assert!(!result.incomplete);
    assert_eq!(result.executed_step_ids, ["work", "check"]);
    assert_eq!(result.run.steps[0].retry_count, 1);
    assert_eq!(
        result.run.turns[2].boss_directive.as_deref(),
        Some("fix edge case")
    );
    assert_eq!(result.run.turns[2].output, "revised");
    assert_eq!(
        result
            .run
            .turns
            .iter()
            .map(|t| (t.turn_index, t.passed))
            .collect::<Vec<_>>(),
        [
            (1, Some(true)),
            (2, Some(false)),
            (3, Some(true)),
            (4, Some(true))
        ]
    );
    assert!(result.run.steps.iter().all(|s| s.status.is_approved()));
    let notes = events.0.into_inner().unwrap();
    let fixes = notes.iter().filter(|event| {
        matches!(event, EngineEvent::RunnerChunk { text, .. } if text.starts_with("[auto] queued fix"))
    });
    assert_eq!(fixes.count(), 1);
}

#[test]
fn invalid_target_returns_a_domain_error_and_reloads_the_committed_state() {
    let dir = tempfile::tempdir().unwrap();
    let mut store = workflow(dir.path(), vec![manual("a", RoleKind::Planner)]);
    let before = store.latest_run().unwrap().unwrap();
    let mut owner = lock_target_run(&mut store, Some(&before.id)).unwrap();
    let err = owner
        .execute(
            ExecutionOptions {
                step: Some("missing"),
                ..Default::default()
            },
            None,
        )
        .unwrap_err();
    assert!(matches!(err, RuntimeError::Core(SynodError::StepNotFound(id)) if id=="missing"));
    assert_eq!(owner.run().updated_at, before.updated_at);
    assert_eq!(owner.run().steps[0].status, StepStatus::Ready);
}

#[test]
fn parallel_failure_keeps_the_successful_siblings_reserved_turn_index() {
    // Scope the binary override to a child test process. Never change global environment
    // variables under the parallel test harness, or try to discover an installed provider.
    let exe = std::env::current_exe().unwrap();
    let missing = exe.join("missing-provider");
    if std::env::var_os("SYNOD_CLAUDE_BIN").as_deref() != Some(missing.as_os_str()) {
        let child = std::process::Command::new(exe)
            .args([
                "--exact",
                "parallel_failure_keeps_the_successful_siblings_reserved_turn_index",
            ])
            .env("SYNOD_CLAUDE_BIN", missing)
            .output()
            .unwrap();
        assert!(child.status.success(), "{child:?}");
        assert!(String::from_utf8_lossy(&child.stdout).contains("1 passed"));
        return;
    }
    let dir = tempfile::tempdir().unwrap();
    let mut store = workflow(
        dir.path(),
        vec![
            StepNode::new(
                "unavailable",
                "A",
                RoleKind::Planner,
                RunnerKind::ClaudeCli,
                "test",
            ),
            manual("local", RoleKind::Planner),
        ],
    );
    let file = dir.path().join("reply");
    fs::write(&file, "local result").unwrap();
    let events = Collector::default();
    let err = lock_target_run(&mut store, None)
        .unwrap()
        .execute(
            ExecutionOptions {
                handoff: Handoff::File(&file),
                ..Default::default()
            },
            Some(&events),
        )
        .unwrap_err();
    assert!(matches!(err, RuntimeError::Worker{step_id,..} if step_id=="unavailable"));
    let run = store.latest_run().unwrap().unwrap();
    assert!(matches!(run.steps[0].status, StepStatus::Failed(_)));
    assert_eq!(run.steps[1].status, StepStatus::NeedsApproval);
    assert_eq!(run.turns.len(), 1);
    assert_eq!(run.turns[0].step_id, "local");
    assert_eq!(run.turns[0].turn_index, 2);
    assert_eq!(run.turns[0].output, "local result");
    assert!(matches!(events.0.into_inner().unwrap().as_slice(), [
        EngineEvent::StepStarted {step_id:a,..}, EngineEvent::StepStarted {step_id:b,..},
        EngineEvent::StepFailed {step_id:c,..}, EngineEvent::StepFinished {step_id:d,..}
    ] if a=="unavailable" && b=="local" && a==c && b==d));
}
