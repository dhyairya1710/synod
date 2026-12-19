use super::*;

const SOURCE: &str = "example module.cjs";
const SCRIPT: &str = "example.test.cjs";
const TEST: &str = "require('node:test')('size', () => require('node:assert').strictEqual(require('./example module.cjs'), 20));\n";

fn setup(script: &str) -> tempfile::TempDir {
    let tmp = tempfile::Builder::new()
        .prefix("Synod Ω ")
        .tempdir()
        .unwrap();
    let repo = Repo {
        root: tmp.path(),
        cancel: &CancellationToken::new(),
    };
    repo.git(&["init", "--quiet"]).unwrap();
    repo.git(&["config", "core.autocrlf", "true"]).unwrap();
    fs::write(tmp.path().join(SOURCE), "module.exports = 10;\n").unwrap();
    fs::write(tmp.path().join(SCRIPT), script).unwrap();
    repo.git(&["add", "--", SOURCE, SCRIPT]).unwrap();
    repo.git(&["commit", "--no-gpg-sign", "--quiet", "-m", "Initial"])
        .unwrap();
    tmp
}

fn task(repo: &Repo<'_>) -> Task {
    let settings = serde_json::from_value(json!({
        "runner":"local","planner":"local","reviewer":"local","mode":"guided","profile":"efficient",
        "check":"node","budget":32000,"window":16000,"retries":2,"pins":[],"model":"model"
    }))
    .unwrap();
    let mut task = Task::new("Change the size".into(), settings).unwrap();
    task.base = repo.base().unwrap();
    task.paths = vec![SOURCE.into(), "new directory/Ω.cjs".into()];
    task
}
fn edit(p: &str, find: &str, replace: &str) -> Edit {
    Edit {
        path: p.into(),
        find: find.into(),
        replace: replace.into(),
    }
}

#[cfg(windows)]
#[test]
fn repository_candidate_never_changes_checkout_or_index_and_branch_is_create_only() {
    let tmp = setup(TEST);
    let repo = Repo {
        root: tmp.path(),
        cancel: &CancellationToken::new(),
    };
    let mut task = task(&repo);
    let p = repo.root.join(SOURCE);
    fs::write(&p, "staged\n").unwrap();
    repo.git(&["add", "--", SOURCE]).unwrap();
    fs::write(&p, "unstaged\n").unwrap();
    let other = repo.root.join("untracked");
    fs::write(&other, "user data").unwrap();
    let idx = repo.root.join(".git/index");
    let original = fs::read(&idx).unwrap();
    (task.tree, task.diff) = repo
        .candidate(
            &task,
            vec![
                edit(SOURCE, "10", "20"),
                edit(&task.paths[1], "", "module.exports = true;\n"),
            ],
        )
        .unwrap();
    assert!(task.diff.contains("+module.exports = 20;"));
    assert_eq!(
        repo.read(&task.tree, &task.paths[1]).unwrap(),
        "module.exports = true;\n"
    );
    assert_eq!(repo.publish(&task), Err("stale_revision"));
    let (exit, log) = repo.verify(&task).unwrap();
    assert_eq!(exit, 0, "{log}");
    assert!(log.contains("$ node --test") && log.contains("Exit 0") && log.contains(&task.tree));
    task.exit = Some(exit);
    assert_eq!(repo.publish(&task), Err("stale_revision"));
    task.record_check(exit, log);
    let mut tampered = task.clone();
    tampered.checks[0].tree = "other revision".into();
    assert_eq!(repo.publish(&tampered), Err("stale_revision"));
    let mut tampered = task.clone();
    tampered.diff.push('!');
    assert_eq!(repo.publish(&tampered), Err("stale_revision"));
    let branch = repo.publish(&task).unwrap();
    assert_eq!(
        repo.git(&["rev-parse", &format!("refs/heads/{branch}^{{tree}}")])
            .unwrap()
            .trim(),
        task.tree
    );
    assert_eq!(repo.publish(&task), Err("branch_conflict"));
    assert_eq!(repo.base().unwrap(), task.base);
    assert_eq!(fs::read(idx).unwrap(), original);
    assert_eq!(fs::read_to_string(p).unwrap(), "unstaged\n");
    assert_eq!(fs::read_to_string(other).unwrap(), "user data");
    assert!(!repo.root.join(&task.paths[1]).exists());
}

#[cfg(windows)]
#[test]
fn failed_check_repair_and_moved_base() {
    let tmp = setup(TEST);
    let repo = Repo {
        root: tmp.path(),
        cancel: &CancellationToken::new(),
    };
    let mut task = task(&repo);
    (task.tree, task.diff) = repo
        .candidate(&task, vec![edit(SOURCE, "10", "15")])
        .unwrap();
    let (exit, log) = repo.verify(&task).unwrap();
    assert_ne!(exit, 0, "{log}");
    assert!(log.contains(&format!("Exit {exit}")));
    (task.tree, task.diff) = repo
        .candidate(&task, vec![edit(SOURCE, "15", "20")])
        .unwrap();
    assert!(task.diff.contains("-module.exports = 10;"));
    let (exit, log) = repo.verify(&task).unwrap();
    assert_eq!(exit, 0, "{log}");
    task.exit = Some(0);
    task.record_check(exit, log);
    repo.git(&[
        "commit",
        "--allow-empty",
        "--no-gpg-sign",
        "-m",
        "Moved base",
    ])
    .unwrap();
    assert_eq!(repo.publish(&task), Err("stale_revision"));
}

