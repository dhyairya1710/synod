//! Advisory, host-local ownership. Neither backend creates a file in a checkout.
//! Acquire only after the run guard, outside SQLite transactions.
use std::fs;
use std::io::{self, Read};
use std::path::{Path, PathBuf};

use crate::{ProcessError, RunnerError, RuntimeError};

#[derive(Debug, thiserror::Error)]
pub enum WorkspaceLockError {
    #[error(
        "workspace is already in use by another Synod execution. Wait for it to finish or cancel the active run"
    )]
    Busy,
    #[error("cannot resolve workspace identity: {0}")]
    Identity(#[source] io::Error),
    #[error("cannot initialize workspace ownership: {0}")]
    Initialize(#[source] io::Error),
    #[error("workspace coordination unsupported: {0}")]
    Unsupported(&'static str),
}

use WorkspaceLockError::{Busy, Identity, Initialize, Unsupported};

#[derive(Debug)]
struct WorkspaceIdentity {
    // Keep the requested subdirectory for the command cwd and snapshot scope.
    directory: PathBuf,
    root: PathBuf,
    common: Option<PathBuf>,
}

fn directory(path: &Path) -> io::Result<PathBuf> {
    let path = path.canonicalize()?;
    if !path.metadata()?.is_dir() {
        return Err(io::ErrorKind::NotADirectory.into());
    }
    Ok(path)
}

// Missing metadata permits fallback. Broken links, permissions and malformed
// metadata must not silently split the coordination domain.
fn present(path: &Path) -> io::Result<bool> {
    match path.symlink_metadata() {
        Ok(_) => Ok(true),
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(false),
        Err(e) => Err(e),
    }
}

fn pointer(path: &Path, prefix: &[u8]) -> io::Result<PathBuf> {
    let invalid = || io::Error::new(io::ErrorKind::InvalidData, "invalid Git directory pointer");
    if !path.metadata()?.is_file() {
        return Err(invalid());
    }
    let mut bytes = Vec::new();
    fs::File::open(path)?.take(65537).read_to_end(&mut bytes)?;
    if bytes.len() > 65536 {
        return Err(invalid());
    }
    while matches!(bytes.last(), Some(b'\r' | b'\n')) {
        bytes.pop();
    }
    let value = bytes
        .strip_prefix(prefix)
        .filter(|v| !v.is_empty())
        .ok_or_else(invalid)?;
    #[cfg(unix)]
    let target = {
        use std::os::unix::ffi::OsStrExt;
        std::ffi::OsStr::from_bytes(value)
    };
    #[cfg(windows)]
    let target = std::str::from_utf8(value).map_err(|_| invalid())?;
    directory(&path.parent().ok_or_else(invalid)?.join(target))
}

impl WorkspaceIdentity {
    fn resolve(path: &Path) -> Result<Self, WorkspaceLockError> {
        // Our commands inherit the environment. A redirected Git repository
        // could otherwise write to a different identity than the one locked.
        if [
            "GIT_DIR",
            "GIT_COMMON_DIR",
            "GIT_WORK_TREE",
            "GIT_INDEX_FILE",
            "GIT_OBJECT_DIRECTORY",
        ]
        .iter()
        .any(|name| std::env::var_os(name).is_some())
        {
            return Err(Unsupported(
                "unset Git directory, index and object overrides before running Synod",
            ));
        }
        let directory = directory(path).map_err(Identity)?;
        for root in directory.ancestors() {
            let marker = root.join(".git");
            if present(&marker).map_err(Identity)? {
                let common = Self::git_common(&marker).map_err(Identity)?;
                return Ok(Self {
                    root: root.to_owned(),
                    directory,
                    common: Some(common),
                });
            }
            if root.join("HEAD").is_file()
                && root.join("objects").is_dir()
                && root.join("refs").is_dir()
            {
                return Err(Unsupported(
                    "select a working tree outside bare Git metadata",
                ));
            }
        }
        Ok(Self {
            root: directory.clone(),
            directory,
            common: None,
        })
    }

    fn git_common(marker: &Path) -> io::Result<PathBuf> {
        let admin = if marker.metadata()?.is_dir() {
            directory(marker)?
        } else {
            pointer(marker, b"gitdir: ")?
        };
        let link = admin.join("commondir");
        let common = if present(&link)? {
            pointer(&link, b"")?
        } else {
            admin.clone()
        };
        if !admin.join("HEAD").metadata()?.is_file()
            || !common.join("objects").metadata()?.is_dir()
            || !common.join("refs").metadata()?.is_dir()
        {
            return Err(io::Error::new(
                io::ErrorKind::InvalidData,
                "incomplete Git workspace metadata",
            ));
        }
        Ok(common)
    }
}

#[cfg(unix)]
struct Lease(fs::File);

#[cfg(unix)]
impl Drop for Lease {
    fn drop(&mut self) {
        // A simultaneous fork can hold another copy of the open file
        // description until exec. Close-on-exec alone leaves a brief false
        // Busy after the owner releases its guard. Unlock the shared
        // description explicitly, including on partial acquisition failure.
        let _ = self.0.unlock();
    }
}

#[cfg(unix)]
fn try_acquire(path: &Path) -> Result<Lease, WorkspaceLockError> {
    use std::os::unix::fs::OpenOptionsExt;
    // File::open is close-on-exec. Separate opens contend even within this process.
    let file = fs::OpenOptions::new()
        .read(true)
        .custom_flags(libc::O_DIRECTORY | libc::O_NOFOLLOW)
        .open(path)
        .map_err(Initialize)?;
    match file.try_lock() {
        Ok(()) => Ok(Lease(file)),
        Err(fs::TryLockError::WouldBlock) => Err(Busy),
        Err(fs::TryLockError::Error(e)) if e.kind() == io::ErrorKind::Unsupported => {
            Err(Unsupported("filesystem does not support directory locking"))
        }
        Err(fs::TryLockError::Error(e)) => Err(Initialize(e)),
    }
}

#[cfg(windows)]
mod windows;
#[cfg(windows)]
use windows::{Lease, try_acquire};

pub(crate) struct WorkspaceGuard {
    directory: PathBuf,
    leases: Vec<Lease>,
    uncertain: bool,
}

impl WorkspaceGuard {
    pub(crate) fn acquire(path: &Path) -> Result<Self, WorkspaceLockError> {
        let id = WorkspaceIdentity::resolve(path)?;
        let mut leases = vec![try_acquire(&id.root)?];
        if let Some(common) = id.common {
            // Every acquisition is a single try. A failed second acquisition
            // drops the first lease immediately, including for linked trees.
            leases.push(try_acquire(&common)?);
        }
        Ok(Self {
            directory: id.directory,
            leases,
            uncertain: false,
        })
    }

    pub(crate) fn directory(&self) -> &Path {
        &self.directory
    }

    // Inspect *every* joined worker before a failed transition or save can
    // mask a secondary cleanup failure. A panic has only best-effort cleanup.
    pub(crate) fn observe(&mut self, error: &RuntimeError) {
        self.uncertain |= matches!(
            error,
            RuntimeError::WorkerPanic(_)
                | RuntimeError::Runner(RunnerError::Process(ProcessError::Cleanup(_)))
                | RuntimeError::Worker {
                    source: RunnerError::Process(ProcessError::Cleanup(_)),
                    ..
                }
        );
    }

    pub(crate) fn failure(&mut self, error: RuntimeError) -> RuntimeError {
        self.observe(&error);
        if self.uncertain {
            RuntimeError::WorkspaceQuarantined(Box::new(error))
        } else {
            error
        }
    }
}

impl Drop for WorkspaceGuard {
    fn drop(&mut self) {
        if self.uncertain {
            // Exceptional fail-closed policy: transfer these OS leases to the
            // lifetime of this host. No timer or subsequent job can clear them.
            // Process exit closes them, so a restart requires an orphan check.
            for lease in self.leases.drain(..) {
                std::mem::forget(lease);
            }
        }
    }
}

#[cfg(test)]
mod tests;
