//! Re-enter only this test in a fresh process. No production helper binary,
//! shell quoting, global environment changes or external provider required.
use super::*;
use crate::{RunnerError, runner::spawn_and_stream};
use std::{
    env, fs,
    path::{Path, PathBuf},
};

const LIMIT: Duration = Duration::from_secs(10);
const NAME: &str = "tree \u{0394} with spaces";
const ENTRY: &str = "process::tests::parallel_trees";

fn command_at(root: &Path, mode: &str) -> Command {
    let mut cmd = Command::new(root.join(format!("{NAME}{}", env::consts::EXE_SUFFIX)));
    cmd.current_dir(root)
        .env("SYNOD_TREE_TEST", mode)
        .env("SYNOD_TREE_VALUE", NAME)
        .args(["--exact", ENTRY, "--nocapture", "--skip", NAME]);
    cmd
}

fn helper(mode: &str) {
    let root = env::current_dir().unwrap();
    assert_eq!(root.file_name().unwrap(), NAME);
    assert_eq!(env::var("SYNOD_TREE_VALUE").unwrap(), NAME);
    assert!(env::args().any(|arg| arg == NAME));
    #[cfg(windows)]
    if mode == "measure" {
        measure(&root);
        return;
    }
    #[cfg(windows)]
    if mode == "owner" {
        let _managed = spawn(&CancellationToken::new(), &mut command_at(&root, "parent")).unwrap();
        let deadline = Instant::now() + LIMIT * 2;
        while !root.join("release").exists() && Instant::now() < deadline {
            std::thread::sleep(Duration::from_millis(10));
        }
        return;
    }
    #[cfg(windows)]
    if mode == "private-server" {
        let out = command_at(&root, "single").output().unwrap();
        assert!(out.status.success());
        assert!(String::from_utf8_lossy(&out.stdout).contains("child blocked"));
        println!("server limited");
        return;
    }
    #[cfg(windows)]
    if mode == "single" {
        let attempt = command_at(&root, "immediate").status();
        assert!(
            !attempt.is_ok_and(|status| status.success()),
            "descendant escaped job"
        );
        println!("child blocked");
        return;
    }
    if mode == "immediate" {
        std::process::exit(0);
    }
    if mode == "input" {
        let mut bytes = Vec::new();
        io::stdin().read_to_end(&mut bytes).unwrap();
        assert_eq!(bytes, b"sample");
        println!("received {NAME}");
        std::process::exit(0);
    }
    let next = match mode {
        "parent" => Some("child"),
        "child" => Some("grandchild"),
        "grandchild" => None,
        _ => panic!("unknown mode"),
    };
    // Intentionally retain all inherited stdio and outlive the direct parent.
    let _descendant = next.map(|role| command_at(&root, role).spawn().unwrap());
    println!("stdout {mode} {NAME}");
    eprintln!("stderr {mode} {NAME}");
    let temp = root.join(format!("{mode}.tmp"));
    fs::write(&temp, std::process::id().to_string()).unwrap();
    fs::rename(temp, root.join(mode)).unwrap();
    let deadline = Instant::now() + LIMIT * 2;
    while !root.join("release").exists() && Instant::now() < deadline {
        if mode == "parent"
            && let Ok(code) = fs::read_to_string(root.join("exit"))
            && let Ok(code) = code.parse::<i32>()
        {
            std::process::exit(code);
        }
        std::thread::sleep(Duration::from_millis(5));
    }
    // Independent fallback even if the supervising test dies.
    std::process::exit(93);
}

struct Fixture {
    _dir: tempfile::TempDir,
    root: PathBuf,
}

impl Fixture {
    fn new() -> Self {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join(NAME);
        fs::create_dir(&root).unwrap();
        let binary = root.join(format!("{NAME}{}", env::consts::EXE_SUFFIX));
        let exe = env::current_exe().unwrap();
        if fs::hard_link(&exe, &binary).is_err() {
            fs::copy(exe, binary).unwrap();
        }
        Self { _dir: dir, root }
    }

    fn command(&self, mode: &str) -> Command {
        command_at(&self.root, mode)
    }

    fn ready(&self) -> Vec<Observer> {
        let deadline = Instant::now() + LIMIT;
        ["parent", "child", "grandchild"]
            .map(|name| {
                let path = self.root.join(name);
                while !path.exists() {
                    assert!(Instant::now() < deadline, "no readiness from {name}");
                    std::thread::sleep(Duration::from_millis(5));
                }
                Observer::open(fs::read_to_string(path).unwrap().parse().unwrap())
            })
            .into()
    }

    fn finish(&self, code: i32) {
        fs::write(self.root.join("exit"), code.to_string()).unwrap();
    }
}

