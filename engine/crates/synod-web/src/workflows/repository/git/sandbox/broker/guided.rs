//! Windows-only integration. Use real Codex and a test-only loopback Responses
//! service. No account access. This file is excluded from all app builds.
use super::*;
use crate::workflows::repository::{Operation, dispatch, load};
use axum::{Json, Router, http::HeaderMap, routing::post};
use std::sync::atomic::{AtomicUsize, Ordering};

static CALLS: AtomicUsize = AtomicUsize::new(0);

async fn provider(headers: HeaderMap, Json(body): Json<Value>) -> Json<Value> {
    assert_eq!(headers["authorization"], "Bearer fixture-only");
    assert_eq!(body["model"], MODEL);
    assert_eq!(body["tools"], json!([]));
    assert_eq!(body["store"], false);
    let prompt = body["input"].as_str().unwrap();
    assert!(!prompt.contains("private-marker"));
    let text = match CALLS.fetch_add(1, Ordering::SeqCst) {
        0 => {
            assert!(prompt.contains("rankedPaths") && !prompt.contains("prefetch"));
            json!({"plan":"Set both page sizes, then check prefetch.","paths":["settings.json","preset.json"]})
        }
        1 => {
            assert!(prompt.contains("prefetch"));
            json!([{"path":"settings.json","find":"10","replace":"24"},
                {"path":"preset.json","find":"10","replace":"24"}])
        }
        2 => {
            assert!(prompt.contains("expected: 48"));
            json!([{"path":"settings.json","find":"20","replace":"48"}])
        }
        _ => panic!("unexpected provider call"),
    };
    let mut reply = super::tests::fixture();
    reply["output"][0]["content"][0]["text"] = json!(text.to_string());
    Json(reply)
}

async fn wait(host: &Workflows, id: &str) -> Task {
    tokio::time::timeout(Duration::from_secs(200), async {
        loop {
            let task = load(&host.state.lock().unwrap(), id).unwrap();
            if task.status != "running" {
                return task;
            }
            tokio::time::sleep(Duration::from_millis(100)).await;
        }
    })
    .await
    .unwrap()
}

#[tokio::test]
#[ignore = "requires Codex 0.177.4 and Node 24+ on Windows"]
async fn restricted_codex_guided_repository() {
    let http = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    FIXTURE_PORT.set(http.local_addr().unwrap().port()).unwrap();
    let serve = tokio::spawn(async move {
        let app = Router::new().route("/v1/responses", post(provider));
        for _ in 0..3 {
            let (socket, _) = http.accept().await.unwrap();
            hyper::server::conn::http1::Builder::new()
                .keep_alive(false)
                .serve_connection(
                    hyper_util::rt::TokioIo::new(socket),
                    hyper_util::service::TowerToHyperService::new(app.clone()),
                )
                .await
                .unwrap();
        }
    });
    let tmp = tempfile::tempdir().unwrap();
    let profile = tempfile::tempdir().unwrap();
    let root = tmp.path();
    let cancel = CancellationToken::new();
    let repo = Repo {
        root,
        cancel: &cancel,
    };
    repo.git(&["init", "--quiet"]).unwrap();
    let files = [
        ("settings.json", r#"{"size":10,"prefetch":20}"#),
        ("preset.json", r#"{"size":10}"#),
        ("unrelated.txt", "private-marker"),
        (
            "settings.test.cjs",
            r#"const t=require('node:test'), a=require('node:assert/strict');
const s=require('./settings.json');
t('same',()=>a.equal(require('./preset.json').size,s.size));
t('prefetch',()=>a.equal(s.prefetch,s.size*2));"#,
        ),
    ];
    for (p, text) in files {
        std::fs::write(root.join(p), text).unwrap();
    }
    repo.git(&["add", "-f", "."]).unwrap();
    repo.git(&["commit", "--no-gpg-sign", "--quiet", "-m", "Base"])
        .unwrap();
    let base = repo.base().unwrap();
    let index = std::fs::read(root.join(".git/index")).unwrap();
    let open = || {
        Workflows::open(
            Arc::new(crate::workspace::Workspace::open(root).unwrap()),
            Some(profile.path()),
            synod_conversation::Service::from_env(),
        )
        .unwrap()
    };
    let host = open();
    let mut config = crate::workflows::repository::test_task().config;
    config.runner = "codex-api".into();
    config.planner = config.runner.clone();
    config.reviewer = config.runner.clone();
    config.model = MODEL.into();
    config.budget = 120000;
    let start = dispatch(
        host.clone(),
        Some(Operation::Start {
            goal: "Set the page size to 24 in both settings.".into(),
            config: Box::new(config),
        }),
    )
    .unwrap();
    let id = start["task"]["id"].as_str().unwrap().to_string();
    let plan = wait(&host, &id).await;
    assert_eq!(plan.status, "planned", "{}", plan.error);
    assert_eq!(plan.paths, ["settings.json", "preset.json"]);
    assert_eq!(CALLS.load(Ordering::SeqCst), 1);
    dispatch(
        host.clone(),
        Some(Operation::Approve {
            id: id.clone(),
            version: plan.version,
        }),
    )
    .unwrap();
    let checked = wait(&host, &id).await;
    assert_eq!(checked.status, "review", "{}", checked.error);
    assert_eq!(
        checked.checks.iter().map(|c| c.exit).collect::<Vec<_>>(),
        [1, 0]
    );
    assert_eq!(checked.checks[1].tree, checked.tree);
    assert_eq!(
        repo.git(&[
            "diff",
            "--name-only",
            &checked.checks[0].tree,
            &checked.tree
        ])
        .unwrap()
        .trim(),
        "settings.json"
    );
    drop(host);
    let host = open();
    let reopened = wait(&host, &id).await;
    assert_eq!(reopened.public(), checked.public());
    let approve = |tree: &str| {
        dispatch(
            host.clone(),
            Some(Operation::Publish {
                id: id.clone(),
                version: reopened.version,
                tree: tree.into(),
            }),
        )
    };
    assert_eq!(approve(&checked.checks[0].tree), Err("stale_revision"));
    assert!(
        repo.git(&["branch", "--list", "synod/*"])
            .unwrap()
            .trim()
            .is_empty()
    );
    let published = approve(&reopened.tree).unwrap();
    let branch = published["task"]["branch"].as_str().unwrap();
    assert_eq!(
        repo.git(&["rev-parse", &format!("{branch}^")])
            .unwrap()
            .trim(),
        base
    );
    assert_eq!(
        repo.git(&["rev-parse", &format!("{branch}^{{tree}}")])
            .unwrap()
            .trim(),
        checked.tree
    );
    assert_eq!(repo.base().unwrap(), base);
    assert_eq!(std::fs::read(root.join(".git/index")).unwrap(), index);
    for (path, text) in files {
        assert_eq!(std::fs::read_to_string(root.join(path)).unwrap(), text);
    }
    assert_eq!(CALLS.load(Ordering::SeqCst), 3);
    eprintln!(
        "Controlled Responses, real Codex: exit 1 then 0, base {base}, reviewed {} on {branch}",
        checked.tree
    );
    serve.await.unwrap();
}
