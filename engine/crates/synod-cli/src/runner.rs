use std::env;
use std::fs;
use std::io::{self, BufRead, Write};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::Instant;

use serde::{Deserialize, Serialize};
use synod_core::{RoleKind, StepNode};
use tempfile::NamedTempFile;
use thiserror::Error;
use uuid::Uuid;

pub type Result<T> = std::result::Result<T, RunnerError>;

#[derive(Debug, Error)]
pub enum RunnerError {
    #[error("i/o error: {0}")]
    Io(#[from] io::Error),

    #[error("git command `{command}` failed: {stderr}")]
    GitFailed { command: String, stderr: String },

    #[error("codex execution failed (exit {exit_code:?}): {stderr}")]
    CodexFailed {
        exit_code: Option<i32>,
        stderr: String,
    },

    #[error("manual handoff aborted: {0}")]
    ManualHandoffAborted(String),

    #[error("json error: {0}")]
    Json(#[from] serde_json::Error),
}

/// Captured repository state before a write-capable step executes.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct GitSnapshot {
    pub is_git_repo: bool,
    pub head_commit: Option<String>,
    pub stash_commit: Option<String>,
    pub ref_name: Option<String>,
    pub pre_existing_untracked: Vec<String>,
}

/// Result of a deterministic shell verification command.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ShellCheckResult {
    pub command: String,
    pub exit_code: i32,
    pub stdout: String,
    pub stderr: String,
    pub duration_ms: u128,
}

impl ShellCheckResult {
    pub fn combined_log(&self) -> String {
        let mut out = String::new();
        if !self.stdout.trim().is_empty() {
            out.push_str("=== STDOUT ===\n");
            out.push_str(self.stdout.trim_end());
            out.push('\n');
        }
        if !self.stderr.trim().is_empty() {
            out.push_str("=== STDERR ===\n");
            out.push_str(self.stderr.trim_end());
            out.push('\n');
        }
        if out.is_empty() {
            out.push_str("(no output)\n");
        }
        out
    }
}

/// Output returned by a Codex CLI or Manual Handoff turn.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RunnerOutput {
    pub text: String,
    pub session_id: Option<String>,
    pub raw_events: Vec<String>,
}

/// Configuration for invoking the Codex CLI binary.
#[derive(Debug, Clone)]
pub struct CodexConfig {
    pub binary: PathBuf,
}

impl Default for CodexConfig {
    fn default() -> Self {
        let bin = env::var("SYNOD_CODEX_BIN").unwrap_or_else(|_| "codex".to_string());
        Self {
            binary: PathBuf::from(bin),
        }
    }
}

/// Creates a reversible snapshot of the repository before running an Implementer or UI Bot.
pub fn create_git_snapshot(repo_path: &Path, label: &str) -> Result<GitSnapshot> {
    if !is_git_repo(repo_path) {
        return Ok(GitSnapshot {
            is_git_repo: false,
            head_commit: None,
            stash_commit: None,
            ref_name: None,
            pre_existing_untracked: Vec::new(),
        });
    }

    let head_commit = git_rev_parse_head(repo_path)?;
    let pre_existing_untracked = list_untracked_files(repo_path)?;

    let stash_out = Command::new("git")
        .arg("-C")
        .arg(repo_path)
        .args(["stash", "create", label])
        .output()?;

    if !stash_out.status.success() {
        return Err(RunnerError::GitFailed {
            command: "git stash create".into(),
            stderr: String::from_utf8_lossy(&stash_out.stderr).into_owned(),
        });
    }

    let stash_sha = String::from_utf8_lossy(&stash_out.stdout)
        .trim()
        .to_string();
    let (stash_commit, ref_name) = if stash_sha.is_empty() {
        (None, None)
    } else {
        let ref_path = format!("refs/synod/snapshots/{}", Uuid::new_v4());
        let update = Command::new("git")
            .arg("-C")
            .arg(repo_path)
            .args(["update-ref", &ref_path, &stash_sha])
            .output()?;
        if update.status.success() {
            (Some(stash_sha), Some(ref_path))
        } else {
            (Some(stash_sha), None)
        }
    };

    Ok(GitSnapshot {
        is_git_repo: true,
        head_commit,
        stash_commit,
        ref_name,
        pre_existing_untracked,
    })
}

