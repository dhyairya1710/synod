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
            "/api/v1/workspace/list" | "/api/v1/workspace/read" | "/api/v1/workspace/agents/check"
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
    if req.uri().path() == "/api/v1/workspace/agents/check" && req.method() == Method::POST {
        use synod_runtime::CancellationToken;
        struct Stop(CancellationToken);
        impl Drop for Stop {
            fn drop(&mut self) {
                self.0.cancel();
            }
        }
        let max = limit(&req);
        let input = parse_json(req, max).await?;
        let permit = ctx
            .probing
            .clone()
            .try_acquire_owned()
            .map_err(|_| failure("workspace_busy"))?;
        let chat = ctx.chat.clone();
        let stop = Stop(CancellationToken::new());
        let token = stop.0.clone();
        let job = tokio::task::spawn_blocking(move || {
            let _permit = permit;
            crate::workflows::repository::agents::probe(&chat, input, &token)
        });
        let result = match tokio::time::timeout(std::time::Duration::from_secs(110), job).await {
            Ok(Ok(result)) => result,
            Ok(Err(_)) => serde_json::json!({"status":"unverified"}),
            Err(_) => serde_json::json!({"status":"timeout"}),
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
    if req.uri().path() == "/api/v1/workspace/open" && req.method() == Method::POST {
        let _busy = ctx
            .picking
            .try_lock()
            .map_err(|_| failure("workspace_busy"))?;
        if ctx.workflows.get().is_some() {
            return Err(failure("workspace_busy"));
        }
        let profile = ctx.profile.clone();
        let chat = ctx.chat.clone();
        let service = tokio::task::spawn_blocking(move || {
            let selected = pick_folder()?;
            let workspace = std::sync::Arc::new(
                Workspace::open(&selected).map_err(|_| "workspace_unavailable")?,
            );
            crate::workflows::Workflows::open(workspace, profile.as_deref(), chat)
                .map_err(|_| "workspace_busy")
        })
        .await
        .map_err(|_| failure("workspace_unavailable"))?
        .map_err(failure)?;
        ctx.workflows
            .set(service)
            .map_err(|_| failure("workspace_busy"))?;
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
fn pick_folder() -> Result<std::path::PathBuf, &'static str> {
    use std::os::windows::process::CommandExt;
    let system = std::env::var_os("SystemRoot").ok_or("workspace_unavailable")?;
    let program = Path::new(&system).join("System32/WindowsPowerShell/v1.0/powershell.exe");
    let mut command = std::process::Command::new(program);
    command.creation_flags(0x08000000).args(["-NoProfile","-STA","-NonInteractive","-Command",r#"
        Add-Type -AssemblyName System.Windows.Forms
        [Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
        $dialog = New-Object System.Windows.Forms.FolderBrowserDialog
        $dialog.Description = 'Allow Synod to read this trusted project and propose edits for review.'
        $dialog.ShowNewFolderButton = $false
        if ($dialog.ShowDialog() -eq 'OK') { [Console]::Write($dialog.SelectedPath) }
    "#]);
    let out = synod_runtime::supervised_output(
        &Default::default(),
        &mut command,
        &[],
        std::time::Duration::from_secs(110),
    )
    .map_err(|_| "workspace_unavailable")?;
    let path = std::path::PathBuf::from(
        String::from_utf8(out.stdout).map_err(|_| "workspace_unavailable")?,
    );
    if !out.status.success() || !path.is_absolute() {
        return Err("selection_cancelled");
    }
    Ok(path)
}
#[cfg(not(windows))]
fn pick_folder() -> Result<std::path::PathBuf, &'static str> {
    Err("workspace_unavailable")
}
