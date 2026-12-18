use serde_json::{Value, json};
use synod_conversation::*;
use tempfile::TempDir;
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    net::TcpListener,
    sync::mpsc,
    time::{Duration, timeout},
};

const SSE: &str = "HTTP/1.1 200 OK\r\nContent-Type: text/event-stream; charset=utf-8\r\nConnection: close\r\n\r\n";
const JSON: &str = "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nConnection: close\r\n\r\n";
const DELTA: &str = "data: {\"choices\":[{\"delta\":{\"content\":\"Hi 👋\"}}]}\r\n\r\n";
const DONE: &str = "data: [DONE]\n\n";
type Client = mpsc::Receiver<(Value, mpsc::Sender<Vec<u8>>)>;

async fn fixture() -> (String, Client) {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    let (tx, rx) = mpsc::channel(8);
    tokio::spawn(async move {
        while let Ok((mut socket, _)) = listener.accept().await {
            let tx = tx.clone();
            tokio::spawn(async move {
                let mut bytes = vec![];
                let mut block = [0; 4096];
                loop {
                    let n = socket.read(&mut block).await.unwrap();
                    if n == 0 {
                        return;
                    }
                    bytes.extend_from_slice(&block[..n]);
                    assert!(bytes.len() < 800_000);
                    let Some(end) = bytes.windows(4).position(|s| s == b"\r\n\r\n") else {
                        continue;
                    };
                    let headers = std::str::from_utf8(&bytes[..end])
                        .unwrap()
                        .to_ascii_lowercase();
                    assert!(headers.starts_with("post /v1/chat/completions http/1.1"));
                    assert!(headers.contains("authorization: bearer fixture-only"));
                    let len: usize = headers
                        .lines()
                        .find_map(|s| s.strip_prefix("content-length: "))
                        .unwrap()
                        .parse()
                        .unwrap();
                    if bytes.len() < end + 4 + len {
                        continue;
                    }
                    let payload = serde_json::from_slice(&bytes[end + 4..]).unwrap();
                    let (send, mut parts) = mpsc::channel::<Vec<u8>>(16);
                    if tx.send((payload, send)).await.is_err() {
                        return;
                    }
                    while let Some(part) = parts.recv().await {
                        if socket.write_all(&part).await.is_err() {
                            return;
                        }
                        tokio::task::yield_now().await;
                    }
                    return;
                }
            });
        }
    });
    (format!("http://{addr}/v1/chat/completions"), rx)
}
fn service(dir: &TempDir, url: &str, stream: bool) -> Service {
    Service::new(
        Some(dir.path().into()),
        Provider::new(Some(url), Some("fixture-only"), stream),
    )
}
fn input(key: &str, text: &str) -> Submission {
    Submission {
        request_id: key.into(),
        model: "org/model:tag".into(),
        content: text.into(),
    }
}
async fn next(rx: &mut Client) -> (Value, mpsc::Sender<Vec<u8>>) {
    timeout(Duration::from_secs(8), rx.recv())
        .await
        .unwrap()
        .unwrap()
}
async fn drain(mut feed: Feed) -> Vec<Value> {
    timeout(Duration::from_secs(8), async {
        let mut events = vec![];
        while let Some(event) = feed.next().await {
            events.push(serde_json::to_value(event).unwrap())
        }
        events
    })
    .await
    .unwrap()
}
async fn partial(rx: &mut Client, feed: &mut Feed) -> Uuid {
    let (_, body) = next(rx).await;
    body.send(format!("{SSE}{DELTA}").into_bytes())
        .await
        .unwrap();
    let _ = feed.next().await;
    let _ = feed.next().await;
    let Some(Event::Delta { message_id, .. }) =
        timeout(Duration::from_secs(8), feed.next()).await.unwrap()
    else {
        panic!("missing delta")
    };
    // Hold the socket open until cancellation or a bounded cleanup deadline.
    tokio::spawn(async move {
        let _ = timeout(Duration::from_secs(20), body.closed()).await;
    });
    message_id
}

