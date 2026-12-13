use std::process::Command;
use synod_core::{SqliteStore, StepStatus, WorkflowEngine};

fn cli(dir: &std::path::Path) -> Command {
    let mut cmd = Command::new(env!("CARGO_BIN_EXE_synod"));
    cmd.current_dir(dir).arg("--db").arg(dir.join("state.db"));
    cmd
}

#[test]
fn recover_after_owner_exit_is_idempotent_and_respects_live_locks() {
    for command in ["recover", "status", "runs", "fix"] {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        assert!(cli(root).args(["init","--goal","interrupt"]).output().unwrap().status.success());
        let mut store = SqliteStore::open(root.join("state.db")).unwrap();
        let mut engine = WorkflowEngine::from_existing(store.latest_run().unwrap().unwrap()).unwrap();
        engine.start_step("plan", None).unwrap();
        store.save_run(engine.run()).unwrap();
        let lock_dir = root.join("state.db.locks");
        std::fs::create_dir_all(&lock_dir).unwrap();
        let lock = std::fs::File::create(lock_dir.join(&engine.run().id)).unwrap();
        lock.try_lock().unwrap();
        assert!(!cli(root).arg("recover").output().unwrap().status.success());
        assert!(cli(root).arg("status").output().unwrap().status.success());
        assert!(store.latest_run().unwrap().unwrap().steps[0].status.is_running());
        drop(lock);
        let mut cmd = cli(root);
        cmd.args([command, "--json"]);
        if command == "fix" { cmd.args(["plan", "--reason","reviewed"]); }
        let out = cmd.output().unwrap();
        assert!(out.status.success(), "{command}: {}", String::from_utf8_lossy(&out.stderr));
        let saved = store.latest_run().unwrap().unwrap();
        if command == "fix" {
            assert_eq!(saved.steps[0].status, StepStatus::Ready);
        } else {
            assert!(matches!(&saved.steps[0].status, StepStatus::Failed(reason) if reason.contains("interrupt")));
        }
        let second = cli(root).args(["recover","--json"]).output().unwrap();
        assert!(second.status.success());
        assert_eq!(store.latest_run().unwrap().unwrap().updated_at, saved.updated_at);
    }
}

#[test]
fn home_and_blank_workspaces() {
    let tmp = tempfile::tempdir().unwrap();
    let path = tmp.path();
    std::fs::create_dir(path.join("repo")).unwrap();
    let run = |repo: &str| cli(path).env("HOME",path).args(["init","--goal","test","--repo",repo,"--json"]).output().unwrap();
    assert!(run("~/repo").status.success());
    assert!(!run("   ").status.success());
}

#[test]
fn auto_reports_incomplete_execution_and_does_not_exceed_budget() {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path();
    std::fs::write(root.join("reply"), "plan").unwrap();
    assert!(cli(root).args(["init","--goal","budget","--runner","manual"]).output().unwrap().status.success());
    let out = cli(root).args(["run","--auto","--max-turns","1","--handoff-file","reply","--json"]).output().unwrap();
    assert_eq!(out.status.code(), Some(1));
    let run: synod_core::WorkflowRun = serde_json::from_slice(&out.stdout).unwrap();
    assert_eq!(run.turns.len(), 1);
    assert!(run.steps[0].status.is_approved());
}

#[test]
fn forced_exit_during_manual_input_releases_ownership() {
    use std::io::{BufRead,BufReader};
    use std::process::Stdio;
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path();
    assert!(cli(root).args(["init","--goal","kill","--runner","manual"]).output().unwrap().status.success());
    let mut owner = cli(root).args(["run","--stream-json"]).stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::null()).spawn().unwrap();
    let mut reader = BufReader::new(owner.stdout.take().unwrap());
    let mut line = String::new();
    reader.read_line(&mut line).unwrap();
    assert!(line.contains("step_started"));
    owner.kill().unwrap();
    owner.wait().unwrap();
    assert!(cli(root).arg("recover").output().unwrap().status.success());
    let run = SqliteStore::open(root.join("state.db")).unwrap().latest_run().unwrap().unwrap();
    assert!(matches!(run.steps[0].status,StepStatus::Failed(_)));
}

#[cfg(unix)]
#[test]
fn sigterm_during_git_probe_interrupts_the_group() {
    use std::os::unix::fs::PermissionsExt;
    use std::time::{Duration,Instant};
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path();
    let git = root.join("git");
    std::fs::write(&git,"#!/bin/sh\necho $$ > git.pid\nexec /bin/sleep 10\n").unwrap();
    std::fs::set_permissions(&git, std::fs::Permissions::from_mode(0o700)).unwrap();
    std::fs::write(root.join("dag.json"),r#"[{"id":"write","role":"implementer"}]"#).unwrap();
    assert!(cli(root).args(["init","--goal","git","--dag-file","dag.json"]).output().unwrap().status.success());
    let mut owner = cli(root).env("PATH",root).arg("run").spawn().unwrap();
    let start = Instant::now();
    let pid:i32 = loop {
        if let Some(pid) = std::fs::read_to_string(root.join("git.pid")).ok().and_then(|s| s.trim().parse().ok()) {break pid;}
        assert!(start.elapsed() < Duration::from_secs(5));
        std::thread::sleep(Duration::from_millis(10));
    };
    unsafe { libc::kill(owner.id() as i32, libc::SIGTERM); }
    assert!(!owner.wait().unwrap().success());
    assert!(start.elapsed() < Duration::from_secs(5));
    assert_eq!(unsafe {libc::kill(pid,0)},-1);
}

#[cfg(target_os="linux")]
#[test]
fn killed_owner_stops_runner_descendants() {
    use std::os::unix::fs::PermissionsExt;
    use std::time::{Duration,Instant};
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path();
    let runner = root.join("runner");
    std::fs::write(&runner,"#!/bin/sh\n(sleep 1; touch late-write) &\ntouch ready\nwait\n").unwrap();
    std::fs::set_permissions(&runner,std::fs::Permissions::from_mode(0o700)).unwrap();
    assert!(cli(root).args(["init","--goal","interrupt","--runner","claude"]).output().unwrap().status.success());
    let mut child=cli(root).arg("run").env("SYNOD_CLAUDE_BIN",&runner).spawn().unwrap();
    let start = Instant::now();
    while !root.join("ready").exists() {
        assert!(start.elapsed()<Duration::from_secs(5));
        std::thread::sleep(Duration::from_millis(10));
    }
    child.kill().unwrap();
    child.wait().unwrap();
    assert!(cli(root).arg("recover").output().unwrap().status.success());
    std::thread::sleep(Duration::from_millis(1200));
    assert!(!root.join("late-write").exists());
}