/// Captures the real verbatim `git diff` produced since `snapshot` (or against `HEAD`).
pub fn capture_git_diff(repo_path: &Path, snapshot: Option<&GitSnapshot>) -> Result<String> {
    if !is_git_repo(repo_path) {
        return Ok(String::new());
    }

    let base_ref = snapshot
        .and_then(|s| s.stash_commit.as_deref().or(s.head_commit.as_deref()))
        .map(str::to_string)
        .or_else(|| git_rev_parse_head(repo_path).ok().flatten());

    let mut cmd = Command::new("git");
    cmd.arg("-C").arg(repo_path).arg("diff");
    if let Some(base) = &base_ref {
        cmd.arg(base);
    }

    let output = cmd.output()?;
    if !output.status.success() {
        return Err(RunnerError::GitFailed {
            command: "git diff".into(),
            stderr: String::from_utf8_lossy(&output.stderr).into_owned(),
        });
    }

    let mut diff = String::from_utf8_lossy(&output.stdout).into_owned();

    // Include newly created untracked files so the Verifier can inspect new files too.
    let current_untracked = list_untracked_files(repo_path)?;
    let pre_existing: std::collections::HashSet<&str> = snapshot
        .map(|s| s.pre_existing_untracked.iter().map(String::as_str).collect())
        .unwrap_or_default();

    for file in current_untracked {
        if !pre_existing.contains(file.as_str()) {
            let new_file_diff = Command::new("git")
                .arg("-C")
                .arg(repo_path)
                .args(["diff", "--no-index", "/dev/null", &file])
                .output()?;
            // `git diff --no-index` returns exit code 1 when files differ.
            if !new_file_diff.stdout.is_empty() {
                if !diff.is_empty() && !diff.ends_with('\n') {
                    diff.push('\n');
                }
                diff.push_str(&String::from_utf8_lossy(&new_file_diff.stdout));
            }
        }
    }

    Ok(diff)
}

/// Rolls the repository back to a previously captured `GitSnapshot`.
pub fn rollback_git_snapshot(repo_path: &Path, snapshot: &GitSnapshot) -> Result<()> {
    if !snapshot.is_git_repo {
        return Ok(());
    }

    // Remove untracked files created after the snapshot was taken.
    let pre_existing: std::collections::HashSet<&str> = snapshot
        .pre_existing_untracked
        .iter()
        .map(String::as_str)
        .collect();
    for file in list_untracked_files(repo_path)? {
        if !pre_existing.contains(file.as_str()) {
            let full_path = repo_path.join(&file);
            if full_path.exists() {
                fs::remove_file(full_path)?;
            }
        }
    }

    if let Some(head) = &snapshot.head_commit {
        let reset = Command::new("git")
            .arg("-C")
            .arg(repo_path)
            .args(["reset", "--hard", head])
            .output()?;
        if !reset.status.success() {
            return Err(RunnerError::GitFailed {
                command: format!("git reset --hard {head}"),
                stderr: String::from_utf8_lossy(&reset.stderr).into_owned(),
            });
        }
    }

    if let Some(stash_sha) = &snapshot.stash_commit {
        let apply = Command::new("git")
            .arg("-C")
            .arg(repo_path)
            .args(["stash", "apply", "--index", stash_sha])
            .output()?;
        if !apply.status.success() {
            return Err(RunnerError::GitFailed {
                command: format!("git stash apply --index {stash_sha}"),
                stderr: String::from_utf8_lossy(&apply.stderr).into_owned(),
            });
        }
    }

    Ok(())
}

