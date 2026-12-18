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
    task.log = log;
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
    assert_eq!(exit, 0);
    task.exit = Some(0);
    task.log = log;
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
    assert_eq!(repo.verify(&task), Err("candidate_changed"));
    assert_eq!(
        fs::read_to_string(repo.root.join(SOURCE)).unwrap(),
        "module.exports = 10;\n"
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
fn recognizes_empty_test_reports() {
    assert!(no_tests("node", "ℹ tests 0\nℹ suites 0"));
    assert!(no_tests("node", "# tests 0\n# suites 0"));
    assert!(no_tests("python", "Ran 0 tests in 0.0s"));
    assert!(no_tests("cargo", "running 0 tests\nrunning 0 tests\n"));
    assert!(!no_tests("cargo", "running 1 test\nrunning 0 tests\n"));
}
