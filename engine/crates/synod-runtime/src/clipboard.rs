use crate::{CancellationToken, Cancelled, ProcessError};
use std::collections::hash_map::DefaultHasher;
use std::env;
use std::fs;
use std::hash::{Hash, Hasher};
use std::io::{self, Read, Write};
use std::path::Path;
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

use synod_core::{RoleKind, StepNode};

/// Default polling interval when waiting for a browser handoff reply.
pub const DEFAULT_POLL_INTERVAL: Duration = Duration::from_millis(500);

/// Default timeout in seconds when `SYNOD_CLIPBOARD_TIMEOUT_SECS` is unset.
pub const DEFAULT_TIMEOUT_SECS: u64 = 900;

/// Returns configured clipboard polling timeout from `SYNOD_CLIPBOARD_TIMEOUT_SECS`.
pub fn clipboard_timeout() -> Duration {
    let secs = env::var("SYNOD_CLIPBOARD_TIMEOUT_SECS")
        .ok()
        .and_then(|v| v.trim().parse::<u64>().ok())
        .filter(|&s| s > 0)
        .unwrap_or(DEFAULT_TIMEOUT_SECS);
    Duration::from_secs(secs)
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum ClipboardBackend {
    Wayland,
    Xclip,
    Xsel,
    MacOs,
}

fn command_exists(name: &str) -> bool {
    let Some(path_os) = env::var_os("PATH") else {
        return false;
    };
    env::split_paths(&path_os).any(|dir| {
        let candidate = dir.join(name);
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            fs::metadata(&candidate)
                .map(|m| m.is_file() && m.permissions().mode() & 0o111 != 0)
                .unwrap_or(false)
        }
        #[cfg(not(unix))]
        {
            candidate.is_file()
        }
    })
}

fn select_system_backend() -> io::Result<ClipboardBackend> {
    if cfg!(target_os = "macos") && command_exists("pbcopy") && command_exists("pbpaste") {
        return Ok(ClipboardBackend::MacOs);
    }

    let wayland_active = env::var("WAYLAND_DISPLAY")
        .map(|v| !v.trim().is_empty())
        .unwrap_or(false);
    if wayland_active && command_exists("wl-copy") && command_exists("wl-paste") {
        return Ok(ClipboardBackend::Wayland);
    }

    if command_exists("xclip") {
        return Ok(ClipboardBackend::Xclip);
    }
    if command_exists("xsel") {
        return Ok(ClipboardBackend::Xsel);
    }
    if command_exists("pbcopy") && command_exists("pbpaste") {
        return Ok(ClipboardBackend::MacOs);
    }

    Err(io::Error::new(
        io::ErrorKind::NotFound,
        "no clipboard utility found (expected SYNOD_CLIPBOARD_FILE, wl-copy/wl-paste, xclip, xsel, or pbcopy/pbpaste)",
    ))
}

fn run_command_write(
    cancel: &CancellationToken,
    bin: &str,
    args: &[&str],
    text: &str,
    retain_owner: bool,
) -> io::Result<()> {
    let mut cmd = Command::new(bin);
    cmd.args(args).stdin(Stdio::piped());
    cmd.stdout(Stdio::null()).stderr(Stdio::null());
    let child = crate::process::spawn(cancel, &mut cmd)?;
    let status = std::thread::scope(|scope| -> io::Result<_> {
        let mut child = child;
        let mut pipe = child.stdin().expect("piped stdin");
        let writer = scope.spawn(move || pipe.write_all(text.as_bytes()));
        let limit = command_timeout();
        let start = Instant::now();
        // Never release a clipboard owner until all input was accepted.
        while !writer.is_finished() {
            if cancel.is_cancelled() || start.elapsed() >= limit {
                child.terminate()?;
                cancel.check()?;
                return Err(ProcessError::Timeout(limit).into());
            }
            std::thread::sleep(crate::process::POLL);
        }
        if let Err(error) = writer.join().expect("clipboard writer panicked") {
            child.terminate()?;
            return Err(ProcessError::Pipe(error).into());
        }
        loop {
            if let Some(status) = child.poll(cancel, retain_owner)? {
                return Ok(status);
            }
            if start.elapsed() >= limit {
                child.terminate()?;
                return Err(ProcessError::Timeout(limit).into());
            }
            std::thread::sleep(crate::process::POLL);
        }
    })?;
    if status.success() {
        Ok(())
    } else {
        Err(io::Error::other(format!(
            "clipboard command `{bin}` exited with status {status}"
        )))
    }
}

