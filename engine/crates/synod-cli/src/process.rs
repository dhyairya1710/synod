//! Own the lifetime of commands and their pipe readers, including cancellation
//! while a child is blocked on input or a descendant still holds a pipe.
use std::io::{self, Read};
use std::process::{Child, Command, ExitStatus, Output, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant};

pub static CANCELLED: AtomicBool = AtomicBool::new(false);

#[cfg(unix)]
pub fn install_signal_handlers() -> io::Result<()> {
    extern "C" fn cancel(_: libc::c_int) {
        CANCELLED.store(true, Ordering::Relaxed);
    }
    for sig in [libc::SIGINT, libc::SIGTERM] {
        // The handler only stores a lock-free atomic flag.
        if unsafe { libc::signal(sig, cancel as *const () as libc::sighandler_t) } == libc::SIG_ERR {
            return Err(io::Error::last_os_error());
        }
    }
    Ok(())
}

pub fn check_cancelled() -> io::Result<()> {
    if CANCELLED.load(Ordering::Relaxed) {
        return Err(io::Error::new(io::ErrorKind::Interrupted, "execution cancelled"));
    }
    Ok(())
}

pub fn spawn(command: &mut Command) -> io::Result<Child> {
    check_cancelled()?;
    #[cfg(unix)]
    std::os::unix::process::CommandExt::process_group(command, 0);
    #[cfg(target_os = "linux")]
    {
        // Adopt orphaned descendants before starting a supervisor. Container
        // init processes do not always reap zombies left by group cancellation.
        // SAFETY: this prctl option accepts a single integer, no pointers.
        if unsafe { libc::prctl(libc::PR_SET_CHILD_SUBREAPER, 1, 0, 0, 0) } != 0 {
            return Err(io::Error::last_os_error());
        }
        supervise_group(command);
    }
    for attempt in 0..3 {
        match command.spawn() {
            Err(err) if err.kind() == io::ErrorKind::ExecutableFileBusy && attempt < 2 => {
                std::thread::sleep(Duration::from_millis(20));
                check_cancelled()?;
            }
            result => return result,
        }
    }
    unreachable!()
}

// A parent-death signal alone only reaches the immediate child. Keep the group
// leader alive until exec's child exits so it can relay CLI death to the group.
// A successful clipboard owner may outlive its launcher, as selected in wait().
#[cfg(target_os = "linux")]
fn supervise_group(command: &mut Command) {
    use std::os::unix::process::CommandExt;

    extern "C" fn terminate_group(_: libc::c_int) {
        // SAFETY: before installing this handler we check that this process is
        // the leader of its own group. kill and _exit are async-signal-safe.
        unsafe {
            libc::kill(0, libc::SIGKILL);
            libc::_exit(1);
        }
    }

    let owner = std::process::id();
    // SAFETY: no allocation, locks or Rust cleanup in the supervisor. The
    // exec branch returns to Command so its exec-error pipe remains intact.
    unsafe {
        command.pre_exec(move || {
            if libc::getpgrp() != libc::getpid() {
                return Err(io::Error::from_raw_os_error(libc::EPERM));
            }
            if libc::signal(libc::SIGUSR1, terminate_group as *const () as libc::sighandler_t) == libc::SIG_ERR
                || libc::prctl(libc::PR_SET_PDEATHSIG, libc::SIGUSR1) != 0
            {
                return Err(io::Error::last_os_error());
            }
            if libc::getppid() as u32 != owner {
                return Err(io::Error::from_raw_os_error(libc::EINTR));
            }
            let pid = libc::fork();
            if pid < 0 { return Err(io::Error::last_os_error()); }
            if pid == 0 {
                libc::signal(libc::SIGUSR1, libc::SIG_DFL);
                return Ok(());
            }

            // Do not hold open the exec-error pipe, output pipes or SQLite locks.
            if libc::syscall(libc::SYS_close_range, 0u32, u32::MAX, 0u32) != 0 {
                let mut limit = libc::rlimit { rlim_cur: 0, rlim_max: 0 };
                if libc::getrlimit(libc::RLIMIT_NOFILE, &mut limit) != 0 {
                    terminate_group(0);
                }
                for fd in 0..limit.rlim_cur {
                    libc::close(fd as i32);
                }
            }
            let mut status = 0;
            loop {
                if libc::waitpid(pid, &mut status, 0) == pid { break; }
                if io::Error::last_os_error().raw_os_error() != Some(libc::EINTR) {
                    terminate_group(0);
                }
            }
            if libc::WIFEXITED(status) { libc::_exit(libc::WEXITSTATUS(status)); }
            libc::_exit(128 + libc::WTERMSIG(status));
        });
    }
}

fn stop_group(child: &mut Child) -> io::Result<()> {
    #[cfg(unix)]
    // Each supervised child leads the process group established in spawn().
    unsafe { libc::kill(-(child.id() as i32), libc::SIGKILL); }
    #[cfg(not(unix))]
    let _ = child.kill();
    child.wait()?;
    #[cfg(target_os = "linux")]
    loop {
        // Reap only this group. Other workers own their own wait status.
        // SAFETY: waitpid accepts a null status pointer and a negative PGID.
        let pid = unsafe { libc::waitpid(-(child.id() as i32), std::ptr::null_mut(), 0) };
        if pid > 0 { continue; }
        let error = io::Error::last_os_error();
        match error.raw_os_error() {
            Some(libc::ECHILD) => break,
            Some(libc::EINTR) => continue,
            _ => return Err(error),
        }
    }
    Ok(())
}

pub fn wait(child: &mut Child, timeout: Option<Duration>, keep_owner: bool) -> io::Result<ExitStatus> {
    let start = Instant::now();
    loop {
        if let Err(err) = check_cancelled().and_then(|()| {
            if timeout.is_some_and(|limit| start.elapsed() >= limit) {
                Err(io::Error::new(io::ErrorKind::TimedOut, "clipboard command timed out"))
            } else { Ok(()) }
        }) {
            stop_group(child)?;
            return Err(err);
        }
        let result = child.try_wait().inspect_err(|_| {
            let _ = stop_group(child);
        })?;
        if let Some(status) = result {
            if !(keep_owner && status.success()) { stop_group(child)?; }
            return Ok(status);
        }
        std::thread::sleep(Duration::from_millis(20));
    }
}

pub fn output(command: &mut Command) -> io::Result<Output> {
    fn drain(mut pipe: impl Read) -> io::Result<Vec<u8>> {
        let mut bytes = Vec::new();
        pipe.read_to_end(&mut bytes)?;
        Ok(bytes)
    }
    let mut child = spawn(command.stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped()))?;
    let stdout = child.stdout.take().expect("piped stdout");
    let stderr = child.stderr.take().expect("piped stderr");
    std::thread::scope(|scope| {
        let out = scope.spawn(|| drain(stdout));
        let err = scope.spawn(|| drain(stderr));
        let status = wait(&mut child, None, false)?;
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
    let mut child = spawn(&mut command).unwrap();
    let group = child.id() as i32;
    assert!(wait(&mut child, None, false).unwrap().success());
    // Signal zero probes the entire group, including zombies awaiting waitpid.
    assert_eq!(unsafe { libc::kill(-group, 0) }, -1);
    assert_eq!(io::Error::last_os_error().raw_os_error(), Some(libc::ESRCH));
}
