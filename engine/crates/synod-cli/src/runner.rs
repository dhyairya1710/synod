use std::env;
use std::fs;
use std::io::{self, BufRead, Write};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::Instant;

use serde::{Deserialize, Serialize};
use synod_core::{RoleKind, StepNode, StreamKind};
use tempfile::NamedTempFile;
use thiserror::Error;
use uuid::Uuid;

pub type Result<T> = std::result::Result<T, RunnerError>;
pub type ChunkCallback<'a> = &'a mut dyn FnMut(StreamKind, &str);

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

    #[error("claude execution failed (exit {exit_code:?}): {stderr}")]
    ClaudeFailed {
        exit_code: Option<i32>,
        stderr: String,
    },

    #[error("manual handoff aborted: {0}")]
    ManualHandoffAborted(String),

    #[error("browser clipboard handoff failed: {0}")]
    BrowserHandoffFailed(String),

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

/// Configuration for invoking the Claude Code CLI binary.
#[derive(Debug, Clone)]
pub struct ClaudeConfig {
    pub binary: PathBuf,
}

impl Default for ClaudeConfig {
    fn default() -> Self {
        let bin = env::var("SYNOD_CLAUDE_BIN").unwrap_or_else(|_| "claude".to_string());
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

fn read_stream_lines<R: io::Read>(
    reader: R,
    stream: StreamKind,
    tx: std::sync::mpsc::Sender<(StreamKind, String)>,
) {
    let mut buf_reader = io::BufReader::new(reader);
    let mut raw = Vec::new();
    loop {
        raw.clear();
        match buf_reader.read_until(b'\n', &mut raw) {
            Ok(0) | Err(_) => break,
            Ok(_) => {
                let line = String::from_utf8_lossy(&raw).into_owned();
                let _ = tx.send((stream, line));
            }
        }
    }
}

fn spawn_and_stream(
    mut cmd: Command,
    stdin_bytes: Option<&[u8]>,
    mut on_chunk: Option<ChunkCallback<'_>>,
) -> Result<(std::process::ExitStatus, String, String)> {
    cmd.stdin(if stdin_bytes.is_some() {
        Stdio::piped()
    } else {
        Stdio::null()
    })
    .stdout(Stdio::piped())
    .stderr(Stdio::piped());

    let mut child = cmd.spawn()?;
    if let Some(bytes) = stdin_bytes
        && let Some(mut stdin) = child.stdin.take()
    {
        stdin.write_all(bytes)?;
    }

    let stdout = child.stdout.take();
    let stderr = child.stderr.take();
    let (tx, rx) = std::sync::mpsc::channel::<(StreamKind, String)>();

    std::thread::scope(|scope| {
        if let Some(out) = stdout {
            let tx_out = tx.clone();
            scope.spawn(move || read_stream_lines(out, StreamKind::Stdout, tx_out));
        }
        if let Some(err) = stderr {
            let tx_err = tx.clone();
            scope.spawn(move || read_stream_lines(err, StreamKind::Stderr, tx_err));
        }
        drop(tx);

        let mut stdout_buf = String::new();
        let mut stderr_buf = String::new();
        while let Ok((stream, line)) = rx.recv() {
            match stream {
                StreamKind::Stdout => stdout_buf.push_str(&line),
                StreamKind::Stderr => stderr_buf.push_str(&line),
            }
            if let Some(cb) = on_chunk.as_deref_mut() {
                cb(stream, line.trim_end_matches(['\r', '\n']));
            }
        }

        let status = child.wait()?;
        Ok((status, stdout_buf, stderr_buf))
    })
}

/// Runs a deterministic shell verification command inside `repo_path`.
pub fn run_shell_verify(
    repo_path: &Path,
    command: &str,
    on_chunk: Option<ChunkCallback<'_>>,
) -> Result<ShellCheckResult> {
    let start = Instant::now();
    let mut cmd = Command::new("sh");
    cmd.arg("-c")
        .arg(command)
        .current_dir(repo_path)
        .env("NO_COLOR", "1")
        .env("CI", "1");

    let (status, stdout, stderr) = spawn_and_stream(cmd, None, on_chunk)?;
    let duration_ms = start.elapsed().as_millis();

    Ok(ShellCheckResult {
        command: command.to_string(),
        exit_code: status.code().unwrap_or(-1),
        stdout,
        stderr,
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
    on_chunk: Option<ChunkCallback<'_>>,
) -> Result<RunnerOutput> {
    let last_msg_file = NamedTempFile::new()?;
    let last_msg_path = last_msg_file.path().to_path_buf();

    let args = build_codex_args(repo_path, role, model, session_id, &last_msg_path);
    let mut cmd = Command::new(&config.binary);
    cmd.current_dir(repo_path).args(args);

    let (status, stdout_str, stderr_str) =
        spawn_and_stream(cmd, Some(prompt.as_bytes()), on_chunk)?;

    if !status.success() {
        return Err(RunnerError::CodexFailed {
            exit_code: status.code(),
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

/// Builds non-interactive CLI arguments for `claude -p`, enforcing role-appropriate
/// read-only vs. workspace-write permissions across both fresh and resumed sessions
/// without ever hanging on interactive prompts.
pub fn build_claude_args(
    role: &RoleKind,
    model: Option<&str>,
    session_id: Option<&str>,
    streaming: bool,
) -> Vec<std::ffi::OsString> {
    let mut args: Vec<std::ffi::OsString> = vec!["-p".into(), "--output-format".into()];
    if streaming {
        args.push("stream-json".into());
        args.push("--verbose".into());
    } else {
        args.push("json".into());
    }
    args.extend(["--permission-prompts".into(), "none".into()]);

    if role.is_read_only() {
        args.extend([
            "--permission-mode".into(),
            "dontAsk".into(),
            "--tools".into(),
            "Read,Glob,Grep".into(),
            "--allowedTools".into(),
            "Read,Glob,Grep".into(),
        ]);
    } else {
        args.extend([
            "--permission-mode".into(),
            "acceptEdits".into(),
            "--allowedTools".into(),
            "Read,Edit,Write,Glob,Grep,Bash".into(),
        ]);
    }

    if let Some(m) = model {
        args.extend(["--model".into(), m.into()]);
    }

    if let Some(sid) = session_id {
        args.extend(["--resume".into(), sid.into()]);
    }

    args
}

/// Executes a turn via `claude -p` (`json` or `stream-json --verbose`) with role-appropriate permission modes.
pub fn run_claude_turn(
    config: &ClaudeConfig,
    repo_path: &Path,
    role: &RoleKind,
    model: Option<&str>,
    session_id: Option<&str>,
    prompt: &str,
    on_chunk: Option<ChunkCallback<'_>>,
) -> Result<RunnerOutput> {
    let streaming = on_chunk.is_some();
    let args = build_claude_args(role, model, session_id, streaming);
    let mut cmd = Command::new(&config.binary);
    cmd.current_dir(repo_path).args(args);

    let (status, stdout_str, stderr_str) =
        spawn_and_stream(cmd, Some(prompt.as_bytes()), on_chunk)?;

    let (parsed_sid, parsed_text, raw_events, is_error) = parse_claude_json(&stdout_str);

    if !status.success() || is_error {
        let err_detail = if !stderr_str.trim().is_empty() {
            stderr_str
        } else if let Some(t) = parsed_text {
            t
        } else {
            stdout_str
        };
        return Err(RunnerError::ClaudeFailed {
            exit_code: status.code(),
            stderr: err_detail,
        });
    }

    let text = parsed_text.unwrap_or_else(|| stdout_str.trim().to_string());
    Ok(RunnerOutput {
        text,
        session_id: parsed_sid.or_else(|| session_id.map(str::to_string)),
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

/// Executes a Smart Clipboard Handoff turn for a `BrowserHandoff` step.
pub fn run_browser_handoff(
    step: &StepNode,
    prompt: &str,
    handoff_file: Option<&Path>,
    on_chunk: Option<ChunkCallback<'_>>,
) -> Result<RunnerOutput> {
    run_browser_handoff_with_cancel(step, prompt, handoff_file, on_chunk, None)
}

/// Executes a Smart Clipboard Handoff turn with optional cancellation flag.
pub fn run_browser_handoff_with_cancel(
    step: &StepNode,
    prompt: &str,
    handoff_file: Option<&Path>,
    mut on_chunk: Option<ChunkCallback<'_>>,
    cancel: Option<&std::sync::atomic::AtomicBool>,
) -> Result<RunnerOutput> {
    if let Some(path) = handoff_file {
        let raw = fs::read_to_string(path)?;
        let outgoing = crate::clipboard::format_browser_handoff_prompt(step, prompt);
        let body = crate::clipboard::parse_clipboard_reply(&step.id, &outgoing, &raw)
            .unwrap_or_else(|| raw.trim().to_string());
        if body.is_empty() {
            return Err(RunnerError::BrowserHandoffFailed(format!(
                "handoff response file '{}' is empty",
                path.display()
            )));
        }
        if let Some(cb) = on_chunk.as_deref_mut() {
            cb(StreamKind::Stdout, &body);
        }
        return Ok(RunnerOutput {
            text: body,
            session_id: step.session_id.clone(),
            raw_events: Vec::new(),
        });
    }

    let outgoing = crate::clipboard::format_browser_handoff_prompt(step, prompt);
    crate::clipboard::write_clipboard(&outgoing)?;
    crate::clipboard::notify_desktop(&format!(
        "Prompt for `{}` ({}) copied to clipboard. Paste into AI and copy reply starting with SYNOD_REPLY:{}",
        step.id, step.role, step.id
    ));

    let waiting_msg = format!(
        "[browser_handoff] Prompt for step `{}` copied to clipboard. Waiting for reply starting with `SYNOD_REPLY:{}`...",
        step.id, step.id
    );
    if let Some(cb) = on_chunk.as_deref_mut() {
        cb(StreamKind::Stdout, &waiting_msg);
    } else {
        eprintln!("{waiting_msg}");
    }

    let timeout = crate::clipboard::clipboard_timeout();
    let body = crate::clipboard::poll_clipboard_reply_with(
        &step.id,
        &outgoing,
        crate::clipboard::DEFAULT_POLL_INTERVAL,
        timeout,
        cancel,
        crate::clipboard::read_clipboard,
    )
    .map_err(|err| match err {
        crate::clipboard::PollError::Timeout {
            step_id,
            timeout_secs,
        } => RunnerError::BrowserHandoffFailed(format!(
            "timed out after {timeout_secs}s waiting for `SYNOD_REPLY:{step_id}`"
        )),
        crate::clipboard::PollError::Cancelled { step_id } => {
            RunnerError::BrowserHandoffFailed(format!(
                "cancelled while waiting for `SYNOD_REPLY:{step_id}`"
            ))
        }
        crate::clipboard::PollError::Io(msg) => RunnerError::BrowserHandoffFailed(msg),
    })?;

    if let Some(cb) = on_chunk {
        cb(StreamKind::Stdout, &body);
    }

    Ok(RunnerOutput {
        text: body,
        session_id: step.session_id.clone(),
        raw_events: Vec::new(),
    })
}

/// Structured outcome parsed from a Verifier bot's response.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum VerifierVerdict {
    Approve,
    Reject(Option<String>),
}

/// Parses `VERDICT: APPROVE` / `PASS` vs `VERDICT: REJECT <reason>` / `FAIL <reason>`
/// (case-insensitive line match, preferring the final verdict line in the response).
pub fn parse_verifier_verdict_detail(text: &str) -> VerifierVerdict {
    for raw_line in text.lines().rev() {
        let cleaned = raw_line
            .trim()
            .trim_start_matches(['-', '*', '>', '`', ' '])
            .trim_end_matches(['*', '`', ' ']);
        let Some(prefix) = cleaned.get(..8) else {
            continue;
        };
        if !prefix.eq_ignore_ascii_case("verdict:") {
            continue;
        }
        let rest = cleaned[8..].trim();
        let first_token = rest
            .split(|c: char| c.is_whitespace() || c == ':' || c == '-')
            .next()
            .unwrap_or("");
        let token_upper = first_token.to_ascii_uppercase();
        let after_token = rest[first_token.len()..]
            .trim_start_matches(|c: char| c == ':' || c == '-' || c.is_whitespace())
            .trim();

        match token_upper.as_str() {
            "REJECT" | "REJECTED" | "FAIL" | "FAILED" | "NO" => {
                let reason = (!after_token.is_empty()).then(|| after_token.to_string());
                return VerifierVerdict::Reject(reason);
            }
            "APPROVE" | "APPROVED" | "PASS" | "PASSED" | "YES" => {
                return VerifierVerdict::Approve;
            }
            _ => {}
        }
    }
    VerifierVerdict::Approve
}

/// Parses a Verifier bot's textual verdict (`VERDICT: PASS`/`APPROVE` vs `VERDICT: FAIL`/`REJECT`).
pub fn parse_verifier_verdict(text: &str) -> bool {
    matches!(parse_verifier_verdict_detail(text), VerifierVerdict::Approve)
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

fn extract_claude_fields(
    val: &serde_json::Value,
    session_id: &mut Option<String>,
    result_text: &mut Option<String>,
    saw_final_result: &mut bool,
    is_error: &mut bool,
) {
    if session_id.is_none()
        && let Some(sid) = val.get("session_id").and_then(|v| v.as_str())
    {
        *session_id = Some(sid.to_string());
    }
    if val.get("is_error").and_then(|v| v.as_bool()) == Some(true) {
        *is_error = true;
    }
    if let Some(res) = val.get("result").and_then(|v| v.as_str()) {
        *result_text = Some(res.to_string());
        *saw_final_result = true;
    } else if !*saw_final_result
        && let Some(content) = val
            .get("message")
            .and_then(|m| m.get("content"))
            .and_then(|c| c.as_array())
    {
        let joined: String = content
            .iter()
            .filter_map(|item| item.get("text").and_then(|t| t.as_str()))
            .collect::<Vec<_>>()
            .join("");
        if !joined.is_empty() {
            *result_text = Some(joined);
        }
    }
}

/// Parses Claude Code `--output-format json` or `stream-json` stdout into
/// `(session_id, text, raw_events, is_error)`, falling back cleanly to plain stdout
/// when output is not structured JSON.
pub fn parse_claude_json(stdout: &str) -> (Option<String>, Option<String>, Vec<String>, bool) {
    let trimmed = stdout.trim();
    if trimmed.is_empty() {
        return (None, None, Vec::new(), false);
    }

    let mut session_id = None;
    let mut result_text = None;
    let mut saw_final_result = false;
    let mut is_error = false;
    let mut events = Vec::new();

    if let Ok(val) = serde_json::from_str::<serde_json::Value>(trimmed) {
        match &val {
            serde_json::Value::Object(_) => {
                events.push(trimmed.to_string());
                extract_claude_fields(
                    &val,
                    &mut session_id,
                    &mut result_text,
                    &mut saw_final_result,
                    &mut is_error,
                );
            }
            serde_json::Value::Array(items) => {
                for item in items {
                    events.push(item.to_string());
                    extract_claude_fields(
                        item,
                        &mut session_id,
                        &mut result_text,
                        &mut saw_final_result,
                        &mut is_error,
                    );
                }
            }
            _ => {}
        }
        return (session_id, result_text, events, is_error);
    }

    for line in trimmed.lines().map(str::trim).filter(|l| !l.is_empty()) {
        events.push(line.to_string());
        if let Ok(val) = serde_json::from_str::<serde_json::Value>(line) {
            extract_claude_fields(
                &val,
                &mut session_id,
                &mut result_text,
                &mut saw_final_result,
                &mut is_error,
            );
        }
    }

    if result_text.is_none() && session_id.is_none() {
        result_text = Some(trimmed.to_string());
    }

    (session_id, result_text, events, is_error)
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
        let ok = run_shell_verify(dir.path(), "echo hello && true", None).unwrap();
        assert_eq!(ok.exit_code, 0);
        assert!(ok.stdout.contains("hello"));

        let fail = run_shell_verify(dir.path(), "echo boom >&2 && exit 42", None).unwrap();
        assert_eq!(fail.exit_code, 42);
        assert!(fail.stderr.contains("boom"));
    }

    #[test]
    fn shell_verify_sets_no_color_and_ci() {
        let dir = tempdir().unwrap();
        let res = run_shell_verify(dir.path(), "echo NO_COLOR=$NO_COLOR CI=$CI", None).unwrap();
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
            None,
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
            None,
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

    #[test]
    fn claude_args_builder_enforces_permissions_and_resume() {
        let to_strings = |args: Vec<std::ffi::OsString>| -> Vec<String> {
            args.into_iter()
                .map(|s| s.to_string_lossy().into_owned())
                .collect()
        };

        // 1. Fresh Planner (read-only)
        let plan_fresh =
            to_strings(build_claude_args(&RoleKind::Planner, Some("sonnet"), None, false));
        assert!(plan_fresh.contains(&"-p".to_string()));
        assert!(plan_fresh.windows(2).any(|w| w == ["--output-format", "json"]));
        assert!(plan_fresh.windows(2).any(|w| w == ["--permission-prompts", "none"]));
        assert!(plan_fresh.windows(2).any(|w| w == ["--permission-mode", "dontAsk"]));
        assert!(plan_fresh.windows(2).any(|w| w == ["--tools", "Read,Glob,Grep"]));
        assert!(plan_fresh.windows(2).any(|w| w == ["--model", "sonnet"]));
        assert!(!plan_fresh.contains(&"--resume".to_string()));

        // 2. Resumed Verifier (still read-only) with streaming enabled
        let verify_resumed = to_strings(build_claude_args(
            &RoleKind::Verifier,
            None,
            Some("claude-sess-1"),
            true,
        ));
        assert!(
            verify_resumed
                .windows(2)
                .any(|w| w == ["--output-format", "stream-json"])
        );
        assert!(verify_resumed.contains(&"--verbose".to_string()));
        assert!(verify_resumed.windows(2).any(|w| w == ["--permission-mode", "dontAsk"]));
        assert!(verify_resumed.windows(2).any(|w| w == ["--tools", "Read,Glob,Grep"]));
        assert!(verify_resumed.windows(2).any(|w| w == ["--resume", "claude-sess-1"]));

        // 3. Fresh Implementer (workspace-write)
        let impl_fresh = to_strings(build_claude_args(
            &RoleKind::Implementer,
            Some("opus"),
            None,
            false,
        ));
        assert!(impl_fresh.windows(2).any(|w| w == ["--permission-prompts", "none"]));
        assert!(impl_fresh.windows(2).any(|w| w == ["--permission-mode", "acceptEdits"]));
        assert!(
            impl_fresh
                .windows(2)
                .any(|w| w == ["--allowedTools", "Read,Edit,Write,Glob,Grep,Bash"])
        );
        assert!(!impl_fresh.contains(&"--resume".to_string()));

        // 4. Resumed Implementer (preserves workspace-write permissions)
        let impl_resumed = to_strings(build_claude_args(
            &RoleKind::Implementer,
            None,
            Some("claude-sess-impl"),
            false,
        ));
        assert!(impl_resumed.windows(2).any(|w| w == ["--permission-mode", "acceptEdits"]));
        assert!(
            impl_resumed
                .windows(2)
                .any(|w| w == ["--allowedTools", "Read,Edit,Write,Glob,Grep,Bash"])
        );
        assert!(impl_resumed.windows(2).any(|w| w == ["--resume", "claude-sess-impl"]));
    }

    #[test]
    fn claude_json_parser_extracts_result_and_session_or_falls_back() {
        let json_obj = r#"{"type":"result","subtype":"success","is_error":false,"result":"Plan ready","session_id":"cs-100"}"#;
        let (sid, text, events, is_err) = parse_claude_json(json_obj);
        assert_eq!(sid.as_deref(), Some("cs-100"));
        assert_eq!(text.as_deref(), Some("Plan ready"));
        assert_eq!(events.len(), 1);
        assert!(!is_err);

        let stream_ndjson = concat!(
            r#"{"type":"system","session_id":"cs-stream"}"#,
            "\n",
            r#"{"type":"assistant","message":{"content":[{"type":"text","text":"Working"}]}}"#,
            "\n",
            r#"{"type":"result","subtype":"success","is_error":false,"result":"Final streamed answer","session_id":"cs-stream"}"#
        );
        let (sid_s, text_s, events_s, is_err_s) = parse_claude_json(stream_ndjson);
        assert_eq!(sid_s.as_deref(), Some("cs-stream"));
        assert_eq!(text_s.as_deref(), Some("Final streamed answer"));
        assert_eq!(events_s.len(), 3);
        assert!(!is_err_s);

        let json_err = r#"{"type":"result","is_error":true,"result":"Auth missing","session_id":"cs-err"}"#;
        let (sid_e, text_e, _, is_err_e) = parse_claude_json(json_err);
        assert_eq!(sid_e.as_deref(), Some("cs-err"));
        assert_eq!(text_e.as_deref(), Some("Auth missing"));
        assert!(is_err_e);

        let plain = "Plain fallback output without JSON";
        let (sid_p, text_p, _, is_err_p) = parse_claude_json(plain);
        assert_eq!(sid_p, None);
        assert_eq!(text_p.as_deref(), Some(plain));
        assert!(!is_err_p);
    }

    #[test]
    fn claude_runner_executes_with_mock_binary() {
        let dir = tempdir().unwrap();
        let args_log = dir.path().join("claude_args.log");
        let mock_bin = dir.path().join("mock-claude");

        let script = format!(
            r#"#!/usr/bin/env bash
set -euo pipefail
echo "$@" >> "{}"
cat >/dev/null
echo '{{"type":"result","subtype":"success","is_error":false,"result":"Claude response ok","session_id":"claude-thr-42"}}'
"#,
            args_log.display()
        );
        fs::write(&mock_bin, script).unwrap();
        fs::set_permissions(&mock_bin, fs::Permissions::from_mode(0o755)).unwrap();

        let cfg = ClaudeConfig { binary: mock_bin };
        let res1 = run_claude_turn(
            &cfg,
            dir.path(),
            &RoleKind::Planner,
            Some("sonnet"),
            None,
            "Plan it",
            None,
        )
        .unwrap();
        assert_eq!(res1.session_id.as_deref(), Some("claude-thr-42"));
        assert_eq!(res1.text, "Claude response ok");

        let res2 = run_claude_turn(
            &cfg,
            dir.path(),
            &RoleKind::Implementer,
            None,
            res1.session_id.as_deref(),
            "Implement it",
            None,
        )
        .unwrap();
        assert_eq!(res2.session_id.as_deref(), Some("claude-thr-42"));

        let logged = fs::read_to_string(args_log).unwrap();
        let lines: Vec<&str> = logged.lines().collect();
        assert_eq!(lines.len(), 2);
        assert!(lines[0].contains("--permission-mode dontAsk"));
        assert!(lines[0].contains("--tools Read,Glob,Grep"));
        assert!(lines[1].contains("--permission-mode acceptEdits"));
        assert!(lines[1].contains("--resume claude-thr-42"));
    }

    #[test]
    fn claude_runner_streams_chunks_incrementally_and_parses_stream_json() {
        let dir = tempdir().unwrap();
        let args_log = dir.path().join("claude_stream_args.log");
        let ack_file = dir.path().join("chunk1.ack");
        let mock_bin = dir.path().join("mock-claude-stream");

        // Handshake script: emits line 1, waits for the Rust callback to create `ack_file`
        // while the child process is still alive, then emits stderr + final result.
        let script = format!(
            r#"#!/usr/bin/env bash
set -euo pipefail
echo "$@" >> "{}"
cat >/dev/null
echo '{{"type":"system","session_id":"claude-stream-99"}}'
for _ in $(seq 1 100); do
  if [ -f "{}" ]; then
    break
  fi
  sleep 0.02
done
if [ ! -f "{}" ]; then
  echo "callback was not invoked incrementally before child exit" >&2
  exit 9
fi
echo "diagnostic stderr line" >&2
echo '{{"type":"result","subtype":"success","is_error":false,"result":"Streamed result ok","session_id":"claude-stream-99"}}'
"#,
            args_log.display(),
            ack_file.display(),
            ack_file.display()
        );
        fs::write(&mock_bin, script).unwrap();
        fs::set_permissions(&mock_bin, fs::Permissions::from_mode(0o755)).unwrap();

        let cfg = ClaudeConfig { binary: mock_bin };
        let mut seen_chunks: Vec<(StreamKind, String)> = Vec::new();
        let mut on_chunk = |stream: StreamKind, line: &str| {
            if seen_chunks.is_empty() {
                fs::write(&ack_file, "ok").unwrap();
            }
            seen_chunks.push((stream, line.to_string()));
        };

        let out = run_claude_turn(
            &cfg,
            dir.path(),
            &RoleKind::Implementer,
            Some("sonnet"),
            None,
            "Build it",
            Some(&mut on_chunk),
        )
        .unwrap();

        assert_eq!(out.session_id.as_deref(), Some("claude-stream-99"));
        assert_eq!(out.text, "Streamed result ok");
        assert!(seen_chunks.len() >= 3);
        assert!(
            seen_chunks
                .iter()
                .any(|(s, t)| *s == StreamKind::Stdout && t.contains("claude-stream-99"))
        );
        assert!(
            seen_chunks
                .iter()
                .any(|(s, t)| *s == StreamKind::Stderr && t == "diagnostic stderr line")
        );

        let args = fs::read_to_string(args_log).unwrap();
        assert!(args.contains("--output-format stream-json --verbose"));
    }

    #[test]
    fn verdict_detail_parser_handles_approve_and_reject_with_reason() {
        assert_eq!(
            parse_verifier_verdict_detail("Looks great!\nVERDICT: APPROVE"),
            VerifierVerdict::Approve
        );
        assert_eq!(
            parse_verifier_verdict_detail("  **verdict: approve**  "),
            VerifierVerdict::Approve
        );
        assert_eq!(
            parse_verifier_verdict_detail("Issues found:\nverdict: reject Missing null check in parser"),
            VerifierVerdict::Reject(Some("Missing null check in parser".to_string()))
        );
        assert_eq!(
            parse_verifier_verdict_detail("- VERDICT: REJECT: Return type mismatch"),
            VerifierVerdict::Reject(Some("Return type mismatch".to_string()))
        );
        assert_eq!(
            parse_verifier_verdict_detail("Check failed\nVERDICT: FAIL - Exit code 1"),
            VerifierVerdict::Reject(Some("Exit code 1".to_string()))
        );
        assert_eq!(
            parse_verifier_verdict_detail("Earlier said VERDICT: REJECT old issue\nFixed\nVERDICT: APPROVE"),
            VerifierVerdict::Approve
        );
    }
}
