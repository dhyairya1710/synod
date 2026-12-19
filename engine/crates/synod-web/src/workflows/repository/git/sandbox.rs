//! Run the fixed Node check with a unique capability-free AppContainer SID.
//! The temporary AppContainer profile is removed on normal exit. The only new
//! grant is RX on the disposable candidate. Never retry with a normal token.
use super::*;
use std::ffi::OsStr;
use std::io::{self, Read};
use std::os::windows::{
    ffi::OsStrExt,
    io::{AsRawHandle, FromRawHandle, OwnedHandle},
};
use std::ptr::{null, null_mut};
use std::time::Instant;
use windows_sys::Win32::{
    Foundation::*,
    Security::{
        Authorization::ConvertSidToStringSidW,
        Isolation::{CreateAppContainerProfile, DeleteAppContainerProfile},
        *,
    },
    System::{JobObjects::*, Threading::*},
};

fn wide(value: impl AsRef<OsStr>) -> Vec<u16> {
    value.as_ref().encode_wide().chain([0]).collect()
}
fn checked(ok: i32) -> io::Result<()> {
    if ok == 0 {
        Err(io::Error::last_os_error())
    } else {
        Ok(())
    }
}
struct Sid(PSID, Vec<u16>);
impl Drop for Sid {
    fn drop(&mut self) {
        // SAFETY: CreateAppContainerProfile transferred ownership.
        unsafe {
            FreeSid(self.0);
            DeleteAppContainerProfile(self.1.as_ptr());
        }
    }
}
impl Sid {
    fn grant(dir: &Path, cancel: &CancellationToken) -> io::Result<Self> {
        let name = wide(format!(
            "Synod.Check.{}",
            synod_conversation::Uuid::new_v4()
        ));
        let mut raw = null_mut();
        let mut value = null_mut();
        // SAFETY: name is NUL terminated and both out-pointers live through each call.
        let (sid, text) = unsafe {
            if CreateAppContainerProfile(
                name.as_ptr(),
                name.as_ptr(),
                name.as_ptr(),
                null(),
                0,
                &mut raw,
            ) < 0
            {
                return Err(io::Error::other("AppContainer unavailable"));
            }
            let sid = Self(raw, name);
            checked(ConvertSidToStringSidW(sid.0, &mut value))?;
            let mut len = 0;
            while *value.add(len) != 0 {
                len += 1;
            }
            let text = String::from_utf16_lossy(std::slice::from_raw_parts(value, len));
            LocalFree(value.cast());
            (sid, text)
        };
        let mut cmd = Command::new(Path::new(&system_root()?).join("System32/icacls.exe"));
        cmd.current_dir(dir)
            .arg(dir)
            .arg("/grant")
            .arg(format!("*{text}:(OI)(CI)RX"));
        if !supervised_output(cancel, &mut cmd, &[], Duration::from_secs(20))?
            .status
            .success()
        {
            return Err(io::Error::other("Check directory inaccessible"));
        }
        Ok(sid)
    }
}

fn system_root() -> io::Result<std::ffi::OsString> {
    std::env::var_os("SystemRoot").ok_or_else(|| io::Error::other("Missing Windows root"))
}

struct Attributes(LPPROC_THREAD_ATTRIBUTE_LIST);
impl Drop for Attributes {
    fn drop(&mut self) {
        // SAFETY: allocated storage and values in launch outlive this guard.
        unsafe { DeleteProcThreadAttributeList(self.0) }
    }
}