/// Runs a deterministic shell verification command inside `repo_path`.
pub fn run_shell_verify(repo_path: &Path, command: &str) -> Result<ShellCheckResult> {
    let start = Instant::now();
    let output = Command::new("sh")
        .arg("-c")
        .arg(command)
        .current_dir(repo_path)
        .env("NO_COLOR", "1")
        .env("CI", "1")
        .output()?;
    let duration_ms = start.elapsed().as_millis();

    Ok(ShellCheckResult {
        command: command.to_string(),
        exit_code: output.status.code().unwrap_or(-1),
        stdout: String::from_utf8_lossy(&output.stdout).into_owned(),
        stderr: String::from_utf8_lossy(&output.stderr).into_owned(),
        duration_ms,
    })
}

fn codex_sandbox_mode(role: &RoleKind) -> &'static str {
    if role.is_read_only() {
        "read-only"
    } else {
        "workspace-write"
    }
}

/// Builds CLI arguments for `codex exec` / `codex exec resume`, ensuring
/// resumed sessions preserve the role's sandbox permissions.
pub fn build_codex_args(
    repo_path: &Path,
    role: &RoleKind,
    model: Option<&str>,
    session_id: Option<&str>,
    last_msg_path: &Path,
) -> Vec<std::ffi::OsString> {
    let sandbox = codex_sandbox_mode(role);
    let mut args: Vec<std::ffi::OsString> = vec![
        "exec".into(),
        "-C".into(),
        repo_path.as_os_str().to_os_string(),
        "--sandbox".into(),
        sandbox.into(),
    ];

    if let Some(sid) = session_id {
        args.extend([
            "resume".into(),
            "--json".into(),
            "-o".into(),
            last_msg_path.as_os_str().to_os_string(),
            "--skip-git-repo-check".into(),
            "-c".into(),
            format!("sandbox_mode=\"{sandbox}\"").into(),
        ]);
        if let Some(m) = model {
            args.extend(["-m".into(), m.into()]);
        }
        args.extend([sid.into(), "-".into()]);
    } else {
        args.extend([
            "--json".into(),
            "-o".into(),
            last_msg_path.as_os_str().to_os_string(),
            "--skip-git-repo-check".into(),
        ]);
        if let Some(m) = model {
            args.extend(["-m".into(), m.into()]);
        }
        args.push("-".into());
    }

    args
}

/// Executes a turn via `codex exec` or `codex exec resume` with role-appropriate sandboxing.
pub fn run_codex_turn(
    config: &CodexConfig,
    repo_path: &Path,
    role: &RoleKind,
    model: Option<&str>,
    session_id: Option<&str>,
    prompt: &str,
) -> Result<RunnerOutput> {
    let last_msg_file = NamedTempFile::new()?;
    let last_msg_path = last_msg_file.path().to_path_buf();

    let args = build_codex_args(repo_path, role, model, session_id, &last_msg_path);
    let mut cmd = Command::new(&config.binary);
    cmd.current_dir(repo_path)
        .args(args)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());

    let mut child = cmd.spawn()?;
    if let Some(mut stdin) = child.stdin.take() {
        stdin.write_all(prompt.as_bytes())?;
    }

    let output = child.wait_with_output()?;
    let stdout_str = String::from_utf8_lossy(&output.stdout).into_owned();
    let stderr_str = String::from_utf8_lossy(&output.stderr).into_owned();

    if !output.status.success() {
        return Err(RunnerError::CodexFailed {
            exit_code: output.status.code(),
            stderr: if stderr_str.trim().is_empty() {
                stdout_str
            } else {
                stderr_str
            },
        });
    }

    let (parsed_session_id, raw_events) = parse_codex_jsonl(&stdout_str);
    let last_message = fs::read_to_string(&last_msg_path).unwrap_or_default();
    let text = if !last_message.trim().is_empty() {
        last_message.trim().to_string()
    } else {
        extract_fallback_message(&raw_events).unwrap_or_else(|| stdout_str.trim().to_string())
    };

    Ok(RunnerOutput {
        text,
        session_id: parsed_session_id.or_else(|| session_id.map(str::to_string)),
        raw_events,
    })
}

