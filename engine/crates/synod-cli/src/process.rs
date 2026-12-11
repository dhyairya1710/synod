//! Own the lifetime of commands and their pipe readers, including cancellation
//! while a child is blocked on input or a descendant still holds a pipe.
use std::io;
use std::process::{Child, Command, ExitStatus};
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

fn kill_group(child: &mut Child) {
    #[cfg(unix)]
    // Each supervised child leads the process group established in spawn().
    unsafe { libc::kill(-(child.id() as i32), libc::SIGKILL); }
    #[cfg(not(unix))]
    let _ = child.kill();
}

pub fn wait(child: &mut Child, timeout: Option<Duration>, keep_owner: bool) -> io::Result<ExitStatus> {
    let start = Instant::now();
    loop {
        if let Err(err) = check_cancelled().and_then(|()| {
            if timeout.is_some_and(|limit| start.elapsed() >= limit) {
                Err(io::Error::new(io::ErrorKind::TimedOut, "clipboard command timed out"))
            } else { Ok(()) }
        }) {
            kill_group(child);
            child.wait()?;
            return Err(err);
        }
        if let Some(status) = child.try_wait()? {
            if !(keep_owner && status.success()) { kill_group(child); }
            return Ok(status);
        }
        std::thread::sleep(Duration::from_millis(20));
    }
}
