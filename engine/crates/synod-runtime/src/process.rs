//! One guard per command. Explicit finalization reports cleanup errors, while
//! Drop covers unwinding and premature returns during pipe setup.
#[cfg(test)]
mod tests;
#[cfg(unix)]
mod unix;
#[cfg(windows)]
mod windows;
#[cfg(unix)]
use unix::Tree;
#[cfg(windows)]
use windows::Tree;

use crate::CancellationToken;
use std::io::{self, Read};
use std::process::{
    Child, ChildStderr, ChildStdin, ChildStdout, Command, ExitStatus, Output, Stdio,
};
use std::time::{Duration, Instant};

const CLEANUP_LIMIT: Duration = Duration::from_secs(5);
pub(crate) const POLL: Duration = Duration::from_millis(20);

#[derive(Debug, thiserror::Error)]
pub enum ProcessError {
    #[error("cannot initialize process supervision: {0}")]
    Initialize(#[source] io::Error),
    #[error("cannot spawn command: {0}")]
    Spawn(#[source] io::Error),
    #[error(
        "cannot assign suspended process to private job (check enclosing job restrictions): {0}"
    )]
    Assignment(#[source] io::Error),
    #[error("cannot resume supervised process: {0}")]
    Resume(#[source] io::Error),
    #[error("cannot observe managed process: {0}")]
    Wait(#[source] io::Error),
    #[error("managed command timed out after {0:?}")]
    Timeout(Duration),
    #[error("process pipe failed: {0}")]
    Pipe(#[source] io::Error),
    #[error("process tree cleanup unconfirmed: {0}")]
    Cleanup(#[source] io::Error),
}

impl From<ProcessError> for io::Error {
    fn from(error: ProcessError) -> Self {
        let kind = match &error {
            ProcessError::Timeout(_) => io::ErrorKind::TimedOut,
            ProcessError::Spawn(e) | ProcessError::Pipe(e) => e.kind(),
            _ => io::ErrorKind::Other,
        };
        io::Error::new(kind, error)
    }
}

fn pause(deadline: Instant) -> io::Result<()> {
    let left = deadline.saturating_duration_since(Instant::now());
    if left.is_zero() {
        return Err(io::Error::new(
            io::ErrorKind::TimedOut,
            "process tree still active after 5 seconds",
        ));
    }
    std::thread::sleep(left.min(Duration::from_millis(5)));
    Ok(())
}

pub(crate) struct ManagedChild {
    child: Child,
    tree: Tree,
    finished: Option<ExitStatus>,
    cleanup_started: bool,
}

pub(crate) fn spawn(cancel: &CancellationToken, command: &mut Command) -> io::Result<ManagedChild> {
    launch(cancel, command, |_| {})
}

fn launch(
    cancel: &CancellationToken,
    command: &mut Command,
    before_start: impl FnOnce(&mut ManagedChild),
) -> io::Result<ManagedChild> {
    launch_with_limit(cancel, command, before_start, None)
}

fn launch_with_limit(
    cancel: &CancellationToken,
    command: &mut Command,
    before_start: impl FnOnce(&mut ManagedChild),
    limit: Option<ProcessLimit>,
) -> io::Result<ManagedChild> {
    cancel.check()?;
    let tree = Tree::prepare(command).map_err(ProcessError::Initialize)?;
    if let Some(_limit) = limit {
        #[cfg(windows)]
        tree.limit(_limit as u32)?;
        #[cfg(not(windows))]
        return Err(io::ErrorKind::Unsupported.into());
    }
    let mut retries = 2;
    let child = loop {
        cancel.check()?;
        match command.spawn() {
            Ok(child) => break child,
            Err(err) if err.kind() == io::ErrorKind::ExecutableFileBusy && retries > 0 => {
                retries -= 1;
                std::thread::sleep(POLL);
            }
            Err(err) => return Err(ProcessError::Spawn(err).into()),
        }
    };
    let mut owned = ManagedChild {
        child,
        tree,
        finished: None,
        cleanup_started: false,
    };
    before_start(&mut owned);
    let start = cancel
        .check()
        .map_err(io::Error::from)
        .and_then(|_| owned.tree.start(&mut owned.child, cancel))
        .and_then(|_| Ok(cancel.check()?));
    if let Err(error) = start {
        owned.terminate()?;
        return Err(error);
    }
    Ok(owned)
}

impl ManagedChild {
    pub(crate) fn stdin(&mut self) -> Option<ChildStdin> {
        self.child.stdin.take()
    }
    pub(crate) fn stdout(&mut self) -> Option<ChildStdout> {
        self.child.stdout.take()
    }
    pub(crate) fn stderr(&mut self) -> Option<ChildStderr> {
        self.child.stderr.take()
    }

    pub(crate) fn terminate(&mut self) -> io::Result<ExitStatus> {
        if let Some(status) = self.finished {
            return Ok(status);
        }
        // A failed cleanup may already have consumed the Unix leader. Never
        // signal its numeric group again, including from Drop.
        if self.cleanup_started {
            return Err(
                ProcessError::Cleanup(io::Error::other("cleanup previously failed")).into(),
            );
        }
        self.cleanup_started = true;
        let status = self
            .tree
            .stop(&mut self.child, Instant::now() + CLEANUP_LIMIT)
            .map_err(ProcessError::Cleanup)?;
        self.finished = Some(status);
        Ok(status)
    }

    pub(crate) fn poll(
        &mut self,
        cancel: &CancellationToken,
        retain_success: bool,
    ) -> io::Result<Option<ExitStatus>> {
        if let Some(status) = self.finished {
            return Ok(Some(status));
        }
        if let Err(cancelled) = cancel.check() {
            self.terminate()?;
            return Err(cancelled.into());
        }
        match self.tree.poll(&mut self.child) {
            Ok(None) => Ok(None),
            Ok(Some(true)) if retain_success => {
                let status = self
                    .tree
                    .release(&mut self.child)
                    .map_err(ProcessError::Cleanup)?;
                self.finished = Some(status);
                Ok(Some(status))
            }
            Ok(Some(_)) => self.terminate().map(Some),
            Err(error) => {
                self.terminate()?;
                Err(ProcessError::Wait(error).into())
            }
        }
    }

    pub(crate) fn wait(
        &mut self,
        cancel: &CancellationToken,
        timeout: Option<Duration>,
    ) -> io::Result<ExitStatus> {
        let start = Instant::now();
        loop {
            if let Some(status) = self.poll(cancel, false)? {
                return Ok(status);
            }
            if let Some(limit) = timeout
                && start.elapsed() >= limit
            {
                self.terminate()?;
                return Err(ProcessError::Timeout(limit).into());
            }
            std::thread::sleep(POLL);
        }
    }
}

impl Drop for ManagedChild {
    fn drop(&mut self) {
        if !self.cleanup_started && self.finished.is_none() {
            let _ = self.terminate();
        }
    }
}

/// Execute a host-selected program with bounded pipes, cancellation and a wall-clock deadline.
pub fn supervised_output(
    cancel: &CancellationToken,
    command: &mut Command,
    input: &[u8],
    timeout: Duration,
) -> io::Result<Output> {
    capture_output(cancel, command, input, timeout, None)
}

/// Fail closed on platforms lacking atomic child-process restrictions.
pub fn single_process_output(
    cancel: &CancellationToken,
    command: &mut Command,
    input: &[u8],
    timeout: Duration,
) -> io::Result<Output> {
    capture_output(cancel, command, input, timeout, Some(ProcessLimit::Single))
}

#[derive(Clone, Copy)]
enum ProcessLimit {
    Single = 1,
    PrivateServer = 2,
}

/// A trusted CLI with one embedded helper process. Both die with the same
/// job on cancellation, parent exit, timeout, or loss of the host process.
pub fn private_server_output(
    cancel: &CancellationToken,
    command: &mut Command,
    input: &[u8],
    timeout: Duration,
) -> io::Result<Output> {
    capture_output(
        cancel,
        command,
        input,
        timeout,
        Some(ProcessLimit::PrivateServer),
    )
}

fn capture_output(
    cancel: &CancellationToken,
    command: &mut Command,
    input: &[u8],
    timeout: Duration,
    limit: Option<ProcessLimit>,
) -> io::Result<Output> {
    use std::io::Write;
    fn capture(mut reader: impl Read) -> io::Result<Vec<u8>> {
        let mut bytes = Vec::new();
        reader
            .by_ref()
            .take(4 * 1024 * 1024 + 1)
            .read_to_end(&mut bytes)?;
        io::copy(&mut reader, &mut io::sink())?;
        if bytes.len() > 4 * 1024 * 1024 {
            return Err(io::Error::other("Command output limit reached"));
        }
        Ok(bytes)
    }
    let mut child = launch_with_limit(
        cancel,
        command
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped()),
        |_| {},
        limit,
    )?;
    let mut stdin = child.stdin().expect("piped");
    let stdout = child.stdout().expect("piped");
    let stderr = child.stderr().expect("piped");
    std::thread::scope(|scope| {
        let write = scope.spawn(move || stdin.write_all(input));
        let out = scope.spawn(|| capture(stdout));
        let err = scope.spawn(|| capture(stderr));
        let status = child.wait(cancel, Some(timeout))?;
        let written = write.join().expect("stdin");
        if status.success() {
            written?;
        }
        Ok(Output {
            status,
            stdout: out.join().expect("stdout")?,
            stderr: err.join().expect("stderr")?,
        })
    })
}

pub(crate) fn output(cancel: &CancellationToken, command: &mut Command) -> io::Result<Output> {
    fn drain(mut pipe: impl Read) -> io::Result<Vec<u8>> {
        let mut bytes = Vec::new();
        pipe.read_to_end(&mut bytes).map_err(ProcessError::Pipe)?;
        Ok(bytes)
    }
    let child = spawn(
        cancel,
        command
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped()),
    )?;
    std::thread::scope(|scope| {
        let mut child = child;
        let stdout = child.stdout().expect("piped stdout");
        let stderr = child.stderr().expect("piped stderr");
        let out = scope.spawn(|| drain(stdout));
        let err = scope.spawn(|| drain(stderr));
        let status = child.wait(cancel, None)?;
        Ok(Output {
            status,
            stdout: out.join().expect("stdout reader panicked")?,
            stderr: err.join().expect("stderr reader panicked")?,
        })
    })
}

#[cfg(all(test, target_os = "linux"))]
#[test]
fn completed_command_leaves_no_live_or_zombie_group_members() {
    let mut command = Command::new("sh");
    command.args(["-c", "sleep 20 & exit 0"]);
    let cancel = CancellationToken::new();
    let mut child = spawn(&cancel, &mut command).unwrap();
    let group = child.child.id() as i32;
    assert!(child.wait(&cancel, None).unwrap().success());
    // Signal zero probes the entire group, including zombies awaiting waitpid.
    // SAFETY: signal zero only checks existence of the group created above.
    assert_eq!(unsafe { libc::kill(-group, 0) }, -1);
    assert_eq!(io::Error::last_os_error().raw_os_error(), Some(libc::ESRCH));
}

#[cfg(test)]
#[test]
fn cancellation_reaps_a_managed_child_waiting_on_open_stdin() {
    let cancel = CancellationToken::new();
    let mut command = Command::new("sh");
    command
        .args(["-c", "echo ready; read answer"])
        .stdin(Stdio::piped())
        .stdout(Stdio::piped());
    let mut child = spawn(&cancel, &mut command).unwrap();
    assert!(child.poll(&cancel, false).unwrap().is_none());
    let mut pipe = child.stdout().unwrap();
    let error = std::thread::scope(|scope| {
        scope.spawn(|| {
            let mut marker = [0u8; 5];
            pipe.read_exact(&mut marker).unwrap();
            assert_eq!(&marker, b"ready");
            cancel.cancel();
        });
        child
            .wait(&cancel, Some(Duration::from_secs(5)))
            .unwrap_err()
    });
    assert!(crate::Cancelled::is_io(&error));
    assert!(!child.child.try_wait().unwrap().unwrap().success());
}
