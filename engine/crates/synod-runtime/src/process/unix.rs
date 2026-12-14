use std::io;
use std::os::unix::process::CommandExt;
use std::process::{Child, Command, ExitStatus};
use std::time::Instant;

use super::pause;
use crate::CancellationToken;

pub(super) struct Tree;

impl Tree {
    pub(super) fn prepare(command: &mut Command) -> io::Result<Self> {
        command.process_group(0);
        #[cfg(target_os = "linux")]
        {
            // SAFETY: this process-wide option takes an integer and no pointers.
            if unsafe { libc::prctl(libc::PR_SET_CHILD_SUBREAPER, 1, 0, 0, 0) } != 0 {
                return Err(io::Error::last_os_error());
            }
            supervise_group(command);
        }
        Ok(Self)
    }

    pub(super) fn start(&mut self, _: &mut Child, cancel: &CancellationToken) -> io::Result<()> {
        cancel.check()?;
        Ok(())
    }

    // Keep the leader waitable until signalling is finished. try_wait would
    // reap it, allowing its numeric group ID to be recycled before cleanup.
    pub(super) fn poll(&self, child: &mut Child) -> io::Result<Option<bool>> {
        loop {
            // SAFETY: zero is a valid empty siginfo_t. waitid writes only to
            // this record and selects only the child owned by this guard.
            let mut info: libc::siginfo_t = unsafe { std::mem::zeroed() };
            // SAFETY: the record is writable and the child has not been reaped.
            let result = unsafe {
                libc::waitid(
                    libc::P_PID,
                    child.id() as libc::id_t,
                    &mut info,
                    libc::WEXITED | libc::WNOHANG | libc::WNOWAIT,
                )
            };
            if result == 0 {
                // SAFETY: WEXITED supplies SIGCHLD fields, or leaves si_pid
                // zero when no status is ready. Read status only on exit.
                return Ok(unsafe {
                    (info.si_pid() != 0)
                        .then(|| info.si_code == libc::CLD_EXITED && info.si_status() == 0)
                });
            }
            let error = io::Error::last_os_error();
            if error.kind() != io::ErrorKind::Interrupted {
                return Err(error);
            }
        }
    }

    pub(super) fn release(&self, child: &mut Child) -> io::Result<ExitStatus> {
        child.wait()
    }

    pub(super) fn stop(&self, child: &mut Child, deadline: Instant) -> io::Result<ExitStatus> {
        self.poll(child)?;
        let group = child.id() as libc::pid_t;
        if group <= 1 {
            return Err(io::Error::other("invalid managed process group"));
        }
        // SAFETY: process_group(0) made the still-owned unreaped child the
        // group leader. A negative PGID addresses only that group.
        if unsafe { libc::kill(-group, libc::SIGKILL) } != 0 {
            let error = io::Error::last_os_error();
            if error.raw_os_error() != Some(libc::ESRCH) {
                return Err(error);
            }
        }
        let status = loop {
            match child.try_wait() {
                Ok(Some(status)) => break status,
                Ok(None) => pause(deadline)?,
                Err(e) if e.kind() == io::ErrorKind::Interrupted => continue,
                Err(e) => return Err(e),
            }
        };
        #[cfg(target_os = "linux")]
        loop {
            // SAFETY: reap only adopted children in our group. No pointer is
            // required when discarding status. Never signal after reaping.
            let pid = unsafe { libc::waitpid(-group, std::ptr::null_mut(), libc::WNOHANG) };
            if pid > 0 {
                continue;
            }
            if pid == 0 {
                pause(deadline)?;
                continue;
            }
            let error = io::Error::last_os_error();
            match error.raw_os_error() {
                Some(libc::ECHILD) => break,
                Some(libc::EINTR) => continue,
                _ => return Err(error),
            }
        }
        Ok(status)
    }
}

// A parent-death signal alone only reaches the immediate child. Keep the group
// leader alive until exec's child exits so it can relay CLI death to the group.
// A successful clipboard owner may outlive its launcher, as selected in wait().
#[cfg(target_os = "linux")]
fn supervise_group(command: &mut Command) {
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
            if libc::signal(
                libc::SIGUSR1,
                terminate_group as *const () as libc::sighandler_t,
            ) == libc::SIG_ERR
                || libc::prctl(libc::PR_SET_PDEATHSIG, libc::SIGUSR1) != 0
            {
                return Err(io::Error::last_os_error());
            }
            if libc::getppid() as u32 != owner {
                return Err(io::Error::from_raw_os_error(libc::EINTR));
            }
            let pid = libc::fork();
            if pid < 0 {
                return Err(io::Error::last_os_error());
            }
            if pid == 0 {
                libc::signal(libc::SIGUSR1, libc::SIG_DFL);
                return Ok(());
            }

            // Do not hold open the exec-error pipe, output pipes or SQLite locks.
            if libc::syscall(libc::SYS_close_range, 0u32, u32::MAX, 0u32) != 0 {
                let mut limit = libc::rlimit {
                    rlim_cur: 0,
                    rlim_max: 0,
                };
                if libc::getrlimit(libc::RLIMIT_NOFILE, &mut limit) != 0 {
                    terminate_group(0);
                }
                for fd in 0..limit.rlim_cur {
                    libc::close(fd as i32);
                }
            }
            let mut status = 0;
            loop {
                if libc::waitpid(pid, &mut status, 0) == pid {
                    break;
                }
                if io::Error::last_os_error().raw_os_error() != Some(libc::EINTR) {
                    terminate_group(0);
                }
            }
            if libc::WIFEXITED(status) {
                libc::_exit(libc::WEXITSTATUS(status));
            }
            libc::_exit(128 + libc::WTERMSIG(status));
        });
    }
}
