use super::*;
use std::process::Command;

fn git(repo: &Path, args: &[&str]) -> String {
    let result = Command::new("git")
        .current_dir(repo)
        .args(args)
        .output()
        .unwrap();
    assert!(result.status.success(), "{result:?}");
    String::from_utf8(result.stdout)
        .unwrap()
        .trim_end()
        .to_owned()
}

fn busy(path: &Path) {
    assert!(
        matches!(WorkspaceGuard::acquire(path), Err(Busy)),
        "{path:?}"
    );
}

#[test]
fn directory_identity_covers_equivalent_paths_and_repeated_release() {
    // Relative paths cannot cross Windows drives (CI TEMP and sources may differ).
    let cwd = std::env::current_dir().unwrap().canonicalize().unwrap();
    let temp = tempfile::tempdir_in(&cwd).unwrap();
    let root = temp.path().join("Project \u{03a9}");
    fs::create_dir_all(root.join("nested")).unwrap();
    // Resolve a relative spelling without changing the test process's cwd.
    let base = cwd.ancestors().last().unwrap();
    let mut relative = PathBuf::new();
    for _ in cwd.strip_prefix(base).unwrap().components() {
        relative.push("..");
    }
    relative.push(root.canonicalize().unwrap().strip_prefix(base).unwrap());
    for _ in 0..10 {
        let _guard = WorkspaceGuard::acquire(&root).unwrap();
        busy(&relative);
        busy(&root.join("nested").join("..").join(""));
        if temp.path().join("project \u{03a9}").exists() {
            busy(&temp.path().join("project \u{03a9}"));
        }
    }
    assert_eq!(root.read_dir().unwrap().count(), 1);
}

#[cfg(unix)]
#[test]
fn dropping_owner_unlocks_even_with_an_inherited_descriptor() {
    let temp = tempfile::tempdir().unwrap();
    let lease = try_acquire(temp.path()).unwrap();
    // dup shares the open file description like a fork before exec.
    let inherited = lease.0.try_clone().unwrap();
    busy(temp.path());
    drop(lease);
    let _next = WorkspaceGuard::acquire(temp.path()).unwrap();
    drop(inherited);
    busy(temp.path());
}

#[test]
fn git_discovery_uses_nearest_root_and_shared_admin_directory() {
    let temp = tempfile::tempdir().unwrap();
    let root = temp.path().join("project");
    let nested = root.join("lib/nested");
    fs::create_dir_all(&nested).unwrap();
    git(&root, &["init", "-q"]);
    let guard = WorkspaceGuard::acquire(&nested).unwrap();
    busy(&root);
    busy(&root.join("lib"));
    let independent = root.join("other");
    fs::create_dir(&independent).unwrap();
    git(&independent, &["init", "-q"]);
    let _separate = WorkspaceGuard::acquire(&independent).unwrap();

    // Construct only a disposable gitfile/commondir fixture. Ask Git to
    // verify it uses the expected shared metadata, without a worktree command.
    let linked = temp.path().join("linked");
    let admin = root.join(".git/worktrees/example");
    fs::create_dir_all(&admin).unwrap();
    fs::create_dir(&linked).unwrap();
    fs::write(
        linked.join(".git"),
        "gitdir: ../project/.git/worktrees/example\n",
    )
    .unwrap();
    fs::write(admin.join("commondir"), "../..\n").unwrap();
    fs::write(admin.join("HEAD"), "ref: refs/heads/example\n").unwrap();
    assert_eq!(
        git(&linked, &["rev-parse", "--is-inside-work-tree"]),
        "true"
    );
    let common = git(&linked, &["rev-parse", "--git-common-dir"]);
    assert_eq!(
        linked.join(common).canonicalize().unwrap(),
        root.join(".git").canonicalize().unwrap()
    );
    busy(&linked);
    drop(guard);
    let _other = WorkspaceGuard::acquire(&linked).unwrap();
    busy(&nested);
}

#[test]
fn directory_aliases_contend() {
    #[cfg(windows)]
    junction_aliases_share_ownership();
    let temp = tempfile::tempdir().unwrap();
    let dir = temp.path().join("real");
    fs::create_dir(&dir).unwrap();
    let alias = temp.path().join("alias");
    #[cfg(unix)]
    std::os::unix::fs::symlink(&dir, &alias).unwrap();
    #[cfg(windows)]
    if let Err(error) = std::os::windows::fs::symlink_dir(&dir, &alias) {
        if error.raw_os_error() == Some(1314) {
            eprintln!("SKIP symlink creation requires Windows privilege");
            return;
        }
        panic!("{error}");
    }
    let _owner = WorkspaceGuard::acquire(&dir).unwrap();
    busy(&alias);
    eprintln!("symlink contention verified");
}

#[cfg(windows)]
fn junction_aliases_share_ownership() {
    let temp = tempfile::tempdir().unwrap();
    let dir = temp.path().join("real folder");
    fs::create_dir(&dir).unwrap();
    let alias = temp.path().join("junction");
    let create = Command::new("powershell.exe").args(["-NoProfile","-NonInteractive","-Command",
        "New-Item -ItemType Junction -Path $env:SYNOD_ALIAS -Target $env:SYNOD_TARGET -ErrorAction Stop | Out-Null"])
        .env("SYNOD_ALIAS",&alias).env("SYNOD_TARGET",&dir).output().unwrap();
    assert!(create.status.success(), "{create:?}");
    let _owner = WorkspaceGuard::acquire(&dir).unwrap();
    busy(&alias);
    fs::remove_dir(&alias).unwrap();
    assert!(dir.is_dir());
}

#[test]
fn malformed_metadata_and_failed_lock_open_are_not_non_git_fallbacks() {
    let temp = tempfile::tempdir().unwrap();
    let marker = temp.path().join(".git");
    fs::write(&marker, "gitdir: nowhere\n").unwrap();
    assert!(matches!(
        WorkspaceGuard::acquire(temp.path()),
        Err(Identity(_))
    ));
    let result = try_acquire(&temp.path().join("missing"));
    assert!(matches!(result, Err(Initialize(_))));
    assert_eq!(fs::read_to_string(marker).unwrap(), "gitdir: nowhere\n");
    assert_eq!(temp.path().read_dir().unwrap().count(), 1);
}
