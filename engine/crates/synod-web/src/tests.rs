use crate::server::Server;
use serde_json::Value;
use std::{io, time::Duration};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpStream;
use tokio::sync::oneshot;
use tokio::time::timeout;

struct Live {
    authority: String,
    ticket: String,
    stop: oneshot::Sender<()>,
    task: tokio::task::JoinHandle<io::Result<()>>,
}

impl Live {
    async fn start(port: u16) -> Self {
        let server = Server::bind(port).await.unwrap();
        let authority = server.origin().strip_prefix("http://").unwrap().to_string();
        let ticket = server
            .launch_link()
            .split_once("#bootstrap=")
            .unwrap()
            .1
            .to_string();
        let (stop, receiver) = oneshot::channel();
        let task = tokio::spawn(server.serve(async {
            let _ = receiver.await;
            Ok(())
        }));
        Self {
            authority,
            ticket,
            stop,
            task,
        }
    }

    async fn request(&self, line: &str, host: &str, headers: &str) -> (u16, String, String) {
        timeout(Duration::from_secs(8), async {
            let mut stream = TcpStream::connect(&self.authority).await.unwrap();
            let request = format!("{line} HTTP/1.1\r\nHost: {host}\r\n{headers}\r\n");
            stream.write_all(request.as_bytes()).await.unwrap();
            let mut response = String::new();
            stream.read_to_string(&mut response).await.unwrap();
            let (head, body) = response.split_once("\r\n\r\n").unwrap();
            let status = head.split_whitespace().nth(1).unwrap().parse().unwrap();
            (status, head.to_ascii_lowercase(), body.to_string())
        })
        .await
        .expect("listener did not respond")
    }

    async fn get(&self, path: &str, headers: &str) -> (u16, String, String) {
        self.request(&format!("GET {path}"), &self.authority, headers)
            .await
    }

    async fn exchange(&self, ticket: &str) -> (u16, String, String) {
        self.request(
            "POST /api/v1/bootstrap",
            &self.authority,
            &format!(
                "Origin: http://{}\r\nAuthorization: Bootstrap {ticket}\r\n",
                self.authority
            ),
        )
        .await
    }

    async fn login(&self) -> String {
        let (status, headers, body) = self.exchange(&self.ticket).await;
        assert_eq!(status, 200);
        assert!(headers.contains("cache-control: no-store"));
        let json: Value = serde_json::from_str(&body).unwrap();
        let token = json["token"].as_str().unwrap();
        assert!(token.len() == 64 && token != self.ticket);
        format!("Authorization: Bearer {token}\r\n")
    }

    async fn finish(self) {
        self.stop.send(()).unwrap();
        timeout(Duration::from_secs(5), self.task)
            .await
            .unwrap()
            .unwrap()
            .unwrap();
        assert!(TcpStream::connect(self.authority).await.is_err());
    }
}

#[tokio::test]
async fn loopback_ports_conflict_and_rebind() {
    let live = Live::start(0).await;
    let addr: std::net::SocketAddr = live.authority.parse().unwrap();
    assert_eq!(addr.ip(), std::net::Ipv4Addr::LOCALHOST);
    assert_ne!(addr.port(), 0);
    let err = Server::bind(addr.port()).await.err().unwrap();
    assert_eq!(err.kind(), io::ErrorKind::AddrInUse);
    assert!(err.to_string().contains("--port 0"));
    live.finish().await;
    let explicit = Live::start(addr.port()).await;
    assert_eq!(explicit.authority, addr.to_string());
    explicit.finish().await;
}

#[tokio::test]
async fn single_use_exchange_and_rotation() {
    let a = Live::start(0).await;
    let b = Live::start(0).await;
    assert!(a.ticket.len() == 64 && a.ticket != b.ticket);
    assert_eq!(b.exchange(&a.ticket).await.0, 401);
    let auth = a.login().await;
    assert_eq!(a.exchange(&a.ticket).await.0, 401);
    assert_eq!(a.get("/api/v1/health", &auth).await.0, 200);
    let other = b.login().await;
    assert!(auth != other);
    assert_eq!(b.get("/api/v1/health", &auth).await.0, 401);
    a.finish().await;
    b.finish().await;
}

