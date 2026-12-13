#![cfg(unix)]
use std::os::unix::fs::PermissionsExt;
use std::process::Command;
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant};

use synod_core::{RoleKind, SqliteStore, StepStatus};

#[test]
fn auto_loop_combines_browser_handoff_and_codex_retry_until_approved() {
    let dir = tempfile::tempdir().unwrap();
    let repo = dir.path().join("repo");
    std::fs::create_dir_all(&repo).unwrap();

    // Initialize a git repository so snapshots and diffs work cleanly.
    for args in [
        vec!["init"],
        vec!["config", "user.email", "test@synod.local"],
        vec!["config", "user.name", "Synod Test"],
    ] {
        let st = Command::new("git")
            .arg("-C")
            .arg(&repo)
            .args(args)
            .status()
            .unwrap();
        assert!(st.success());
    }
    std::fs::write(repo.join("status.txt"), "initial\n").unwrap();
    assert!(
        Command::new("git")
            .arg("-C")
            .arg(&repo)
            .args(["add", "."])
            .status()
            .unwrap()
            .success()
    );
    assert!(
        Command::new("git")
            .arg("-C")
            .arg(&repo)
            .args(["commit", "-m", "initial commit"])
            .status()
            .unwrap()
            .success()
    );

    let db_path = dir.path().join("synod.db");
    let clipboard_file = dir.path().join("clipboard.txt");
    let attempt_counter = dir.path().join("impl_attempts.txt");
    let retry_prompt_log = dir.path().join("impl_retry_prompt.txt");
    let target_file = repo.join("status.txt");

    // Mock Codex binary:
    // - On implementer attempt 1: writes `buggy` to status.txt (verify fails)
    // - On implementer attempt 2: asserts prompt includes error log from attempt 1, writes `fixed`
    // - On verifier runs: always emits PASS
    let mock_codex = dir.path().join("mock-codex");
    let codex_script = format!(
        r#"#!/usr/bin/env bash
set -euo pipefail
out_file=""
prev=""
for arg in "$@"; do
  if [ "$prev" = "-o" ]; then
    out_file="$arg"
  fi
  prev="$arg"
done
PROMPT=$(cat)
if printf "%s" "$PROMPT" | grep -q "Role: implementer"; then
  count=0
  if [ -f "{counter}" ]; then
    count=$(cat "{counter}")
  fi
  count=$((count + 1))
  echo "$count" > "{counter}"
  if [ "$count" -eq 1 ]; then
    echo "buggy" > "{target}"
    msg="Applied attempt 1 (buggy)"
  else
    printf "%s" "$PROMPT" > "{retry_log}"
    echo "fixed" > "{target}"
    msg="Applied attempt 2 (fixed)"
  fi
else
  msg="Checked implementation\nVERDICT: PASS"
fi
if [ -n "$out_file" ]; then
  printf "%b\n" "$msg" > "$out_file"
fi
echo '{{"type":"thread.started","thread_id":"codex-sess-1"}}'
"#,
        counter = attempt_counter.display(),
        target = target_file.display(),
        retry_log = retry_prompt_log.display(),
    );
    std::fs::write(&mock_codex, codex_script).unwrap();
    std::fs::set_permissions(&mock_codex, std::fs::Permissions::from_mode(0o755)).unwrap();

    let synod_bin = env!("CARGO_BIN_EXE_synod");
    let verify_cmd = "grep -qx 'fixed' status.txt || (echo 'expected status.txt to equal fixed' >&2; exit 1)";

    let init_out = Command::new(synod_bin)
        .args([
            "--db",
            db_path.to_str().unwrap(),
            "init",
            "--goal",
            "Fix status file autonomously",
            "--repo",
            repo.to_str().unwrap(),
            "--runner",
            "codex",
            "--plan-runner",
            "clipboard",
            "--max-retries",
            "2",
            "--verify-cmd",
            verify_cmd,
        ])
        .output()
        .unwrap();
    assert!(
        init_out.status.success(),
        "init failed: {}",
        String::from_utf8_lossy(&init_out.stderr)
    );

    // Background responder simulates the user pasting the prompt into browser AI
    // and copying back the `SYNOD_REPLY:plan` response into `SYNOD_CLIPBOARD_FILE`.
    let clip_watch = clipboard_file.clone();
    let stop_flag = Arc::new(AtomicBool::new(false));
    let stop_clone = Arc::clone(&stop_flag);
    let saw_plan_prompt = Arc::new(AtomicBool::new(false));
    let saw_plan_prompt_clone = Arc::clone(&saw_plan_prompt);

    let watcher = std::thread::spawn(move || {
        let deadline = Instant::now() + Duration::from_secs(15);
        while !stop_clone.load(Ordering::Relaxed) && Instant::now() < deadline {
            if let Ok(contents) = std::fs::read_to_string(&clip_watch)
                && contents.contains("Start your response on line 1 with: SYNOD_REPLY:plan")
            {
                saw_plan_prompt_clone.store(true, Ordering::Relaxed);
                let reply = "SYNOD_REPLY:plan\n1. Update status.txt to say fixed\n2. Re-run verify";
                let tmp = clip_watch.with_extension("reply.tmp");
                std::fs::write(&tmp, reply).unwrap();
                std::fs::rename(&tmp, &clip_watch).unwrap();
                break;
            }
            std::thread::sleep(Duration::from_millis(50));
        }
    });

    let run_out = Command::new(synod_bin)
        .env("SYNOD_CLIPBOARD_FILE", &clipboard_file)
        .env("SYNOD_CLIPBOARD_TIMEOUT_SECS", "15")
        .env("SYNOD_CODEX_BIN", &mock_codex)
        .args([
            "--db",
            db_path.to_str().unwrap(),
            "run",
            "--auto",
            "--max-turns",
            "6",
            "--json",
        ])
        .output()
        .unwrap();

    stop_flag.store(true, Ordering::Relaxed);
    watcher.join().unwrap();

    assert!(
        run_out.status.success(),
        "run --auto failed: {}",
        String::from_utf8_lossy(&run_out.stderr)
    );
    assert!(
        saw_plan_prompt.load(Ordering::Relaxed),
        "browser_handoff never wrote outgoing plan prompt to SYNOD_CLIPBOARD_FILE"
    );

    let store = SqliteStore::open(&db_path).unwrap();
    let saved = store.latest_run().unwrap().unwrap();

    // All steps must reach Approved autonomously.
    let plan = saved.step("plan").unwrap();
    assert_eq!(plan.status, StepStatus::Approved);
    assert_eq!(
        plan.last_output.as_deref(),
        Some("1. Update status.txt to say fixed\n2. Re-run verify")
    );

    let implement = saved.step("implement").unwrap();
    assert_eq!(implement.status, StepStatus::Approved);
    assert_eq!(implement.retry_count, 1);
    assert_eq!(implement.revision, 2);

    let verify = saved.step("verify").unwrap();
    assert_eq!(verify.status, StepStatus::Approved);
    assert_eq!(verify.last_verifier_exit_code, Some(0));

    // Confirm attempt 2 prompt actually received the captured failure log from attempt 1.
    let retry_prompt = std::fs::read_to_string(&retry_prompt_log).unwrap();
    assert!(retry_prompt.contains("expected status.txt to equal fixed"));

    // Confirm turn count recorded: plan (1) + impl#1 (1) + verify#1 (1) + impl#2 (1) + verify#2 (1) = 5.
    assert_eq!(saved.turns.len(), 5);
}

