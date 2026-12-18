use super::{Create, Result, Team, Workflows, review::Decision};
use crate::{
    conversations::Streaming,
    http::{Context, error, parse_json},
    workspace::{failure, reply},
};
use axum::{
    Json,
    body::Body,
    extract::Request,
    http::{Method, StatusCode as Code, header},
    response::{IntoResponse, Response},
};
use serde::Deserialize;
use serde_json::{Value, json};
use std::{convert::Infallible, sync::Arc};
use synod_conversation::Uuid;
use tokio::sync::{OwnedSemaphorePermit, watch};

const ROOT: &str = "/api/v1/workflows";
const ROLES: &str = "/api/v1/workflows/roles";

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Delegation {
    plan: String,
}
pub(crate) fn matches(path: &str) -> bool {
    path == ROOT || path.starts_with("/api/v1/workflows/")
}
pub(crate) fn limit(req: &Request) -> usize {
    if req.method() == Method::POST
        && (req.uri().path() == ROOT
            || req.uri().path() == "/api/v1/workflows/tasks"
            || req.uri().path() == ROLES
            || (matches(req.uri().path()) && req.uri().path().ends_with("/delegate")))
    {
        240 * 1024
    } else if req.method() == Method::POST
        && matches(req.uri().path())
        && (req.uri().path().ends_with("/approve") || req.uri().path().ends_with("/reject"))
    {
        512
    } else {
        0
    }
}

fn stream(rx: watch::Receiver<Value>, permit: OwnedSemaphorePermit) -> Response {
    let body = futures_util::stream::unfold(
        (rx, permit, true, false),
        |(mut rx, permit, first, done)| async move {
            if done || (!first && rx.changed().await.is_err()) {
                return None;
            }
            let value = rx.borrow_and_update().clone();
            let done = value["status"] != "running";
            Some((
                Ok::<_, Infallible>(format!("data: {value}\n\n")),
                (rx, permit, false, done),
            ))
        },
    );
    let mut response = (
        [(header::CONTENT_TYPE, "text/event-stream; charset=utf-8")],
        Body::from_stream(body),
    )
        .into_response();
    response.extensions_mut().insert(Streaming);
    response
}