/// Runs a Manual Handoff turn (paste-back from Antigravity / browser model, or from a file).
pub fn run_manual_handoff(
    step: &StepNode,
    prompt: &str,
    handoff_file: Option<&Path>,
    inline_response: Option<&str>,
) -> Result<RunnerOutput> {
    if let Some(resp) = inline_response {
        return Ok(RunnerOutput {
            text: resp.trim().to_string(),
            session_id: step.session_id.clone(),
            raw_events: Vec::new(),
        });
    }

    if let Some(path) = handoff_file {
        let text = fs::read_to_string(path)?;
        if text.trim().is_empty() {
            return Err(RunnerError::ManualHandoffAborted(format!(
                "handoff response file '{}' is empty",
                path.display()
            )));
        }
        return Ok(RunnerOutput {
            text: text.trim().to_string(),
            session_id: step.session_id.clone(),
            raw_events: Vec::new(),
        });
    }

    println!("\n========== SYNOD MANUAL HANDOFF: `{}` ({}) ==========", step.id, step.role);
    println!("{prompt}");
    println!("========== END PROMPT ==========");
    println!("Paste response below. End with a line containing `<<<END_SYNOD>>>` (or Ctrl-D):");

    let stdin = io::stdin();
    let mut lines = Vec::new();
    for line in stdin.lock().lines() {
        let line = line?;
        if line.trim() == "<<<END_SYNOD>>>" {
            break;
        }
        lines.push(line);
    }

    let text = lines.join("\n").trim().to_string();
    if text.is_empty() {
        return Err(RunnerError::ManualHandoffAborted(
            "no response text provided".into(),
        ));
    }

    Ok(RunnerOutput {
        text,
        session_id: step.session_id.clone(),
        raw_events: Vec::new(),
    })
}

/// Parses a Verifier bot's textual verdict (`VERDICT: PASS` vs `VERDICT: FAIL`).
pub fn parse_verifier_verdict(text: &str) -> bool {
    for line in text.lines().rev() {
        let upper = line.trim().to_ascii_uppercase();
        if upper.starts_with("VERDICT:") {
            let rest = upper.trim_start_matches("VERDICT:").trim();
            if rest.starts_with("FAIL") || rest.starts_with("REJECT") || rest.starts_with("NO") {
                return false;
            }
            if rest.starts_with("PASS") || rest.starts_with("APPROVE") || rest.starts_with("YES") {
                return true;
            }
        }
    }
    true
}

fn is_git_repo(repo_path: &Path) -> bool {
    Command::new("git")
        .arg("-C")
        .arg(repo_path)
        .args(["rev-parse", "--is-inside-work-tree"])
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status()
        .is_ok_and(|s| s.success())
}

fn git_rev_parse_head(repo_path: &Path) -> Result<Option<String>> {
    let out = Command::new("git")
        .arg("-C")
        .arg(repo_path)
        .args(["rev-parse", "--verify", "HEAD"])
        .output()?;
    if out.status.success() {
        Ok(Some(
            String::from_utf8_lossy(&out.stdout).trim().to_string(),
        ))
    } else {
        Ok(None)
    }
}

fn list_untracked_files(repo_path: &Path) -> Result<Vec<String>> {
    let out = Command::new("git")
        .arg("-C")
        .arg(repo_path)
        .args(["ls-files", "--others", "--exclude-standard"])
        .output()?;
    if !out.status.success() {
        return Err(RunnerError::GitFailed {
            command: "git ls-files".into(),
            stderr: String::from_utf8_lossy(&out.stderr).into_owned(),
        });
    }
    Ok(String::from_utf8_lossy(&out.stdout)
        .lines()
        .map(str::trim)
        .filter(|l| !l.is_empty())
        .map(str::to_string)
        .collect())
}