#[cfg(windows)]
#[test]
fn test_program_cannot_change_checked_files_and_report_success() {
    let tmp = setup(
        "require('node:test')('mutate', () => require('node:fs').writeFileSync('example module.cjs', 'changed'));",
    );
    let repo = Repo {
        root: tmp.path(),
        cancel: &CancellationToken::new(),
    };
    let mut task = task(&repo);
    (task.tree, task.diff) = repo
        .candidate(&task, vec![edit(SOURCE, "10", "20")])
        .unwrap();
    let (code, log) = repo.verify(&task).unwrap();
    assert_ne!(code, 0, "{log}");
    assert!(
        log.contains("ERR_ACCESS_DENIED") || log.contains("EACCES"),
        "{log}"
    );
    assert_eq!(
        fs::read_to_string(repo.root.join(SOURCE)).unwrap(),
        "module.exports = 10;\n"
    );
}

#[cfg(windows)]
#[test]
fn denied_package_lookup_never_becomes_a_model_repair() {
    let tmp = setup(
        r#"require('node:test')('loader', () => {
            const e = new Error('Cannot read package config outside: operation not permitted.');
            e.code = 'ERR_INVALID_PACKAGE_CONFIG';
            throw e;
        });"#,
    );
    let repo = Repo {
        root: tmp.path(),
        cancel: &CancellationToken::new(),
    };
    let mut task = task(&repo);
    (task.tree, task.diff) = repo
        .candidate(&task, vec![edit(SOURCE, "10", "20")])
        .unwrap();
    assert_eq!(repo.verify(&task), Err("check_package_boundary"));
}

#[cfg(windows)]
#[test]
fn restricted_check_cannot_access_user_files_or_spawn() {
    let outside = tempfile::tempdir().unwrap();
    let marker = outside.path().join("private");
    fs::write(&marker, "private").unwrap();
    let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    // Positive control. The same listener must accept a host connection.
    let control = std::net::TcpStream::connect(listener.local_addr().unwrap()).unwrap();
    let (accepted, peer) = listener.accept().unwrap();
    assert_eq!(control.local_addr().unwrap(), peer);
    drop((control, accepted));
    listener.set_nonblocking(true).unwrap();
    let port = listener.local_addr().unwrap().port();
    let tmp = setup(&format!(
        r#"
const fs = require('node:fs'), assert = require('node:assert/strict');
require('node:test')('isolated', () => {{
    const path={};
    assert.throws(()=>fs.readFileSync(path));
    assert.throws(()=>fs.writeFileSync(path,'changed'));
    assert.throws(()=>fs.writeFileSync('extra','changed'));
    assert.throws(()=>require('node:child_process').execFileSync(process.execPath,['--version']));
    assert.equal(process.env.PATH,undefined);
}});
require('node:test')('no connection to a live host listener', async () => {{
    await assert.rejects(new Promise((resolve, reject) => {{
        const s = require('node:net').connect({port}, '127.0.0.1');
        s.setTimeout(3000, () => s.destroy(new Error('timeout without denial')));
        s.once('connect', () => {{ s.destroy(); resolve(); }});
        s.once('error', reject);
    }}), e => ['ERR_ACCESS_DENIED', 'EPERM', 'EACCES'].includes(e.code) ||
        (e.code === 'ETIMEDOUT' && e.syscall === 'connect' && e.address === '127.0.0.1' && e.port === {port}));
}});
"#,
        json!(marker)
    ));
    let repo = Repo {
        root: tmp.path(),
        cancel: &CancellationToken::new(),
    };
    let mut task = task(&repo);
    (task.tree, task.diff) = repo
        .candidate(&task, vec![edit(SOURCE, "10", "20")])
        .unwrap();
    let (code, log) = repo.verify(&task).unwrap();
    assert_eq!(code, 0, "{log}");
    assert_eq!(fs::read_to_string(marker).unwrap(), "private");
    assert_eq!(
        listener.accept().unwrap_err().kind(),
        std::io::ErrorKind::WouldBlock
    );
}

#[test]
fn rejects_path_aliases_links_and_ambiguous_edits() {
    for path in [
        "../file",
        ".git/HEAD",
        "config/.ENV.local",
        "src\\lib.rs",
        "d:/lib.rs",
        "file:stream",
        "git~1/HEAD",
        "a/CON.txt",
        "a/release.",
        "a//b",
        "private.pem",
    ] {
        assert!(!allowed(path), "{path}");
    }
    assert!(inventory("100644 blob abc\tfile\x00100644 blob def\tFile\0").is_err());
    assert!(inventory("120000 blob abc\tlink\0").is_err());
    assert!(inventory("160000 commit abc\tsubmodule\0").is_err());
    let tmp = setup(TEST);
    let repo = Repo {
        root: tmp.path(),
        cancel: &CancellationToken::new(),
    };
    let task = task(&repo);
    assert_eq!(
        repo.candidate(&task, vec![edit(SCRIPT, "20", "10")]),
        Err("outside_plan")
    );
    assert_eq!(
        repo.candidate(&task, vec![edit(SOURCE, "e", "b")]),
        Err("ambiguous_edit")
    );
    assert_eq!(
        repo.candidate(&task, vec![edit(SOURCE, "", "overwrite")]),
        Err("ambiguous_edit")
    );
}

#[test]
fn requires_a_completed_nonempty_tap_report() {
    assert!(!passed_tests(""));
    assert!(!passed_tests("# tests 0\n# pass 0\n# fail 0"));
    assert!(!passed_tests("# tests 1\n# pass 0\n# fail 0"));
    assert!(!passed_tests("# tests 2\n# pass 1\n# fail 1"));
    assert!(passed_tests("# tests 1\n# pass 1\n# fail 0"));
}
