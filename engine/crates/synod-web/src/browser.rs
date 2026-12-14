use std::io::{self, IsTerminal, Write};
use std::time::Duration;

// Never put the URL in diagnostic output, including child stdout/stderr.
pub(crate) async fn launch(link: String, no_open: bool) {
    if !no_open {
        if matches!(
            tokio::time::timeout(Duration::from_secs(10), open(&link)).await,
            Ok(true)
        ) {
            return;
        }
        let _ = writeln!(
            io::stderr(),
            "Browser launch failed. Open the private link manually."
        );
    }
    if io::stderr().is_terminal() {
        let _ = writeln!(
            io::stderr(),
            "Private single-use link (expires in 2 minutes):\n{link}"
        );
    } else {
        let _ = writeln!(
            io::stderr(),
            "Private link withheld from redirected output. Restart synod ui --no-open with stderr connected to your terminal."
        );
    }
}

#[cfg(windows)]
async fn open(link: &str) -> bool {
    use windows_sys::Win32::UI::{Shell::ShellExecuteW, WindowsAndMessaging::SW_SHOWNORMAL};
    let url: Vec<u16> = link.encode_utf16().chain([0]).collect();
    tokio::task::spawn_blocking(move || {
        // SAFETY: Windows receives a live NUL-terminated loopback URL. Null
        // parameters select the registered URL handler and no command arguments.
        unsafe {
            ShellExecuteW(
                std::ptr::null_mut(),
                windows_sys::core::w!("open"),
                url.as_ptr(),
                std::ptr::null(),
                std::ptr::null(),
                SW_SHOWNORMAL,
            ) as isize
                > 32
        }
    })
    .await
    .unwrap_or(false)
}

#[cfg(unix)]
async fn open(link: &str) -> bool {
    use std::process::Stdio;
    use tokio::process::Command;
    #[cfg(target_os = "macos")]
    let mut command = Command::new("/usr/bin/open");
    #[cfg(not(target_os = "macos"))]
    let mut command = {
        let mut cmd = Command::new("/usr/bin/gio");
        cmd.arg("open");
        cmd
    };
    command
        .arg(link)
        .current_dir("/")
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .kill_on_drop(true)
        .status()
        .await
        .is_ok_and(|status| status.success())
}