#[tokio::test]
async fn bounded_chat_rejects_oversize_before_admission_and_keeps_newest_whole() {
    let (url, mut rx) = fixture().await;
    let dir = tempfile::tempdir().unwrap();
    let provider = Provider::new(Some(&url), Some("fixture-only"), false).with_context_tokens(8192);
    let svc = Service::new(Some(dir.path().into()), provider);
    let id = svc.create(None).await.unwrap().summary.id;
    // Fits the 65,536 UTF-16 message limit but exceeds this model's input budget.
    assert!(matches!(
        svc.submit(id, input("one", &"🐣".repeat(6000))).await,
        Err(Error::InvalidInput)
    ));
    let untouched = svc.get(id).await.unwrap();
    assert!(untouched.messages.is_empty());
    assert_eq!(untouched.summary.title, "New conversation");
    let mut first = String::new();
    for (key, c) in [("one", "x"), ("two", "y")] {
        let text = c.repeat(11_000);
        let feed = svc.submit(id, input(key, &text)).await.unwrap();
        let (payload, tx) = next(&mut rx).await;
        assert_eq!(payload["max_tokens"], 1229);
        assert_eq!(payload["messages"].as_array().unwrap().len(), 2);
        assert_eq!(payload["messages"][0]["role"], "system");
        assert_eq!(payload["messages"][1]["content"], text);
        let response = json!({"choices":[{"message":{"role":"assistant","content":"done"}}]});
        tx.send(format!("{JSON}{response}").into_bytes())
            .await
            .unwrap();
        drop(tx);
        let events = drain(feed).await;
        assert_eq!(events.last().unwrap()["message"]["status"], "complete");
        if key == "one" {
            first = text;
        }
    }
    let saved = svc.get(id).await.unwrap();
    assert_eq!(saved.messages.len(), 4);
    assert_eq!(saved.messages[0].content, first);
    // A duplicate key served from history must not consume another completion.
    drain(svc.submit(id, input("one", &first)).await.unwrap()).await;
    assert!(rx.try_recv().is_err());
}

#[tokio::test]
async fn isolated_requests_report_optional_usage_from_json_and_stream_trailers() {
    let usage = json!({"prompt_tokens":80,"completion_tokens":9,"prompt_tokens_details":{"cached_tokens":25}});
    for streaming in [false, true] {
        let (url, mut rx) = fixture().await;
        let dir = tempfile::tempdir().unwrap();
        let svc = service(&dir, &url, streaming);
        let mut text = String::new();
        let request =
            svc.generate_isolated_with_usage("model", "system", "prompt".into(), |chunk| {
                text.push_str(chunk)
            });
        let respond = async {
            let (_, tx) = next(&mut rx).await;
            let body = if streaming {
                let trailer = json!({"choices":[],"usage":usage});
                format!("{SSE}{DELTA}data: {trailer}\n\n{DONE}")
            } else {
                let body = json!({"choices":[{"message":{"role":"assistant","content":"Hi 👋"}}],"usage":usage});
                format!("{JSON}{body}")
            };
            tx.send(body.into_bytes()).await.unwrap();
        };
        let (reported, ()) = tokio::join!(request, respond);
        assert_eq!(text, "Hi 👋");
        assert_eq!(
            reported.unwrap(),
            Some(Usage {
                input_tokens: 80,
                output_tokens: 9,
                cached_input_tokens: 25
            })
        );
    }
}

