use super::*;
use std::collections::{HashMap, HashSet};
#[cfg(test)]
use std::fs;
use std::process::Command;
use synod_runtime::supervised_output;

#[cfg(test)]
mod tests;

struct Blob {
    path: String,
    oid: String,
    mode: String,
}

// Git paths are case sensitive even on a case-insensitive working volume.
// Never silently collapse two paths (or alias a file as a directory).
fn inventory(raw: &str) -> Result<Vec<Blob>> {
    let mut aliases = HashMap::new();
    let mut result = Vec::new();
    for item in raw.split_terminator('\0') {
        let (meta, path) = item.split_once('\t').ok_or("git_failed")?;
        let (mode, oid) = meta
            .split_once(" blob ")
            .ok_or("linked_files_unsupported")?;
        if !matches!(mode, "100644" | "100755") {
            return Err("linked_files_unsupported");
        }
        if !portable(path) {
            return Err("invalid_path");
        }
        for i in path.match_indices('/').map(|(i, _)| i).chain([path.len()]) {
            let prefix = &path[..i];
            let item = (prefix, i == path.len());
            if aliases
                .insert(prefix.to_lowercase(), item)
                .is_some_and(|old| old != item)
            {
                return Err("invalid_path");
            }
        }
        result.push(Blob {
            path: path.to_owned(),
            oid: oid.to_owned(),
            mode: mode.to_owned(),
        });
    }
    Ok(result)
}

fn clean_env(cmd: &mut Command) {
    for (name, _) in std::env::vars_os() {
        let key = name.to_string_lossy().to_ascii_uppercase();
        if key.starts_with("GIT_") || key.starts_with("SYNOD_") {
            cmd.env_remove(name);
        }
    }
}

fn temp(root: &Path) -> Result<tempfile::TempDir> {
    let tmp = tempfile::tempdir().map_err(|_| STORAGE)?;
    if tmp
        .path()
        .canonicalize()
        .map_err(|_| STORAGE)?
        .starts_with(root.canonicalize().map_err(|_| STORAGE)?)
    {
        return Err("workspace_unavailable");
    }
    Ok(tmp)
}

pub struct Repo<'a> {
    pub root: &'a Path,
    pub cancel: &'a CancellationToken,
}

