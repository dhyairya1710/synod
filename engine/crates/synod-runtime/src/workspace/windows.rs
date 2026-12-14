use super::{Busy, Identity, Initialize, Unsupported, WorkspaceLockError};
use std::fs::{File, OpenOptions};
use std::io;
use std::os::windows::fs::OpenOptionsExt;
use std::os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle};
use std::path::Path;
use windows_sys::Win32::Foundation::{
    ERROR_ALREADY_EXISTS, ERROR_INVALID_PARAMETER, ERROR_NOT_SUPPORTED, GetLastError, SetLastError,
};
use windows_sys::Win32::Storage::FileSystem::{
    FILE_FLAG_BACKUP_SEMANTICS, FILE_ID_INFO, FILE_READ_ATTRIBUTES, FileIdInfo,
    GetFileInformationByHandleEx,
};
use windows_sys::Win32::System::Threading::CreateEventW;

pub(super) struct Lease {
    _event: OwnedHandle,
    _directory: File,
}

fn identity(file: &File) -> Result<Vec<u16>, WorkspaceLockError> {
    let mut id = FILE_ID_INFO::default();
    // SAFETY: the directory remains open and the output is writable for
    // exactly the size required by FileIdInfo.
    if unsafe {
        GetFileInformationByHandleEx(
            file.as_raw_handle(),
            FileIdInfo,
            (&raw mut id).cast(),
            size_of_val(&id) as u32,
        )
    } == 0
    {
        let error = io::Error::last_os_error();
        return match error.raw_os_error().map(|v| v as u32) {
            Some(ERROR_NOT_SUPPORTED | ERROR_INVALID_PARAMETER) => {
                Err(Unsupported("filesystem lacks stable Windows file IDs"))
            }
            _ => Err(Identity(error)),
        };
    }
    let number = u128::from_le_bytes(id.FileId.Identifier);
    if number == 0 {
        return Err(Unsupported("filesystem returned an empty directory ID"));
    }
    let name = format!(
        "Global\\Synod.Workspace.v1.{:016x}.{number:032x}",
        id.VolumeSerialNumber
    );
    Ok(name.encode_utf16().chain([0]).collect())
}

fn open_directory(path: &Path) -> Result<File, WorkspaceLockError> {
    OpenOptions::new()
        .access_mode(FILE_READ_ATTRIBUTES)
        .custom_flags(FILE_FLAG_BACKUP_SEMANTICS)
        .open(path)
        .map_err(Initialize)
}

pub(super) fn try_acquire(path: &Path) -> Result<Lease, WorkspaceLockError> {
    let directory = open_directory(path)?;
    let name = identity(&directory)?;
    // Object existence is the lease. We never wait on or signal this event.
    // SAFETY: null security attributes prohibit inheritance. The UTF-16
    // name stays NUL-terminated and live until CreateEventW returns. Read
    // thread-local last-error immediately, including on success.
    let (handle, error) = unsafe {
        SetLastError(0);
        let handle = CreateEventW(std::ptr::null(), 1, 0, name.as_ptr());
        (handle, GetLastError())
    };
    if handle.is_null() {
        return Err(Initialize(io::Error::from_raw_os_error(error as i32)));
    }
    // SAFETY: each successful create/open transfers one non-null handle.
    // Even a losing contender must close its temporary reference.
    let event = unsafe { OwnedHandle::from_raw_handle(handle) };
    if error == ERROR_ALREADY_EXISTS {
        return Err(Busy);
    }
    Ok(Lease {
        _event: event,
        _directory: directory,
    })
}

#[cfg(test)]
#[test]
fn incompatible_kernel_object_prevents_workflow_and_shell_start() {
    use crate::{RuntimeError, lock_target_run};
    use synod_core::{RoleKind, RunnerKind, SqliteStore, StepNode, WorkflowEngine, WorkflowRun};
    use windows_sys::Win32::System::Threading::CreateMutexW;
    let temp = tempfile::tempdir().unwrap();
    let project = temp.path().join("workspace");
    std::fs::create_dir(&project).unwrap();
    let directory = open_directory(&project).unwrap();
    let name = identity(&directory).unwrap();
    // SAFETY: use only the unique temporary directory's NUL-terminated
    // identifier. The mutex is non-inheritable and initially unowned.
    let raw = unsafe { CreateMutexW(std::ptr::null(), 0, name.as_ptr()) };
    assert!(!raw.is_null());
    // SAFETY: the successful call transferred exactly one valid handle.
    let _collision = unsafe { OwnedHandle::from_raw_handle(raw) };
    let mut store = SqliteStore::open(temp.path().join("state.db")).unwrap();
    let step = StepNode::new(
        "check",
        "Check",
        RoleKind::Verifier,
        RunnerKind::ManualHandoff,
        "test",
    )
    .with_verify_command("echo unexpected > launched");
    let run = WorkflowRun::new(
        "test",
        project.to_str().unwrap(),
        RunnerKind::ManualHandoff,
        None,
        1,
        vec![step],
    );
    store
        .save_run(WorkflowEngine::new(run).unwrap().run())
        .unwrap();
    let before = store.latest_run().unwrap().unwrap();
    let err = lock_target_run(&mut store, None)
        .unwrap()
        .execute(Default::default(), None)
        .unwrap_err();
    assert!(matches!(err, RuntimeError::Workspace(Initialize(_))));
    assert_eq!(std::fs::read_dir(&project).unwrap().count(), 0);
    assert_eq!(
        serde_json::to_value(before).unwrap(),
        serde_json::to_value(store.latest_run().unwrap().unwrap()).unwrap()
    );
}
