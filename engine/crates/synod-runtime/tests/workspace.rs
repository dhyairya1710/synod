use std::fs;
use std::path::Path;
use std::process::{Command, Stdio};
use std::sync::{
    Mutex,
    atomic::{AtomicUsize, Ordering},
    mpsc,
};
use std::time::{Duration, Instant};

use synod_core::{
    EngineEvent, RoleKind, RunnerKind, SqliteStore, StepNode, StepStatus, WorkflowEngine,
    WorkflowRun,
};
use synod_runtime::{
    CancellationToken, EventSink, ExecutionOptions, Handoff, Interaction, RunnerError,
    RuntimeError, WorkspaceLockError, list_runs, lock_target_run, read_target_run,
};

const LIMIT: Duration = Duration::from_secs(20);
fn git(root: &Path, args: &[&str]) -> Vec<u8> {
    let out = Command::new("git")
        .current_dir(root)
        .args(args)
        .output()
        .unwrap();
    assert!(out.status.success(), "{out:?}");
    out.stdout
}

fn init(store: &mut SqliteStore, root: &Path, step: StepNode) -> String {
    let run = WorkflowRun::new(
        "coordination",
        root.to_str().unwrap(),
        RunnerKind::ManualHandoff,
        None,
        1,
        vec![step],
    );
    let engine = WorkflowEngine::new(run).unwrap();
    store.save_run(engine.run()).unwrap();
    engine.run().id.clone()
}

fn manual(role: RoleKind) -> StepNode {
    StepNode::new("step", "Step", role, RunnerKind::ManualHandoff, "fixture")
}

#[derive(Default)]
struct Counter {
    calls: AtomicUsize,
    events: AtomicUsize,
}
impl Interaction for Counter {
    fn manual(&self, _: &StepNode, _: &str) -> Result<String, RunnerError> {
        self.calls.fetch_add(1, Ordering::Relaxed);
        Ok("done".into())
    }
    fn waiting(&self, _: &str) {
        panic!("unexpected clipboard")
    }
}
impl EventSink for Counter {
    fn emit(&self, _: &EngineEvent) {
        self.events.fetch_add(1, Ordering::Relaxed);
    }
}

fn run(store: &mut SqliteStore, id: &str, counter: &Counter) -> Result<(), RuntimeError> {
    lock_target_run(store, Some(id))?
        .execute(
            ExecutionOptions {
                handoff: Handoff::Interactive(counter),
                auto_turns: Some(2),
                ..Default::default()
            },
            Some(counter),
        )
        .map(|_| ())
}

fn saved(store: &SqliteStore, id: &str) -> serde_json::Value {
    serde_json::to_value(store.load_run(id).unwrap()).unwrap()
}

fn assert_busy(store: &mut SqliteStore, id: &str) {
    let before = saved(store, id);
    let counter = Counter::default();
    assert!(matches!(
        run(store, id, &counter),
        Err(RuntimeError::Workspace(WorkspaceLockError::Busy))
    ));
    assert_eq!(counter.calls.load(Ordering::Relaxed), 0);
    assert_eq!(counter.events.load(Ordering::Relaxed), 0);
    assert_eq!(before, saved(store, id));
}

struct Monitor {
    running: mpsc::SyncSender<u32>,
    terminal: mpsc::SyncSender<()>,
    release: Mutex<mpsc::Receiver<()>>,
}

impl EventSink for Monitor {
    fn emit(&self, event: &EngineEvent) {
        match event {
            EngineEvent::RunnerChunk { text, .. } => {
                if let Some((_, pid)) = text.split_once("WORKSPACE_WORKER=") {
                    self.running.try_send(pid.trim().parse().unwrap()).unwrap();
                }
            }
            EngineEvent::StepFailed { .. } => {
                self.terminal.try_send(()).unwrap();
                self.release.lock().unwrap().recv_timeout(LIMIT).unwrap();
            }
            _ => {}
        }
    }
}