impl Drop for Fixture {
    fn drop(&mut self) {
        let _ = fs::write(self.root.join("release"), "stop");
    }
}

#[cfg(windows)]
struct Observer(std::os::windows::io::OwnedHandle);
#[cfg(windows)]
impl Observer {
    fn open(pid: u32) -> Self {
        use std::os::windows::io::FromRawHandle;
        use windows_sys::Win32::System::Threading::{OpenProcess, PROCESS_SYNCHRONIZE};
        // SAFETY: read-only wait access to our marker's live process. No
        // inheritance or termination rights. Check failure before adoption.
        let handle = unsafe { OpenProcess(PROCESS_SYNCHRONIZE, 0, pid) };
        assert!(!handle.is_null());
        // SAFETY: transfer the single newly acquired handle into its RAII owner.
        Self(unsafe { std::os::windows::io::OwnedHandle::from_raw_handle(handle) })
    }

    fn alive(&self) -> bool {
        use std::os::windows::io::AsRawHandle;
        use windows_sys::Win32::{
            Foundation::{WAIT_OBJECT_0, WAIT_TIMEOUT},
            System::Threading::WaitForSingleObject,
        };
        // SAFETY: self keeps this process handle valid during the zero-time wait.
        match unsafe { WaitForSingleObject(self.0.as_raw_handle(), 0) } {
            WAIT_OBJECT_0 => false,
            WAIT_TIMEOUT => true,
            _ => panic!("process wait failed"),
        }
    }
}

#[cfg(unix)]
struct Observer(i32);
#[cfg(unix)]
impl Observer {
    fn open(pid: u32) -> Self {
        Self(pid as i32)
    }
    fn alive(&self) -> bool {
        assert!(self.0 > 1);
        // SAFETY: zero probes only this recorded PID and delivers no signal.
        if unsafe { libc::kill(self.0, 0) } == 0 {
            return true;
        }
        assert_eq!(io::Error::last_os_error().raw_os_error(), Some(libc::ESRCH));
        false
    }
}

fn assert_gone(tree: &[Observer]) {
    let deadline = Instant::now() + Duration::from_secs(2);
    while tree.iter().any(Observer::alive) {
        assert!(
            Instant::now() < deadline,
            "managed process survived cleanup"
        );
        std::thread::sleep(Duration::from_millis(5));
    }
}

#[test]
fn parallel_trees() {
    if let Ok(mode) = env::var("SYNOD_TREE_TEST") {
        helper(&mode);
        return;
    }
    let a = Fixture::new();
    let b = Fixture::new();
    let stop = CancellationToken::new();
    let other = CancellationToken::new();
    std::thread::scope(|scope| {
        // The first tree never reads the prompt. Its writer will fill the pipe.
        let first = scope.spawn(|| {
            spawn_and_stream(
                &stop,
                a.command("parent"),
                Some(&vec![b'x'; 4 * 1024 * 1024]),
                None,
            )
        });
        let second = scope.spawn(|| spawn_and_stream(&other, b.command("parent"), None, None));
        let one = a.ready();
        let two = b.ready();
        assert!(one.iter().chain(&two).all(Observer::alive));
        let start = Instant::now();
        stop.cancel();
        assert!(matches!(
            first.join().unwrap(),
            Err(RunnerError::Cancelled(_))
        ));
        assert!(start.elapsed() < LIMIT);
        assert_gone(&one);
        assert!(two.iter().all(Observer::alive));
        b.finish(0);
        let (status, out, err) = second.join().unwrap().unwrap();
        assert!(status.success());
        assert!(out.contains(&format!("stdout grandchild {NAME}")));
        assert!(err.contains(&format!("stderr grandchild {NAME}")));
        assert_gone(&two);
    });
    let fresh = Fixture::new();
    let (status, out, _) = spawn_and_stream(
        &CancellationToken::new(),
        fresh.command("input"),
        Some(b"sample"),
        None,
    )
    .unwrap();
    assert!(status.success());
    assert!(out.contains(&format!("received {NAME}")));
}

#[test]
fn nonzero_exit_closes_inherited_pipes_and_preserves_output() {
    let case = Fixture::new();
    let token = CancellationToken::new();
    std::thread::scope(|scope| {
        let result = scope.spawn(|| output(&token, &mut case.command("parent")));
        let tree = case.ready();
        case.finish(42);
        let result = result.join().unwrap().unwrap();
        assert_eq!(result.status.code(), Some(42));
        assert!(
            String::from_utf8(result.stdout)
                .unwrap()
                .contains("stdout grandchild")
        );
        assert!(
            String::from_utf8(result.stderr)
                .unwrap()
                .contains("stderr grandchild")
        );
        assert_gone(&tree);
    });
}

