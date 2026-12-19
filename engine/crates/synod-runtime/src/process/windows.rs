//! Rust keeps ownership of the process, primary thread and redirected pipes.
//! The anonymous job handle is never passed to the child.
use std::io;
use std::os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle};
use std::os::windows::process::{ChildExt, CommandExt};
use std::process::{Child, Command, ExitStatus};
use std::ptr::{null, null_mut};
use std::time::Instant;
use windows_sys::Win32::System::JobObjects::*;
use windows_sys::Win32::System::Threading::{
    CREATE_NEW_PROCESS_GROUP, CREATE_SUSPENDED, ResumeThread,
};

use super::{ProcessError, pause};
use crate::CancellationToken;

pub(super) struct Tree {
    job: OwnedHandle,
    assigned: bool,
}

impl Tree {
    pub(super) fn prepare(command: &mut Command) -> io::Result<Self> {
        // SAFETY: null security attributes create a non-inheritable handle. A
        // null name creates a fresh job, with no existing shared identity.
        let handle = unsafe { CreateJobObjectW(null(), null()) };
        if handle.is_null() {
            return Err(io::Error::last_os_error());
        }
        // SAFETY: CreateJobObjectW transferred a valid, uniquely owned handle.
        let job = unsafe { OwnedHandle::from_raw_handle(handle) };
        let tree = Self {
            job,
            assigned: false,
        };
        tree.configure(JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE, 0)?;
        command.creation_flags(CREATE_SUSPENDED | CREATE_NEW_PROCESS_GROUP);
        Ok(tree)
    }

    pub(super) fn limit(&self, active: u32) -> io::Result<()> {
        self.configure(
            JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE | JOB_OBJECT_LIMIT_ACTIVE_PROCESS,
            active,
        )
    }

    fn configure(&self, flags: JOB_OBJECT_LIMIT, active: u32) -> io::Result<()> {
        let mut limits = JOBOBJECT_EXTENDED_LIMIT_INFORMATION::default();
        limits.BasicLimitInformation.LimitFlags = flags;
        limits.BasicLimitInformation.ActiveProcessLimit = active;
        // SAFETY: the job is live and the initialized limits match the class
        // and byte count. Windows copies them during this call.
        let ok = unsafe {
            SetInformationJobObject(
                self.job.as_raw_handle(),
                JobObjectExtendedLimitInformation,
                (&raw const limits).cast(),
                size_of_val(&limits) as u32,
            )
        };
        if ok == 0 {
            return Err(io::Error::last_os_error());
        }
        Ok(())
    }

    pub(super) fn start(
        &mut self,
        child: &mut Child,
        cancel: &CancellationToken,
    ) -> io::Result<()> {
        // SAFETY: both handles are borrowed for this call. The primary thread
        // has not run. Never request breakaway from a caller's enclosing job.
        if unsafe { AssignProcessToJobObject(self.job.as_raw_handle(), child.as_raw_handle()) } == 0
        {
            return Err(ProcessError::Assignment(io::Error::last_os_error()).into());
        }
        self.assigned = true;
        cancel.check()?;
        // SAFETY: Child owns this exact primary thread handle for the call.
        // Only remove the single suspension requested by prepare.
        let previous = unsafe { ResumeThread(child.main_thread_handle().as_raw_handle()) };
        if previous != 1 {
            let error = if previous == u32::MAX {
                io::Error::last_os_error()
            } else {
                io::Error::other(format!(
                    "unexpected primary thread suspend count {previous}"
                ))
            };
            return Err(ProcessError::Resume(error).into());
        }
        Ok(())
    }

    fn active(&self) -> io::Result<u32> {
        let mut info = JOBOBJECT_BASIC_ACCOUNTING_INFORMATION::default();
        // SAFETY: Windows writes a fixed-size accounting record to the live
        // matching buffer. The optional return-length pointer may be null.
        let ok = unsafe {
            QueryInformationJobObject(
                self.job.as_raw_handle(),
                JobObjectBasicAccountingInformation,
                (&raw mut info).cast(),
                size_of_val(&info) as u32,
                null_mut(),
            )
        };
        if ok == 0 {
            return Err(io::Error::last_os_error());
        }
        Ok(info.ActiveProcesses)
    }

    pub(super) fn poll(&self, child: &mut Child) -> io::Result<Option<bool>> {
        Ok(child.try_wait()?.map(|status| status.success()))
    }

    pub(super) fn release(&self, child: &mut Child) -> io::Result<ExitStatus> {
        let status = child.wait()?;
        self.configure(0, 0)?;
        Ok(status)
    }

    pub(super) fn stop(&self, child: &mut Child, deadline: Instant) -> io::Result<ExitStatus> {
        if self.assigned {
            // SAFETY: this private job handle stays valid until cleanup returns.
            // Termination targets this job and its descendants only.
            if unsafe { TerminateJobObject(self.job.as_raw_handle(), 1) } == 0 {
                return Err(io::Error::last_os_error());
            }
            while self.active()? != 0 {
                pause(deadline)?;
            }
        } else if child.try_wait()?.is_none() {
            // Assignment failed or cancellation arrived before assignment.
            // No user code has run in the suspended process.
            child.kill()?;
        }
        loop {
            if let Some(status) = child.try_wait()? {
                return Ok(status);
            }
            pause(deadline)?;
        }
    }

    #[cfg(test)]
    pub(super) fn deny_assignment(&self) {
        // A zero active-process quota forces a real OS assignment failure.
        self.configure(
            JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE | JOB_OBJECT_LIMIT_ACTIVE_PROCESS,
            0,
        )
        .unwrap();
    }
}
