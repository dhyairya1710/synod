//! One capability-free Windows AppContainer and one private job per launch.
//! The verifier receives RX on its disposable snapshot. An offline CLI probe
//! receives a different, empty writable directory. Never retry either unconfined.
use super::*;
pub(in crate::workflows::repository) mod broker;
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
    fn grant(
        dir: &Path,
        cancel: &CancellationToken,
        mode: Mode,
        timeout: Duration,
    ) -> io::Result<Self> {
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
        let access = match mode {
            Mode::Verifier => "RX",
            Mode::Offline => "M",
        };
        let mut cmd = Command::new(Path::new(&system_root()?).join("System32/icacls.exe"));
        cmd.current_dir(dir)
            .arg(dir)
            .arg("/grant")
            .arg(format!("*{text}:(OI)(CI){access}"));
        if !supervised_output(cancel, &mut cmd, &[], timeout.min(Duration::from_secs(20)))?
            .status
            .success()
        {
            return Err(io::Error::other("Sandbox directory inaccessible"));
        }
        if matches!(mode, Mode::Offline) {
            // Codex canonicalizes its home. Make its immediate parent the
            // ACL-granted scratch, never the host's temp or profile directory.
            std::fs::create_dir(dir.join("codex-home"))?;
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
#[derive(Clone, Copy)]
enum Mode {
    Verifier,
    Offline,
}

struct Run<'a> {
    dir: &'a Path,
    exe: &'a Path,
    line: &'a str,
    mode: Mode,
    timeout: Duration,
}

fn launch(
    run: &Run<'_>,
    sid: &Sid,
    input: HANDLE,
    output: HANDLE,
    stderr: Option<HANDLE>,
) -> io::Result<(OwnedHandle, OwnedHandle)> {
    let exe = wide(run.exe);
    let mut line = wide(run.line);
    let cwd = wide(run.dir);
    let mut vars = std::ffi::OsString::new();
    for key in [
        "APPDATA",
        "CI",
        "CODEX_HOME",
        "HOME",
        "LOCALAPPDATA",
        "SystemRoot",
        "TEMP",
        "TMP",
        "USERPROFILE",
        "windir",
    ] {
        let value = match (key, run.mode) {
            ("CI", _) => "1".into(),
            ("SystemRoot" | "windir", _) => system_root()?,
            ("CODEX_HOME", Mode::Offline) => run.dir.join("codex-home").into_os_string(),
            (_, Mode::Offline) => run.dir.as_os_str().to_owned(),
            ("APPDATA" | "CODEX_HOME" | "HOME", Mode::Verifier) => continue,
            (_, Mode::Verifier) => std::env::var_os(key).unwrap_or_default(),
        };
        vars.push(key);
        vars.push("=");
        vars.push(value);
        vars.push("\0");
    }
    let env = wide(vars);
    let capabilities = SECURITY_CAPABILITIES {
        AppContainerSid: sid.0,
        ..Default::default()
    };
    let mut handles = vec![input, output];
    handles.extend(stderr);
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
        for &handle in &handles {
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
                size_of_val(handles.as_slice()),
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
        si.StartupInfo.hStdError = stderr.unwrap_or(output);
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
    execute(
        cancel,
        Run {
            dir,
            exe: node,
            line: &format!("node.exe {FLAGS}"),
            mode: Mode::Verifier,
            timeout: Duration::from_secs(300),
        },
    )
}

pub(in crate::workflows::repository) fn codex_version(
    cancel: &CancellationToken,
    exe: &Path,
) -> io::Result<(i32, String)> {
    let scratch = tempfile::tempdir()?;
    let result = execute(
        cancel,
        Run {
            dir: scratch.path(),
            exe,
            line: "codex.exe --version",
            mode: Mode::Offline,
            timeout: Duration::from_secs(12),
        },
    );
    scratch.close()?;
    result
}

fn execute(cancel: &CancellationToken, run: Run<'_>) -> io::Result<(i32, String)> {
    cancel.check()?;
    let start = Instant::now();
    let sid = Sid::grant(run.dir, cancel, run.mode, run.timeout)?;
    let (input, eof) = io::pipe()?;
    drop(eof);
    let (reader, output) = io::pipe()?;
    cancel.check()?;
    if start.elapsed() >= run.timeout {
        return Err(io::ErrorKind::TimedOut.into());
    }
    // Only stdout is part of the version protocol. Never parse CLI startup
    // warnings (or expose their paths in the journal). Login status and the
    // verifier intentionally consume diagnostics as well.
    let sink = (run.line == "codex.exe --version")
        .then(|| std::fs::File::create("NUL"))
        .transpose()?;
    let (job, process) = launch(
        &run,
        &sid,
        input.as_raw_handle(),
        output.as_raw_handle(),
        sink.as_ref().map(AsRawHandle::as_raw_handle),
    )
    .map_err(|e| io::Error::other(format!("launch {e}")))?;
    drop((input, output));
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
        // Wait for process termination after closing the kill-on-close job.
        // The child can close its own pipes early and still hold scratch files.
        struct Finish<'a>(Option<OwnedHandle>, &'a OwnedHandle);
        impl Drop for Finish<'_> {
            fn drop(&mut self) {
                drop(self.0.take());
                // SAFETY: the process handle outlives this guard.
                unsafe {
                    WaitForSingleObject(self.1.as_raw_handle(), 5000);
                }
            }
        }
        let _job = Finish(Some(job), &process);
        loop {
            cancel.check()?;
            if start.elapsed() >= run.timeout {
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

// Some Windows hosts allow I/O but deny GetFinalPathNameByHandle inside
// AppContainer. Codex canonicalizes CODEX_HOME after --version. Require a
// working, signed-out isolated home before touching any broker credential.
pub(in crate::workflows::repository) fn isolated_home(
    cancel: &CancellationToken,
    exe: &Path,
) -> Result<()> {
    let scratch = tempfile::tempdir().map_err(|_| "agent_isolation")?;
    let result = execute(
        cancel,
        Run {
            dir: scratch.path(),
            exe,
            line: "codex.exe login status",
            mode: Mode::Offline,
            timeout: Duration::from_secs(12),
        },
    );
    scratch.close().map_err(|_| "agent_isolation")?;
    let (code, output) = result.map_err(|e| match (cancel.is_cancelled(), e.kind()) {
        (true, _) => "cancelled",
        (_, io::ErrorKind::TimedOut) => "agent_version_timeout",
        _ => "agent_isolation",
    })?;
    home_result(code, &output)
}

fn home_result(code: i32, output: &str) -> Result<()> {
    let message = output.to_ascii_lowercase();
    if code == 1 && message.contains("canonicalize codex_home") && message.contains("os error 5)") {
        return Err("agent_scratch_home");
    }
    if code == 1
        && message
            .lines()
            .last()
            .is_some_and(|s| s.trim() == "not logged in")
    {
        return Ok(());
    }
    Err("agent_isolation")
}

#[test]
fn isolated_home_requires_explicit_signed_out_result() {
    assert_eq!(home_result(1, "Not logged in\r\n"), Ok(()));
    assert_eq!(
        home_result(
            1,
            "Failed to canonicalize CODEX_HOME: Access is denied. (os error 5)"
        ),
        Err("agent_scratch_home")
    );
    for (status, line) in [
        (0, "Logged in"),
        (0, "Not logged in"),
        (1, ""),
        (1, "access denied"),
    ] {
        assert_eq!(home_result(status, line), Err("agent_isolation"));
    }
}

#[test]
#[ignore = "classify native Codex support on a disposable Windows image"]
fn installed_codex_home_capability() {
    let exe = executable("codex").unwrap();
    let cancel = CancellationToken::new();
    let (code, result) = codex_version(&cancel, &exe).unwrap();
    assert_eq!(code, 0);
    assert_eq!(
        super::super::agents::parse_version("codex", result.as_bytes()).as_deref(),
        Some("0.177.4")
    );
    match isolated_home(&cancel, &exe) {
        Ok(()) => eprintln!("ISOLATED_HOME_SIGNED_OUT"),
        Err("agent_scratch_home") => eprintln!("ISOLATED_HOME_OS_DENIAL"),
        Err(reason) => panic!("unexpected isolated Codex startup failure: {reason}"),
    }
}

#[test]
#[ignore = "requires a supported Windows Codex install"]
fn installed_codex_offline() {
    let exe = executable("codex").unwrap();
    isolated_home(&CancellationToken::new(), &exe).unwrap();
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{
        fs,
        net::{TcpListener, TcpStream},
    };

    // No Node permission flags, CLI deny rules or LLM. Any denials in this
    // fixture must come from Windows. Only use synthetic paths and content.
    #[test]
    fn offline_cli_can_write_scratch_only_and_cannot_reach_listener() {
        let outside = tempfile::tempdir().unwrap();
        let marker = outside.path().join("private");
        fs::write(&marker, "original").unwrap();
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = listener.local_addr().unwrap();
        let client = TcpStream::connect(addr).unwrap();
        let (socket, peer) = listener.accept().unwrap();
        assert_eq!(peer, client.local_addr().unwrap());
        drop((client, socket));
        listener.set_nonblocking(true).unwrap();
        let scratch = tempfile::tempdir().unwrap();
        let path = scratch.path().to_owned();
        let script = format!(
            r#"
const fs = require('node:fs'), assert = require('node:assert/strict');
const denied = e => ['EACCES','EPERM'].includes(e.code);
const other = {};
const port = {};
assert.equal(process.env.PATH, undefined);
assert.equal(process.env.SYNOD_CHAT_KEY, undefined);
assert.equal(process.env.CODEX_HOME, require('node:path').join(process.cwd(),'codex-home'));
assert(fs.statSync(process.env.CODEX_HOME).isDirectory());
assert.equal(fs.readFileSync(0).length, 0);
fs.writeFileSync('result', 'scratch');
assert.equal(fs.readFileSync('result','utf8'), 'scratch');
assert.throws(() => fs.readFileSync(other), denied);
assert.throws(() => fs.writeFileSync(other,'changed'), denied);
const socket = require('node:net').connect(port, '127.0.0.1');
socket.setTimeout(5000, () => socket.destroy(new Error('no OS result')));
socket.once('connect', () => assert.fail('connected'));
socket.once('error', e => {{
  assert(denied(e) || (e.code === 'ETIMEDOUT' && e.syscall === 'connect'
      && e.address === '127.0.0.1' && e.port === port));
  console.log('denied');
}});
"#,
            json!(marker),
            addr.port()
        );
        fs::write(path.join("probe.cjs"), script).unwrap();
        let result = execute(
            &CancellationToken::new(),
            Run {
                dir: &path,
                exe: &executable("node").unwrap(),
                line: "node.exe --preserve-symlinks-main probe.cjs",
                mode: Mode::Offline,
                timeout: Duration::from_secs(20),
            },
        );
        assert!(
            path.join("result").exists(),
            "scratch unavailable: {result:?}"
        );
        let (code, log) = result.unwrap();
        assert_eq!(code, 0, "{log}");
        assert!(log.contains("denied"));
        assert_eq!(fs::read_to_string(marker).unwrap(), "original");
        assert_eq!(fs::read_to_string(path.join("result")).unwrap(), "scratch");
        assert_eq!(
            listener.accept().unwrap_err().kind(),
            io::ErrorKind::WouldBlock
        );
        scratch.close().unwrap();
        assert!(!path.exists());
    }

    #[test]
    fn offline_cli_cancel_and_timeout_release_live_scratch() {
        for stop in [true, false] {
            let scratch = tempfile::tempdir().unwrap();
            let path = scratch.path().to_owned();
            let cancel = CancellationToken::new();
            fs::write(
                path.join("wait.cjs"),
                r#"
const fs = require('node:fs');
const fd = fs.openSync('alive','w');
setInterval(() => fs.writeSync(fd, 'x'), 50);
"#,
            )
            .unwrap();
            let started = Instant::now();
            let result = std::thread::scope(|scope| {
                if stop {
                    scope.spawn(|| {
                        while !path.join("alive").exists() {
                            assert!(started.elapsed() < Duration::from_secs(14));
                            std::thread::sleep(Duration::from_millis(20));
                        }
                        cancel.cancel();
                    });
                }
                execute(
                    &cancel,
                    Run {
                        dir: &path,
                        exe: &executable("node").unwrap(),
                        line: "node.exe --preserve-symlinks-main wait.cjs",
                        mode: Mode::Offline,
                        timeout: Duration::from_secs(if stop { 20 } else { 5 }),
                    },
                )
            });
            assert!(path.join("alive").is_file(), "{result:?}");
            assert_eq!(result.unwrap_err().kind() == io::ErrorKind::TimedOut, !stop);
            assert_eq!(cancel.is_cancelled(), stop);
            scratch.close().unwrap();
            assert!(!path.exists());
        }
    }
}