#[test]
fn timeout_and_unwind_clean_up_live_descendants() {
    for timeout in [true, false] {
        let case = Fixture::new();
        let token = CancellationToken::new();
        let mut command = case.command("parent");
        command.stdout(Stdio::null()).stderr(Stdio::null());
        let mut child = spawn(&token, &mut command).unwrap();
        let tree = case.ready();
        if timeout {
            let err = child.wait(&token, Some(Duration::ZERO)).unwrap_err();
            assert!(matches!(
                RunnerError::from(err),
                RunnerError::Process(ProcessError::Timeout(_))
            ));
            let first = child.terminate().unwrap();
            assert_eq!(child.terminate().unwrap(), first);
        } else {
            assert!(
                std::panic::catch_unwind(move || {
                    let _guard = child;
                    panic!("simulated worker unwind");
                })
                .is_err()
            );
        }
        assert_gone(&tree);
    }
}

#[test]
fn cancellation_during_startup_and_spawn_errors_are_distinct() {
    let case = Fixture::new();
    let token = CancellationToken::new();
    let missing = case.root.join("nonexistent_binary");
    let failure = spawn(&token, &mut Command::new(&missing)).err().unwrap();
    assert!(matches!(
        RunnerError::from(failure),
        RunnerError::Process(ProcessError::Spawn(_))
    ));
    token.cancel();
    let error = spawn(&token, &mut Command::new(&missing)).err().unwrap();
    assert!(crate::Cancelled::is_io(&error));
    for _ in 0..8 {
        let token = CancellationToken::new();
        let mut observer = None;
        let result = launch(
            &token,
            case.command("parent")
                .stdout(Stdio::null())
                .stderr(Stdio::null()),
            |child| {
                observer = Some(Observer::open(child.child.id()));
                token.cancel();
            },
        );
        assert!(crate::Cancelled::is_io(&result.err().unwrap()));
        assert_gone(&[observer.unwrap()]);
    }
    #[cfg(windows)]
    assert!(!case.root.join("parent").exists());
}

#[cfg(windows)]
#[test]
fn private_server_job_allows_one_child_but_denies_grandchildren() {
    let case = Fixture::new();
    let output = private_server_output(
        &CancellationToken::new(),
        &mut case.command("private-server"),
        &[],
        LIMIT,
    )
    .unwrap();
    assert!(output.status.success());
    assert!(String::from_utf8_lossy(&output.stdout).contains("server limited"));
}
#[cfg(windows)]
#[test]
fn single_process_job_denies_second_executable_and_enforces_deadline() {
    let case = Fixture::new();
    let token = CancellationToken::new();
    let output = single_process_output(&token, &mut case.command("single"), &[], LIMIT).unwrap();
    assert!(output.status.success());
    assert!(String::from_utf8_lossy(&output.stdout).contains("child blocked"));
    let error = single_process_output(
        &token,
        &mut case.command("grandchild"),
        &[],
        Duration::from_millis(500),
    )
    .unwrap_err();
    assert_eq!(error.kind(), io::ErrorKind::TimedOut);
}

#[cfg(windows)]
#[test]
fn denied_job_assignment_never_resumes_the_child() {
    let case = Fixture::new();
    let mut observer = None;
    let result = launch(
        &CancellationToken::new(),
        &mut case.command("parent"),
        |child| {
            observer = Some(Observer::open(child.child.id()));
            child.tree.deny_assignment();
        },
    );
    let error = RunnerError::from(result.err().unwrap());
    assert!(
        matches!(error, RunnerError::Process(ProcessError::Assignment(_))),
        "{error:?}"
    );
    assert_gone(&[observer.unwrap()]);
    assert!(!case.root.join("parent").exists());
}

#[cfg(windows)]
fn count_handles() -> u32 {
    use windows_sys::Win32::System::Threading::{GetCurrentProcess, GetProcessHandleCount};
    let mut count = 0;
    // SAFETY: this pseudo-handle denotes our own process and the output
    // pointer addresses a writable DWORD for the duration of the call.
    assert_ne!(
        unsafe { GetProcessHandleCount(GetCurrentProcess(), &mut count) },
        0
    );
    count
}