#[tokio::test]
async fn electron_greeting_advice_history_and_no_project_mutation() {
    let fixture_data: Value = serde_json::from_str(include_str!(
        "../../../../tests/fixtures/conversation-v1/turns.json"
    ))
    .unwrap();
    let (url, mut rx) = fixture().await;
    let dir = tempfile::tempdir().unwrap();
    let project = tempfile::tempdir().unwrap();
    let svc = service(&dir, &url, false);
    let chat = svc
        .create(Some(project.path().to_string_lossy().to_string()))
        .await
        .unwrap();
    let id = chat.summary.id;
    assert!(chat.messages.is_empty());
    assert_eq!(chat.summary.title, "New conversation");
    let instruction = include_str!("../src/system.txt").replace("\r\n", "\n");
    assert!(
        include_str!("../../../../packages/shared/conversation/prompt.ts")
            .replace("\r\n", "\n")
            .contains(&instruction)
    );
    let mut history = vec![json!({"role":"system","content":instruction})];
    for (i, text) in fixture_data["inputs"]
        .as_array()
        .unwrap()
        .iter()
        .enumerate()
    {
        history.push(json!({"role":"user","content":text}));
        let feed = svc
            .submit(id, input(&i.to_string(), text.as_str().unwrap()))
            .await
            .unwrap();
        let (body, tx) = next(&mut rx).await;
        assert_eq!(
            body,
            json!({"model":fixture_data["model"],"messages":history,"stream":false,"max_tokens":4096})
        );
        let answer = json!({"role":"assistant","content":fixture_data["reply"]});
        let reply = json!({"choices":[{"message":answer}]});
        tx.send(format!("{JSON}{reply}").into_bytes())
            .await
            .unwrap();
        drop(tx);
        let events = drain(feed).await;
        assert_eq!(events.last().unwrap()["message"]["status"], "complete");
        history.push(answer);
    }
    assert_eq!(svc.list().await.unwrap()[0].title, "Hi 👋");
    assert_eq!(svc.get(id).await.unwrap().messages.len(), 8);
    assert_eq!(project.path().read_dir().unwrap().count(), 0);
}

#[tokio::test]
async fn fragmented_unicode_and_conflicting_duplicates_survive_restart() {
    let (url, mut rx) = fixture().await;
    let dir = tempfile::tempdir().unwrap();
    let svc = service(&dir, &url, true);
    let id = svc.create(None).await.unwrap().summary.id;
    let a = svc
        .submit(id, input("a", "  Hello   there\n!"))
        .await
        .unwrap();
    let b = svc
        .submit(id, input("a", "  Hello   there\n!"))
        .await
        .unwrap();
    assert!(matches!(
        svc.submit(id, input("b", "second")).await,
        Err(Error::GenerationBusy)
    ));
    assert!(matches!(
        svc.submit(id, input("a", "different")).await,
        Err(Error::RequestConflict)
    ));
    let mut other = input("a", "  Hello   there\n!");
    other.model = "different".into();
    assert!(matches!(
        svc.submit(id, other).await,
        Err(Error::RequestConflict)
    ));
    let (request, tx) = next(&mut rx).await;
    assert_eq!(request["stream"], true);
    for part in format!("{SSE}{DELTA}{DONE}").as_bytes().chunks(2) {
        tx.send(part.to_vec()).await.unwrap()
    }
    drop(tx);
    let events = drain(a).await;
    assert_eq!(events, drain(b).await);
    assert_eq!(events[2]["text"], "Hi 👋");
    assert_eq!(events[3]["message"]["content"], "Hi 👋");
    assert_eq!(svc.get(id).await.unwrap().summary.title, "Hello there !");
    let second = service(&dir, &url, true);
    assert!(matches!(second.list().await, Err(Error::StoreBusy)));
    drop(svc);
    let replay = drain(
        second
            .submit(id, input("a", "  Hello   there\n!"))
            .await
            .unwrap(),
    )
    .await;
    assert_eq!(replay, vec![events[0].clone(), events[3].clone()]);
    assert!(matches!(
        second.submit(id, input("a", "different")).await,
        Err(Error::RequestConflict)
    ));
    assert!(rx.try_recv().is_err());
}

