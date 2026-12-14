//! Separate CLI processes. Every control file and database lives outside the workspaces.
use std::fs;
use std::io::Write;
use std::path::Path;
use std::process::{Child, Command, Output, Stdio};
use std::time::{Duration, Instant};
use synod_core::{SqliteStore, StepStatus};

fn cli(root: &Path, db: &str) -> Command {
    let mut cmd = Command::new(env!("CARGO_BIN_EXE_synod"));
    cmd.current_dir(root).args(["--db", db]);
    cmd
}

struct Owned(Child);
impl Drop for Owned {
    fn drop(&mut self) {
        if self.0.try_wait().ok().flatten().is_none() {
            let _ = self.0.kill();
            let _ = self.0.wait();
        }
    }
}

fn until(mut ready: impl FnMut() -> bool) {
    let deadline = Instant::now() + Duration::from_secs(20);
    while !ready() {
        assert!(Instant::now() < deadline, "CLI readiness deadline");
        std::thread::sleep(Duration::from_millis(10));
    }
}

fn call(root: &Path, db: &str, args: &[&str]) -> Output {
    let mut child = Owned(
        cli(root, db)
            .args(args)
            .stdin(Stdio::null())
            .stdout(fs::File::create(root.join("out")).unwrap())
            .stderr(fs::File::create(root.join("err")).unwrap())
            .spawn()
            .unwrap(),
    );
    until(|| child.0.try_wait().unwrap().is_some());
    Output {
        status: child.0.wait().unwrap(),
        stdout: fs::read(root.join("out")).unwrap(),
        stderr: fs::read(root.join("err")).unwrap(),
    }
}

#[test]
fn competing_clis_reject_before_verification_and_reacquire_after_exit() {
    for forced in [false, true] {
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path();
        for name in ["X", "Y"] {
            fs::create_dir(root.join(name)).unwrap();
        }
        fs::write(
            root.join("dag.json"),
            r#"[{"id":"review","role":"verifier","verify_command":"echo launched > ../verified"}]"#,
        )
        .unwrap();
        fs::write(root.join("reply"), "VERDICT: PASS").unwrap();
        for (db, repo) in [("a.db", "X"), ("b.db", "X"), ("c.db", "Y")] {
            let mut args = vec![
                "init", "--goal", "test", "--runner", "manual", "--repo", repo,
            ];
            if db == "b.db" {
                args.extend(["--dag-file", "dag.json"]);
            }
            let init = call(root, db, &args);
            assert!(init.status.success(), "{init:?}");
        }
        let a = SqliteStore::open(root.join("a.db")).unwrap();
        let b = SqliteStore::open(root.join("b.db")).unwrap();
        let before = b.latest_run().unwrap().unwrap();
        assert_ne!(a.latest_run().unwrap().unwrap().id, before.id);
        let prompt = root.join("prompt");
        let mut owner = Owned(
            cli(root, "a.db")
                .args(["run", "--stream-json"])
                .stdin(Stdio::piped())
                .stdout(Stdio::null())
                .stderr(fs::File::create(&prompt).unwrap())
                .spawn()
                .unwrap(),
        );
        until(|| {
            assert!(owner.0.try_wait().unwrap().is_none());
            fs::read_to_string(&prompt)
                .unwrap()
                .contains("Paste response below")
        });
        assert!(
            a.latest_run().unwrap().unwrap().steps[0]
                .status
                .is_running()
        );
        let run = ["run", "--handoff-file", "reply", "--stream-json"];
        let busy = call(root, "b.db", &run);
        assert_eq!(busy.status.code(), Some(1));
        assert!(busy.stdout.is_empty());
        assert!(
            String::from_utf8_lossy(&busy.stderr).contains("workspace is already in use"),
            "{busy:?}"
        );
        assert!(!root.join("verified").exists());
        assert_eq!(
            serde_json::to_value(b.latest_run().unwrap().unwrap()).unwrap(),
            serde_json::to_value(before).unwrap()
        );
        for cmd in ["status", "runs"] {
            assert!(call(root, "a.db", &[cmd, "--json"]).status.success());
        }
        assert!(
            a.latest_run().unwrap().unwrap().steps[0]
                .status
                .is_running()
        );
        assert!(call(root, "c.db", &run).status.success());
        assert!(owner.0.try_wait().unwrap().is_none());
        if forced {
            owner.0.kill().unwrap();
        } else {
            owner
                .0
                .stdin
                .take()
                .unwrap()
                .write_all(b"answer\n<<<END_SYNOD>>>\n")
                .unwrap();
        }
        until(|| owner.0.try_wait().unwrap().is_some());
        assert_eq!(owner.0.wait().unwrap().success(), !forced);
        // No recovery or deletion of a lock file is required before B.
        let retry = call(root, "b.db", &run);
        assert!(retry.status.success(), "{retry:?}");
        assert!(root.join("verified").exists());
        assert_eq!(b.latest_run().unwrap().unwrap().turns.len(), 1);
        if forced {
            assert!(call(root, "a.db", &["recover"]).status.success());
            assert!(matches!(
                a.latest_run().unwrap().unwrap().steps[0].status,
                StepStatus::Failed(_)
            ));
        }
        for name in ["X", "Y"] {
            assert_eq!(root.join(name).read_dir().unwrap().count(), 0);
        }
    }
}
