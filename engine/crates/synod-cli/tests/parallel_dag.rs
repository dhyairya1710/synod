#![cfg(unix)]
use std::os::unix::fs::PermissionsExt;
use std::process::Command;

use synod_core::{EngineEvent, SqliteStore, StepStatus, StreamKind};

#[test]
fn parallel_dag_execution_streams_valid_ndjson_and_persists_both_steps() {
    let dir = tempfile::tempdir().unwrap();
    let repo = dir.path().join("repo");
    std::fs::create_dir_all(&repo).unwrap();
    let db_path = dir.path().join("synod.db");
    let barrier_dir = dir.path().join("barrier");
    std::fs::create_dir_all(&barrier_dir).unwrap();

    let dag_file = dir.path().join("dag.json");
    std::fs::write(
        &dag_file,
        r#"[
            {"id": "plan_a", "role": "planner", "prompt_override": "Analyze module A"},
            {"id": "plan_b", "role": "planner", "prompt_override": "Analyze module B"},
            {"id": "implement", "role": "implementer", "deps": ["plan_a", "plan_b"]}
        ]"#,
    )
    .unwrap();

    // Mock Claude CLI that extracts `Step ID` from stdin, creates a barrier marker,
    // waits for both peers to start concurrently, and emits stdout + stderr chunks.
    let mock_bin = dir.path().join("mock-claude");
    let script = format!(
        r#"#!/usr/bin/env bash
set -euo pipefail
PROMPT=$(cat)
STEP_ID=$(printf "%s\n" "$PROMPT" | sed -n 's/^- Step ID: //p' | head -n1)
touch "{barrier}/started_$STEP_ID"
for _ in $(seq 1 150); do
  if [ -f "{barrier}/started_plan_a" ] && [ -f "{barrier}/started_plan_b" ]; then
    break
  fi
  sleep 0.02
done
if [ ! -f "{barrier}/started_plan_a" ] || [ ! -f "{barrier}/started_plan_b" ]; then
  echo "Steps did not overlap concurrently" >&2
  exit 7
fi
echo "{{\"type\":\"system\",\"session_id\":\"sess-$STEP_ID\"}}"
echo "stderr note from $STEP_ID" >&2
echo "{{\"type\":\"result\",\"subtype\":\"success\",\"is_error\":false,\"result\":\"Output for $STEP_ID\",\"session_id\":\"sess-$STEP_ID\"}}"
"#,
        barrier = barrier_dir.display()
    );
    std::fs::write(&mock_bin, script).unwrap();
    std::fs::set_permissions(&mock_bin, std::fs::Permissions::from_mode(0o755)).unwrap();

    let synod_bin = env!("CARGO_BIN_EXE_synod");

    let init_out = Command::new(synod_bin)
        .args([
            "--db",
            db_path.to_str().unwrap(),
            "init",
            "--goal",
            "Parallel DAG test",
            "--repo",
            repo.to_str().unwrap(),
            "--runner",
            "claude",
            "--max-concurrency",
            "2",
            "--dag-file",
            dag_file.to_str().unwrap(),
        ])
        .output()
        .unwrap();
    assert!(
        init_out.status.success(),
        "init failed: {}",
        String::from_utf8_lossy(&init_out.stderr)
    );

    let run_out = Command::new(synod_bin)
        .env("SYNOD_CLAUDE_BIN", &mock_bin)
        .args([
            "--db",
            db_path.to_str().unwrap(),
            "run",
            "--stream-json",
        ])
        .output()
        .unwrap();
    assert!(
        run_out.status.success(),
        "run failed: {}",
        String::from_utf8_lossy(&run_out.stderr)
    );

    let stdout = String::from_utf8(run_out.stdout).unwrap();
    let mut parsed_events = Vec::new();
    for line in stdout.lines() {
        assert!(!line.trim().is_empty(), "unexpected blank line in NDJSON");
        let ev: EngineEvent = serde_json::from_str(line)
            .unwrap_or_else(|e| panic!("invalid NDJSON line `{line}`: {e}"));
        parsed_events.push(ev);
    }

    let has_event = |step: &str, pred: &dyn Fn(&EngineEvent) -> bool| {
        parsed_events
            .iter()
            .any(|e| e.step_id() == Some(step) && pred(e))
    };

    for step in ["plan_a", "plan_b"] {
        assert!(has_event(step, &|e| matches!(
            e,
            EngineEvent::StepStarted { .. }
        )));
        assert!(has_event(step, &|e| matches!(
            e,
            EngineEvent::RunnerChunk {
                stream: StreamKind::Stdout,
                ..
            }
        )));
        assert!(has_event(step, &|e| matches!(
            e,
            EngineEvent::RunnerChunk {
                stream: StreamKind::Stderr,
                ..
            }
        )));
        assert!(has_event(step, &|e| matches!(
            e,
            EngineEvent::StepFinished {
                status: StepStatus::NeedsApproval,
                ..
            }
        )));
    }

    // Verify SQLite persisted both parallel outputs cleanly and kept downstream implement Pending.
    let store = SqliteStore::open(&db_path).unwrap();
    let saved = store.latest_run().unwrap().unwrap();
    assert_eq!(
        saved.step("plan_a").unwrap().status,
        StepStatus::NeedsApproval
    );
    assert_eq!(
        saved.step("plan_a").unwrap().last_output.as_deref(),
        Some("Output for plan_a")
    );
    assert_eq!(
        saved.step("plan_b").unwrap().status,
        StepStatus::NeedsApproval
    );
    assert_eq!(
        saved.step("plan_b").unwrap().last_output.as_deref(),
        Some("Output for plan_b")
    );
    assert_eq!(saved.step("implement").unwrap().status, StepStatus::Pending);
    assert_eq!(saved.turns.len(), 2);

    // Approving both upstream planners promotes `implement` from Pending -> Ready.
    for step in ["plan_a", "plan_b"] {
        let app = Command::new(synod_bin)
            .args(["--db", db_path.to_str().unwrap(), "approve", "--step", step])
            .output()
            .unwrap();
        assert!(app.status.success());
    }
    let after_approve = store.latest_run().unwrap().unwrap();
    assert_eq!(
        after_approve.step("implement").unwrap().status,
        StepStatus::Ready
    );
}

