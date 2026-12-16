use std::io::{BufRead, BufReader, Read, Write};
use std::net::{SocketAddr, TcpListener, TcpStream};
use std::path::Path;
use std::process::{Child, Command, Stdio};
use std::time::Duration;

fn cli(root: &Path) -> Command {
    let mut cmd = Command::new(env!("CARGO_BIN_EXE_synod"));
    cmd.current_dir(root)
        .args(["--db", "unexpected.db", "ui"])
        .stdin(Stdio::null());
    cmd
}

struct Owner(Child);
impl Drop for Owner {
    fn drop(&mut self) {
        let _ = self.0.kill();
        let _ = self.0.wait();
    }
}

#[test]
fn ui_help_port_errors_and_occupied_listener_leave_no_database() {
    let dir = tempfile::tempdir().unwrap();
    let help = cli(dir.path()).arg("--help").output().unwrap();
    assert!(help.status.success());
    let usage = String::from_utf8(help.stdout).unwrap();
    assert!(usage.contains("--port") && usage.contains("--no-open") && usage.contains("--workspace"));
    let invalid = cli(dir.path()).args(["--workspace", "missing", "--no-open"]).output().unwrap();
    assert!(!invalid.status.success());
    assert!(invalid.stdout.is_empty());
    for args in [["--port", "65536"], ["--host", "0.0.0.0"]] {
        assert_eq!(
            cli(dir.path())
                .arg("--no-open")
                .args(args)
                .output()
                .unwrap()
                .status
                .code(),
            Some(2)
        );
    }
    let reserved = TcpListener::bind("127.0.0.1:0").unwrap();
    let port = reserved.local_addr().unwrap().port().to_string();
    let output = cli(dir.path())
        .args(["--no-open", "--port", &port])
        .output()
        .unwrap();
    assert_eq!(output.status.code(), Some(1));
    assert!(String::from_utf8_lossy(&output.stderr).contains("already in use"));
    assert!(output.stdout.is_empty());
    assert_eq!(dir.path().read_dir().unwrap().count(), 0);
}

#[test]
fn no_open_reports_only_public_origin_and_preserves_current_directory() {
    for args in [vec!["--no-open"], vec!["--port", "0", "--no-open"]] {
        let dir = tempfile::tempdir().unwrap();
        let mut owner = Owner(
            cli(dir.path())
                .args(args)
                .stdout(Stdio::piped())
                .stderr(Stdio::piped())
                .spawn()
                .unwrap(),
        );
        let stdout = owner.0.stdout.take().unwrap();
        let stderr = owner.0.stderr.take().unwrap();
        let (tx, rx) = std::sync::mpsc::channel();
        for (tag, reader) in [
            ("out", Box::new(stdout) as Box<dyn Read + Send>),
            ("err", Box::new(stderr)),
        ] {
            let tx = tx.clone();
            std::thread::spawn(move || {
                let mut line = String::new();
                BufReader::new(reader).read_line(&mut line).unwrap();
                let _ = tx.send((tag, line));
            });
        }
        let mut address = None;
        for _ in 0..2 {
            let (tag, line) = rx.recv_timeout(Duration::from_secs(15)).unwrap();
            assert!(!line.contains('#') && !line.contains("Bearer"));
            if tag == "err" {
                assert!(line.contains("withheld"));
            } else {
                let addr: SocketAddr = line
                    .strip_prefix("Synod listening on http://")
                    .unwrap()
                    .split('/')
                    .next()
                    .unwrap()
                    .parse()
                    .unwrap();
                assert_eq!(addr.ip(), std::net::Ipv4Addr::LOCALHOST);
                assert_ne!(addr.port(), 0);
                address = Some(addr);
            }
        }
        let addr = address.unwrap();
        let mut socket = TcpStream::connect_timeout(&addr, Duration::from_secs(5)).unwrap();
        socket
            .set_read_timeout(Some(Duration::from_secs(5)))
            .unwrap();
        write!(
            socket,
            "GET /api/v1/health HTTP/1.1\r\nHost: {addr}\r\n\r\n"
        )
        .unwrap();
        let mut response = String::new();
        socket.read_to_string(&mut response).unwrap();
        assert!(response.starts_with("HTTP/1.1 401"));
        #[cfg(unix)]
        {
            // SAFETY: only signal our still-owned test subprocess.
            assert_eq!(unsafe { libc::kill(owner.0.id() as i32, libc::SIGTERM) }, 0);
            let deadline = std::time::Instant::now() + Duration::from_secs(5);
            while owner.0.try_wait().unwrap().is_none() {
                assert!(std::time::Instant::now() < deadline);
                std::thread::sleep(Duration::from_millis(10));
            }
            assert!(owner.0.wait().unwrap().success());
        }
        drop(owner);
        assert_eq!(dir.path().read_dir().unwrap().count(), 0);
    }
}
