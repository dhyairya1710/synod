use super::*;
use std::collections::{HashMap, HashSet};
#[cfg(test)]
use std::fs;
use std::process::Command;
use synod_runtime::supervised_output;

#[cfg(windows)]
pub(super) mod sandbox;
#[cfg(test)]
mod tests;

struct Blob {
    path: String,
    #[cfg_attr(not(windows), allow(dead_code))]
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
        String::from_utf8(self.bytes(index, args, input)?).map_err(|_| "non_utf8")
    }
    fn bytes(&self, index: Option<&Path>, args: &[&str], input: &[u8]) -> Result<Vec<u8>> {
        let mut cmd = Command::new(executable("git").ok_or("git_required")?);
        clean_env(&mut cmd);
        cmd.current_dir(self.root)
            .env("GIT_NO_REPLACE_OBJECTS", "1")
            .env("GIT_NO_LAZY_FETCH", "1")
            .env("GIT_ALLOW_PROTOCOL", "")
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
        Ok(out.stdout)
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
    #[cfg(windows)]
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
    #[cfg(windows)]
    fn materialize(&self, dir: &Path, files: &[Blob]) -> Result<()> {
        // Bound each batch by the process output limit, including Git's header.
        // First get the sizes without copying the objects into memory.
        let requests = |blobs: &[Blob]| {
            blobs
                .iter()
                .map(|b| format!("{}\n", b.oid))
                .collect::<String>()
        };
        let sizes = self.command(
            None,
            &["cat-file", "--batch-check=%(objectsize)"],
            requests(files).as_bytes(),
        )?;
        let sizes = sizes
            .lines()
            .map(|n| n.parse::<usize>().map_err(|_| "git_failed"))
            .collect::<Result<Vec<_>>>()?;
        if sizes.len() != files.len() {
            return Err("git_failed");
        }
        let mut total = 0usize;
        let mut first = 0;
        while first < files.len() {
            let mut last = first;
            let mut bytes = 0;
            while last < files.len() && sizes[last].saturating_add(bytes + 128) <= 4 * 1024 * 1024 {
                bytes += sizes[last] + 128;
                last += 1;
            }
            total += bytes;
            if first == last || total > 128 * 1024 * 1024 {
                return Err("file_too_large");
            }
            let data = self.bytes(
                None,
                &["cat-file", "--batch"],
                requests(&files[first..last]).as_bytes(),
            )?;
            let mut raw = data.as_slice();
            for i in first..last {
                let file = &files[i];
                let header = format!("{} blob {}\n", file.oid, sizes[i]);
                raw = raw.strip_prefix(header.as_bytes()).ok_or("git_failed")?;
                let (content, remaining) = raw.split_at_checked(sizes[i]).ok_or("git_failed")?;
                raw = remaining.strip_prefix(b"\n").ok_or("git_failed")?;
                let dest = dir.join(&file.path);
                std::fs::create_dir_all(dest.parent().ok_or("invalid_path")?)
                    .map_err(|_| STORAGE)?;
                std::fs::write(dest, content).map_err(|_| STORAGE)?;
            }
            if !raw.is_empty() {
                return Err("git_failed");
            }
            first = last;
        }
        Ok(())
    }

    #[cfg(not(windows))]
    pub fn verify(&self, _: &Task) -> Result<(i32, String)> {
        Err("isolation_unavailable")
    }

    #[cfg(windows)]
    pub fn verify(&self, task: &Task) -> Result<(i32, String)> {
        if task.config.check != Check::Node {
            return Err("isolation_unavailable");
        }
        let node = executable("node").ok_or("check_unavailable")?;
        let tmp = temp(self.root)?;
        let dir = tmp.path().join("candidate");
        std::fs::create_dir(&dir).map_err(|_| STORAGE)?;
        let blobs = inventory(&self.git(&["ls-tree", "-rz", &task.tree])?)?;
        // checkout-index can run repository-selected smudge filters on the host.
        // Use raw objects without conversions, attributes or Git metadata.
        self.materialize(&dir, &blobs)?;
        self.check_files(&dir, &blobs)?;
        let (code, text) = sandbox::run(self.cancel, &dir, &node).map_err(|e| {
            #[cfg(test)]
            eprintln!("AppContainer: {e}");
            if e.kind() == std::io::ErrorKind::TimedOut {
                "check_failed"
            } else {
                "isolation_unavailable"
            }
        })?;
        self.check_files(&dir, &blobs)?;
        if code == 0 && !passed_tests(&text) {
            return Err("no_tests");
        }
        // With TAP, a startup failure has no completed test summary. Never
        // send a broken sandbox or runtime to the agent for a source repair.
        if code != 0 && !text.lines().any(|s| s.starts_with("# tests ")) {
            return Err("check_failed");
        }
        // Node's ESM loader searches ancestor directories if there is no
        // package boundary. Even a loader denial can produce a TAP summary.
        // Do not upload the user's profile path or spend a repair on it.
        if code != 0
            && text.contains("ERR_INVALID_PACKAGE_CONFIG")
            && text.contains("Cannot read package config")
            && text.contains("operation not permitted")
        {
            return Err("check_package_boundary");
        }
        let text = text.replace(&*dir.to_string_lossy(), "<candidate>");
        let offset = text.char_indices().rev().nth(8000).map_or(0, |(i, _)| i);
        let log = format!(
            "Git tree {}\n$ node {}\n{}\nExit {code}\n",
            task.tree,
            sandbox::FLAGS,
            &text[offset..]
        );
        Ok((code, log))
    }
    pub fn publish(&self, t: &Task) -> Result<String> {
        if !t.checks.last().is_some_and(|c| {
            c.tree == t.tree
                && c.exit == 0
                && c.base == t.base
                && c.command == t.config.check
                && t.log.starts_with(&c.log)
        }) || t.tree.is_empty()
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

#[cfg(any(windows, test))]
fn passed_tests(text: &str) -> bool {
    // A program can exit 0 before the test harness has executed any tests.
    let count = |prefix: &str| {
        text.lines()
            .rev()
            .find_map(|line| line.strip_prefix(prefix)?.trim().parse::<usize>().ok())
    };
    count("# tests ").is_some_and(|n| n > 0)
        && count("# pass ").is_some_and(|n| n > 0)
        && count("# fail ") == Some(0)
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
                && (name.starts_with('.') || crate::project::valid_name(name))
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
