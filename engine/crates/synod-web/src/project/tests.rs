use super::*;
use std::fs;
use tempfile::tempdir;

#[test]
fn identity_tracks_the_directory_and_path() {
    let temp = tempdir().unwrap();
    let root = temp.path().join("project");
    fs::create_dir(&root).unwrap();
    let id = || Project::open(&root).unwrap().identity().unwrap();
    let original = id();
    fs::write(root.join("f"), "edit").unwrap();
    assert_eq!(id(), original);
    fs::rename(&root, temp.path().join("moved")).unwrap();
    fs::create_dir(&root).unwrap();
    assert_ne!(id(), original);
}

#[test]
fn inspect_only_exact_relative_text_files() {
    let root = tempdir().unwrap();
    let path = root.path();
    fs::create_dir(path.join("nested")).unwrap();
    fs::create_dir(path.join(".git")).unwrap();
    fs::write(path.join(".env.local"), "secret").unwrap();
    fs::write(path.join("nested/app.txt"), "λ\r\n\t").unwrap();
    let project = Project::open(path).unwrap();
    assert!(Project::open(&path.join("nested/app.txt")).is_err());
    assert_eq!(project.root(), path.canonicalize().unwrap());
    assert_eq!(project.read("nested/app.txt").unwrap(), "λ\r\n\t");
    assert_eq!(project.read("missing"), Err("file_unavailable"));
    assert!(project.read("nested").is_err());
    assert!(project.list("nested/app.txt").is_err());
    assert_eq!(project.list("").unwrap().entries.len(), 1);
    assert_eq!(project.list("nested").unwrap().entries[0].name, "app.txt");
    for invalid in [
        "",
        ".",
        "../sibling",
        "/root",
        "nested/..",
        "nested//app.txt",
        "nested/",
        "./nested/app.txt",
        "nested\\app.txt",
        "C:relative",
        "C:/absolute",
        "\\\\server\\share",
        "nested/app.txt:$DATA",
        "file\0",
        "NUL",
        "nul .txt",
        "lpt².foo",
        "com2",
        "file.",
        "file ",
        ".GIT/config",
        "dir/.synod/db",
        ".env.local",
    ] {
        assert_eq!(project.read(invalid), Err(INVALID), "{invalid:?}");
    }
    assert!(validate(&"a".repeat(256)).is_err());
    assert!(validate(&format!("{}a", "a/".repeat(32))).is_err());
}

#[test]
fn bounded_directory_and_content() {
    let root = tempdir().unwrap();
    let path = root.path().join("f");
    let project = Project::open(root.path()).unwrap();
    fs::write(&path, vec![b'x'; MAX_BYTES]).unwrap();
    assert_eq!(project.read("f").unwrap().len(), MAX_BYTES);
    fs::write(&path, vec![b'x'; MAX_BYTES + 1]).unwrap();
    assert_eq!(project.read("f"), Err("file_too_large"));
    for binary in [0u8, 0xff, 1] {
        fs::write(&path, [binary]).unwrap();
        assert_eq!(project.read("f"), Err("binary_file"));
    }
    for i in 0..MAX_ENTRIES {
        fs::write(root.path().join(i.to_string()), "").unwrap();
    }
    let listed = project.list("").unwrap();
    assert_eq!(listed.entries.len(), MAX_ENTRIES);
    assert!(listed.truncated);
}

#[test]
fn hardlinks_are_excluded() {
    let root = tempdir().unwrap();
    let outside = tempfile::NamedTempFile::new().unwrap();
    fs::hard_link(outside.path(), root.path().join("link")).unwrap();
    let _outside = outside.into_temp_path();
    let project = Project::open(root.path()).unwrap();
    assert!(project.list("").unwrap().entries.is_empty());
    assert!(project.read("link").is_err());
}

#[test]
fn symlink_components_are_excluded() {
    let root = tempdir().unwrap();
    let outside = tempdir().unwrap();
    let link = root.path().join("link");
    fs::write(outside.path().join("private"), "secret").unwrap();
    #[cfg(windows)]
    if let Err(e) = std::os::windows::fs::symlink_dir(outside.path(), &link) {
        if e.raw_os_error() == Some(1314) {
            return;
        } // Host lacks symlink privilege.
        panic!("{e}");
    }
    #[cfg(unix)]
    std::os::unix::fs::symlink(outside.path(), &link).unwrap();
    let project = Project::open(root.path()).unwrap();
    assert!(project.list("").unwrap().entries.is_empty());
    assert!(project.list("link").is_err());
    assert!(project.read("link/private").is_err());
}

#[cfg(windows)]
#[test]
fn approval_requires_exclusive_access_and_preserves_external_edits() {
    let root = tempdir().unwrap();
    let path = root.path().join("title");
    fs::write(&path, "original").unwrap();
    let project = Project::open(root.path()).unwrap();
    let editor = fs::OpenOptions::new().write(true).open(&path).unwrap();
    assert!(project.apply("title", "original", "new").is_err());
    drop(editor);
    assert_eq!(fs::read_to_string(&path).unwrap(), "original");
    fs::write(&path, "external").unwrap();
    assert_eq!(
        project.apply("title", "original", "new"),
        Err("stale_revision")
    );
    assert_eq!(fs::read_to_string(&path).unwrap(), "external");
    assert!(project.apply("title", "external", "new").is_ok());
    assert_eq!(fs::read_to_string(&path).unwrap(), "new");
}