#[cfg(windows)]
fn measure(root: &Path) {
    let cycle = || {
        let token = CancellationToken::new();
        let out = output(&token, &mut command_at(root, "immediate")).unwrap();
        assert!(out.status.success());
        let mut child = spawn(
            &token,
            command_at(root, "parent")
                .stdin(Stdio::piped())
                .stdout(Stdio::piped())
                .stderr(Stdio::piped()),
        )
        .unwrap();
        token.cancel();
        assert!(crate::Cancelled::is_io(
            &child.wait(&token, None).unwrap_err()
        ));
    };
    cycle();
    let before = count_handles();
    for _ in 0..12 {
        cycle();
    }
    let middle = count_handles();
    for _ in 0..12 {
        cycle();
    }
    let after = count_handles();
    println!("handle samples {before} {middle} {after}");
    // Allow a small amount of one-time system initialization, never linear growth.
    assert!(middle <= before + 3 && after <= before + 3);
}

#[cfg(windows)]
#[test]
fn repeated_jobs_do_not_accumulate_handles() {
    // An isolated harness avoids sampling handles from unrelated parallel tests.
    let fixture = Fixture::new();
    let output = output(&CancellationToken::new(), &mut fixture.command("measure")).unwrap();
    assert!(output.status.success(), "{:?}", output);
    let log = String::from_utf8(output.stdout).unwrap();
    println!(
        "{}",
        log.lines().find(|s| s.contains("handle samples")).unwrap()
    );
}

#[cfg(windows)]
#[test]
fn owner_exit_closes_the_only_job_handle() {
    let case = Fixture::new();
    // The outer process is test-only. Its nested tree uses production supervision.
    let mut owner = case
        .command("owner")
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .unwrap();
    let tree = case.ready();
    owner.kill().unwrap();
    owner.wait().unwrap();
    assert_gone(&tree);
}

#[test]
fn cancellation_after_direct_exit_still_stops_pipe_holders() {
    let case = Fixture::new();
    let token = CancellationToken::new();
    let mut child = spawn(
        &token,
        case.command("parent")
            .stdout(Stdio::piped())
            .stderr(Stdio::piped()),
    )
    .unwrap();
    let tree = case.ready();
    case.finish(0);
    let deadline = Instant::now() + LIMIT;
    while child.tree.poll(&mut child.child).unwrap().is_none() {
        assert!(Instant::now() < deadline);
        std::thread::sleep(Duration::from_millis(5));
    }
    assert!(tree[1..].iter().all(Observer::alive));
    token.cancel();
    assert!(crate::Cancelled::is_io(
        &child.wait(&token, None).unwrap_err()
    ));
    assert_gone(&tree);
}

#[test]
fn cancellation_reaches_a_waiting_clipboard_command() {
    let case = Fixture::new();
    let token = CancellationToken::new();
    std::thread::scope(|scope| {
        let read = scope
            .spawn(|| crate::clipboard::read_helper(&token, &mut case.command("parent"), false));
        let tree = case.ready();
        token.cancel();
        assert!(crate::Cancelled::is_io(&read.join().unwrap().unwrap_err()));
        assert_gone(&tree);
    });
}

#[test]
fn cancellation_during_verification_stops_both_output_streams() {
    let case = Fixture::new();
    let token = CancellationToken::new();
    let script = format!(
        "SYNOD_TREE_TEST=parent SYNOD_TREE_VALUE='{NAME}' './{NAME}{}' --exact {ENTRY} --nocapture --skip '{NAME}'",
        env::consts::EXE_SUFFIX
    );
    let (tx, rx) = std::sync::mpsc::sync_channel(2);
    std::thread::scope(|scope| {
        let worker = scope.spawn(|| {
            let mut capture = |stream, line: &str| {
                if line.contains("grandchild") {
                    tx.try_send(stream).unwrap();
                }
            };
            crate::runner::run_shell_verify(&token, &case.root, &script, Some(&mut capture))
        });
        let tree = case.ready();
        assert_ne!(
            rx.recv_timeout(LIMIT).unwrap(),
            rx.recv_timeout(LIMIT).unwrap()
        );
        token.cancel();
        assert!(matches!(
            worker.join().unwrap(),
            Err(RunnerError::Cancelled(_))
        ));
        assert_gone(&tree);
    });
}

#[cfg(windows)]
#[test]
fn only_a_successful_clipboard_copy_releases_its_owner() {
    for code in [0, 1] {
        let case = Fixture::new();
        let token = CancellationToken::new();
        let mut child = spawn(
            &token,
            case.command("parent")
                .stdout(Stdio::null())
                .stderr(Stdio::null()),
        )
        .unwrap();
        let tree = case.ready();
        case.finish(code);
        let deadline = Instant::now() + LIMIT;
        while child.poll(&token, true).unwrap().is_none() {
            assert!(Instant::now() < deadline);
            std::thread::sleep(Duration::from_millis(5));
        }
        drop(child);
        if code == 0 {
            assert!(tree[1..].iter().all(Observer::alive));
            fs::write(case.root.join("release"), "stop").unwrap();
        }
        assert_gone(&tree);
    }
}
