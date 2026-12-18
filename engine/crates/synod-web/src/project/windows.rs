use super::{Entry, Project, valid_name};
use std::{
    fs::{self, File, OpenOptions},
    io,
    os::windows::{
        ffi::OsStrExt,
        fs::{MetadataExt, OpenOptionsExt},
        io::AsRawHandle,
    },
    path::{Path, PathBuf},
};
use windows_sys::Win32::Storage::FileSystem::{
    BY_HANDLE_FILE_INFORMATION, FILE_ATTRIBUTE_REPARSE_POINT, FILE_FLAG_BACKUP_SEMANTICS,
    FILE_FLAG_OPEN_REPARSE_POINT, FILE_ID_INFO, FILE_SHARE_READ, FileIdInfo,
    GetFileInformationByHandle, GetFileInformationByHandleEx, GetFinalPathNameByHandleW,
};

// No delete or write sharing on traversed directories while their children
// are opened. Keep every component pinned and reject even non-symlink
// reparse points, including junctions. Never reopen a checked file for data.
pub(super) struct Directory {
    path: PathBuf,
    _pins: Vec<File>,
}

fn exact_path(file: &File, path: &Path) -> io::Result<()> {
    // Compare the resolved, long name, including case, to the path formed
    // from the canonical root. This also prevents 8.3 aliases of .git etc.
    let mut buf = vec![0; path.as_os_str().encode_wide().count() + 1];
    // SAFETY: file is live and buf is writable for the given UTF-16 length.
    let n = unsafe {
        GetFinalPathNameByHandleW(file.as_raw_handle(), buf.as_mut_ptr(), buf.len() as u32, 0)
    } as usize;
    if n == 0 {
        return Err(io::Error::last_os_error());
    }
    if n >= buf.len() || !path.as_os_str().encode_wide().eq(buf[..n].iter().copied()) {
        return Err(io::ErrorKind::PermissionDenied.into());
    }
    Ok(())
}

fn checked_open(path: &Path, directory: bool) -> io::Result<File> {
    open_with_access(path, directory, false)
}

fn open_with_access(path: &Path, directory: bool, exclusive: bool) -> io::Result<File> {
    let file = OpenOptions::new()
        .read(true)
        .write(exclusive)
        .share_mode(if exclusive { 0 } else { FILE_SHARE_READ })
        .custom_flags(FILE_FLAG_OPEN_REPARSE_POINT | FILE_FLAG_BACKUP_SEMANTICS)
        .open(path)?;
    let meta = file.metadata()?;
    if meta.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0
        || (directory && !meta.is_dir())
        || (!directory && !meta.is_file())
    {
        return Err(io::ErrorKind::PermissionDenied.into());
    }
    exact_path(&file, path)?;
    if !directory {
        let mut info = BY_HANDLE_FILE_INFORMATION::default();
        // SAFETY: file is live and info has the requested layout and size.
        if unsafe { GetFileInformationByHandle(file.as_raw_handle(), &mut info) } == 0 {
            return Err(io::Error::last_os_error());
        }
        if info.nNumberOfLinks != 1 {
            return Err(io::ErrorKind::PermissionDenied.into());
        }
    }
    Ok(file)
}

impl Directory {
    pub(super) fn identity(file: &File) -> io::Result<Vec<u8>> {
        let mut id = FILE_ID_INFO::default();
        // SAFETY: the handle stays open, and the output buffer has the
        // size and alignment required for FileIdInfo.
        if unsafe {
            GetFileInformationByHandleEx(
                file.as_raw_handle(),
                FileIdInfo,
                (&raw mut id).cast(),
                size_of_val(&id) as u32,
            )
        } == 0
        {
            return Err(io::Error::last_os_error());
        }
        if id.FileId.Identifier == [0; 16] {
            return Err(io::ErrorKind::Unsupported.into());
        }
        let mut bytes = id.VolumeSerialNumber.to_le_bytes().to_vec();
        bytes.extend(id.FileId.Identifier);
        Ok(bytes)
    }

    pub(super) fn anchor(path: &Path) -> io::Result<File> {
        checked_open(path, true)
    }

    pub(super) fn open(project: &Project, path: &str) -> io::Result<Self> {
        exact_path(&project.anchor, &project.root)?;
        let mut dir = Self {
            path: project.root.clone(),
            _pins: Vec::new(),
        };
        for part in path.split('/').filter(|s| !s.is_empty()) {
            dir.path.push(part);
            dir._pins.push(checked_open(&dir.path, true)?);
        }
        Ok(dir)
    }

    pub(super) fn edit(&self, name: &str) -> io::Result<File> {
        open_with_access(&self.path.join(name), false, true)
    }

    pub(super) fn file(&self, name: &str) -> io::Result<File> {
        checked_open(&self.path.join(name), false)
    }

    pub(super) fn entries(&self) -> io::Result<impl Iterator<Item = io::Result<Option<Entry>>>> {
        Ok(fs::read_dir(&self.path)?.map(|item| {
            let item = item?;
            let Ok(name) = item.file_name().into_string() else {
                return Ok(None);
            };
            if !valid_name(&name) {
                return Ok(None);
            }
            let meta = item.metadata()?;
            if meta.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0
                || (!meta.is_dir() && self.file(&name).is_err())
            {
                return Ok(None);
            }
            Ok(Some(Entry {
                name,
                directory: meta.is_dir(),
            }))
        }))
    }
}