fn run_command_read(
    cancel: &CancellationToken,
    bin: &str,
    args: &[&str],
    allow_empty_failure: bool,
) -> io::Result<String> {
    let mut cmd = Command::new(bin);
    read_helper(cancel, cmd.args(args), allow_empty_failure)
}

pub(super) fn read_helper(
    cancel: &CancellationToken,
    cmd: &mut Command,
    allow_empty_failure: bool,
) -> io::Result<String> {
    cmd.stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null());
    let child = crate::process::spawn(cancel, cmd)?;
    let mut bytes = Vec::new();
    let status = std::thread::scope(|scope| -> io::Result<_> {
        let mut child = child;
        let mut pipe = child.stdout().expect("piped stdout");
        let output = &mut bytes;
        let reader = scope.spawn(move || pipe.read_to_end(output));
        let status = child.wait(cancel, Some(command_timeout()))?;
        reader
            .join()
            .expect("clipboard reader panicked")
            .map_err(ProcessError::Pipe)?;
        Ok(status)
    })?;
    if status.success() || (allow_empty_failure && bytes.is_empty()) {
        return Ok(String::from_utf8_lossy(&bytes).into_owned());
    }
    let bin = cmd.get_program().to_string_lossy();
    Err(io::Error::other(format!("clipboard command `{bin}` failed ({status})")))
}

fn command_timeout() -> Duration {
    clipboard_timeout().min(Duration::from_secs(5))
}

fn write_clipboard_file(path: &Path, text: &str) -> io::Result<()> {
    if let Some(parent) = path.parent()
        && !parent.as_os_str().is_empty()
    {
        fs::create_dir_all(parent)?;
    }
    let tmp_name = format!(
        ".{}.tmp-{}",
        path.file_name()
            .and_then(|n| n.to_str())
            .unwrap_or("clipboard"),
        uuid::Uuid::new_v4()
    );
    let tmp_path = path.with_file_name(tmp_name);
    fs::write(&tmp_path, text.as_bytes())?;
    fs::rename(&tmp_path, path)
}

/// Writes UTF-8 text to the active clipboard (`SYNOD_CLIPBOARD_FILE` or OS clipboard).
pub fn write_clipboard(cancel: &CancellationToken, text: &str) -> io::Result<()> {
    cancel.check()?;
    if let Ok(file_path) = env::var("SYNOD_CLIPBOARD_FILE")
        && !file_path.trim().is_empty()
    {
        return write_clipboard_file(Path::new(&file_path), text);
    }

    match select_system_backend()? {
        ClipboardBackend::Wayland => run_command_write(cancel, "wl-copy", &[], text, true),
        ClipboardBackend::Xclip => {
            run_command_write(cancel, "xclip", &["-selection", "clipboard"], text, true)
        }
        ClipboardBackend::Xsel => {
            run_command_write(cancel, "xsel", &["--clipboard", "--input"], text, true)
        }
        ClipboardBackend::MacOs => run_command_write(cancel, "pbcopy", &[], text, false),
    }
}