#[cfg(windows)]
fn observer(pid: u32) -> impl FnOnce() {
    use std::os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle};
    use windows_sys::Win32::{
        Foundation::WAIT_OBJECT_0,
        System::Threading::{OpenProcess, PROCESS_SYNCHRONIZE, WaitForSingleObject},
    };
    // SAFETY: acquire only wait access to our controlled test worker.
    let raw = unsafe { OpenProcess(PROCESS_SYNCHRONIZE, 0, pid) };
    assert!(!raw.is_null());
    // SAFETY: OpenProcess transferred one handle, checked above.
    let handle = unsafe { OwnedHandle::from_raw_handle(raw) };
    move || {
        // SAFETY: the handle stays owned throughout this bounded observation.
        assert_eq!(
            unsafe { WaitForSingleObject(handle.as_raw_handle(), 2000) },
            WAIT_OBJECT_0
        );
    }
}

#[cfg(unix)]
fn observer(pid: u32) -> impl FnOnce() {
    move || {
        let deadline = Instant::now() + Duration::from_secs(2);
        // SAFETY: signal zero only probes the PID read from our fixture.
        while unsafe { libc::kill(pid as i32, 0) } == 0 {
            assert!(Instant::now() < deadline);
            std::thread::sleep(Duration::from_millis(5));
        }
        assert_eq!(
            std::io::Error::last_os_error().raw_os_error(),
            Some(libc::ESRCH)
        );
    }
}

fn peer(root: &Path, mode: &str) {
    let mut child = Command::new(std::env::current_exe().unwrap())
        .args([
            "--exact",
            if mode == "uncertain" {
                "unconfirmed_cleanup_blocks_reuse_until_the_owning_process_exits"
            } else {
                "workspace_abc"
            },
            "--nocapture",
        ])
        .env("SYNOD_COORDINATION_PEER", mode)
        .current_dir(root)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .unwrap();
    let deadline = Instant::now() + LIMIT;
    while child.try_wait().unwrap().is_none() {
        if Instant::now() >= deadline {
            let _ = child.kill();
            let _ = child.wait();
            panic!("peer timed out");
        }
        std::thread::sleep(Duration::from_millis(10));
    }
    let out = child.wait_with_output().unwrap();
    assert!(out.status.success(), "{out:?}");
    assert!(String::from_utf8_lossy(&out.stdout).contains("1 passed"));
}