impl Repo<'_> {
    fn command(&self, index: Option<&Path>, args: &[&str], input: &[u8]) -> Result<String> {
        let mut cmd = Command::new(executable("git").ok_or("git_required")?);
        clean_env(&mut cmd);
        cmd.current_dir(self.root)
            .env("GIT_NO_REPLACE_OBJECTS", "1")
            .env("GIT_TERMINAL_PROMPT", "0")
            .env("GIT_OPTIONAL_LOCKS", "0")
            .env("GIT_AUTHOR_NAME", "Synod")
            .env("GIT_AUTHOR_EMAIL", "synod@localhost")
            .env("GIT_COMMITTER_NAME", "Synod")
            .env("GIT_COMMITTER_EMAIL", "synod@localhost")
            .args([
                "-c",
                "core.hooksPath=/dev/null",
                "-c",
                "core.fsmonitor=false",
                "-c",
                "core.splitIndex=false",
                "-c",
                "core.autocrlf=false",
                "-c",
                "core.sparseCheckout=false",
                "-c",
                "core.ignoreCase=false",
                "-c",
                "core.protectNTFS=true",
                "-c",
                "commit.gpgSign=false",
                "--literal-pathspecs",
            ])
            .args(args);
        if let Some(p) = index {
            cmd.env("GIT_INDEX_FILE", p);
        }
        let out = supervised_output(self.cancel, &mut cmd, input, Duration::from_secs(40))
            .map_err(|_| "git_failed")?;
        if !out.status.success() {
            return Err("git_failed");
        }
        String::from_utf8(out.stdout).map_err(|_| "non_utf8")
    }

    pub fn git(&self, args: &[&str]) -> Result<String> {
        self.command(None, args, &[])
    }
    pub fn base(&self) -> Result<String> {
        if !self.root.join(".git").exists()
            || !self.git(&["rev-parse", "--show-prefix"])?.trim().is_empty()
        {
            return Err("git_root_required");
        }
        Ok(self
            .git(&["rev-parse", "--verify", "HEAD^{commit}"])
            .map_err(|_| "commit_required")?
            .trim()
            .to_owned())
    }

    pub fn files(&self, tree: &str, goal: &str) -> Result<Vec<String>> {
        let raw = self.git(&["ls-tree", "-rz", tree])?;
        let words = goal
            .split(|c: char| !c.is_alphanumeric())
            .filter(|s| s.len() >= 3)
            .take(25)
            .map(str::to_lowercase)
            .collect::<Vec<_>>();
        let mut names: Vec<_> = inventory(&raw)?
            .into_iter()
            .map(|blob| blob.path)
            .filter(|p| allowed(p))
            .collect();
        names.sort_by_cached_key(|p| {
            let path = p.to_lowercase();
            let hits = words.iter().filter(|w| path.contains(*w)).count();
            (std::cmp::Reverse(hits), p.len())
        });
        Ok(names)
    }

    pub fn read(&self, tree: &str, p: &str) -> Result<String> {
        if !allowed(p) {
            return Err("invalid_path");
        }
        let object = format!("{tree}:{p}");
        let size = self
            .git(&["cat-file", "-s", &object])?
            .trim()
            .parse::<usize>()
            .map_err(|_| "invalid_path")?;
        if size > 131072 {
            return Err("file_too_large");
        }
        let data = self.git(&["cat-file", "blob", &object])?;
        if data.contains('\0') {
            return Err("binary_file");
        }
        Ok(data)
    }
    // Only the temporary index sees generated paths. No checkout, staging or branch change.
    pub fn candidate(&self, task: &Task, edits: Vec<Edit>) -> Result<(String, String)> {
        if edits.is_empty() || edits.len() > 32 {
            return Err("invalid_edits");
        }
        let scratch = temp(self.root)?;
        let index = scratch.path().join("index");
        let run = |args: &[&str]| self.command(Some(&index), args, &[]);
        let tree = task.source();
        run(&["read-tree", tree])?;
        let original = inventory(&self.git(&["ls-tree", "-rz", tree])?)?;
        let mut seen = HashSet::new();
        for edit in edits {
            let p = &edit.path;
            if !task.paths.contains(p) || !allowed(p) || !seen.insert(p.to_lowercase()) {
                return Err("outside_plan");
            }
            let existing = original.iter().find(|file| &file.path == p);
            let mut body = if existing.is_none() {
                String::new()
            } else {
                self.read(tree, p)?
            };
            if edit.find.is_empty() {
                if !body.is_empty() {
                    return Err("ambiguous_edit");
                }
                body = edit.replace;
            } else {
                if !body.contains(&edit.find) || body.find(&edit.find) != body.rfind(&edit.find) {
                    return Err("ambiguous_edit");
                }
                body = body.replacen(&edit.find, &edit.replace, 1);
            }
            if body.len() > 131072
                || body
                    .chars()
                    .any(|c| c.is_control() && !matches!(c, '\t' | '\n' | '\r'))
            {
                return Err("invalid_edits");
            }
            let hash = self.command(None, &["hash-object", "-w", "--stdin"], body.as_bytes())?;
            let mode = existing.map_or("100644", |file| file.mode.as_str());
            run(&["update-index", "--add", "--cacheinfo", mode, hash.trim(), p])?;
        }
        let next = run(&["write-tree"])?.trim().to_string();
        inventory(&self.git(&["ls-tree", "-rz", &next])?)?;
        let diff = self.scoped_diff(task, &next)?;
        if diff.is_empty() || next == tree {
            return Err("no_change");
        }
        if diff.len() > 256 * 1024 || diff.contains("\nBinary files ") {
            return Err("diff_too_large");
        }
        Ok((next, diff))
    }
    fn scoped_diff(&self, task: &Task, tree: &str) -> Result<String> {
        let changed = self.git(&[
            "diff",
            "--no-ext-diff",
            "--no-textconv",
            "--no-renames",
            "--name-only",
            "-z",
            &task.base,
            tree,
            "--",
        ])?;
        if changed
            .split_terminator('\0')
            .any(|p| !allowed(p) || !task.paths.iter().any(|name| name == p))
        {
            return Err("outside_plan");
        }
        self.git(&[
            "diff",
            "--no-ext-diff",
            "--no-color",
            "--no-textconv",
            "--no-renames",
            &task.base,
            tree,
            "--",
        ])
    }
    // A successful process exit cannot authorize an altered source tree. Compare the
    // actual on-disk bytes against the blob IDs, ignoring generated build outputs.
    fn check_files(&self, dir: &Path, files: &[Blob]) -> Result<()> {
        let root = dir.canonicalize().map_err(|_| "candidate_changed")?;
        let mut paths = String::new();
        for blob in files {
            let path = dir.join(&blob.path);
            let meta = path.symlink_metadata().map_err(|_| "candidate_changed")?;
            if !meta.is_file()
                || path.canonicalize().map_err(|_| "candidate_changed")? != root.join(&blob.path)
            {
                return Err("candidate_changed");
            }
            #[cfg(unix)]
            {
                use std::os::unix::fs::PermissionsExt;
                if (meta.permissions().mode() & 0o100 != 0) != (blob.mode == "100755") {
                    return Err("candidate_changed");
                }
            }
            let path = path.to_str().ok_or("invalid_path")?;
            if path.contains(['\n', '\r']) {
                return Err("invalid_path");
            }
            paths.push_str(&path.replace('\\', "/"));
            paths.push('\n');
        }
        let actual = self.command(
            None,
            &["hash-object", "--no-filters", "--stdin-paths"],
            paths.as_bytes(),
        )?;
        if !actual.lines().eq(files.iter().map(|b| b.oid.as_str())) {
            return Err("candidate_changed");
        }
        Ok(())
    }
    pub fn verify(&self, task: &Task) -> Result<(i32, String)> {
        let tmp = temp(self.root)?;
        let index = tmp.path().join("index");
        let dir = tmp.path().join("candidate");
        std::fs::create_dir(&dir).map_err(|_| STORAGE)?;
        let blobs = inventory(&self.git(&["ls-tree", "-rz", &task.tree])?)?;
        self.command(Some(&index), &["read-tree", &task.tree], &[])?;
        let prefix = format!(
            "--prefix={}/",
            dir.to_str().ok_or("invalid_path")?.replace('\\', "/")
        );
        self.command(Some(&index), &["checkout-index", "--all", &prefix], &[])?;
        self.check_files(&dir, &blobs)?;
        let mut log = format!("Git tree {}\n", task.tree);
        for (program, args) in task.config.check.commands() {
            let path = executable(program).ok_or("check_unavailable")?;
            let mut cmd = Command::new(path);
            // This is a private copy, not an OS sandbox. Only approved commands
            // on trusted projects may run, with no inherited service secrets.
            clean_env(&mut cmd);
            for (key, _) in std::env::vars_os() {
                let name = key.to_string_lossy().to_ascii_uppercase();
                if name.ends_with("_TOKEN")
                    || name.ends_with("_KEY")
                    || name.ends_with("_PASSWORD")
                    || name.contains("SECRET")
                    || matches!(
                        name.as_str(),
                        "NODE_OPTIONS"
                            | "PYTHONPATH"
                            | "PYTHONHOME"
                            | "INIT_CWD"
                            | "CARGO_TARGET_DIR"
                            | "OLDPWD"
                    )
                {
                    cmd.env_remove(key);
                }
            }
            cmd.current_dir(&dir)
                .args(args)
                .env("CI", "1")
                .env("PWD", &dir)
                .env("GIT_CEILING_DIRECTORIES", tmp.path());
            let output = supervised_output(self.cancel, &mut cmd, &[], Duration::from_secs(300))
                .map_err(|_| "check_failed")?;
            let code = output.status.code().unwrap_or(-1);
            let text = format!(
                "{}\n{}",
                String::from_utf8_lossy(&output.stdout),
                String::from_utf8_lossy(&output.stderr)
            );
            let offset = text.char_indices().rev().nth(8000).map_or(0, |(i, _)| i);
            log.push_str(&format!(
                "$ {program} {}\n{}\nExit {code}\n",
                args.join(" "),
                &text[offset..]
            ));
            self.check_files(&dir, &blobs)?;
            if code != 0 {
                return Ok((code, log));
            }
            if no_tests(program, &text) {
                return Err("no_tests");
            }
        }
        Ok((0, log))
    }
    pub fn publish(&self, t: &Task) -> Result<String> {
        if t.tree.is_empty()
            || t.diff.is_empty()
            || !t.log.starts_with(&format!("Git tree {}\n", t.tree))
            || t.exit != Some(0)
            || self.base()? != t.base
            || t.diff != self.scoped_diff(t, &t.tree)?
            || synod_conversation::Uuid::parse_str(&t.id).is_err()
        {
            return Err("stale_revision");
        }
        let branch = format!("synod/{}", t.id);
        let commit = self.command(
            None,
            &["commit-tree", &t.tree, "-p", &t.base],
            t.goal.as_bytes(),
        )?;
        // Verify HEAD in the same transaction that creates the branch. No
        // existing ref can be overwritten, even after a lost acknowledgement.
        let txn = format!(
            "verify HEAD {}\ncreate refs/heads/{branch} {}\n",
            t.base,
            commit.trim()
        );
        self.command(None, &["update-ref", "--stdin"], txn.as_bytes())
            .map_err(|_| "branch_conflict")?;
        Ok(branch)
    }
}