#[test]
fn interrupted_writer_releases_run_lock_reaps_runner_and_persists_failure() {
    use std::io::{BufRead, BufReader};
    use std::process::Stdio;
    use std::time::{Duration, Instant};
    let tmp = tempfile::tempdir().unwrap();
    let db = tmp.path().join("state.db");
    let runner = tmp.path().join("runner");
    std::fs::write(&runner, "#!/bin/sh\necho $$ > runner.pid\nexec sleep 20\n").unwrap();
    std::fs::set_permissions(&runner, std::fs::Permissions::from_mode(0o700)).unwrap();
    let cli = || {
        let mut cmd = Command::new(env!("CARGO_BIN_EXE_synod"));
        cmd.arg("--db").arg(&db);
        cmd
    };
    assert!(cli().args(["init", "--goal", "interrupt test", "--runner", "claude", "--repo"])
        .arg(tmp.path()).output().unwrap().status.success());
    for signal in [libc::SIGTERM, libc::SIGINT] {
        let mut first = cli().args(["run", "--stream-json"]).env("SYNOD_CLAUDE_BIN", &runner)
            .stdout(Stdio::piped()).spawn().unwrap();
        let mut lines = BufReader::new(first.stdout.take().unwrap()).lines();
        assert!(lines.next().unwrap().unwrap().contains("step_started"));
        let deadline = Instant::now() + Duration::from_secs(5);
        let pidfile = tmp.path().join("runner.pid");
        let pid = loop {
            if let Some(pid) = std::fs::read_to_string(&pidfile).ok().and_then(|s| s.trim().parse::<i32>().ok()) { break pid; }
            assert!(Instant::now() < deadline);
            std::thread::sleep(Duration::from_millis(10));
        };
        let second = cli().args(["run", "--step", "plan"]).output().unwrap();
        assert!(!second.status.success());
        assert!(String::from_utf8_lossy(&second.stderr).contains("cannot lock workflow"));
        assert!(cli().args(["status", "--json"]).output().unwrap().status.success());
        unsafe { libc::kill(first.id() as i32, signal); }
        while first.try_wait().unwrap().is_none() {
            assert!(Instant::now() < deadline);
            std::thread::sleep(Duration::from_millis(10));
        }
        assert_eq!(unsafe { libc::kill(pid, 0) }, -1);
        let run = SqliteStore::open(&db).unwrap().latest_run().unwrap().unwrap();
        assert!(matches!(&run.steps[0].status, StepStatus::Failed(msg) if msg.contains("cancel")));
        assert!(cli().args(["fix", "--step", "plan", "--reason", "retry"]).output().unwrap().status.success());
        std::fs::remove_file(pidfile).unwrap();
    }
}

#[test]
fn writer_runs_its_own_check_before_a_downstream_reviewer_can_release_it() {
    for (exit, expected, reviewer_ready) in [(23, "failed", false), (0, "needs_verification", true)] {
        let dir = tempfile::tempdir().unwrap();
        let db = dir.path().join("state.db");
        let response = dir.path().join("response");
        let dag = dir.path().join("dag.json");
        std::fs::write(&response, "Completed.").unwrap();
        std::fs::write(&dag, serde_json::json!([
            {"id":"write","role":"implementer","verify_command":format!("exit {exit}")},
            {"id":"check","role":"verifier","deps":["write"]}
        ]).to_string()).unwrap();
        let cli = || {
            let mut cmd = Command::new(env!("CARGO_BIN_EXE_synod"));
            cmd.arg("--db").arg(&db);
            cmd
        };
        assert!(cli().args(["init", "--goal", "inline and reviewer checks", "--repo"])
            .arg(dir.path()).args(["--runner", "manual", "--dag-file"]).arg(dag).output().unwrap().status.success());
        assert!(cli().args(["run", "--step", "write", "--handoff-file"]).arg(response).output().unwrap().status.success());
        let run = SqliteStore::open(db).unwrap().latest_run().unwrap().unwrap();
        let writer = run.step("write").unwrap();
        assert_eq!(writer.last_verifier_exit_code, Some(exit));
        assert_eq!(serde_json::to_value(&writer.status).unwrap()["state"], expected);
        assert_eq!(run.step("check").unwrap().status == StepStatus::Ready, reviewer_ready);
    }
}