#[test]
fn workspace_abc() {
    if let Ok(mode) = std::env::var("SYNOD_COORDINATION_PEER") {
        if mode == "worker" {
            println!("WORKSPACE_WORKER={}", std::process::id());
            // Hard lifetime bound if the controller or assertion fails.
            std::thread::park_timeout(LIMIT * 3);
            std::process::exit(91);
        }
        let mut b = SqliteStore::open("b.db").unwrap();
        let id = b.latest_run().unwrap().unwrap().id;
        match mode.as_str() {
            "busy" => assert_busy(&mut b, &id),
            "retry" => run(&mut b, &id, &Counter::default()).unwrap(),
            _ => panic!("bad peer mode"),
        }
        return;
    }

    let fixture = tempfile::tempdir().unwrap();
    let root = fixture.path();
    let x = root.join("X/repo");
    let y = root.join("Y/repo");
    for project in [&x, &y] {
        fs::create_dir_all(project.join("sub")).unwrap();
        git(project, &["init", "-q"]);
    }
    let name = format!("worker{}", std::env::consts::EXE_SUFFIX);
    let binary = root.join("X").join(&name);
    let exe = std::env::current_exe().unwrap();
    if fs::hard_link(&exe, &binary).is_err() {
        fs::copy(exe, binary).unwrap();
    }
    let verify =
        format!("SYNOD_COORDINATION_PEER=worker ../{name} --exact workspace_abc --nocapture");
    let mut a = SqliteStore::open(root.join("a.db")).unwrap();
    let a_id = init(
        &mut a,
        &x,
        manual(RoleKind::Verifier).with_verify_command(verify),
    );
    let sibling = init(&mut a, &x, manual(RoleKind::Planner));
    let mut b = SqliteStore::open(root.join("b.db")).unwrap();
    let b_id = init(&mut b, &x.join("sub"), manual(RoleKind::Planner));
    let mut c = SqliteStore::open(root.join("c.db")).unwrap();
    let c_id = init(&mut c, &y, manual(RoleKind::Planner));
    let token = CancellationToken::new();
    let (running, started) = mpsc::sync_channel(1);
    let (terminal, committed) = mpsc::sync_channel(1);
    let (release, wait) = mpsc::sync_channel(1);
    let monitor = Monitor {
        running,
        terminal,
        release: Mutex::new(wait),
    };
    std::thread::scope(|scope| {
        let id = &a_id;
        let cancel = &token;
        let sink = &monitor;
        let active = scope.spawn(move || {
            let mut owner = lock_target_run(&mut a, Some(id)).unwrap();
            owner
                .execute_cancellable(Default::default(), Some(sink), cancel)
                .unwrap_err()
        });
        let gone = observer(started.recv_timeout(LIMIT).unwrap());
        let mut same = SqliteStore::open(root.join("a.db")).unwrap();
        assert!(matches!(
            lock_target_run(&mut same, Some(&a_id)),
            Err(RuntimeError::Busy(_))
        ));
        assert!(
            read_target_run(&mut same, Some(&a_id)).unwrap().steps[0]
                .status
                .is_running()
        );
        assert_eq!(list_runs(&mut same, 10).unwrap().len(), 2);
        assert_busy(&mut same, &sibling);
        assert_busy(&mut b, &b_id);
        peer(root, "busy");
        // Cancellation takes precedence over an already busy workspace.
        let stopped = CancellationToken::new();
        stopped.cancel();
        let err = lock_target_run(&mut b, Some(&b_id))
            .unwrap()
            .execute_cancellable(Default::default(), None, &stopped)
            .unwrap_err();
        assert!(err.is_cancelled());
        run(&mut c, &c_id, &Counter::default()).unwrap();
        assert!(c.load_run(&c_id).unwrap().steps[0].status.is_approved());
        assert!(!active.is_finished());
        token.cancel();
        committed.recv_timeout(LIMIT).unwrap();
        gone();
        assert!(matches!(
            same.load_run(&a_id).unwrap().steps[0].status,
            StepStatus::Failed(_)
        ));
        // Worker is gone but terminal delivery is still in progress.
        assert_busy(&mut b, &b_id);
        release.send(()).unwrap();
        assert!(active.join().unwrap().is_cancelled());
        run(&mut same, &sibling, &Counter::default()).unwrap();
    });
    peer(root, "retry");
    let retried = b.load_run(&b_id).unwrap();
    assert_eq!(retried.turns.len(), 1);
    assert!(retried.steps[0].status.is_approved());
    for project in [&x, &y] {
        assert!(git(project, &["status", "--porcelain", "--untracked-files=all"]).is_empty());
    }
}

struct Hold(mpsc::SyncSender<()>, Mutex<mpsc::Receiver<()>>);
impl Interaction for Hold {
    fn manual(&self, _: &StepNode, _: &str) -> Result<String, RunnerError> {
        self.0.try_send(()).unwrap();
        self.1.lock().unwrap().recv_timeout(LIMIT).unwrap();
        Ok("release".into())
    }
    fn waiting(&self, _: &str) {
        unreachable!()
    }
}

