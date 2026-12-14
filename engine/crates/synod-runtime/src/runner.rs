use crate::{CancellationToken, Cancelled, Handoff, ProcessError};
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

pub(crate) type Result<T> = std::result::Result<T, RunnerError>;
pub(crate) type ChunkCallback<'a> = &'a mut dyn FnMut(StreamKind, &str);

#[derive(Debug, Error)]
pub enum RunnerError {
    #[error("i/o error: {0}")]
    Io(#[source] io::Error),

    #[error(transparent)]
    Cancelled(#[from] Cancelled),

    #[error(transparent)]
    Process(#[from] ProcessError),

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

impl From<io::Error> for RunnerError {
    fn from(error: io::Error) -> Self {
        if Cancelled::is_io(&error) {
            Self::Cancelled(Cancelled)
        } else if error
            .get_ref()
            .is_some_and(|inner| inner.is::<ProcessError>())
        {
            Self::Process(
                error
                    .downcast::<ProcessError>()
                    .expect("checked process error"),
            )
        } else {
            Self::Io(error)
        }
    }
}

pub(crate) struct ProviderContext<'a> {
    pub repo_path: &'a Path,
    pub cancel: &'a CancellationToken,
}

/// Captured repository state before a write-capable step executes.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub(crate) struct GitSnapshot {
    pub is_git_repo: bool,
    pub head_commit: Option<String>,
    pub stash_commit: Option<String>,
    pub ref_name: Option<String>,
    pub pre_existing_untracked: Vec<String>,
    #[serde(default)]
    pub work_tree: Option<String>,
    #[serde(default)]
    pub index_tree: Option<String>,
}

/// Result of a deterministic shell verification command.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub(crate) struct ShellCheckResult {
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
pub(crate) struct RunnerOutput {
    pub text: String,
    pub session_id: Option<String>,
    pub raw_events: Vec<String>,
}

/// Configuration for invoking the Codex CLI binary.
#[derive(Debug, Clone)]
pub(crate) struct CodexConfig {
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
pub(crate) struct ClaudeConfig {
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

fn git(
    cancel: &CancellationToken,
    repo: &Path,
    index: Option<&Path>,
    args: &[&str],
) -> Result<String> {
    let mut cmd = Command::new("git");
    cmd.arg("-C").arg(repo).args(args);
    if let Some(index) = index { cmd.env("GIT_INDEX_FILE", index); }
    let out = crate::process::output(cancel, &mut cmd)?;
    if !out.status.success() {
        return Err(RunnerError::GitFailed {
            command: args.join(" "), stderr: String::from_utf8_lossy(&out.stderr).into_owned(),
        });
    }
    Ok(String::from_utf8_lossy(&out.stdout).into_owned())
}

// A user-selected database can live in the worktree. Never stage, diff or
// restore its live state, SQLite sidecars or ownership locks.
fn workspace_paths(repo: &Path, database: Option<&Path>) -> Result<Vec<String>> {
    let mut paths = vec![".".to_owned()];
    if let Some(db) = database
        && let (Ok(db_canon), Ok(repo_canon)) = (db.canonicalize(), repo.canonicalize())
        && let Ok(relative) = db_canon.strip_prefix(&repo_canon)
    {
        let name = relative.to_str().ok_or_else(|| io::Error::other("database path is not UTF-8"))?;
        for suffix in ["", "-wal", "-shm", "-journal", ".locks"] {
            paths.push(format!(":(exclude,literal){name}{suffix}"));
        }
    }
    Ok(paths)
}

fn git_paths(
    cancel: &CancellationToken,
    repo: &Path,
    index: Option<&Path>,
    args: &[&str],
    paths: &[String],
) -> Result<String> {
    let mut command = args.to_vec();
    command.push("--");
    command.extend(paths.iter().map(String::as_str));
    git(cancel, repo, index, &command)
}

// Ask Git to handle path bytes, rename detection, binary blobs and file modes.
// The real index is never used for staging the working copy.
fn working_index(
    cancel: &CancellationToken,
    repo: &Path,
    index: &Path,
    paths: &[String],
) -> Result<String> {
    let staged = git(cancel, repo, None, &["write-tree"])?;
    git(cancel, repo, Some(index), &["read-tree", staged.trim()])?;
    git_paths(cancel, repo, Some(index), &["add", "-A"], paths)?;
    Ok(staged.trim().to_owned())
}

pub(crate) fn create_git_snapshot(
    cancel: &CancellationToken,
    repo: &Path,
    database: Option<&Path>,
) -> Result<GitSnapshot> {
    let mut snap = GitSnapshot {
        is_git_repo: is_git_repo(cancel, repo)?,
        head_commit: None,
        stash_commit: None,
        ref_name: None,
        pre_existing_untracked: Vec::new(),
        work_tree: None,
        index_tree: None,
    };
    if snap.is_git_repo {
        let tmp = tempfile::tempdir()?;
        let index = tmp.path().join("index");
        let staged = working_index(cancel, repo, &index, &workspace_paths(repo, database)?)?;
        let work = git(cancel, repo, Some(&index), &["write-tree"])?;
        let reference = format!("refs/synod/snapshots/{}", Uuid::new_v4());
        git(
            cancel,
            repo,
            None,
            &["update-ref", &format!("{reference}/work"), work.trim()],
        )?;
        git(
            cancel,
            repo,
            None,
            &["update-ref", &format!("{reference}/index"), &staged],
        )?;
        snap.head_commit = git_rev_parse_head(cancel, repo)?;
        snap.ref_name = Some(format!("{reference}/work"));
        snap.work_tree = Some(work.trim().to_owned());
        snap.index_tree = Some(staged);
    }
    Ok(snap)
}

pub(crate) fn capture_git_diff(
    cancel: &CancellationToken,
    repo: &Path,
    snapshot: Option<&GitSnapshot>,
    database: Option<&Path>,
) -> Result<String> {
    if !is_git_repo(cancel, repo)? {
        return Ok(String::new());
    }
    let tmp = tempfile::tempdir()?;
    let index = tmp.path().join("index");
    let paths = workspace_paths(repo, database)?;
    working_index(cancel, repo, &index, &paths)?;
    let mut args = vec!["diff", "--no-ext-diff", "--cached"];
    let base = match snapshot {
        Some(s) => s.work_tree.clone().or_else(|| s.stash_commit.clone()).or_else(|| s.head_commit.clone()),
        None => git_rev_parse_head(cancel, repo)?,
    };
    if let Some(base) = base.as_deref() { args.push(base); }
    git_paths(cancel, repo, Some(&index), &args, &paths)
}

/// Rolls the repository back to a previously captured `GitSnapshot`.
pub(crate) fn rollback_git_snapshot(
    cancel: &CancellationToken,
    repo_path: &Path,
    snapshot: &GitSnapshot,
    database: Option<&Path>,
) -> Result<()> {
    if !snapshot.is_git_repo {
        return Ok(());
    }

    if git_rev_parse_head(cancel, repo_path)? != snapshot.head_commit {
        return Err(io::Error::other("HEAD moved since this snapshot; restore the original checkout before rollback").into());
    }

    let mut paths = workspace_paths(repo_path, database)?;
    let (work, staged) = match (&snapshot.work_tree, &snapshot.index_tree) {
        (Some(work), Some(staged)) => (work.clone(), staged.clone()),
        (None, None) => {
            // Older versions stored only the names of untracked files, with
            // Git quoting and whitespace trimming. Never guess a path to delete.
            let files = list_untracked_files(cancel, repo_path)?;
            if files.iter().any(|f| f.trim() != f || !f.is_ascii() || f.contains(['"', '\\', '\t', '\n', '\r']))
                || snapshot.pre_existing_untracked.iter().any(|f| f.starts_with('"'))
            {
                return Err(io::Error::other("legacy snapshot cannot safely identify these untracked paths").into());
            }
            paths.extend(snapshot.pre_existing_untracked.iter().map(|file| format!(":(exclude,literal){file}")));
            let head = snapshot.head_commit.as_deref().ok_or_else(|| io::Error::other("legacy snapshot has no base commit"))?;
            let work = snapshot.stash_commit.as_deref().unwrap_or(head);
            let staged = snapshot.stash_commit.as_ref().map_or_else(|| head.to_owned(), |stash| format!("{stash}^2"));
            (work.to_owned(), staged)
        }
        _ => return Err(io::Error::other("incomplete snapshot tree pair").into()),
    };

    // Resolve both saved trees before modifying either the worktree or index.
    let work = git(
        cancel,
        repo_path,
        None,
        &[
            "rev-parse",
            "--verify",
            "--end-of-options",
            &format!("{work}^{{tree}}"),
        ],
    )?;
    let staged = git(
        cancel,
        repo_path,
        None,
        &[
            "rev-parse",
            "--verify",
            "--end-of-options",
            &format!("{staged}^{{tree}}"),
        ],
    )?;
    let tmp = tempfile::tempdir()?;
    let index = tmp.path().join("index");
    let current_staged = working_index(cancel, repo_path, &index, &paths)?;
    let current_work = git(cancel, repo_path, Some(&index), &["write-tree"])?;
    if current_work.trim() != work.trim() {
        git_paths(
            cancel,
            repo_path,
            Some(&index),
            &["restore", "--source", work.trim(), "--staged", "--worktree"],
            &paths,
        )?;
    }
    if current_staged != staged.trim() {
        git_paths(
            cancel,
            repo_path,
            None,
            &["restore", "--source", staged.trim(), "--staged"],
            &paths,
        )?;
    }

    Ok(())
}

fn read_stream_lines<R: io::Read>(
    reader: R,
    stream: StreamKind,
    tx: std::sync::mpsc::Sender<io::Result<(StreamKind, String)>>,
) {
    let mut reader = io::BufReader::new(reader);
    let mut raw = Vec::new();
    loop {
        raw.clear();
        match reader.read_until(b'\n', &mut raw) {
            Ok(0) => break,
            Err(error) => {
                let _ = tx.send(Err(error));
                break;
            }
            Ok(_) => {
                let line = String::from_utf8_lossy(&raw).into_owned();
                if tx.send(Ok((stream, line))).is_err() {
                    break;
                }
            }
        }
    }
}

pub(super) fn spawn_and_stream(
    cancel: &CancellationToken,
    mut cmd: Command,
    stdin_bytes: Option<&[u8]>,
    mut on_chunk: Option<ChunkCallback<'_>>,
) -> Result<(std::process::ExitStatus, String, String)> {
    use crate::process::POLL;
    use std::sync::mpsc::{RecvTimeoutError, channel};

    cmd.stdin(if stdin_bytes.is_some() {
        Stdio::piped()
    } else {
        Stdio::null()
    })
    .stdout(Stdio::piped())
    .stderr(Stdio::piped());
    let child = crate::process::spawn(cancel, &mut cmd)?;
    std::thread::scope(|scope| {
        // Drop the guard before joining blocked I/O threads on any early return.
        let mut child = child;
        let input = child.stdin().zip(stdin_bytes);
        let writer = input.map(|(mut pipe, bytes)| scope.spawn(move || pipe.write_all(bytes)));
        let stdout = child.stdout().expect("piped stdout");
        let stderr = child.stderr().expect("piped stderr");
        let (tx, rx) = channel();
        let out = tx.clone();
        scope.spawn(move || read_stream_lines(stdout, StreamKind::Stdout, out));
        scope.spawn(move || read_stream_lines(stderr, StreamKind::Stderr, tx));

        let mut stdout_buf = String::new();
        let mut stderr_buf = String::new();
        let mut status = None;
        let mut last_poll = Instant::now();
        loop {
            // Check even under continuous output. Reap the tree before waiting
            // for EOF, then drain every buffered line from a successful command.
            if status.is_none() && (cancel.is_cancelled() || last_poll.elapsed() >= POLL) {
                status = child.poll(cancel, false)?;
                last_poll = Instant::now();
            }
            let (stream, line) = match rx.recv_timeout(POLL) {
                Ok(Ok(chunk)) => chunk,
                Ok(Err(error)) => {
                    child.terminate()?;
                    return Err(ProcessError::Pipe(error).into());
                }
                Err(RecvTimeoutError::Timeout) => continue,
                Err(RecvTimeoutError::Disconnected) => break,
            };
            if cancel.is_cancelled() {
                continue;
            }
            match stream {
                StreamKind::Stdout => stdout_buf.push_str(&line),
                StreamKind::Stderr => stderr_buf.push_str(&line),
            }
            if let Some(cb) = on_chunk.as_deref_mut() {
                cb(stream, line.trim_end_matches(['\r', '\n']));
            }
        }
        let status = child.wait(cancel, None)?;
        if let Some(writer) = writer {
            let result = writer.join().expect("stdin writer panicked");
            // Preserve the provider diagnostic when it rejected the request
            // and exited early. A truncated successful request is an error.
            if status.success() {
                result.map_err(ProcessError::Pipe)?;
            }
        }
        cancel.check()?;
        Ok((status, stdout_buf, stderr_buf))
    })
}

/// Runs a deterministic shell verification command inside `repo_path`.
pub(crate) fn run_shell_verify(
    cancel: &CancellationToken,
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

    let (status, stdout, stderr) = spawn_and_stream(cancel, cmd, None, on_chunk)?;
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
fn build_codex_args(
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
pub(crate) fn run_codex_turn(
    config: &CodexConfig,
    context: ProviderContext<'_>,
    role: &RoleKind,
    model: Option<&str>,
    session_id: Option<&str>,
    prompt: &str,
    on_chunk: Option<ChunkCallback<'_>>,
) -> Result<RunnerOutput> {
    let ProviderContext { repo_path, cancel } = context;
    cancel.check()?;
    let last_msg_file = NamedTempFile::new()?;
    let last_msg_path = last_msg_file.path().to_path_buf();

    let args = build_codex_args(repo_path, role, model, session_id, &last_msg_path);
    let mut cmd = Command::new(&config.binary);
    cmd.current_dir(repo_path).args(args);

    let (status, stdout_str, stderr_str) =
        spawn_and_stream(cancel, cmd, Some(prompt.as_bytes()), on_chunk)?;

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
fn build_claude_args(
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
pub(crate) fn run_claude_turn(
    config: &ClaudeConfig,
    context: ProviderContext<'_>,
    role: &RoleKind,
    model: Option<&str>,
    session_id: Option<&str>,
    prompt: &str,
    on_chunk: Option<ChunkCallback<'_>>,
) -> Result<RunnerOutput> {
    let ProviderContext { repo_path, cancel } = context;
    cancel.check()?;
    let streaming = on_chunk.is_some();
    let args = build_claude_args(role, model, session_id, streaming);
    let mut cmd = Command::new(&config.binary);
    cmd.current_dir(repo_path).args(args);

    let (status, stdout_str, stderr_str) =
        spawn_and_stream(cancel, cmd, Some(prompt.as_bytes()), on_chunk)?;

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
pub(crate) fn run_manual_handoff(
    cancel: &CancellationToken,
    step: &StepNode,
    prompt: &str,
    handoff: Handoff<'_>,
) -> Result<RunnerOutput> {
    cancel.check()?;
    if let Handoff::File(path) = handoff {
        let text = fs::read_to_string(path)?;
        cancel.check()?;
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

    let Handoff::Interactive(ui) = handoff else {
        return Err(RunnerError::ManualHandoffAborted(
            "interactive handoff disabled".into(),
        ));
    };
    let text = ui
        .manual_cancellable(step, prompt, cancel)?
        .trim()
        .to_string();
    cancel.check()?;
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
pub(crate) fn run_browser_handoff(
    cancel: &CancellationToken,
    step: &StepNode,
    prompt: &str,
    handoff: Handoff<'_>,
    mut on_chunk: Option<ChunkCallback<'_>>,
) -> Result<RunnerOutput> {
    cancel.check()?;
    if let Handoff::File(path) = handoff {
        let raw = fs::read_to_string(path)?;
        cancel.check()?;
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
    let Handoff::Interactive(ui) = handoff else {
        return Err(RunnerError::BrowserHandoffFailed(
            "interactive handoff disabled".into(),
        ));
    };
    crate::clipboard::write_clipboard(cancel, &outgoing)?;
    cancel.check()?;
    crate::clipboard::notify_desktop(
        cancel,
        &format!(
            "Prompt for `{}` ({}) copied to clipboard. Paste into AI and copy reply starting with SYNOD_REPLY:{}",
            step.id, step.role, step.id
        ),
    )?;

    cancel.check()?;
    let waiting_msg = format!(
        "[browser_handoff] Prompt for step `{}` copied to clipboard. Waiting for reply starting with `SYNOD_REPLY:{}`...",
        step.id, step.id
    );
    if let Some(cb) = on_chunk.as_deref_mut() {
        cb(StreamKind::Stdout, &waiting_msg);
    } else {
        ui.waiting(&waiting_msg);
    }

    let timeout = crate::clipboard::clipboard_timeout();
    let body = crate::clipboard::poll_clipboard_reply_with(
        &step.id,
        &outgoing,
        crate::clipboard::DEFAULT_POLL_INTERVAL,
        timeout,
        cancel,
        || crate::clipboard::read_clipboard(cancel),
    )
    .map_err(|err| match err {
        crate::clipboard::PollError::Timeout {
            step_id,
            timeout_secs,
        } => RunnerError::BrowserHandoffFailed(format!(
            "timed out after {timeout_secs}s waiting for `SYNOD_REPLY:{step_id}`"
        )),
        crate::clipboard::PollError::Cancelled { step_id } => {
            debug_assert_eq!(step_id, step.id);
            RunnerError::Cancelled(Cancelled)
        }
        crate::clipboard::PollError::Io(error) => RunnerError::from(error),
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
pub(crate) enum VerifierVerdict {
    Approve,
    Reject(Option<String>),
}

/// Parses `VERDICT: APPROVE` / `PASS` vs `VERDICT: REJECT <reason>` / `FAIL <reason>`
/// (case-insensitive line match, preferring the final verdict line in the response).
pub(crate) fn parse_verifier_verdict_detail(text: &str) -> VerifierVerdict {
    let invalid = || VerifierVerdict::Reject(Some("Missing or invalid verifier verdict".into()));
    let mut lines = text.trim_end().lines().rev();
    let clean = |line: &str| line.trim().trim_start_matches(['•', '✅', '-', '*', '`', ' '])
        .trim_end_matches(['*', '`', ' ']).to_ascii_lowercase();
    let Some(line) = lines.next() else { return invalid(); };
    let normalized = clean(line);
    if !normalized.starts_with("verdict:") || lines.any(|l| clean(l).starts_with("verdict:")) {
        return invalid();
    }
    let Some((_, rest)) = line.split_once(':') else { return invalid(); };
    let rest = rest.trim().trim_end_matches(['*', '`', ' ']);
    match rest.to_ascii_uppercase().as_str() {
        "APPROVE" | "APPROVED" | "PASS" | "PASSED" | "YES" => VerifierVerdict::Approve,
        _ => {
            let token = rest.split(|c:char| c.is_whitespace() || matches!(c, ':' | '-')).next().unwrap_or("");
            if !matches!(token.to_ascii_uppercase().as_str(), "REJECT" | "REJECTED" | "FAIL" | "FAILED" | "NO") {
                return invalid();
            }
            let reason = rest[token.len()..].trim_start_matches([' ', ':', '-']).trim();
            VerifierVerdict::Reject((!reason.is_empty()).then(|| reason.to_string()))
        }
    }
}

/// Parses a Verifier bot's textual verdict (`VERDICT: PASS`/`APPROVE` vs `VERDICT: FAIL`/`REJECT`).
pub(crate) fn parse_verifier_verdict(text: &str) -> bool {
    matches!(parse_verifier_verdict_detail(text), VerifierVerdict::Approve)
}

fn is_git_repo(cancel: &CancellationToken, repo_path: &Path) -> Result<bool> {
    let out = crate::process::output(
        cancel,
        Command::new("git")
            .arg("-C")
            .arg(repo_path)
            .args(["rev-parse", "--is-inside-work-tree"]),
    )?;
    Ok(out.status.success() && out.stdout.starts_with(b"true"))
}

fn git_rev_parse_head(cancel: &CancellationToken, repo_path: &Path) -> Result<Option<String>> {
    let out = crate::process::output(
        cancel,
        Command::new("git")
            .arg("-C")
            .arg(repo_path)
            .args(["rev-parse", "--verify", "HEAD"]),
    )?;
    if out.status.success() {
        Ok(Some(
            String::from_utf8_lossy(&out.stdout).trim().to_string(),
        ))
    } else {
        Ok(None)
    }
}

fn list_untracked_files(cancel: &CancellationToken, repo_path: &Path) -> Result<Vec<String>> {
    let out = crate::process::output(
        cancel,
        Command::new("git").arg("-C").arg(repo_path).args([
            "ls-files",
            "-z",
            "--others",
            "--exclude-standard",
        ]),
    )?;
    if !out.status.success() {
        return Err(RunnerError::GitFailed {
            command: "git ls-files".into(),
            stderr: String::from_utf8_lossy(&out.stderr).into_owned(),
        });
    }
    Ok(std::str::from_utf8(&out.stdout).map_err(|_| io::Error::other("legacy snapshot has non-UTF-8 paths"))?
        .split('\0')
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
fn parse_claude_json(stdout: &str) -> (Option<String>, Option<String>, Vec<String>, bool) {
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
    #[cfg(unix)]
    use std::os::unix::fs::PermissionsExt;
    use tempfile::tempdir;

    fn init_git_repo(dir: &Path) {
        for args in [
            vec!["init", "-q"],
            vec!["config","core.autocrlf","false"],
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

        let snap = create_git_snapshot(&CancellationToken::new(), dir.path(), None).unwrap();
        assert!(snap.is_git_repo);
        assert!(snap.head_commit.is_some());

        // Simulate bad edit + new untracked file
        fs::write(dir.path().join("lib.rs"), "pub fn x() -> i32 { 999 }\n").unwrap();
        fs::write(dir.path().join("extra.rs"), "pub fn y() {}\n").unwrap();

        let diff =
            capture_git_diff(&CancellationToken::new(), dir.path(), Some(&snap), None).unwrap();
        assert!(diff.contains("+pub fn x() -> i32 { 999 }"));
        assert!(diff.contains("extra.rs"));

        rollback_git_snapshot(&CancellationToken::new(), dir.path(), &snap, None).unwrap();
        assert_eq!(
            fs::read_to_string(dir.path().join("lib.rs")).unwrap(),
            "pub fn x() -> i32 { 1 }\n"
        );
        assert!(!dir.path().join("extra.rs").exists());
    }

    #[test]
    fn shell_verify_captures_real_exit_code() {
        let dir = tempdir().unwrap();
        let ok = run_shell_verify(
            &CancellationToken::new(),
            dir.path(),
            "echo hello && true",
            None,
        )
        .unwrap();
        assert_eq!(ok.exit_code, 0);
        assert!(ok.stdout.contains("hello"));

        let fail = run_shell_verify(
            &CancellationToken::new(),
            dir.path(),
            "echo boom >&2 && exit 42",
            None,
        )
        .unwrap();
        assert_eq!(fail.exit_code, 42);
        assert!(fail.stderr.contains("boom"));
    }

    #[test]
    fn shell_verify_sets_no_color_and_ci() {
        let dir = tempdir().unwrap();
        let res = run_shell_verify(
            &CancellationToken::new(),
            dir.path(),
            "echo NO_COLOR=$NO_COLOR CI=$CI",
            None,
        )
        .unwrap();
        assert_eq!(res.exit_code, 0);
        assert!(res.stdout.contains("NO_COLOR=1"));
        assert!(res.stdout.contains("CI=1"));
    }

    #[cfg(unix)]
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
            ProviderContext {
                repo_path: dir.path(),
                cancel: &CancellationToken::new(),
            },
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
            ProviderContext {
                repo_path: dir.path(),
                cancel: &CancellationToken::new(),
            },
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
        let out = run_manual_handoff(
            &CancellationToken::new(),
            &step,
            "prompt",
            Handoff::File(&resp_path),
        )
        .unwrap();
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

    #[cfg(unix)]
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
            ProviderContext {
                repo_path: dir.path(),
                cancel: &CancellationToken::new(),
            },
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
            ProviderContext {
                repo_path: dir.path(),
                cancel: &CancellationToken::new(),
            },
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

    #[cfg(unix)]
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
            ProviderContext {
                repo_path: dir.path(),
                cancel: &CancellationToken::new(),
            },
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
    #[cfg(unix)]
    #[test]
    fn full_duplex_runner_drains_stderr_during_large_prompt_and_closes_descendant_pipes() {
        let mut cmd = Command::new("sh");
        cmd.args(["-c", "head -c 262144 /dev/zero >&2; wc -c; sleep 15 &"]);
        let start = Instant::now();
        let (status, stdout, stderr) = spawn_and_stream(
            &CancellationToken::new(),
            cmd,
            Some(&vec![b'x'; 262144]),
            None,
        )
        .unwrap();
        assert!(status.success());
        assert_eq!(stdout.trim(), "262144");
        assert_eq!(stderr.len(), 262144);
        assert!(start.elapsed().as_secs() < 5);
    }

    #[test]
    fn verdict_requires_an_explicit_valid_final_verdict() {
        for reply in ["VERDICT: PASS\nActually broken", "VERDICT: PASS - unsafe", "> VERDICT: PASS", "VERDICT: FAIL\nVERDICT: PASS", "", "Review stopped", "VERDICT: PASS\nVERDICT: unknown", "🐛🐛🐛"] {
            assert!(!parse_verifier_verdict(reply));
        }
    }

    #[cfg(unix)]
    #[test]
    fn dirty_snapshot_restores_index_untracked_bytes_and_symlinks_without_touching_database() {
        let tmp = tempdir().unwrap();
        let repo = tmp.path();
        init_git_repo(repo);
        let odd = repo.join(" -file\n名 ");
        let db = repo.join("state [1].sqlite");
        fs::write(&db, "previous db").unwrap();
        fs::write(&odd, [0, 255, 23]).unwrap();
        fs::write(repo.join("lib.rs"), "staged").unwrap();
        git(&CancellationToken::new(), repo, None, &["add", "lib.rs"]).unwrap();
        fs::write(repo.join("lib.rs"), "unstaged").unwrap();
        let snapshot = create_git_snapshot(&CancellationToken::new(), repo, Some(&db)).unwrap();
        fs::write(&db, "current db").unwrap();
        fs::write(&odd, [0, 42]).unwrap();
        fs::rename(repo.join("lib.rs"), repo.join("-renamed")).unwrap();
        std::os::unix::fs::symlink("missing", repo.join("dangling")).unwrap();
        let diff =
            capture_git_diff(&CancellationToken::new(), repo, Some(&snapshot), Some(&db)).unwrap();
        assert!(diff.contains("Binary files") && diff.contains("-renamed"));
        assert!(!diff.contains("current db"));
        rollback_git_snapshot(&CancellationToken::new(), repo, &snapshot, Some(&db)).unwrap();
        assert_eq!(fs::read(odd).unwrap(), [0, 255, 23]);
        assert_eq!(fs::read_to_string(repo.join("lib.rs")).unwrap(), "unstaged");
        assert_eq!(
            git(&CancellationToken::new(), repo, None, &["show", ":lib.rs"]).unwrap(),
            "staged"
        );
        assert!(repo.join("dangling").symlink_metadata().is_err());
        assert_eq!(fs::read_to_string(db).unwrap(), "current db");
    }

    #[test]
    fn verdict_handles_multibyte_prefixes_and_snapshot_handles_missing_db_path() {
        assert_eq!(
            parse_verifier_verdict_detail("• VERDICT: PASS"),
            VerifierVerdict::Approve
        );
        assert_eq!(
            parse_verifier_verdict_detail("✅ VERDICT: REJECT broken test"),
            VerifierVerdict::Reject(Some("broken test".to_string()))
        );

        let tmp = tempdir().unwrap();
        init_git_repo(tmp.path());
        let missing_db = tmp.path().join("does-not-exist.db");
        let snap =
            create_git_snapshot(&CancellationToken::new(), tmp.path(), Some(&missing_db)).unwrap();
        assert!(snap.is_git_repo);
        let diff = capture_git_diff(
            &CancellationToken::new(),
            tmp.path(),
            Some(&snap),
            Some(&missing_db),
        )
        .unwrap();
        assert!(diff.is_empty());
    }

    #[test]
    fn legacy_rollback_is_scoped_to_workspace_and_rejects_moved_head_before_modifying_files() {
        let tmp = tempdir().unwrap();
        let repo = tmp.path();
        init_git_repo(repo);
        let sub = repo.join("sub");
        fs::create_dir(&sub).unwrap();
        fs::write(sub.join("inside"), "baseline").unwrap();
        git(&CancellationToken::new(), repo, None, &["add", "sub"]).unwrap();
        git(
            &CancellationToken::new(),
            repo,
            None,
            &["commit", "-m", "nested workspace"],
        )
        .unwrap();
        let snap = GitSnapshot {
            is_git_repo: true,
            head_commit: git_rev_parse_head(&CancellationToken::new(), repo).unwrap(),
            stash_commit: None,
            ref_name: None,
            pre_existing_untracked: vec!["draft".into()],
            work_tree: None,
            index_tree: None,
        };
        fs::write(repo.join("lib.rs"), "outside edit").unwrap();
        fs::write(sub.join("inside"), "runner edit").unwrap();
        fs::write(sub.join("draft"), "preserve").unwrap();
        fs::write(sub.join("extra"), "remove").unwrap();
        rollback_git_snapshot(&CancellationToken::new(), &sub, &snap, None).unwrap();
        assert_eq!(fs::read_to_string(repo.join("lib.rs")).unwrap(), "outside edit");
        assert_eq!(fs::read_to_string(sub.join("inside")).unwrap(), "baseline");
        assert_eq!(fs::read_to_string(sub.join("draft")).unwrap(), "preserve");
        assert!(!sub.join("extra").exists());
        git(
            &CancellationToken::new(),
            repo,
            None,
            &["commit", "--allow-empty", "-m", "new head"],
        )
        .unwrap();
        fs::write(sub.join("later"), "keep").unwrap();
        assert!(rollback_git_snapshot(&CancellationToken::new(), &sub, &snap, None).is_err());
        assert!(sub.join("later").exists());
    }

}