enum Action {
    List,
    Create(Create),
    Get,
    Proposal,
    Start,
    Delegate(Delegation),
    Roles(Option<Team>, Vec<String>, &'static str, bool),
    Decide(Decision, bool),
    Verify,
    Cancel,
    Events(OwnedSemaphorePermit),
}
impl Workflows {
    fn route(self: Arc<Self>, id: &str, action: Action) -> Result<Response> {
        let mut state = self.state.lock().map_err(|_| "storage")?;
        if state.closing {
            return Err("storage");
        }
        let value = match action {
            Action::List => {
                let runs = state
                    .ids(false)?
                    .iter()
                    .map(|id| state.summary(id))
                    .collect::<Result<Vec<_>>>()?;
                return Ok(reply(json!({"runs":runs})));
            }
            Action::Create(input) => {
                return Ok((Code::CREATED, Json(self.create(&state, input)?)).into_response());
            }
            Action::Get => state.summary(id)?,
            Action::Proposal => {
                let run = state.load(id)?;
                let text = run.proposal.ok_or("invalid_state")?;
                return Ok(reply(json!({
                    "id":id,"path":run.path,"before":run.original,"after":text,"revision":run.revision,
                    "digest":crate::workspace::revision(text.as_bytes())
                })));
            }
            Action::Decide(decision, apply) => self.decide(&mut state, id, decision, apply)?,
            Action::Verify => self.verify(&state, id)?,
            Action::Start => self.start(&mut state, id, None)?,
            Action::Delegate(input) => self.start(&mut state, id, Some(input.plan))?,
            Action::Roles(choice, models, status, hosted) => {
                self.roles(&state, choice, models, status, hosted)?
            }
            Action::Cancel => {
                let active = state
                    .active
                    .as_ref()
                    .filter(|a| a.id == id)
                    .ok_or("invalid_state")?;
                active.cancel.cancel();
                active.updates.borrow().clone()
            }
            Action::Events(permit) => {
                let rx = if let Some(active) = state.active.as_ref().filter(|a| a.id == id) {
                    active.updates.subscribe()
                } else {
                    watch::channel(state.summary(id)?).1
                };
                return Ok(stream(rx, permit));
            }
        };
        Ok(Json(value).into_response())
    }
}

pub(crate) async fn handle(ctx: &Context, req: Request) -> std::result::Result<Response, Response> {
    let service = ctx
        .workflows
        .get()
        .cloned()
        .ok_or_else(|| failure("workspace_required"))?;
    if req.uri().path() == "/api/v1/workflows/tasks" {
        return super::repository::handle(service, req).await;
    }
    let path = req.uri().path();
    let method = req.method().clone();
    let wrong = || error(Code::METHOD_NOT_ALLOWED, "method_not_allowed");
    let unknown = || error(Code::NOT_FOUND, "unknown_api");
    let mut id = String::new();
    let max = limit(&req);
    let hosted_path = path == "/api/v1/workflows/roles/codex";
    let action = if path == ROLES || hosted_path {
        let choice = match method {
            Method::GET => None,
            Method::POST if !hosted_path => Some(parse_json::<Team>(req, max).await?),
            _ => return Err(wrong()),
        };
        // Never hold the project mutex across an HTTP request.
        let hosted = hosted_path || choice.as_ref().is_some_and(|t| t.provider == "codex");
        if hosted || service.chat.workflow_origin().is_some() {
            let _permit = ctx
                .streams
                .try_acquire()
                .map_err(|_| failure("workspace_busy"))?;
            let check = service
                .chat
                .check_model(if hosted { "@codex" } else { "" })
                .await
                .map_err(|_| failure("role_unavailable"))?;
            Action::Roles(choice, check.models, check.status, hosted)
        } else {
            Action::Roles(choice, Vec::new(), "configuration", false)
        }
    } else if path == ROOT {
        match method {
            Method::GET | Method::HEAD => Action::List,
            Method::POST => Action::Create(parse_json(req, max).await?),
            _ => return Err(wrong()),
        }
    } else {
        let mut parts = path[ROOT.len() + 1..].split('/');
        let raw = parts.next().ok_or_else(unknown)?;
        id = Uuid::parse_str(raw)
            .ok()
            .filter(|v| v.to_string() == raw)
            .ok_or_else(unknown)?
            .to_string();
        let operation = parts.next();
        if parts.next().is_some() {
            return Err(unknown());
        }
        match (method, operation) {
            (Method::GET | Method::HEAD, None) => Action::Get,
            (Method::GET | Method::HEAD, Some("proposal")) => Action::Proposal,
            (Method::POST, Some("approve")) => Action::Decide(parse_json(req, max).await?, true),
            (Method::POST, Some("reject")) => Action::Decide(parse_json(req, max).await?, false),
            (Method::POST, Some("verify")) => Action::Verify,
            (Method::POST, Some("start")) => Action::Start,
            (Method::POST, Some("delegate")) => Action::Delegate(parse_json(req, max).await?),
            (Method::POST, Some("cancel")) => Action::Cancel,
            (Method::GET, Some("events")) => Action::Events(
                ctx.streams
                    .clone()
                    .try_acquire_owned()
                    .map_err(|_| error(Code::TOO_MANY_REQUESTS, "capacity"))?,
            ),
            (
                _,
                None
                | Some(
                    "start" | "delegate" | "cancel" | "events" | "proposal" | "reject" | "approve"
                    | "verify",
                ),
            ) => return Err(wrong()),
            _ => return Err(unknown()),
        }
    };
    tokio::task::spawn_blocking(move || service.route(&id, action))
        .await
        .map_err(|_| failure("storage"))?
        .map_err(failure)
}