/// Reads UTF-8 text from the active clipboard (`SYNOD_CLIPBOARD_FILE` or OS clipboard).
pub fn read_clipboard(cancel: &CancellationToken) -> io::Result<String> {
    cancel.check()?;
    if let Ok(file_path) = env::var("SYNOD_CLIPBOARD_FILE")
        && !file_path.trim().is_empty()
    {
        return match fs::read_to_string(&file_path) {
            Ok(contents) => Ok(contents),
            Err(err) if err.kind() == io::ErrorKind::NotFound => Ok(String::new()),
            Err(err) => Err(err),
        };
    }

    match select_system_backend()? {
        ClipboardBackend::Wayland => run_command_read(cancel, "wl-paste", &["--no-newline"], true),
        ClipboardBackend::Xclip => {
            run_command_read(cancel, "xclip", &["-selection", "clipboard", "-o"], true)
        }
        ClipboardBackend::Xsel => {
            run_command_read(cancel, "xsel", &["--clipboard", "--output"], true)
        }
        ClipboardBackend::MacOs => run_command_read(cancel, "pbpaste", &[], false),
    }
}

/// Sends a best-effort non-blocking desktop notification using `notify-send`.
pub fn notify_desktop(cancel: &CancellationToken, message: &str) -> io::Result<()> {
    cancel.check()?;
    if !command_exists("notify-send") {
        return Ok(());
    }
    let mut command = Command::new("notify-send");
    command.args(["Synod", message]).stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null());
    let result = crate::process::spawn(cancel, &mut command)
        .and_then(|mut child| child.wait(cancel, Some(Duration::from_millis(500))));
    if let Err(error) = result {
        match error
            .get_ref()
            .and_then(|e| e.downcast_ref::<ProcessError>())
        {
            Some(ProcessError::Spawn(_) | ProcessError::Timeout(_)) => {}
            _ => return Err(error),
        }
    }
    Ok(())
}

/// Appends browser handoff instructions to an outgoing step prompt.
pub fn format_browser_handoff_prompt(step: &StepNode, prompt: &str) -> String {
    let mut out = prompt.trim_end().to_string();
    out.push_str("\n\n---\n## SYNOD Response Format\n");
    out.push_str(&format!(
        "Start your response on line 1 with: SYNOD_REPLY:{}\n",
        step.id
    ));
    if step.role == RoleKind::Verifier {
        out.push_str(
            "End with exactly one verdict on the final line: VERDICT: APPROVE or VERDICT: REJECT <concrete reason>.\n",
        );
    }
    out
}

fn normalize_newlines(input: &str) -> String {
    input.replace("\r\n", "\n").replace('\r', "\n")
}

fn text_hash(input: &str) -> u64 {
    let mut hasher = DefaultHasher::new();
    input.hash(&mut hasher);
    hasher.finish()
}

fn strip_reply_header<'a>(step_id: &str, text: &'a str) -> Option<&'a str> {
    let trimmed = text.trim_start();
    let expected_prefix = format!("SYNOD_REPLY:{step_id}");
    let (header, body) = trimmed.split_once('\n')?;
    (header.trim_end() == expected_prefix).then_some(body)
}

/// Validates and extracts a browser handoff reply from clipboard text.
/// Returns `None` when the clipboard still contains the outgoing prompt or does not start
/// with `SYNOD_REPLY:<step_id>` (allowing leading whitespace or an outer markdown fence).
pub fn parse_clipboard_reply(
    step_id: &str,
    outgoing_prompt: &str,
    clipboard_text: &str,
) -> Option<String> {
    let norm_outgoing = normalize_newlines(outgoing_prompt);
    let norm_clip = normalize_newlines(clipboard_text);

    if norm_clip == norm_outgoing
        || norm_clip.trim() == norm_outgoing.trim()
        || text_hash(norm_clip.trim()) == text_hash(norm_outgoing.trim())
    {
        return None;
    }

    let trimmed = norm_clip.trim();
    if trimmed.is_empty() {
        return None;
    }

    let (raw_body, unwrapped_fence) = if let Some(body) = strip_reply_header(step_id, trimmed) {
        (body, false)
    } else if trimmed.starts_with("```") {
        let (_, after_fence) = trimmed.split_once('\n')?;
        let body = strip_reply_header(step_id, after_fence)?;
        (body, true)
    } else {
        return None;
    };

    let mut clean = raw_body.trim();
    if unwrapped_fence && let Some(without_closing) = clean.strip_suffix("```")
        && (without_closing.is_empty() || without_closing.ends_with('\n'))
    {
        clean = without_closing.trim();
    }

    if clean.is_empty() {
        None
    } else {
        Some(clean.to_string())
    }
}