#[test]
fn busy_rollback_preserves_the_index_checkout_and_saved_snapshot() {
    let temp = tempfile::tempdir().unwrap();
    let project = temp.path().join("repo");
    fs::create_dir(&project).unwrap();
    git(&project, &["init", "-q"]);
    let file = project.join("sample.txt");
    fs::write(&file, "snapshot").unwrap();
    git(&project, &["add", "sample.txt"]);
    git(
        &project,
        &[
            "-c",
            "user.name=Fixture",
            "-c",
            "user.email=test@example.invalid",
            "-c",
            "commit.gpgsign=false",
            "commit",
            "-qm",
            "fixture",
        ],
    );
    let mut store = SqliteStore::open(temp.path().join("state.db")).unwrap();
    let id = init(&mut store, &project, manual(RoleKind::Implementer));
    run(&mut store, &id, &Counter::default()).unwrap();
    let before = saved(&store, &id);
    assert!(
        before["steps"][0]["last_snapshot"]
            .as_str()
            .unwrap()
            .contains("\"is_git_repo\":true")
    );
    fs::write(&file, "staged").unwrap();
    git(&project, &["add", "sample.txt"]);
    fs::write(&file, "unstaged").unwrap();
    let index = fs::read(project.join(".git/index")).unwrap();
    let mut other = SqliteStore::open(temp.path().join("other.db")).unwrap();
    init(&mut other, &project, manual(RoleKind::Planner));
    let (ready, entered) = mpsc::sync_channel(1);
    let (release, waiting) = mpsc::sync_channel(1);
    let hold = Hold(ready, Mutex::new(waiting));
    std::thread::scope(|scope| {
        let job = scope.spawn(move || {
            lock_target_run(&mut other, None)
                .unwrap()
                .execute(
                    ExecutionOptions {
                        handoff: Handoff::Interactive(&hold),
                        ..Default::default()
                    },
                    None,
                )
                .unwrap();
        });
        entered.recv_timeout(LIMIT).unwrap();
        {
            let mut owner = lock_target_run(&mut store, Some(&id)).unwrap();
            assert!(matches!(
                owner.rollback("step"),
                Err(RuntimeError::Workspace(WorkspaceLockError::Busy))
            ));
            assert_eq!(serde_json::to_value(owner.run()).unwrap(), before);
        }
        assert_eq!(saved(&store, &id), before);
        assert_eq!(fs::read(&file).unwrap(), b"unstaged");
        assert_eq!(fs::read(project.join(".git/index")).unwrap(), index);
        release.send(()).unwrap();
        job.join().unwrap();
    });
    lock_target_run(&mut store, Some(&id))
        .unwrap()
        .rollback("step")
        .unwrap();
    assert_eq!(fs::read(file).unwrap(), b"snapshot");
    assert_eq!(git(&project, &["show", ":sample.txt"]), b"snapshot");
    assert!(git(&project, &["status", "--porcelain"]).is_empty());
}

#[test]
fn invalid_identity_fails_before_events_or_interaction() {
    let temp = tempfile::tempdir().unwrap();
    let mut store = SqliteStore::open(temp.path().join("state.db")).unwrap();
    let project = temp.path().join("gone");
    let id = init(&mut store, &project, manual(RoleKind::Planner));
    let before = saved(&store, &id);
    let counter = Counter::default();
    assert!(matches!(
        run(&mut store, &id, &counter),
        Err(RuntimeError::Workspace(WorkspaceLockError::Identity(_)))
    ));
    assert_eq!(saved(&store, &id), before);
    assert_eq!(counter.events.load(Ordering::Relaxed), 0);
    assert_eq!(counter.calls.load(Ordering::Relaxed), 0);
    assert!(!project.exists());
}

#[test]
fn unconfirmed_cleanup_blocks_reuse_until_the_owning_process_exits() {
    struct Unconfirmed;
    impl Interaction for Unconfirmed {
        fn manual(&self, _: &StepNode, _: &str) -> Result<String, RunnerError> {
            Err(synod_runtime::ProcessError::Cleanup(std::io::Error::other(
                "simulated cleanup failure",
            ))
            .into())
        }
        fn waiting(&self, _: &str) {
            unreachable!()
        }
    }
    if std::env::var_os("SYNOD_COORDINATION_PEER").is_some() {
        let mut store = SqliteStore::open("b.db").unwrap();
        let id = store.latest_run().unwrap().unwrap().id;
        let error = lock_target_run(&mut store, Some(&id))
            .unwrap()
            .execute(
                ExecutionOptions {
                    handoff: Handoff::Interactive(&Unconfirmed),
                    ..Default::default()
                },
                None,
            )
            .unwrap_err();
        assert!(matches!(error, RuntimeError::WorkspaceQuarantined(_)));
        assert_busy(&mut store, &id);
        return;
    }
    let temp = tempfile::tempdir().unwrap();
    let mut store = SqliteStore::open(temp.path().join("b.db")).unwrap();
    init(&mut store, temp.path(), manual(RoleKind::Planner));
    peer(temp.path(), "uncertain");
    let next = init(&mut store, temp.path(), manual(RoleKind::Planner));
    run(&mut store, &next, &Counter::default()).unwrap();
}
