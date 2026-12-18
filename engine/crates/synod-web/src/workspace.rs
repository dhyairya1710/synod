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
            "/api/v1/workspace/list" | "/api/v1/workspace/read"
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

pub(crate) async fn handle(ctx: &Context, req: Request) -> Result<Response, Response> {
    let workspace = ctx
        .workspace
        .clone()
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