#[test]
fn auto_loop_retries_on_verifier_reject_with_reason_and_stops_when_out_of_retries() {
    let dir = tempfile::tempdir().unwrap();
    let repo = dir.path().join("repo");
    std::fs::create_dir_all(&repo).unwrap();
    let db_path = dir.path().join("synod.db");
    let verify_calls_file = dir.path().join("verify_calls.txt");
    let impl_prompts_file = dir.path().join("impl_prompts.txt");

    let dag_file = dir.path().join("dag.json");
    std::fs::write(
        &dag_file,
        r#"[
            {"id": "implement", "role": "implementer", "runner": "codex", "max_retries": 1},
            {"id": "verify", "role": "verifier", "runner": "codex", "deps": ["implement"]}
        ]"#,
    )
    .unwrap();

    // Verifier always emits VERDICT: REJECT Missing edge case test (so retry 1 fires, then stops at human review).
    let mock_codex = dir.path().join("mock-codex");
    let script = format!(
        r#"#!/usr/bin/env bash
set -euo pipefail
out_file=""
prev=""
for arg in "$@"; do
  if [ "$prev" = "-o" ]; then
    out_file="$arg"
  fi
  prev="$arg"
done
PROMPT=$(cat)
if printf "%s" "$PROMPT" | grep -q "Role: verifier"; then
  count=0
  if [ -f "{vcalls}" ]; then count=$(cat "{vcalls}"); fi
  count=$((count + 1))
  echo "$count" > "{vcalls}"
  msg="Needs edge case test\nVERDICT: REJECT Missing edge case test"
else
  printf "%s\n---\n" "$PROMPT" >> "{iprompts}"
  msg="Implemented change"
fi
if [ -n "$out_file" ]; then
  printf "%b\n" "$msg" > "$out_file"
fi
echo '{{"type":"thread.started","thread_id":"codex-v-1"}}'
"#,
        vcalls = verify_calls_file.display(),
        iprompts = impl_prompts_file.display(),
    );
    std::fs::write(&mock_codex, script).unwrap();
    std::fs::set_permissions(&mock_codex, std::fs::Permissions::from_mode(0o755)).unwrap();

    let synod_bin = env!("CARGO_BIN_EXE_synod");
    assert!(
        Command::new(synod_bin)
            .args([
                "--db",
                db_path.to_str().unwrap(),
                "init",
                "--goal",
                "Test verifier REJECT loop",
                "--repo",
                repo.to_str().unwrap(),
                "--dag-file",
                dag_file.to_str().unwrap(),
            ])
            .status()
            .unwrap()
            .success()
    );

    let out = Command::new(synod_bin)
        .env("SYNOD_CODEX_BIN", &mock_codex)
        .args([
            "--db",
            db_path.to_str().unwrap(),
            "run",
            "--auto",
            "--max-turns",
            "6",
        ])
        .output()
        .unwrap();
    assert!(
        !out.status.success(),
        "expected --auto failure at the retry limit: {}",
        String::from_utf8_lossy(&out.stderr)
    );

    let store = SqliteStore::open(&db_path).unwrap();
    let saved = store.latest_run().unwrap().unwrap();
    let implement = saved.step("implement").unwrap();
    let verify = saved.step("verify").unwrap();

    assert_eq!(implement.retry_count, 1);
    assert!(matches!(implement.status, StepStatus::Blocked(_)));
    assert_eq!(implement.role, RoleKind::Implementer);
    assert_eq!(verify.status, StepStatus::Stale);

    // Retry prompt received the extracted rejection reason.
    let prompts = std::fs::read_to_string(&impl_prompts_file).unwrap();
    assert!(prompts.contains("Missing edge case test"));
    assert_eq!(std::fs::read_to_string(&verify_calls_file).unwrap().trim(), "2");
}

