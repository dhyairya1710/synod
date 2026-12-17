use super::*;
use serde_json::json;
use std::path::Path;
use synod_conversation::{Provider, Service};
use tokio::io::{AsyncBufReadExt, BufReader};

async fn fixture(root: &Path, profile: &Path) -> (Live, String, tokio::task::JoinHandle<()>) {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let endpoint = format!(
        "http://{}/v1/chat/completions",
        listener.local_addr().unwrap()
    );
    let upstream = tokio::spawn(async move {
        let mut planned = false;
        loop {
            let (conn, _) = listener.accept().await.unwrap();
            let mut input = BufReader::new(conn);
            let mut length = 0;
            let mut models = false;
            loop {
                let mut line = String::new();
                assert_ne!(input.read_line(&mut line).await.unwrap(), 0);
                if line.starts_with("GET /v1/models ") {
                    models = true;
                }
                if line == "\r\n" {
                    break;
                }
                if let Some(value) = line.to_lowercase().strip_prefix("content-length:") {
                    length = value.trim().parse::<usize>().unwrap();
                }
            }
            if models {
                input.get_mut().write_all(b"HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nConnection: close\r\n\r\n{\"data\":[{\"id\":\"boss\"},{\"id\":\"fixture\"}]}").await.unwrap();
                continue;
            }
            let mut data = vec![0; length];
            input.read_exact(&mut data).await.unwrap();
            let payload: Value = serde_json::from_slice(&data).unwrap();
            assert_eq!(payload["messages"].as_array().unwrap().len(), 2);
            if !planned {
                assert_eq!(payload["model"], "boss");
                assert!(
                    payload["messages"][1]["content"]
                        .as_str()
                        .unwrap()
                        .contains("file.txt")
                );
                let reply = json!({"choices":[{"delta":{"content":"Replace old with new. Preserve the newline."}}]});
                input.get_mut().write_all(format!("HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nConnection: close\r\n\r\ndata: {reply}\n\ndata: [DONE]\n\n").as_bytes()).await.unwrap();
                planned = true;
                continue;
            }
            assert_eq!(payload["model"], "fixture");
            let task: Value =
                serde_json::from_str(payload["messages"][1]["content"].as_str().unwrap()).unwrap();
            assert_eq!(task["text"], "old\n");
            assert_eq!(task["plan"], "Replace old with new. Preserve the newline.");
            assert_eq!(task["instructions"], "Use short words.\n");
            assert_eq!(task["path"], "file.txt");
            input.get_mut().write_all(b"HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nConnection: close\r\n\r\ndata: {\"choices\":[{\"delta\":{\"content\":\"{\"}}]}\n\n").await.unwrap();
            if task["task"] == "Stop" {
                assert!(matches!(input.read(&mut [0]).await, Ok(0) | Err(_)));
            } else {
                let reply = json!({"choices":[{"delta":{"content":r#""text":"new\n"}"#}}]});
                input
                    .get_mut()
                    .write_all(format!("data: {reply}\n\ndata: [DONE]\n\n").as_bytes())
                    .await
                    .unwrap();
            }
            break;
        }
    });
    std::fs::write(root.join("AGENTS.md"), "Use short words.\n").unwrap();
    let service = Service::new(
        Some(profile.join("chat")),
        Provider::new(Some(&endpoint), None, true),
    );
    let server = Server::configured(0, service, Some(root), Some(profile))
        .await
        .unwrap();
    let live = Live::started(server);
    let auth = live.login().await;
    (live, auth, upstream)
}

async fn start(live: &Live, auth: &str, task: &str) -> String {
    let path = "/api/v1/workflows";
    let roles = "/api/v1/workflows/roles";
    let detected = fetch(live, auth, roles).await;
    assert_eq!(detected["saved"], Value::Null);
    let team = json!({"boss":"boss","implementer":"fixture","provider":detected["provider"]});
    let mut wrong = team.clone();
    wrong["boss"] = json!("missing");
    assert_eq!(live.post(roles, auth, &wrong.to_string()).await.0, 409);
    assert_eq!(live.post(roles, auth, &team.to_string()).await.0, 200);
    let mut body = json!({"path":"file.txt","task":task,"model":"fixture","revision":crate::workspace::revision(b"old\n"),
        "team":team,"guidance":"wrong"});
    assert_eq!(live.post(path, auth, &body.to_string()).await.0, 409);
    body["guidance"] = json!(crate::workspace::revision(b"Use short words.\n"));
    assert_eq!(live.post(path, "", &body.to_string()).await.0, 401);
    assert_eq!(
        live.request("POST /api/v1/workflows", &live.authority, auth)
            .await
            .0,
        403
    );
    let (status, _, raw) = live.post(path, auth, &body.to_string()).await;
    assert_eq!(status, 201, "{raw}");
    let id = serde_json::from_str::<Value>(&raw).unwrap()["id"]
        .as_str()
        .unwrap()
        .to_owned();
    let route = format!("{path}/{id}");
    let start = format!("{route}/start");
    let post = |path: &str| format!("POST {path}");
    let headers = format!("{auth}Origin: http://{}\r\n", live.authority);
    assert_eq!(
        live.request(&post(&start), &live.authority, &headers)
            .await
            .0,
        200
    );
    assert_eq!(
        live.request(&post(&start), &live.authority, &headers)
            .await
            .0,
        409
    );
    assert_eq!(live.get(&format!("{route}/events"), auth).await.0, 200);
    let planned = fetch(live, auth, &route).await;
    assert_eq!(planned["status"], "planned");
    assert_eq!(planned["team"], team);
    assert_eq!(live.get(&format!("{route}/proposal"), auth).await.0, 409);
    let delegate = format!("{route}/delegate");
    assert_eq!(
        live.post(&delegate, auth, r#"{"plan":"tampered"}"#).await.0,
        409
    );
    let approved = json!({"plan":planned["plan"]}).to_string();
    assert_eq!(live.post(&delegate, auth, &approved).await.0, 200);
    assert_eq!(live.post(&delegate, auth, &approved).await.0, 409);
    route
}

async fn fetch(live: &Live, auth: &str, path: &str) -> Value {
    let (status, _, raw) = live.get(path, auth).await;
    assert_eq!(status, 200);
    serde_json::from_str(&raw).unwrap()
}

#[tokio::test]
async fn native_dag_streams_and_stops_without_chat_or_file_writes() {
    for task in ["Stop", "Change"] {
        let dir = tempfile::tempdir().unwrap();
        let project = dir.path().join("work");
        std::fs::create_dir(&project).unwrap();
        let path = project.join("file.txt");
        std::fs::write(&path, "old\n").unwrap();
        let (live, auth, provider) = fixture(&project, &dir.path().join("profile")).await;
        let route = start(&live, &auth, task).await;
        if task == "Stop" {
            timeout(Duration::from_secs(10), async {
                loop {
                    let data = fetch(&live, &auth, &route).await;
                    if data["events"]
                        .to_string()
                        .contains("Implementer · Received")
                    {
                        break;
                    }
                    assert_eq!(data["status"], "running", "{data}");
                    tokio::time::sleep(Duration::from_millis(40)).await;
                }
            })
            .await
            .unwrap();
            let headers = format!("{auth}Origin: http://{}\r\n", live.authority);
            assert_eq!(
                live.request(&format!("POST {route}/cancel"), &live.authority, &headers)
                    .await
                    .0,
                200
            );
        }
        let (status, headers, stream) = live.get(&format!("{route}/events"), &auth).await;
        assert_eq!(status, 200);
        assert!(headers.contains("text/event-stream"));
        assert!(stream.contains("data: ") && !stream.contains("old\\n"));
        let got = fetch(&live, &auth, &route).await;
        assert_eq!(
            got["status"],
            if task == "Stop" {
                "cancelled"
            } else {
                "review"
            },
            "{got}"
        );
        assert_eq!(
            fetch(&live, &auth, "/api/v1/workflows").await["runs"][0],
            got
        );
        assert_eq!(
            fetch(&live, &auth, "/api/v1/conversations").await,
            json!([])
        );
        assert_eq!(std::fs::read_to_string(&path).unwrap(), "old\n");
        let proposal = format!("{route}/proposal");
        assert_eq!(live.get(&proposal, "").await.0, 401);
        if task == "Change" {
            let edit = fetch(&live, &auth, &proposal).await;
            assert_eq!(edit["before"], "old\n");
            assert_eq!(edit["after"], "new\n");
            assert_eq!(edit["path"], "file.txt");
            assert_eq!(edit["digest"], crate::workspace::revision(b"new\n"));
        } else {
            assert_eq!(live.get(&proposal, &auth).await.0, 409);
        }
        timeout(Duration::from_secs(5), provider)
            .await
            .unwrap()
            .unwrap();
        live.finish().await;
    }
}

#[tokio::test]
async fn only_reviewed_bytes_can_be_approved() {
    for action in ["reject", "approve", "conflict"] {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join("work");
        std::fs::create_dir(&root).unwrap();
        let target = root.join("file.txt");
        std::fs::write(&target, "old\n").unwrap();
        let (live, auth, provider) = fixture(&root, &dir.path().join("profile")).await;
        let route = start(&live, &auth, "change").await;
        assert_eq!(live.get(&format!("{route}/events"), &auth).await.0, 200);
        let proposal = fetch(&live, &auth, &format!("{route}/proposal")).await;
        let approve = format!("{route}/approve");
        let decision =
            json!({"revision":proposal["revision"],"digest":proposal["digest"]}).to_string();
        assert_eq!(live.post(&approve, "", &decision).await.0, 401);
        assert_eq!(
            live.post(&approve, &auth, r#"{"revision":"stale","digest":"x"}"#)
                .await
                .0,
            409
        );
        let headers = format!("{auth}Origin: http://{}\r\n", live.authority);
        let verify = format!("POST {route}/verify");
        assert_eq!(
            live.request(&verify, &live.authority, &headers).await.0,
            409
        );
        if action == "reject" {
            assert_eq!(
                live.post(&format!("{route}/reject"), &auth, &decision)
                    .await
                    .0,
                200
            );
            assert_eq!(live.post(&approve, &auth, &decision).await.0, 409);
            assert_eq!(std::fs::read_to_string(&target).unwrap(), "old\n");
        } else if cfg!(windows) {
            if action == "conflict" {
                std::fs::write(&target, "external").unwrap()
            }
            assert_eq!(live.post(&approve, &auth, &decision).await.0, 200);
            assert_eq!(live.post(&approve, &auth, &decision).await.0, 409);
            if action == "conflict" {
                assert_eq!(fetch(&live, &auth, &route).await["status"], "conflict");
                assert_eq!(std::fs::read_to_string(&target).unwrap(), "external");
            } else {
                assert_eq!(std::fs::read_to_string(&target).unwrap(), "new\n");
                assert_eq!(
                    live.request(&verify, &live.authority, &headers).await.0,
                    200
                );
                assert_eq!(fetch(&live, &auth, &route).await["status"], "verified");
                std::fs::write(&target, "later").unwrap();
                assert_eq!(
                    live.request(&verify, &live.authority, &headers).await.0,
                    200
                );
                assert_eq!(
                    fetch(&live, &auth, &route).await["status"],
                    "verification_failed"
                );
            }
        } else {
            assert_eq!(live.post(&approve, &auth, &decision).await.0, 409);
            assert_eq!(std::fs::read_to_string(&target).unwrap(), "old\n");
        }
        provider.await.unwrap();
        live.finish().await;
    }
}