#[tokio::test]
async fn independent_stop_rename_delete_disconnect_and_shutdown() {
    let (url, mut rx) = fixture().await;
    let dir = tempfile::tempdir().unwrap();
    let svc = service(&dir, &url, true);
    let mut ids = vec![];
    let mut feeds = vec![];
    let mut targets = vec![];
    for _ in 0..4 {
        let id = svc.create(None).await.unwrap().summary.id;
        let mut feed = svc.submit(id, input("same", "Hello")).await.unwrap();
        targets.push(partial(&mut rx, &mut feed).await);
        ids.push(id);
        feeds.push(feed);
    }
    let extra = svc.create(None).await.unwrap().summary.id;
    assert!(matches!(
        svc.submit(extra, input("x", "Hey")).await,
        Err(Error::Capacity)
    ));
    svc.rename(ids[0], " Renamed ".into()).await.unwrap();
    assert_eq!(
        svc.stop(ids[0], Some(targets[1])).await,
        Err(Error::GenerationMismatch)
    );
    svc.stop(ids[0], Some(targets[0])).await.unwrap();
    let saved = svc.get(ids[0]).await.unwrap();
    assert_eq!(saved.summary.title, "Renamed");
    assert_eq!(saved.messages[1].status, Status::Stopped);
    assert_eq!(saved.messages[1].content, "Hi 👋");
    assert_eq!(
        svc.get(ids[1]).await.unwrap().messages[1].status,
        Status::Streaming
    );
    svc.remove(ids[1]).await.unwrap();
    assert!(matches!(svc.get(ids[1]).await, Err(Error::NotFound)));
    drop(feeds);
    assert_eq!(
        svc.get(ids[2]).await.unwrap().messages[1].status,
        Status::Streaming
    );
    svc.shutdown().await;
    assert_eq!(
        svc.get(ids[2]).await.unwrap().messages[1].status,
        Status::Stopped
    );
    assert!(matches!(
        svc.submit(extra, input("x", "Hey")).await,
        Err(Error::ShuttingDown)
    ));
}

#[tokio::test]
async fn provider_failures_are_terminal_redacted_and_never_retried() {
    let (url, mut rx) = fixture().await;
    let dir = tempfile::tempdir().unwrap();
    let svc = service(&dir, &url, true);
    let id = svc.create(None).await.unwrap().summary.id;
    for (i, (wire, code)) in [
        (
            "HTTP/1.1 401 Unauthorized\r\n\r\nprivate".into(),
            "provider_authentication",
        ),
        (
            "HTTP/1.1 429 Limited\r\n\r\nprivate".into(),
            "provider_rate_limited",
        ),
        (
            "HTTP/1.1 503 Unavailable\r\n\r\nprivate".into(),
            "provider_unavailable",
        ),
        (format!("{JSON}broken private"), "invalid_response"),
        (
            format!("{JSON}{{\"choices\":[{{\"message\":{{\"content\":\"\"}}}}]}}"),
            "invalid_response",
        ),
        (
            format!("{SSE}data: {{\"choices\":[{{\"delta\":{{\"tool_calls\":[]}}}}]}}\n"),
            "unsupported_tool",
        ),
        (format!("{SSE}{DELTA}"), "interrupted"),
        (
            "HTTP/1.1 200 OK\r\nContent-Length: 5000000\r\n\r\n".into(),
            "response_too_large",
        ),
        (
            "HTTP/1.1 307 Redirect\r\nLocation: /other\r\n\r\n".into(),
            "provider_rejected",
        ),
        (String::new(), "delivery_unknown"),
    ]
    .into_iter()
    .enumerate()
    {
        let key = i.to_string();
        let feed = svc.submit(id, input(&key, "Hi")).await.unwrap();
        let (request, tx) = next(&mut rx).await;
        assert_eq!(request["messages"].as_array().unwrap().len(), 2);
        tx.send(wire.into_bytes()).await.unwrap();
        drop(tx);
        let events = drain(feed).await;
        assert_eq!(events.last().unwrap()["code"], code);
        assert_eq!(events[events.len() - 2]["message"]["status"], "error");
        assert!(!format!("{events:?}").contains("private"));
        assert!(!format!("{events:?}").contains("fixture-only"));
        let replay = drain(svc.submit(id, input(&key, "Hi")).await.unwrap()).await;
        assert_eq!(replay.last().unwrap()["code"], code);
        assert!(rx.try_recv().is_err());
    }
}