pub(super) const FLAGS: &str = "--test --test-isolation=none --permission --allow-fs-read=. --preserve-symlinks --preserve-symlinks-main --test-reporter=tap";
fn launch(
    dir: &Path,
    node: &Path,
    sid: &Sid,
    input: HANDLE,
    output: HANDLE,
) -> io::Result<(OwnedHandle, OwnedHandle)> {
    let exe = wide(node);
    let mut line = wide(format!("node.exe {FLAGS}"));
    let cwd = wide(dir);
    let mut vars = std::ffi::OsString::from("CI=1\0");
    for key in [
        "LOCALAPPDATA",
        "SystemRoot",
        "TEMP",
        "TMP",
        "USERPROFILE",
        "windir",
    ] {
        if let Some(value) = std::env::var_os(key) {
            vars.push(key);
            vars.push("=");
            vars.push(value);
            vars.push("\0");
        }
    }
    let env = wide(vars);
    let capabilities = SECURITY_CAPABILITIES {
        AppContainerSid: sid.0,
        ..Default::default()
    };
    let handles = [input, output];
    // SAFETY: use a fresh job, set limits before launch, and attach it atomically.
    // Only the two pipe ends in the explicit allowlist may be inherited.
    unsafe {
        let raw = CreateJobObjectW(null(), null());
        if raw.is_null() {
            return Err(io::Error::last_os_error());
        }
        let job = OwnedHandle::from_raw_handle(raw);
        let mut limits = JOBOBJECT_EXTENDED_LIMIT_INFORMATION::default();
        limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_ACTIVE_PROCESS
            | JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE
            | JOB_OBJECT_LIMIT_PROCESS_MEMORY;
        limits.BasicLimitInformation.ActiveProcessLimit = 1;
        limits.ProcessMemoryLimit = 768 * 1024 * 1024;
        checked(SetInformationJobObject(
            raw,
            JobObjectExtendedLimitInformation,
            (&raw const limits).cast(),
            size_of_val(&limits) as u32,
        ))?;
        let mut size = 0;
        InitializeProcThreadAttributeList(null_mut(), 3, 0, &mut size);
        if size == 0 {
            return Err(io::Error::last_os_error());
        }
        let mut storage = vec![0usize; size.div_ceil(size_of::<usize>())];
        let list = storage.as_mut_ptr().cast();
        checked(InitializeProcThreadAttributeList(list, 3, 0, &mut size))?;
        let _guard = Attributes(list);
        for handle in handles {
            checked(SetHandleInformation(
                handle,
                HANDLE_FLAG_INHERIT,
                HANDLE_FLAG_INHERIT,
            ))?;
        }
        for (key, ptr, len) in [
            (
                PROC_THREAD_ATTRIBUTE_HANDLE_LIST,
                handles.as_ptr().cast(),
                size_of_val(&handles),
            ),
            (
                PROC_THREAD_ATTRIBUTE_JOB_LIST,
                (&raw const raw).cast(),
                size_of_val(&raw),
            ),
            (
                PROC_THREAD_ATTRIBUTE_SECURITY_CAPABILITIES,
                (&raw const capabilities).cast(),
                size_of_val(&capabilities),
            ),
        ] {
            checked(UpdateProcThreadAttribute(
                list,
                0,
                key as usize,
                ptr,
                len,
                null_mut(),
                null(),
            ))?;
        }
        let mut si = STARTUPINFOEXW {
            lpAttributeList: list,
            ..Default::default()
        };
        si.StartupInfo.cb = size_of::<STARTUPINFOEXW>() as u32;
        si.StartupInfo.dwFlags = STARTF_USESTDHANDLES;
        si.StartupInfo.hStdInput = input;
        si.StartupInfo.hStdOutput = output;
        si.StartupInfo.hStdError = output;
        let mut pi = PROCESS_INFORMATION::default();
        checked(CreateProcessW(
            exe.as_ptr(),
            line.as_mut_ptr(),
            null(),
            null(),
            1,
            CREATE_NO_WINDOW | CREATE_UNICODE_ENVIRONMENT | EXTENDED_STARTUPINFO_PRESENT,
            env.as_ptr().cast(),
            cwd.as_ptr(),
            &si.StartupInfo,
            &mut pi,
        ))?;
        drop(OwnedHandle::from_raw_handle(pi.hThread));
        Ok((job, OwnedHandle::from_raw_handle(pi.hProcess)))
    }
}

pub(super) fn run(
    cancel: &CancellationToken,
    dir: &Path,
    node: &Path,
) -> io::Result<(i32, String)> {
    let sid = Sid::grant(dir, cancel).map_err(|e| io::Error::other(format!("grant {e}")))?;
    let (input, eof) = io::pipe()?;
    drop(eof);
    let (reader, output) = io::pipe()?;
    cancel.check()?;
    let (job, process) = launch(
        dir,
        node,
        &sid,
        input.as_raw_handle(),
        output.as_raw_handle(),
    )
    .map_err(|e| io::Error::other(format!("launch {e}")))?;
    drop((input, output));
    let start = Instant::now();
    std::thread::scope(|scope| {
        let drain = scope.spawn(move || {
            let mut bytes = vec![];
            let max = 4 * 1024 * 1024;
            reader.take(max + 1).read_to_end(&mut bytes)?;
            if bytes.len() as u64 > max {
                return Err(io::Error::other("Check output limit"));
            }
            Ok(String::from_utf8_lossy(&bytes).into_owned())
        });
        // Drop the last job handle *inside* the scope on every return, before
        // joining the reader. A cancelled check cannot keep the pipe open.
        let _job = job;
        loop {
            cancel.check()?;
            if start.elapsed() > Duration::from_secs(300) {
                return Err(io::ErrorKind::TimedOut.into());
            }
            // SAFETY: the parent owns the process handle until after the wait.
            unsafe {
                match WaitForSingleObject(process.as_raw_handle(), 25) {
                    WAIT_TIMEOUT => continue,
                    WAIT_OBJECT_0 => {
                        let mut code = 0;
                        checked(GetExitCodeProcess(process.as_raw_handle(), &mut code))?;
                        return Ok((code as i32, drain.join().expect("check reader")?));
                    }
                    _ => return Err(io::Error::last_os_error()),
                }
            }
        }
    })
}