#[test]
fn hung_wayland_reader_is_killed_and_step_is_recoverable() {
    let tmp = tempfile::tempdir().unwrap();
    let bin = tmp.path().join("bin");
    std::fs::create_dir(&bin).unwrap();
    for (name, script) in [("wl-copy", "#!/bin/sh\n/bin/cat >/dev/null"), ("wl-paste", "#!/bin/sh\nexec /bin/sleep 15")] {
        std::fs::write(bin.join(name), script).unwrap();
        std::fs::set_permissions(bin.join(name), std::fs::Permissions::from_mode(0o700)).unwrap();
    }
    let db = tmp.path().join("state.db");
    let cli = || {
        let mut cmd = Command::new(env!("CARGO_BIN_EXE_synod"));
        cmd.arg("--db").arg(&db);
        cmd
    };
    assert!(cli().args(["init", "--goal", "clipboard test", "--runner", "clipboard", "--repo"])
        .arg(tmp.path()).output().unwrap().status.success());
    let start = Instant::now();
    let run = cli().args(["run", "--stream-json"]).env("WAYLAND_DISPLAY", "fixture")
        .env_remove("SYNOD_CLIPBOARD_FILE").env("PATH", &bin).env("SYNOD_CLIPBOARD_TIMEOUT_SECS", "1")
        .output().unwrap();
    assert!(!run.status.success());
    assert!(start.elapsed() < Duration::from_secs(5));
    let saved = SqliteStore::open(&db).unwrap().latest_run().unwrap().unwrap();
    assert!(matches!(&saved.steps[0].status, StepStatus::Failed(msg) if msg.contains("timed out")));
}