#[tokio::test]
async fn simultaneous_exchange_has_one_winner() {
    let live = Live::start(0).await;
    let (one, two) = tokio::join!(live.exchange(&live.ticket), live.exchange(&live.ticket));
    let mut codes = [one.0, two.0];
    codes.sort();
    assert_eq!(codes, [200, 401]);
    live.finish().await;
}

#[tokio::test]
async fn auth_required_even_for_unknown_routes_and_duplicate_headers() {
    let live = Live::start(0).await;
    let auth = live.login().await;
    for path in [
        "/api",
        "/api/v1/health",
        "/api/v1/session",
        "/api/v1/capabilities",
        "/api/v2/missing",
    ] {
        for header in [
            "",
            "Authorization: Basic abc\r\n",
            "Authorization: Bearer bad\r\n",
            &format!("Authorization: Bearer {}\r\n", live.ticket),
            &auth.repeat(2),
        ] {
            let (status, headers, body) = live.get(path, header).await;
            assert_eq!(status, 401);
            assert!(headers.contains("application/json"));
            assert_eq!(body, r#"{"error":{"code":"unauthorized"}}"#);
        }
    }
    let (status, _, body) = live.get("/api/v2/missing", &auth).await;
    assert_eq!(status, 404);
    assert_eq!(body, r#"{"error":{"code":"unknown_api"}}"#);
    assert_eq!(
        live.request("DELETE /api/v1/session", &live.authority, &auth)
            .await
            .0,
        405
    );
    live.finish().await;
}

#[tokio::test]
async fn reject_wrong_authority_origin_query_and_bodies() {
    let live = Live::start(0).await;
    for host in ["localhost", "127.0.0.1:0", "other.example"] {
        assert_eq!(live.request("GET /", host, "").await.0, 400);
    }
    assert_eq!(
        live.get("/", &format!("Host: {}\r\n", live.authority))
            .await
            .0,
        400
    );
    let ticket = format!("Authorization: Bootstrap {}\r\n", live.ticket);
    for origin in ["", "Origin: null\r\n", "Origin: https://example.org\r\n"] {
        assert_eq!(
            live.request(
                "POST /api/v1/bootstrap",
                &live.authority,
                &format!("{ticket}{origin}")
            )
            .await
            .0,
            403
        );
    }
    let auth = live.login().await;
    let origin = format!("Origin: http://{}\r\n", live.authority);
    assert_eq!(
        live.get("/api/v1/health", &format!("{auth}{origin}"))
            .await
            .0,
        200
    );
    for invalid in [
        "Origin: null\r\n",
        "Origin: http://example.org\r\n",
        &origin.repeat(2),
    ] {
        assert_eq!(
            live.get("/api/v1/health", &format!("{auth}{invalid}"))
                .await
                .0,
            403
        );
    }
    assert_eq!(live.get("/api/v1/health?token=ignored", &auth).await.0, 400);
    for framing in ["Content-Length: 1\r\n", "Transfer-Encoding: chunked\r\n"] {
        assert_eq!(
            live.get("/api/v1/health", &format!("{auth}{framing}"))
                .await
                .0,
            413
        );
    }
    live.finish().await;
}

#[tokio::test]
async fn metadata_only_no_credential_or_workspace_leaks() {
    let live = Live::start(0).await;
    let auth = live.login().await;
    for path in [
        "/api/v1/health",
        "/api/v1/session",
        "/api/v1/capabilities",
        "/",
        "/bootstrap.js",
        "/missing",
    ] {
        let (status, headers, body) = live.get(path, &auth).await;
        assert_eq!(status, if path == "/missing" { 404 } else { 200 });
        let token = auth.split_whitespace().last().unwrap();
        assert!(!body.contains(token) && !body.contains(&live.ticket));
        assert!(!headers.contains(token) && !headers.contains(&live.ticket));
        assert!(headers.contains("cache-control: no-store"));
        assert!(headers.contains("frame-ancestors 'none'"));
        assert!(headers.contains("referrer-policy: no-referrer"));
        assert!(headers.contains("x-content-type-options: nosniff"));
        assert!(!headers.contains("access-control-allow-origin"));
        if path.starts_with("/api/") {
            let data: Value = serde_json::from_str(&body).unwrap();
            assert_eq!(data["version"], 1);
            assert!(data.get("workspace").is_none());
            match path {
                "/api/v1/health" => assert_eq!(data["status"], "ok"),
                "/api/v1/session" => assert_eq!(data["authenticated"], true),
                _ => {
                    assert_eq!(data["embeddedFrontend"], cfg!(feature = "embed-ui"));
                    for capability in [
                        "conversation",
                        "workflows",
                        "streaming",
                        "terminal",
                        "fileModification",
                        "workspaceInspection",
                    ] {
                        assert_eq!(data[capability], false);
                    }
                }
            }
        }
    }
    live.finish().await;
}

#[tokio::test]
async fn only_explicit_assets_are_public() {
    let live = Live::start(0).await;
    let (status, headers, index) = live.get("/", "").await;
    assert_eq!(status, 200);
    assert!(headers.contains("text/html"));
    assert!(index.contains("/bootstrap.js"));
    assert_eq!(live.get("/index.html", "").await.2, index);
    let (_, headers, js) = live.get("/bootstrap.js", "").await;
    assert!(headers.contains("text/javascript"));
    assert!(js.contains("history.replaceState"));
    assert!(js.contains("referrerPolicy: 'same-origin'"));
    for path in [
        "/.env",
        "/src/main.tsx",
        "/synod.js.map",
        "/../Cargo.toml",
        "/%2e%2e/secret",
        "/missing.css",
    ] {
        let (status, _, body) = live.get(path, "").await;
        assert_eq!(status, 404);
        assert!(!body.contains("<html"));
    }
    #[cfg(not(feature = "embed-ui"))]
    {
        assert!(index.contains("no embedded frontend"));
        assert_eq!(live.get("/synod.js", "").await.0, 404);
    }
    #[cfg(feature = "embed-ui")]
    {
        assert!(index.contains("connect-src 'self'"));
        assert!(!index.contains("connect-src 'none'"));
        assert!(index.find("/bootstrap.js") < index.find("./synod.js"));
        for (path, mime, bytes) in [
            (
                "/synod.js",
                "text/javascript",
                include_bytes!(concat!(env!("OUT_DIR"), "/synod.js")).as_slice(),
            ),
            (
                "/synod.css",
                "text/css",
                include_bytes!(concat!(env!("OUT_DIR"), "/synod.css")).as_slice(),
            ),
            (
                "/favicon.svg",
                "image/svg+xml",
                include_bytes!(concat!(env!("OUT_DIR"), "/favicon.svg")).as_slice(),
            ),
        ] {
            let (status, headers, body) = live.get(path, "").await;
            assert_eq!(status, 200);
            assert!(headers.contains(mime));
            assert!(body.as_bytes() == bytes && !bytes.is_empty());
        }
    }
    live.finish().await;
}

#[tokio::test]
async fn shutdown_is_bounded_with_an_incomplete_request() {
    let live = Live::start(0).await;
    let mut slow = TcpStream::connect(&live.authority).await.unwrap();
    slow.write_all(b"GET / HTTP/1.1\r\n").await.unwrap();
    assert_eq!(live.get("/", "").await.0, 200);
    live.finish().await;
    let mut buf = [0];
    let read = timeout(Duration::from_secs(1), slow.read(&mut buf))
        .await
        .unwrap();
    assert!(matches!(read, Ok(0) | Err(_)));
}