fn parse_codex_jsonl(stdout: &str) -> (Option<String>, Vec<String>) {
    let mut session_id = None;
    let mut events = Vec::new();
    for line in stdout.lines().map(str::trim).filter(|l| !l.is_empty()) {
        events.push(line.to_string());
        if session_id.is_none()
            && let Ok(val) = serde_json::from_str::<serde_json::Value>(line)
        {
            if let Some(tid) = val.get("thread_id").and_then(|v| v.as_str()) {
                session_id = Some(tid.to_string());
            } else if let Some(sid) = val.get("session_id").and_then(|v| v.as_str()) {
                session_id = Some(sid.to_string());
            }
        }
    }
    (session_id, events)
}

fn extract_fallback_message(events: &[String]) -> Option<String> {
    for raw in events.iter().rev() {
        if let Ok(val) = serde_json::from_str::<serde_json::Value>(raw)
            && let Some(msg) = val
                .get("item")
                .and_then(|i| i.get("text"))
                .and_then(|t| t.as_str())
        {
            return Some(msg.to_string());
        }
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::os::unix::fs::PermissionsExt;
    use tempfile::tempdir;

    fn init_git_repo(dir: &Path) {
        for args in [
            vec!["init"],
            vec!["config", "user.email", "test@synod.local"],
            vec!["config", "user.name", "Synod Test"],
        ] {
            let st = Command::new("git")
                .arg("-C")
                .arg(dir)
                .args(args)
                .status()
                .unwrap();
            assert!(st.success());
        }
        fs::write(dir.join("lib.rs"), "pub fn x() -> i32 { 1 }\n").unwrap();
        let add = Command::new("git")
            .arg("-C")
            .arg(dir)
            .args(["add", "."])
            .status()
            .unwrap();
        assert!(add.success());
        let commit = Command::new("git")
            .arg("-C")
            .arg(dir)
            .args(["commit", "-m", "init"])
            .status()
            .unwrap();
        assert!(commit.success());
    }

    #[test]
    fn git_snapshot_diff_and_rollback_work_cleanly() {
        let dir = tempdir().unwrap();
        init_git_repo(dir.path());

        let snap = create_git_snapshot(dir.path(), "before-impl").unwrap();
        assert!(snap.is_git_repo);
        assert!(snap.head_commit.is_some());

        // Simulate bad edit + new untracked file
        fs::write(dir.path().join("lib.rs"), "pub fn x() -> i32 { 999 }\n").unwrap();
        fs::write(dir.path().join("extra.rs"), "pub fn y() {}\n").unwrap();

        let diff = capture_git_diff(dir.path(), Some(&snap)).unwrap();
        assert!(diff.contains("+pub fn x() -> i32 { 999 }"));
        assert!(diff.contains("extra.rs"));

        rollback_git_snapshot(dir.path(), &snap).unwrap();
        assert_eq!(
            fs::read_to_string(dir.path().join("lib.rs")).unwrap(),
            "pub fn x() -> i32 { 1 }\n"
        );
        assert!(!dir.path().join("extra.rs").exists());
    }

    #[test]
    fn shell_verify_captures_real_exit_code() {
        let dir = tempdir().unwrap();
        let ok = run_shell_verify(dir.path(), "echo hello && true").unwrap();
        assert_eq!(ok.exit_code, 0);
        assert!(ok.stdout.contains("hello"));

        let fail = run_shell_verify(dir.path(), "echo boom >&2 && exit 42").unwrap();
        assert_eq!(fail.exit_code, 42);
        assert!(fail.stderr.contains("boom"));
    }

    #[test]
    fn shell_verify_sets_no_color_and_ci() {
        let dir = tempdir().unwrap();
        let res = run_shell_verify(dir.path(), "echo NO_COLOR=$NO_COLOR CI=$CI").unwrap();
        assert_eq!(res.exit_code, 0);
        assert!(res.stdout.contains("NO_COLOR=1"));
        assert!(res.stdout.contains("CI=1"));
    }

    #[test]
    fn codex_runner_invokes_exec_and_resume_with_expected_sandbox() {
        let dir = tempdir().unwrap();
        let args_log = dir.path().join("codex_args.log");
        let mock_bin = dir.path().join("mock-codex");

        let script = format!(
            r#"#!/usr/bin/env bash
set -euo pipefail
echo "$@" >> "{}"
out_file=""
prev=""
for arg in "$@"; do
  if [ "$prev" = "-o" ]; then
    out_file="$arg"
  fi
  prev="$arg"
done
cat >/dev/null
if [ -n "$out_file" ]; then
  echo "Mock output for run" > "$out_file"
fi
echo '{{"type":"thread.started","thread_id":"thread-abc-123"}}'
"#,
            args_log.display()
        );
        fs::write(&mock_bin, script).unwrap();
        fs::set_permissions(&mock_bin, fs::Permissions::from_mode(0o755)).unwrap();

        let cfg = CodexConfig { binary: mock_bin };
        let res1 = run_codex_turn(
            &cfg,
            dir.path(),
            &RoleKind::Planner,
            Some("gpt-5.4"),
            None,
            "Plan it",
        )
        .unwrap();
        assert_eq!(res1.session_id.as_deref(), Some("thread-abc-123"));
        assert_eq!(res1.text, "Mock output for run");

        let res2 = run_codex_turn(
            &cfg,
            dir.path(),
            &RoleKind::Implementer,
            Some("gpt-5.4"),
            res1.session_id.as_deref(),
            "Resume it",
        )
        .unwrap();
        assert_eq!(res2.session_id.as_deref(), Some("thread-abc-123"));

        let logged = fs::read_to_string(args_log).unwrap();
        let lines: Vec<&str> = logged.lines().collect();
        assert_eq!(lines.len(), 2);
        assert!(lines[0].contains("--sandbox read-only"));
        assert!(lines[1].contains("--sandbox workspace-write"));
        assert!(lines[1].contains(" resume "));
        assert!(lines[1].contains("thread-abc-123"));
    }

    #[test]
    fn codex_args_builder_keeps_writable_sandbox_on_resumed_implementer() {
        let repo = Path::new("/tmp/repo");
        let out = Path::new("/tmp/out.txt");

        let impl_resumed: Vec<String> = build_codex_args(
            repo,
            &RoleKind::Implementer,
            Some("gpt-5.4"),
            Some("sess-123"),
            out,
        )
        .into_iter()
        .map(|s| s.to_string_lossy().into_owned())
        .collect();

        let resume_pos = impl_resumed.iter().position(|a| a == "resume").unwrap();
        let sandbox_pos = impl_resumed.iter().position(|a| a == "--sandbox").unwrap();
        assert!(sandbox_pos < resume_pos);
        assert_eq!(impl_resumed[sandbox_pos + 1], "workspace-write");
        assert!(impl_resumed.contains(&"sandbox_mode=\"workspace-write\"".to_string()));
        assert!(impl_resumed.contains(&"sess-123".to_string()));

        let verifier_resumed: Vec<String> = build_codex_args(
            repo,
            &RoleKind::Verifier,
            Some("gpt-5.4"),
            Some("sess-456"),
            out,
        )
        .into_iter()
        .map(|s| s.to_string_lossy().into_owned())
        .collect();

        let v_sandbox_pos = verifier_resumed.iter().position(|a| a == "--sandbox").unwrap();
        assert_eq!(verifier_resumed[v_sandbox_pos + 1], "read-only");
        assert!(verifier_resumed.contains(&"sandbox_mode=\"read-only\"".to_string()));
    }

    #[test]
    fn manual_handoff_reads_file_and_parses_verdict() {
        let dir = tempdir().unwrap();
        let resp_path = dir.path().join("resp.txt");
        fs::write(&resp_path, "Checked diff.\nVERDICT: FAIL").unwrap();

        let step = StepNode::new(
            "verify",
            "Verify",
            RoleKind::Verifier,
            synod_core::RunnerKind::ManualHandoff,
            "Verify",
        );
        let out = run_manual_handoff(&step, "prompt", Some(&resp_path), None).unwrap();
        assert!(!parse_verifier_verdict(&out.text));
    }
}
