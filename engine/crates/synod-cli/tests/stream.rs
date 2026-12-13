use std::process::Command;
use synod_core::{EngineEvent, SqliteStore, StepStatus, WorkflowRun};

fn command(root: &std::path::Path) -> Command {
    let mut cmd = Command::new(env!("CARGO_BIN_EXE_synod"));
    cmd.current_dir(root).args(["--db", "state.db"]);
    cmd
}

#[test]
fn exhausted_fix_prints_the_saved_run_before_returning_failure() {
    let dir = tempfile::tempdir().unwrap();
    let cli = || command(dir.path());
    let init = cli()
        .args([
            "init",
            "--goal",
            "test",
            "--runner",
            "manual",
            "--max-retries",
            "0",
        ])
        .output()
        .unwrap();
    assert!(init.status.success());
    std::fs::write(dir.path().join("response"), "plan").unwrap();
    let run = cli()
        .args(["run", "--handoff-file", "response"])
        .output()
        .unwrap();
    assert!(run.status.success());
    assert!(
        cli()
            .args(["approve", "plan"])
            .output()
            .unwrap()
            .status
            .success()
    );
    let fix = cli()
        .args(["fix", "--step", "implement", "--reason", "retry", "--json"])
        .output()
        .unwrap();
    assert_eq!(fix.status.code(), Some(1));
    assert!(
        String::from_utf8(fix.stderr)
            .unwrap()
            .starts_with("error: circuit breaker tripped")
    );
    let printed: WorkflowRun = serde_json::from_slice(&fix.stdout).unwrap();
    assert!(printed.step("implement").unwrap().status.is_blocked());
    let saved = SqliteStore::open(dir.path().join("state.db"))
        .unwrap()
        .load_run(&printed.id)
        .unwrap();
    assert_eq!(
        serde_json::to_value(saved).unwrap(),
        serde_json::to_value(printed).unwrap()
    );
}

#[test]
fn stream_json_takes_precedence_and_matches_persisted_state() {
    let dir = tempfile::tempdir().unwrap();
    let cli = || command(dir.path());
    let init = cli()
        .args(["init", "--goal", "test", "--runner", "clipboard"])
        .output()
        .unwrap();
    assert!(init.status.success());
    std::fs::write(
        dir.path().join("response"),
        "SYNOD_REPLY:plan\nhéllo\nworld",
    )
    .unwrap();
    let run = cli()
        .args([
            "run",
            "--handoff-file",
            "response",
            "--json",
            "--stream-json",
        ])
        .output()
        .unwrap();
    assert!(run.status.success(), "{:?}", run.stderr);
    assert!(run.stderr.is_empty());
    let stdout = String::from_utf8(run.stdout).unwrap();
    assert!(stdout.ends_with('\n'));
    let events: Vec<EngineEvent> = stdout
        .lines()
        .map(|line| serde_json::from_str(line).unwrap())
        .collect();
    let stored = SqliteStore::open(dir.path().join("state.db"))
        .unwrap()
        .latest_run()
        .unwrap()
        .unwrap();
    assert!(
        events
            .iter()
            .all(|event| event.run_id() == stored.id && event.step_id() == Some("plan"))
    );
    assert!(matches!(events.as_slice(), [
        EngineEvent::StepStarted{revision:1,..},
        EngineEvent::RunnerChunk{text,..},
        EngineEvent::StepFinished{status:StepStatus::NeedsApproval,output_preview,..},
    ] if text=="héllo\nworld" && output_preview=="héllo world" && text==&stored.turns[0].output));
    assert_eq!(stored.steps[0].status, StepStatus::NeedsApproval);
}