#[tokio::test]
async fn invalid_routes_and_configuration_leave_history_empty() {
    let dir = tempfile::tempdir().unwrap();
    let default = Provider::new(None, None, true).status();
    assert!(default.valid && !default.configured && default.reachability == "unknown");
    for url in [
        "ftp://127.0.0.1",
        "http://example.org",
        "https://abc:private@localhost",
        "bad",
    ] {
        assert!(!Provider::new(Some(url), None, true).status().valid);
    }
    assert!(
        Provider::new(Some("https://example.org/v1/chat/completions"), None, true)
            .status()
            .valid
    );
    let svc = service(&dir, "bad", true);
    let id = svc.create(None).await.unwrap().summary.id;
    for route in [
        "@codex",
        "@chat",
        "manual",
        "local",
        "clipboard",
        "browser_handoff",
        "manual_handoff",
        "bad model",
        "claude_cli",
        "codex_cli",
    ] {
        let mut sub = input("a", "Hello");
        sub.model = route.into();
        assert!(matches!(
            svc.submit(id, sub).await,
            Err(Error::UnsupportedModel)
        ));
    }
    assert!(matches!(
        svc.submit(id, input("a", "Hello")).await,
        Err(Error::ProviderConfiguration)
    ));
    assert!(svc.get(id).await.unwrap().messages.is_empty());
}

#[tokio::test]
async fn interrupted_record_and_corrupt_storage() {
    let dir = tempfile::tempdir().unwrap();
    let id = {
        let svc = service(&dir, "bad", true);
        svc.create(None).await.unwrap().summary.id
    };
    let path = dir.path().join("conversations.sqlite3");
    let db = rusqlite::Connection::open(&path).unwrap();
    let bytes: Vec<u8> = db
        .query_row("SELECT data FROM conversations", [], |r| r.get(0))
        .unwrap();
    let mut record: Value = serde_json::from_slice(&bytes).unwrap();
    let mut msgs = vec![];
    for (role, content, status) in [
        ("user", "hi", "complete"),
        ("assistant", "partial", "streaming"),
    ] {
        msgs.push(json!({"id":Uuid::new_v4(),"conversationId":id,"role":role,"content":content,"status":status,"createdAt":record["summary"]["createdAt"]}));
    }
    record["messages"] = json!(msgs);
    record["requests"] = json!([{"key":"a","model":"example","error":null}]);
    db.execute(
        "UPDATE conversations SET data=?1",
        [serde_json::to_vec(&record).unwrap()],
    )
    .unwrap();
    drop(db);
    let svc = service(&dir, "bad", true);
    let chat = svc.get(id).await.unwrap();
    assert_eq!(chat.messages[1].status, Status::Stopped);
    assert_eq!(chat.messages[1].content, "partial");
    drop(svc);
    let db = rusqlite::Connection::open(&path).unwrap();
    db.execute("UPDATE conversations SET data=x'FF'", [])
        .unwrap();
    drop(db);
    let svc = service(&dir, "bad", true);
    assert!(matches!(svc.get(id).await, Err(Error::CorruptRecord)));
    assert!(svc.list().await.unwrap().is_empty());
}

#[tokio::test]
async fn request_deadline_keeps_an_uncertain_partial_and_reserves_identity() {
    let (url, mut rx) = fixture().await;
    let dir = tempfile::tempdir().unwrap();
    let svc = service(&dir, &url, true);
    let id = svc.create(None).await.unwrap().summary.id;
    let mut feed = svc.submit(id, input("slow", "Hello")).await.unwrap();
    let (_, body) = next(&mut rx).await;
    body.send(format!("{SSE}{DELTA}").into_bytes())
        .await
        .unwrap();
    for _ in 0..3 {
        timeout(Duration::from_secs(8), feed.next())
            .await
            .unwrap()
            .unwrap();
    }
    tokio::time::pause();
    tokio::time::advance(Duration::from_secs(121)).await;
    tokio::time::resume();
    let events = drain(feed).await;
    assert_eq!(events[0]["message"]["content"], "Hi 👋");
    assert_eq!(events[0]["message"]["status"], "error");
    assert_eq!(events[1]["code"], "delivery_unknown");
    let replay = drain(svc.submit(id, input("slow", "Hello")).await.unwrap()).await;
    assert_eq!(replay.last(), events.last());
    assert!(rx.try_recv().is_err());
}
