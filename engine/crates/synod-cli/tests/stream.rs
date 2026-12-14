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

fn wait_until(
    child: &mut std::process::Child,
    mut ready: impl FnMut(&mut std::process::Child) -> bool,
) {
    let deadline = std::time::Instant::now() + std::time::Duration::from_secs(10);
    while !ready(child) {
        if std::time::Instant::now() >= deadline {
            let _ = child.kill();
            let _ = child.wait();
            panic!("timed out waiting for manual CLI");
        }
        std::thread::sleep(std::time::Duration::from_millis(10));
    }
}

#[test]
fn interactive_auto_run_retains_buffered_input_for_the_next_handoff() {
    use std::io::Write;
    use std::process::Stdio;
    let dir = tempfile::tempdir().unwrap();
    let cli = || command(dir.path());
    std::fs::write(
        dir.path().join("dag.json"),
        r#"[{"id":"a","role":"planner"},{"id":"b","role":"planner"}]"#,
    )
    .unwrap();
    assert!(
        cli()
            .args([
                "init",
                "--goal",
                "manual",
                "--runner",
                "manual",
                "--dag-file",
                "dag.json"
            ])
            .output()
            .unwrap()
            .status
            .success()
    );
    let mut child = cli()
        .args(["run", "--auto", "--json"])
        .stdin(Stdio::piped())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .unwrap();
    child
        .stdin
        .as_mut()
        .unwrap()
        .write_all(b"first\r\nline\r\n<<<END_SYNOD>>>\r\nsecond\n<<<END_SYNOD>>>\n")
        .unwrap();
    wait_until(&mut child, |child| child.try_wait().unwrap().is_some());
    assert!(child.wait().unwrap().success());
    let run = SqliteStore::open(dir.path().join("state.db"))
        .unwrap()
        .latest_run()
        .unwrap()
        .unwrap();
    assert_eq!(run.turns.len(), 2);
    assert_eq!(run.turns[0].output, "first\nline");
    assert_eq!(run.turns[1].output, "second");
}

#[cfg(unix)]
#[test]
fn signals_interrupt_partial_stdin_and_finalize_once() {
    use std::io::Write;
    use std::process::Stdio;
    for signal in [libc::SIGINT, libc::SIGTERM] {
        let dir = tempfile::tempdir().unwrap();
        let cli = || command(dir.path());
        assert!(
            cli()
                .args(["init", "--goal", "interrupt", "--runner", "manual"])
                .output()
                .unwrap()
                .status
                .success()
        );
        let log = dir.path().join("prompts");
        let mut child = cli()
            .args(["run", "--stream-json"])
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(std::fs::File::create(&log).unwrap())
            .spawn()
            .unwrap();
        child
            .stdin
            .as_mut()
            .unwrap()
            .write_all(b"no newline")
            .unwrap();
        wait_until(&mut child, |_| {
            std::fs::read_to_string(&log)
                .unwrap()
                .contains("Paste response below")
        });
        // SAFETY: only signal the child owned by this test, before waiting for it.
        assert_eq!(unsafe { libc::kill(child.id() as i32, signal) }, 0);
        wait_until(&mut child, |child| child.try_wait().unwrap().is_some());
        let output = child.wait_with_output().unwrap();
        assert_eq!(output.status.code(), Some(1));
        let events: Vec<EngineEvent> = std::str::from_utf8(&output.stdout)
            .unwrap()
            .lines()
            .map(|line| serde_json::from_str(line).unwrap())
            .collect();
        assert!(matches!(
            events.as_slice(),
            [
                EngineEvent::StepStarted { .. },
                EngineEvent::StepFailed { .. }
            ]
        ));
        let saved = SqliteStore::open(dir.path().join("state.db"))
            .unwrap()
            .latest_run()
            .unwrap()
            .unwrap();
        assert!(
            matches!(&saved.steps[0].status, StepStatus::Failed(reason) if reason.contains("execution cancelled"))
        );
        assert!(saved.turns.is_empty());
    }
}