/// Errors produced while waiting for a clipboard reply.
#[derive(Debug)]
pub enum PollError {
    Timeout { step_id: String, timeout_secs: u64 },
    Cancelled { step_id: String },
    Io(io::Error),
}

/// Polls a clipboard reader until a valid `SYNOD_REPLY:<step_id>` reply arrives,
/// cancellation is requested, or `timeout` elapses.
pub fn poll_clipboard_reply_with<F>(
    step_id: &str,
    outgoing_prompt: &str,
    poll_interval: Duration,
    timeout: Duration,
    cancel: &CancellationToken,
    mut read_fn: F,
) -> Result<String, PollError>
where
    F: FnMut() -> io::Result<String>,
{
    let start = Instant::now();
    loop {
        if cancel.is_cancelled() {
            return Err(PollError::Cancelled {
                step_id: step_id.to_string(),
            });
        }

        let current = read_fn().map_err(|error| {
            if Cancelled::is_io(&error) {
                PollError::Cancelled {
                    step_id: step_id.into(),
                }
            } else {
                PollError::Io(error)
            }
        })?;
        if cancel.is_cancelled() {
            return Err(PollError::Cancelled {
                step_id: step_id.into(),
            });
        }
        if let Some(reply) = parse_clipboard_reply(step_id, outgoing_prompt, &current) {
            return Ok(reply);
        }

        if start.elapsed() >= timeout {
            return Err(PollError::Timeout {
                step_id: step_id.to_string(),
                timeout_secs: timeout.as_secs(),
            });
        }

        // Preserve the clipboard read cadence without waiting a full interval to stop.
        let pause = Instant::now();
        while !cancel.is_cancelled() && pause.elapsed() < poll_interval {
            let remaining = poll_interval.saturating_sub(pause.elapsed());
            std::thread::sleep(remaining.min(Duration::from_millis(20)));
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::RefCell;
    use synod_core::RunnerKind;

    #[test]
    fn format_prompt_appends_reply_header_and_verifier_verdict_rule() {
        let plan = StepNode::new(
            "plan",
            "Plan",
            RoleKind::Planner,
            RunnerKind::BrowserHandoff,
            "Make plan",
        );
        let plan_prompt = format_browser_handoff_prompt(&plan, "## Goal\nShip it\n");
        assert!(plan_prompt.contains("Start your response on line 1 with: SYNOD_REPLY:plan"));
        assert!(!plan_prompt.contains("VERDICT: APPROVE"));

        let verify = StepNode::new(
            "verify",
            "Verify",
            RoleKind::Verifier,
            RunnerKind::BrowserHandoff,
            "Verify diff",
        );
        let verify_prompt = format_browser_handoff_prompt(&verify, "## Diff\n+ok");
        assert!(verify_prompt.contains("Start your response on line 1 with: SYNOD_REPLY:verify"));
        assert!(verify_prompt.contains(
            "End with exactly one verdict on the final line"
        ));
    }

    #[test]
    fn parse_clipboard_reply_ignores_prompt_and_handles_whitespace_and_fences() {
        let step = StepNode::new(
            "plan",
            "Plan",
            RoleKind::Planner,
            RunnerKind::BrowserHandoff,
            "Make plan",
        );
        let outgoing = format_browser_handoff_prompt(&step, "Base prompt");

        // 1. Outgoing prompt itself (echo) must be ignored
        assert_eq!(parse_clipboard_reply("plan", &outgoing, &outgoing), None);
        assert_eq!(
            parse_clipboard_reply("plan", &outgoing, &format!("  \n{outgoing}\n  ")),
            None
        );

        // 2. Wrong step_id or prefix mismatch must be ignored
        assert_eq!(
            parse_clipboard_reply("plan", &outgoing, "SYNOD_REPLY:plan_b\nOther body"),
            None
        );
        assert_eq!(
            parse_clipboard_reply("plan", &outgoing, "Random clipboard text"),
            None
        );
        assert_eq!(
            parse_clipboard_reply("plan", &outgoing, "SYNOD_REPLY:plan\n   "),
            None
        );

        // 3. Leading whitespace + clean strip
        let with_ws = "\n\n   SYNOD_REPLY:plan   \r\nStep 1: Add module\r\nStep 2: Add test\r\n";
        assert_eq!(
            parse_clipboard_reply("plan", &outgoing, with_ws),
            Some("Step 1: Add module\nStep 2: Add test".to_string())
        );

        // 4. Outer markdown fence wrapping SYNOD_REPLY
        let fenced = "```markdown\nSYNOD_REPLY:plan\n1. Refactor foo\n2. Run cargo test\n```\n";
        assert_eq!(
            parse_clipboard_reply("plan", &outgoing, fenced),
            Some("1. Refactor foo\n2. Run cargo test".to_string())
        );

        // 5. Inner markdown block inside body stays intact
        let inner_fence = "SYNOD_REPLY:plan\nSummary:\n```rust\nfn ok() {}\n```\nDone";
        assert_eq!(
            parse_clipboard_reply("plan", &outgoing, inner_fence),
            Some("Summary:\n```rust\nfn ok() {}\n```\nDone".to_string())
        );
    }

    #[test]
    fn cancellation_during_a_read_vetoes_only_that_clipboard_reply() {
        let a = CancellationToken::new();
        let b = CancellationToken::new();
        let poll = |token: &CancellationToken| {
            poll_clipboard_reply_with(
                "plan",
                "outgoing",
                DEFAULT_POLL_INTERVAL,
                Duration::from_secs(1),
                token,
                || {
                    a.cancel();
                    Ok("SYNOD_REPLY:plan\nreply".into())
                },
            )
        };
        assert!(matches!(poll(&a), Err(PollError::Cancelled {step_id}) if step_id == "plan"));
        assert_eq!(poll(&b).unwrap(), "reply");
    }

    #[test]
    fn poll_clipboard_reply_handles_retry_timeout_and_cancellation() {
        let attempts = RefCell::new(0usize);
        let outgoing = "Prompt text\nStart your response on line 1 with: SYNOD_REPLY:plan";
        let res = poll_clipboard_reply_with(
            "plan",
            outgoing,
            Duration::from_millis(5),
            Duration::from_secs(1),
            &CancellationToken::new(),
            || {
                let mut count = attempts.borrow_mut();
                *count += 1;
                if *count < 3 {
                    Ok(outgoing.to_string())
                } else {
                    Ok("SYNOD_REPLY:plan\nApproved plan".to_string())
                }
            },
        )
        .unwrap();
        assert_eq!(res, "Approved plan");
        assert_eq!(*attempts.borrow(), 3);

        // Cancellation
        let cancel = CancellationToken::new();
        cancel.cancel();
        let cancel_err = poll_clipboard_reply_with(
            "plan",
            outgoing,
            Duration::from_millis(5),
            Duration::from_secs(1),
            &cancel,
            || Ok(outgoing.to_string()),
        )
        .unwrap_err();
        assert!(matches!(cancel_err, PollError::Cancelled {step_id} if step_id == "plan"));

        // Timeout
        let timeout_err = poll_clipboard_reply_with(
            "plan",
            outgoing,
            Duration::from_millis(5),
            Duration::from_millis(15),
            &CancellationToken::new(),
            || Ok("still unrelated".to_string()),
        )
        .unwrap_err();
        assert!(matches!(timeout_err, PollError::Timeout { .. }));
    }
}