fn no_tests(program: &str, text: &str) -> bool {
    let text = text.to_lowercase();
    match program {
        "node" | "npm" => text.lines().any(|line| {
            matches!(line.trim(), "ℹ tests 0" | "# tests 0" | "tests 0")
                || line.starts_with("no tests found")
        }),
        "python" => text.contains("ran 0 tests in "),
        "cargo" => {
            text.contains("running 0 tests")
                && !text.lines().any(|line| {
                    let count = line
                        .trim()
                        .strip_prefix("running ")
                        .and_then(|s| s.split_once(" test"))
                        .and_then(|(n, _)| n.parse::<usize>().ok());
                    count.is_some_and(|n| n > 0)
                })
        }
        _ => false,
    }
}

fn portable(path: &str) -> bool {
    path.len() <= 1024
        && path.split('/').all(|name| {
            let lower = name.to_ascii_lowercase();
            !name.is_empty()
                && name.len() <= 255
                && !name.ends_with(['.', ' '])
                && !name.contains(['\\', ':', '<', '>', '|', '?', '*', '"'])
                && !name.chars().any(char::is_control)
                && lower != ".git"
                && !lower.starts_with("git~")
                && !lower.starts_with(".git~")
        })
}

pub fn allowed(path: &str) -> bool {
    let lower = path.to_lowercase();
    portable(path)
        && path.len() <= 512
        && path.split('/').all(crate::project::valid_name)
        && path.split('/').count() <= 32
        && !lower.ends_with(".pem")
        && !lower.ends_with(".key")
        && !lower.contains("credentials")
        && !lower.contains("secret")
        && !lower.starts_with(".github/workflows/")
        && !lower.ends_with(".gitattributes")
        && !lower.ends_with(".gitmodules")
        && !lower
            .split('/')
            .any(|p| matches!(p, "node_modules" | "target" | "dist" | ".venv"))
}
