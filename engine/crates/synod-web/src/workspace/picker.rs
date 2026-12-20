//! A dedicated STA owns the shell UI. Neither path accepts a browser-supplied grant.
use std::{cell::Cell, ffi::OsString, os::windows::ffi::OsStringExt, path::PathBuf, time::Instant};
use windows::{
    Win32::{
        Foundation::*,
        System::Com::*,
        UI::{Shell::*, WindowsAndMessaging::*},
    },
    core::{BOOL, PCWSTR, PWSTR, w},
};
type Result<T> = std::result::Result<T, &'static str>;
const FAILED: &str = "selection_failed";
const CANCEL: &str = "selection_cancelled";
const CONFIRM: PCWSTR = w!("Synod - Confirm trusted project");

thread_local! {
 static START:Instant=Instant::now();
 static FRONT:Cell<HWND>=Cell::new(HWND::default());
 static EXPIRED:Cell<bool>=const{Cell::new(false)};
}

unsafe extern "system" fn visit(hwnd: HWND, _: LPARAM) -> BOOL {
    // SAFETY: EnumThreadWindows supplies only windows on this private thread.
    unsafe {
        let mut name = [0; 16];
        if IsWindowVisible(hwnd).as_bool()
            && GetClassNameW(hwnd, &mut name) == 6
            && &name[..6] == w!("#32770").as_wide()
        {
            if START.with(|t| t.elapsed().as_secs() >= 60) {
                EXPIRED.set(true);
                let _ = PostMessageW(Some(hwnd), WM_CLOSE, WPARAM(0), LPARAM(0));
            } else if FRONT.replace(hwnd) != hwnd {
                let _ = SetWindowPos(
                    hwnd,
                    Some(HWND_TOPMOST),
                    0,
                    0,
                    0,
                    0,
                    SWP_NOMOVE | SWP_NOSIZE,
                );
                let _ = SetForegroundWindow(hwnd);
            }
        }
    }
    BOOL(1)
}

unsafe extern "system" fn tick(_: HWND, _: u32, _: usize, _: u32) {
    // SAFETY: called synchronously on the STA by the modal message pump.
    unsafe {
        let _ = EnumThreadWindows(
            windows_sys::Win32::System::Threading::GetCurrentThreadId(),
            Some(visit),
            LPARAM(0),
        );
    }
}

pub(super) fn choose(confirm: bool) -> Result<PathBuf> {
    std::thread::Builder::new()
        .spawn(move || {
            // SAFETY: STA, timer and COM interfaces live and are released on this thread.
            unsafe {
                CoInitializeEx(None, COINIT_APARTMENTTHREADED)
                    .ok()
                    .map_err(|_| FAILED)?;
                START.with(|_| {});
                let timer = SetTimer(None, 0, 150, Some(tick));
                let result = if timer == 0 {
                    Err(FAILED)
                } else {
                    let result = if confirm { manual() } else { modern() };
                    let _ = KillTimer(None, timer);
                    result
                };
                CoUninitialize();
                if EXPIRED.get() {
                    Err("selection_timeout")
                } else {
                    result
                }
            }
        })
        .map_err(|_| FAILED)?
        .join()
        .map_err(|_| FAILED)?
}

fn modern() -> Result<PathBuf> {
    // SAFETY: shell item returns a task-allocated NUL-terminated file system path.
    unsafe {
        let dialog: IFileOpenDialog =
            CoCreateInstance(&FileOpenDialog, None, CLSCTX_INPROC_SERVER).map_err(|_| FAILED)?;
        let options = dialog.GetOptions().map_err(|_| FAILED)?;
        dialog
            .SetOptions(
                options
                    | FOS_PICKFOLDERS
                    | FOS_FORCEFILESYSTEM
                    | FOS_PATHMUSTEXIST
                    | FOS_DONTADDTORECENT
                    | FOS_NOCHANGEDIR,
            )
            .map_err(|_| FAILED)?;
        dialog
            .SetTitle(w!("Synod - Choose trusted project"))
            .map_err(|_| FAILED)?;
        dialog
            .SetOkButtonLabel(w!("Allow Synod to read and propose edits"))
            .map_err(|_| FAILED)?;
        dialog.Show(None).map_err(|e| {
            if e.code() == ERROR_CANCELLED.to_hresult() {
                CANCEL
            } else {
                FAILED
            }
        })?;
        let path = dialog
            .GetResult()
            .and_then(|item| item.GetDisplayName(SIGDN_FILESYSPATH))
            .map_err(|_| FAILED)?;
        let selected = PathBuf::from(OsString::from_wide(path.as_wide()));
        CoTaskMemFree(Some(path.0.cast()));
        if selected.is_absolute() {
            Ok(selected)
        } else {
            Err(FAILED)
        }
    }
}

unsafe extern "system" fn title(hwnd: HWND, msg: u32, _: LPARAM, _: LPARAM) -> i32 {
    if msg == 1 {
        // SAFETY: BFFM_INITIALIZED supplies the live dialog handle.
        unsafe {
            let _ = SetWindowTextW(hwnd, CONFIRM);
        }
    }
    0
}

fn manual() -> Result<PathBuf> {
    // SAFETY: the alternate shell dialog owns the editable path. Confirm
    // its resolved selection separately, including when a typed path was invalid.
    unsafe {
        let mut display = [0; 260];
        let item = SHBrowseForFolderW(&BROWSEINFOW {
            pszDisplayName: PWSTR(display.as_mut_ptr()),
            lpszTitle: w!("Paste a trusted project folder path or select a folder."),
            ulFlags: BIF_EDITBOX
                | BIF_RETURNONLYFSDIRS
                | BIF_NONEWFOLDERBUTTON
                | BIF_NEWDIALOGSTYLE,
            lpfn: Some(title),
            ..Default::default()
        });
        if item.is_null() {
            return Err(CANCEL);
        }
        let mut path = [0; 260];
        let ok = SHGetPathFromIDListW(item, &mut path);
        CoTaskMemFree(Some(item.cast()));
        if !ok.as_bool() {
            return Err("workspace_unavailable");
        }
        let path = PathBuf::from(OsString::from_wide(
            &path[..path.iter().position(|c| *c == 0).ok_or(FAILED)?],
        ));
        let selected = std::fs::canonicalize(path).map_err(|_| "workspace_unavailable")?;
        let message = format!(
            "Allow Synod to read this trusted project and propose edits for review?\n\n{}\0",
            selected.to_str().ok_or(FAILED)?
        )
        .encode_utf16()
        .collect::<Vec<_>>();
        FRONT.set(HWND::default());
        match MessageBoxW(
            None,
            PCWSTR(message.as_ptr()),
            CONFIRM,
            MB_YESNOCANCEL | MB_DEFBUTTON2 | MB_TOPMOST | MB_SETFOREGROUND,
        ) {
            IDYES => Ok(selected),
            IDNO | IDCANCEL => Err(CANCEL),
            _ => Err(FAILED),
        }
    }
}
