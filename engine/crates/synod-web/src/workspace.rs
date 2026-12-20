use crate::{
    http::{Context, error, parse_json},
    project::Project,
};
use axum::{
    Json,
    extract::Request,
    http::{Method, StatusCode as Code},
    response::{IntoResponse, Response},
};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{io, path::Path};

const ROOT: &str = "/api/v1/workspace";
pub(crate) struct Workspace {
    pub project: Project,
    pub id: String,
}

pub(crate) fn revision(bytes: &[u8]) -> String {
    format!("{:x}", Sha256::digest(bytes))
}

impl Workspace {
    pub fn open(path: &Path) -> io::Result<Self> {
        if path.as_os_str().is_empty() {
            return Err(io::Error::other("Provide a workspace directory"));
        }
        let project = Project::open(path)
            .map_err(|e| io::Error::new(e.kind(), "Cannot open authorized workspace directory"))?;
        let id = project.identity()?;
        Ok(Self { project, id })
    }
}

pub(crate) fn matches(path: &str) -> bool {
    path == ROOT || path.starts_with("/api/v1/workspace/")
}
pub(crate) fn limit(req: &Request) -> usize {
    if req.method() == Method::POST
        && matches!(
            req.uri().path(),
            "/api/v1/workspace/list"
                | "/api/v1/workspace/read"
                | "/api/v1/workspace/agents/check"
                | "/api/v1/workspace/agents/eligibility"
        )
    {
        8192
    } else {
        0
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Selection {
    path: String,
}

#[derive(Serialize)]
struct Versioned<T> {
    version: u8,
    #[serde(flatten)]
    result: T,
}
pub(crate) fn reply(value: impl Serialize) -> Response {
    Json(Versioned {
        version: 1,
        result: value,
    })
    .into_response()
}

pub(crate) fn failure(code: &str) -> Response {
    let status = match code {
        "invalid_state" | "workspace_busy" | "stale_revision" | "stale_guidance"
        | "role_unavailable" | "workspace_required" | "permission_denied" => Code::CONFLICT,
        "provider_configuration" => Code::SERVICE_UNAVAILABLE,
        "not_found" | "file_unavailable" => Code::NOT_FOUND,
        "binary_file" => Code::UNSUPPORTED_MEDIA_TYPE,
        "file_too_large" => Code::PAYLOAD_TOO_LARGE,
        "storage" | "apply_unconfirmed" | "write_restored" => Code::INTERNAL_SERVER_ERROR,
        "read_only" | "workspace_unavailable" => Code::CONFLICT,
        _ => Code::BAD_REQUEST,
    };
    error(status, code)
}

pub(crate) async fn handle(
    ctx: &std::sync::Arc<Context>,
    req: Request,
) -> Result<Response, Response> {
    let route = req.uri().path();
    if route == "/api/v1/workspace/agents/cancel" && req.method() == Method::POST {
        let active = ctx.probing.lock().unwrap();
        if let Some(token) = active.as_ref() {
            token.cancel();
        }
        return Ok(reply(serde_json::json!({"cancelled":active.is_some()})));
    }
    let quick = route == "/api/v1/workspace/agents/eligibility";
    if (quick || route == "/api/v1/workspace/agents/check") && req.method() == Method::POST {
        use synod_runtime::CancellationToken;
        struct Stop(CancellationToken);
        impl Drop for Stop {
            fn drop(&mut self) {
                self.0.cancel();
            }
        }
        let max = limit(&req);
        let input = parse_json(req, max).await?;
        let stop = Stop(CancellationToken::new());
        let token = stop.0.clone();
        {
            let mut active = ctx.probing.lock().unwrap();
            if active.is_some() {
                return Err(failure("workspace_busy"));
            }
            *active = Some(token.clone());
        }
        let host = ctx.clone();
        let job = tokio::task::spawn_blocking(move || {
            let result = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
                crate::workflows::repository::agents::probe(&host.chat, input, &token, quick)
            }));
            host.probing.lock().unwrap().take();
            result.ok()
        });
        let result = match tokio::time::timeout(
            std::time::Duration::from_secs(if quick { 30 } else { 60 }),
            job,
        )
        .await
        {
            Ok(Ok(Some(result))) => result,
            other => {
                serde_json::json!({"status":if other.is_err(){"timeout"}else{"unverified"},"attempted":!quick,"requests":if quick{Some(0)}else{None}})
            }
        };
        return Ok(reply(result));
    }
    if req.uri().path() == "/api/v1/workspace/agents" && req.method() == Method::GET {
        let chat = ctx.chat.clone();
        return tokio::task::spawn_blocking(move || {
            reply(crate::workflows::repository::agents::discovery(&chat))
        })
        .await
        .map_err(|_| failure("workspace_unavailable"));
    }
    let confirm = route == "/api/v1/workspace/confirm";
    if route == "/api/v1/workspace/open" && req.method() == Method::GET {
        let status = if ctx.workflows.get().is_some() {
            "ready"
        } else {
            *ctx.picking.lock().unwrap()
        };
        return Ok(reply(serde_json::json!({"status":status})));
    }
    if (confirm || route == "/api/v1/workspace/open") && req.method() == Method::POST {
        {
            let mut state = ctx.picking.lock().unwrap();
            if matches!(*state, "choosing" | "opening") || ctx.workflows.get().is_some() {
                return Err(failure("workspace_busy"));
            }
            *state = "choosing";
        }
        // The worker owns the reservation through publication, even on disconnect.
        let host = ctx.clone();
        tokio::task::spawn_blocking(move || {
            let result = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
                let selected = picker::choose(confirm)?;
                *host.picking.lock().unwrap() = "opening";
                let workspace = std::sync::Arc::new(
                    Workspace::open(&selected).map_err(|_| "workspace_unavailable")?,
                );
                let service = crate::workflows::Workflows::open(
                    workspace,
                    host.profile.as_deref(),
                    host.chat.clone(),
                )
                .map_err(|_| "workspace_busy")?;
                host.workflows.set(service).map_err(|_| "workspace_busy")
            }))
            .unwrap_or(Err("selection_failed"));
            *host.picking.lock().unwrap() = match result {
                Ok(()) => "ready",
                Err("selection_cancelled") => "cancelled",
                Err("selection_timeout") => "timeout",
                Err("workspace_unavailable") => "denied",
                Err("workspace_busy") => "busy",
                _ => "launch_failed",
            };
            result
        })
        .await
        .map_err(|_| failure("selection_failed"))?
        .map_err(failure)?;
        return Ok(reply(serde_json::json!({"opened":true})));
    }
    let workspace = ctx
        .workflows
        .get()
        .map(|api| api.workspace.clone())
        .ok_or_else(|| failure("workspace_required"))?;
    let list = match (req.method(), req.uri().path()) {
        (&Method::GET | &Method::HEAD, ROOT) => {
            let name = workspace
                .project
                .root()
                .file_name()
                .unwrap_or_default()
                .to_string_lossy();
            return Ok(reply(
                serde_json::json!({"id":workspace.id,"name":if name.is_empty(){"Project"}else{&name}}),
            ));
        }
        (&Method::POST, "/api/v1/workspace/list") => true,
        (&Method::POST, "/api/v1/workspace/read") => false,
        (_, ROOT | "/api/v1/workspace/list" | "/api/v1/workspace/read") => {
            return Err(error(Code::METHOD_NOT_ALLOWED, "method_not_allowed"));
        }
        _ => return Err(error(Code::NOT_FOUND, "unknown_api")),
    };
    let max = limit(&req);
    let Selection { path } = parse_json(req, max).await?;
    tokio::task::spawn_blocking(move || {
        if list {
            return workspace.project.list(&path).map(reply);
        }
        let text = workspace.project.read(&path)?;
        Ok(reply(
            serde_json::json!({"path":path,"text":text,"revision":revision(text.as_bytes())}),
        ))
    })
    .await
    .map_err(|_| failure("storage"))?
    .map_err(failure)
}

#[cfg(windows)]
mod picker;
#[cfg(not(windows))]
mod picker {
    pub fn choose(_: bool) -> Result<std::path::PathBuf, &'static str> {
        Err("selection_failed")
    }
}
