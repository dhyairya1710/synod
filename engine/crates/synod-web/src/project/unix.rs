use super::{Entry, Project, valid_name};
use rustix::fs::{self, AtFlags, Dir, FileType, Mode, OFlags};
use std::{fs::File, io, path::Path};

// Every lookup is relative to an open directory descriptor. NOFOLLOW
// therefore applies to every component, including the final file.
pub(super) struct Directory {
    file: File,
    dev: fs::Dev,
}

const FLAGS: OFlags = OFlags::RDONLY
    .union(OFlags::NOFOLLOW)
    .union(OFlags::CLOEXEC);

impl Directory {
    pub(super) fn identity(file: &File) -> io::Result<Vec<u8>> {
        let stat = fs::fstat(file)?;
        let mut bytes = stat.st_dev.to_le_bytes().to_vec();
        bytes.extend(stat.st_ino.to_le_bytes());
        Ok(bytes)
    }

    pub(super) fn anchor(path: &Path) -> io::Result<File> {
        Ok(fs::open(path, FLAGS | OFlags::DIRECTORY, Mode::empty())?.into())
    }

    pub(super) fn open(project: &Project, path: &str) -> io::Result<Self> {
        let mut file = project.anchor.try_clone()?;
        let dev = fs::fstat(&file)?.st_dev;
        for part in path.split('/').filter(|s| !s.is_empty()) {
            file = fs::openat(&file, part, FLAGS | OFlags::DIRECTORY, Mode::empty())?.into();
            if fs::fstat(&file)?.st_dev != dev {
                return Err(io::ErrorKind::PermissionDenied.into());
            }
        }
        Ok(Self { file, dev })
    }

    fn kind(&self, name: &str) -> io::Result<FileType> {
        let stat = fs::statat(&self.file, name, AtFlags::SYMLINK_NOFOLLOW)?;
        let kind = FileType::from_raw_mode(stat.st_mode);
        if stat.st_dev != self.dev
            || (kind != FileType::Directory
                && (kind != FileType::RegularFile || stat.st_nlink != 1))
        {
            return Err(io::ErrorKind::PermissionDenied.into());
        }
        Ok(kind)
    }

    pub(super) fn file(&self, name: &str) -> io::Result<File> {
        if self.kind(name)? != FileType::RegularFile {
            return Err(io::ErrorKind::PermissionDenied.into());
        }
        let file: File = fs::openat(
            &self.file,
            name,
            FLAGS | OFlags::NONBLOCK | OFlags::NOCTTY,
            Mode::empty(),
        )?
        .into();
        let stat = fs::fstat(&file)?;
        if FileType::from_raw_mode(stat.st_mode) != FileType::RegularFile
            || stat.st_nlink != 1
            || stat.st_dev != self.dev
        {
            return Err(io::ErrorKind::PermissionDenied.into());
        }
        Ok(file)
    }

    pub(super) fn entries(&self) -> io::Result<impl Iterator<Item = io::Result<Option<Entry>>>> {
        Ok(Dir::read_from(&self.file)?.map(|item| {
            let item = item?;
            let Ok(name) = item.file_name().to_str() else {
                return Ok(None);
            };
            if !valid_name(name) {
                return Ok(None);
            }
            let Ok(kind) = self.kind(name) else {
                return Ok(None);
            };
            Ok(Some(Entry {
                name: name.to_owned(),
                directory: kind == FileType::Directory,
            }))
        }))
    }
}
