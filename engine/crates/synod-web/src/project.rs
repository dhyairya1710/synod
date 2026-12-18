//! The host chooses one root. Requests contain only portable, relative names.
//! Containment is enforced while opening files, not by checking a path prefix
//! and then re-opening the user's path.
use serde::Serialize;
use std::{
    fs::File,
    io::{self, Read},
    path::{Path, PathBuf},
};

#[cfg(unix)]
mod unix;
#[cfg(unix)]
use unix::Directory;
#[cfg(windows)]
mod windows;
#[cfg(windows)]
use windows::Directory;

const MAX_ENTRIES: usize = 128;
const MAX_SCAN: usize = 512;
const MAX_BYTES: usize = 32 * 1024;
const INVALID: &str = "invalid_path";
type Access<T> = Result<T, &'static str>;

pub(crate) struct Project {
    root: PathBuf,
    anchor: File,
}

#[derive(Serialize)]
pub(crate) struct Listing {
    entries: Vec<Entry>,
    truncated: bool,
}

#[derive(Serialize)]
struct Entry {
    name: String,
    directory: bool,
}

fn unavailable(error: io::Error) -> &'static str {
    match error.kind() {
        io::ErrorKind::PermissionDenied => "permission_denied",
        _ => "file_unavailable",
    }
}

pub(crate) fn valid_name(name: &str) -> bool {
    if name.is_empty()
        || name.len() > 255
        || name.ends_with(['.', ' '])
        || name.contains(['/', '\\', ':', '<', '>', '|', '?', '*', '"'])
        || name.chars().any(char::is_control)
    {
        return false;
    }
    let lower = name.to_ascii_lowercase();
    if matches!(
        lower.as_str(),
        ".git" | ".synod" | ".ssh" | ".aws" | ".gnupg" | ".npmrc" | ".netrc" | ".git-credentials"
    ) || lower.starts_with(".env")
        || lower.starts_with(".synod-")
    {
        return false;
    }
    // Device names are reserved even with a file extension or padded stem.
    let stem = lower.split('.').next().unwrap_or_default().trim_end();
    !matches!(
        stem,
        "con" | "prn" | "aux" | "nul" | "conin$" | "conout$" | "clock$"
    ) && !stem
        .strip_prefix("com")
        .or_else(|| stem.strip_prefix("lpt"))
        .is_some_and(|n| {
            matches!(
                n,
                "0" | "1" | "2" | "3" | "4" | "5" | "6" | "7" | "8" | "9" | "¹" | "²" | "³"
            )
        })
}

fn validate(path: &str) -> Access<()> {
    if path.len() > 1024 || path.split('/').count() > 32 || !path.split('/').all(valid_name) {
        return Err(INVALID);
    }
    Ok(())
}

fn text(file: &File) -> Access<String> {
    let mut bytes = Vec::new();
    file.take(MAX_BYTES as u64 + 1)
        .read_to_end(&mut bytes)
        .map_err(unavailable)?;
    if bytes.len() > MAX_BYTES {
        return Err("file_too_large");
    }
    let text = String::from_utf8(bytes).map_err(|_| "binary_file")?;
    if text
        .chars()
        .any(|c| c.is_control() && !matches!(c, '\t' | '\n' | '\r'))
    {
        return Err("binary_file");
    }
    Ok(text)
}

impl Project {
    pub(crate) fn open(root: &Path) -> io::Result<Self> {
        let root = root.canonicalize()?;
        let anchor = Directory::anchor(&root)?;
        Ok(Self { root, anchor })
    }

    pub(crate) fn root(&self) -> &Path {
        &self.root
    }

    // A checkout moved away and replaced at the same path must not transfer
    // access to the old checkout's workflow history.
    pub(crate) fn identity(&self) -> io::Result<String> {
        let mut bytes = Directory::identity(&self.anchor)?;
        bytes.extend(self.root.as_os_str().as_encoded_bytes());
        Ok(super::workspace::revision(&bytes))
    }

    fn directory(&self, path: &str) -> Access<Directory> {
        if !path.is_empty() {
            validate(path)?;
        }
        Directory::open(self, path).map_err(unavailable)
    }

    fn target<'a>(&self, path: &'a str) -> Access<(Directory, &'a str)> {
        validate(path)?;
        let (dir, name) = path.rsplit_once('/').unwrap_or(("", path));
        Ok((self.directory(dir)?, name))
    }

    pub(crate) fn read(&self, path: &str) -> Access<String> {
        let (dir, name) = self.target(path)?;
        text(&dir.file(name).map_err(unavailable)?)
    }

    /// Called only after the original and intent have been committed to
    /// the durable journal. Never truncate on open. Compare, write, sync,
    /// and check the result on one exclusive, non-reparse handle. Editing
    /// in place also preserves ACLs and avoids replacing an editor's rename.
    #[cfg(windows)]
    pub(crate) fn apply(&self, path: &str, original: &str, proposal: &str) -> Access<()> {
        use std::io::{Seek, Write};
        let (dir, name) = self.target(path)?;
        let mut file = dir.edit(name).map_err(unavailable)?;
        if text(&file).map_err(|_| "stale_revision")? != original {
            return Err("stale_revision");
        }
        let mut replace = |data: &str| -> io::Result<()> {
            file.rewind()?;
            file.write_all(data.as_bytes())?;
            file.set_len(data.len() as u64)?;
            file.sync_all()?;
            file.rewind()?;
            if text(&file) != Ok(data.to_owned()) {
                return Err(io::Error::other("Read-back failed"));
            }
            Ok(())
        };
        if replace(proposal).is_err() {
            // Only restore while we still own the same exclusive handle.
            return Err(if replace(original).is_ok() {
                "write_restored"
            } else {
                "partial_write"
            });
        }
        Ok(())
    }

    pub(crate) fn list(&self, path: &str) -> Access<Listing> {
        let dir = self.directory(path)?;
        let mut entries = Vec::new();
        let mut truncated = false;
        for (i, item) in dir
            .entries()
            .map_err(unavailable)?
            .take(MAX_SCAN)
            .enumerate()
        {
            if i + 1 == MAX_SCAN {
                truncated = true;
            }
            let Some(entry) = item.map_err(unavailable)? else {
                continue;
            };
            if entries.len() >= MAX_ENTRIES {
                truncated = true;
                break;
            }
            entries.push(entry);
        }
        entries.sort_unstable_by(|a, b| b.directory.cmp(&a.directory).then(a.name.cmp(&b.name)));
        Ok(Listing { entries, truncated })
    }
}

#[cfg(test)]
mod tests;
