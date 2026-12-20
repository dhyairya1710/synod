use crate::server::Server;
use serde_json::Value;
use std::{io, time::Duration};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpStream;
use tokio::sync::oneshot;
use tokio::time::timeout;

struct Live {
    listener: std::sync::Weak<tokio::net::TcpListener>,
    authority: String,
    ticket: String,
    stop: oneshot::Sender<()>,
    task: tokio::task::JoinHandle<io::Result<()>>,
}

impl Live {
    async fn start(port: u16) -> Self {
        let server = Server::bind(port).await.unwrap();
        Self::started(server)
    }

    fn started(server: Server) -> Self {
        let authority = server.origin().strip_prefix("http://").unwrap().to_string();
        let ticket = server
            .launch_link()
            .split_once("#bootstrap=")
            .unwrap()
            .1
            .to_string();
        let (stop, receiver) = oneshot::channel();
        let listener = std::sync::Arc::downgrade(&server.listener);
        let task = tokio::spawn(server.serve(async {
            let _ = receiver.await;
            Ok(())
        }));
        Self {
            listener,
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
        // Another parallel test can bind the same ephemeral port while
        // shutdown drains. Check this exact listener, not its former address.
        // The dedicated rebind and incomplete-request tests exercise TCP.
        assert!(
            self.listener.upgrade().is_none(),
            "listener survived shutdown"
        );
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
async fn capability_flags_no_credential_or_workspace_leaks() {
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
                    assert_eq!(data["conversation"], true);
                    assert_eq!(data["streaming"], true);
                    assert_eq!(data["provider"]["reachability"], "unknown");
                    for capability in [
                        "workflows",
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

#[tokio::test]
async fn authenticated_stream_stops_after_first_delta_and_matches_storage() {
    use synod_conversation::{Provider, Service};
    use tokio::io::{AsyncBufReadExt, BufReader};

    let fixture = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let endpoint = format!(
        "http://{}/v1/chat/completions",
        fixture.local_addr().unwrap()
    );
    let upstream = tokio::spawn(async move {
        let (socket, _) = fixture.accept().await.unwrap();
        let mut provider = BufReader::new(socket);
        let mut line = String::new();
        let mut length = None;
        loop {
            line.clear();
            assert!(provider.read_line(&mut line).await.unwrap() > 0);
            if line == "\r\n" {
                break;
            }
            if let Some(value) = line.to_lowercase().strip_prefix("content-length:") {
                length = Some(value.trim().parse::<usize>().unwrap());
            }
        }
        let mut payload = vec![0; length.unwrap()];
        provider.read_exact(&mut payload).await.unwrap();
        let input: Value = serde_json::from_slice(&payload).unwrap();
        assert_eq!(input["messages"][1]["content"], "Hi");
        let reply = concat!(
            "HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nConnection: close\r\n\r\n",
            "data: {\"choices\":[{\"delta\":{\"content\":\"Hello 👋\"}}]}\n\n"
        );
        provider
            .get_mut()
            .write_all(reply.as_bytes())
            .await
            .unwrap();
        // Do not complete the upstream response. Stop must release this socket.
        let read = provider.read(&mut [0]).await;
        assert!(matches!(read, Ok(0) | Err(_)));
    });

    let dir = tempfile::tempdir().unwrap();
    let chat = Service::new(
        Some(dir.path().into()),
        Provider::new(Some(&endpoint), None, true),
    );
    let id = chat.create(None).await.unwrap().summary.id;
    let live = Live::started(Server::with_chat(0, chat).await.unwrap());
    let auth = live.login().await;
    let path = format!("/api/v1/conversations/{id}");
    let headers = format!(
        "Origin: http://{}\r\n{auth}Content-Type: application/json\r\n",
        live.authority
    );
    let body = r#"{"content":"Hi","model":"fixture","requestId":"a"}"#;
    // Use close-delimited HTTP/1.0 so this test can inspect SSE without chunk framing.
    let request = format!(
        "POST {path}/messages HTTP/1.0\r\nHost: {}\r\n{headers}Content-Length: {}\r\n\r\n{body}",
        live.authority,
        body.len()
    );
    timeout(Duration::from_secs(12), async {
        let mut socket = TcpStream::connect(&live.authority).await.unwrap();
        socket.write_all(request.as_bytes()).await.unwrap();
        let mut lines = BufReader::new(socket).lines();
        assert!(lines.next_line().await.unwrap().unwrap().contains(" 200 "));
        let mut events = Vec::new();
        while let Some(line) = lines.next_line().await.unwrap() {
            let Some(data) = line.strip_prefix("data: ") else {
                continue;
            };
            let event: Value = serde_json::from_str(data).unwrap();
            if event["type"] == "delta" {
                assert_eq!(event["text"], "Hello 👋");
                let target = serde_json::json!({"messageId": event["messageId"]}).to_string();
                let stop = format!(
                    "{headers}Content-Length: {}\r\n\r\n{target}",
                    target.len() + 2
                );
                assert_eq!(
                    live.request(&format!("POST {path}/stop"), &live.authority, &stop)
                        .await
                        .0,
                    204
                );
            }
            events.push(event);
        }
        upstream.await.unwrap();
        assert_eq!(events.len(), 4);
        assert_eq!(events[0]["message"]["role"], "user");
        assert_eq!(events[1]["message"]["status"], "streaming");
        assert_eq!(events[1]["message"]["id"], events[2]["messageId"]);
        assert_eq!(events[3]["message"]["status"], "stopped");
        assert_eq!(events[3]["message"]["content"], "Hello 👋");
        let saved: Value = serde_json::from_str(&live.get(&path, &auth).await.2).unwrap();
        assert_eq!(saved["messages"][1], events[3]["message"]);
    })
    .await
    .unwrap();
    live.finish().await;
}

#[tokio::test]
async fn model_check_requires_login_origin_and_bounded_model_only() {
    use synod_conversation::{Provider, Service};
    let chat = Service::new(None, Provider::new(Some("invalid"), None, true));
    let live = Live::started(Server::with_chat(0, chat).await.unwrap());
    let auth = live.login().await;
    let route = "POST /api/v1/preferences/chat-model/check";
    let origin = format!("Origin: http://{}\r\n", live.authority);
    assert_eq!(live.request(route, &live.authority, &origin).await.0, 401);
    assert_eq!(live.request(route, &live.authority, &auth).await.0, 403);
    for (body, status) in [
        (r#"{"model":"x","url":"invalid"}"#.to_owned(), 400),
        (r#"{"model":"bad id"}"#.into(), 400),
        ("x".repeat(257), 413),
        (r#"{"model":"x"}"#.into(), 200),
    ] {
        let data = format!(
            "{origin}{auth}Content-Type: application/json\r\nContent-Length: {}\r\n\r\n{body}",
            body.len() + 2
        );
        let (code, _, response) = live.request(route, &live.authority, &data).await;
        assert_eq!(code, status);
        if code == 200 {
            assert!(response.contains("configuration"));
        }
    }
    live.finish().await;
}

#[tokio::test]
async fn model_preference_requires_auth_and_exact_origin_and_rejects_unknown_fields() {
    let live = Live::start(0).await;
    let auth = live.login().await;
    let path = crate::model_preference::PATH;
    let put = format!("PUT {path}");
    let origin = format!("Origin: http://{}\r\n", live.authority);
    assert_eq!(live.get(path, "").await.0, 401);
    assert_eq!(live.request(&put, &live.authority, &origin).await.0, 401);
    assert_eq!(live.request(&put, &live.authority, &auth).await.0, 403);
    for (body, status) in [
        (r#"{"model":"x","key":"private"}"#.into(), 400),
        ("x".repeat(257), 413),
    ] {
        let data = format!(
            "{origin}{auth}Content-Type: application/json\r\nContent-Length: {}\r\n\r\n{body}",
            body.len() + 2
        );
        let (code, _, response) = live.request(&put, &live.authority, &data).await;
        assert_eq!(code, status);
        assert!(!response.contains("private"));
    }
    live.finish().await;
}

#[tokio::test]
async fn authenticated_chat_enforces_origin_framing_and_crud() {
    use synod_conversation::{Provider, Service};
    let dir = tempfile::tempdir().unwrap();
    let chat = Service::new(
        Some(dir.path().into()),
        Provider::new(Some("invalid"), None, true),
    );
    let live = Live::started(Server::with_chat(0, chat).await.unwrap());
    let auth = live.login().await;
    let root = "/api/v1/conversations";
    let origin = format!("Origin: http://{}\r\n", live.authority);
    let headers = format!("{auth}{origin}");
    let json = |body: &str| {
        format!(
            "Content-Type: application/json\r\nContent-Length: {}\r\n\r\n{body}",
            body.len() + 2
        )
    };
    let create = format!("POST {root}");
    for (head, status) in [
        (origin.clone(), 401),
        (auth.clone(), 403),
        (format!("{auth}Origin: null\r\n"), 403),
        (format!("{headers}{origin}"), 403),
        (format!("{headers}{auth}"), 401),
    ] {
        assert_eq!(
            live.request(&create, &live.authority, &format!("{head}{}", json("{}")))
                .await
                .0,
            status
        );
    }
    assert_eq!(live.get(root, "").await.0, 401);
    assert_eq!(dir.path().read_dir().unwrap().count(), 0);
    assert_eq!(
        live.request(&create, &live.authority, &headers).await.0,
        415
    );
    for (body, status) in [
        ("x".to_string(), 400),
        (" ".repeat(33 * 1024), 413),
        (r#"{"model":"secret"}"#.into(), 400),
    ] {
        let (code, _, output) = live
            .request(
                &create,
                &live.authority,
                &format!("{headers}{}", json(&body)),
            )
            .await;
        assert_eq!(code, status);
        assert!(!output.contains("secret"));
    }
    let (code, _, body) = live
        .request(
            &create,
            &live.authority,
            &format!("{headers}{}", json("{}")),
        )
        .await;
    assert_eq!(code, 201);
    let record: Value = serde_json::from_str(&body).unwrap();
    let path = format!("{root}/{}", record["id"].as_str().unwrap());
    assert!(record["messages"].as_array().unwrap().is_empty());
    assert!(!body.contains("requests"));
    for op in [
        format!("DELETE {path}"),
        format!("PATCH {path}"),
        format!("POST {path}/stop"),
        format!("POST {path}/messages"),
    ] {
        assert_eq!(live.request(&op, &live.authority, &origin).await.0, 401);
        assert_eq!(live.request(&op, &live.authority, &auth).await.0, 403);
    }
    let patch = json(r#"{"title":"Updated"}"#);
    assert_eq!(
        live.request(
            &format!("PATCH {path}"),
            &live.authority,
            &format!("{headers}{patch}")
        )
        .await
        .0,
        200
    );
    assert!(live.get(&path, &auth).await.2.contains("Updated"));
    let send = json(r#"{"content":"Hi","model":"fixture","requestId":"a"}"#);
    let (code, _, body) = live
        .request(
            &format!("POST {path}/messages"),
            &live.authority,
            &format!("{headers}{send}"),
        )
        .await;
    assert_eq!(code, 503);
    assert!(body.contains("provider_configuration"));
    assert_eq!(
        live.request(&format!("POST {path}/stop"), &live.authority, &headers)
            .await
            .0,
        204
    );
    assert_eq!(
        live.request(&format!("DELETE {path}"), &live.authority, &headers)
            .await
            .0,
        204
    );
    assert_eq!(live.get(&path, &auth).await.0, 404);
    assert_eq!(live.get(root, &auth).await.2, "[]");
    live.finish().await;
}

impl Live {
    async fn post(&self, path: &str, auth: &str, body: &str) -> (u16, String, String) {
        let headers = format!(
            "{auth}Origin: http://{}\r\nContent-Type: application/json\r\nContent-Length: {}\r\n\r\n{body}",
            self.authority,
            body.len() + 2
        );
        self.request(&format!("POST {path}"), &self.authority, &headers)
            .await
    }
}

#[tokio::test]
async fn only_the_explicit_project_is_readable() {
    let route = "/api/v1/workspace/read";
    let live = Live::start(0).await;
    let auth = live.login().await;
    assert_eq!(
        live.post(route, &auth, r#"{"path":"main.rs"}"#).await.0,
        409
    );
    live.finish().await;
    let project = tempfile::tempdir().unwrap();
    std::fs::write(project.path().join("main.rs"), "fn main() {}\n").unwrap();
    let data_dir = tempfile::tempdir().unwrap();
    let server = Server::configured(
        0,
        synod_conversation::Service::from_env(),
        Some(project.path()),
        Some(data_dir.path()),
    )
    .await
    .unwrap();
    let live = Live::started(server);
    let auth = live.login().await;
    assert_eq!(live.get("/api/v1/workspace", "").await.0, 401);
    assert_eq!(live.post(route, "", "{}").await.0, 401);
    assert_eq!(
        live.request(&format!("POST {route}"), &live.authority, &auth)
            .await
            .0,
        403
    );
    let info = live.get("/api/v1/workspace", &auth).await;
    assert_eq!(info.0, 200);
    assert!(
        !info
            .2
            .contains(&*project.path().parent().unwrap().to_string_lossy())
    );
    assert!(
        live.get("/api/v1/capabilities", &auth)
            .await
            .2
            .contains(r#""workspaceInspection":true"#)
    );
    assert!(
        live.post("/api/v1/workspace/list", &auth, r#"{"path":""}"#)
            .await
            .2
            .contains("main.rs")
    );
    let data = live.post(route, &auth, r#"{"path":"main.rs"}"#).await;
    assert_eq!(data.0, 200);
    let value: Value = serde_json::from_str(&data.2).unwrap();
    assert_eq!(value["text"], "fn main() {}\n");
    assert_eq!(value["revision"].as_str().unwrap().len(), 64);
    for path in [
        r#"{"path":"../main.rs"}"#,
        r#"{"path":"main.rs","root":"C:"}"#,
    ] {
        assert_eq!(live.post(route, &auth, path).await.0, 400);
    }
    assert_eq!(live.post(route, &auth, &"x".repeat(8200)).await.0, 413);
    live.finish().await;
}

mod workflows;

#[tokio::test]
async fn workspace_selection_requires_host_consent() {
    let live = Live::start(0).await;
    let auth = live.login().await;
    let open = "/api/v1/workspace/open";
    assert_eq!(live.get(open, "").await.0, 401);
    for route in [open, "/api/v1/workspace/confirm"] {
        assert_eq!(live.post(route, &auth, r#"{"path":"C:/"}"#).await.0, 413);
    }
    let (status, _, body) = live.get(open, &auth).await;
    assert_eq!(status, 200);
    assert_eq!(
        serde_json::from_str::<Value>(&body).unwrap()["status"],
        "idle"
    );
    live.finish().await;
}

#[tokio::test]
async fn locally_rejected_checks_never_attempt_generation() {
    let live = Live::start(0).await;
    let auth = live.login().await;
    for route in [
        "/api/v1/workspace/agents/eligibility",
        "/api/v1/workspace/agents/check",
    ] {
        for (input, reason) in [
            (r#"{"runner":"codex","model":"--unsafe"}"#, "agent_model"),
            (
                r#"{"runner":"foreign-runner","model":""}"#,
                "agent_unavailable",
            ),
        ] {
            let (status, _, body) = live.post(route, &auth, input).await;
            assert_eq!(status, 200);
            let result = serde_json::from_str::<Value>(&body).unwrap();
            assert_eq!(result["status"], reason);
            assert_eq!(result["attempted"], false);
            assert_eq!(result["requests"], 0);
            assert!(!body.contains("foreign-runner"));
        }
    }
    live.finish().await;
}
