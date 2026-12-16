use crate::{
    http::{Context, error},
    model_preference,
};
use axum::{
    Json,
    body::{Body, to_bytes},
    extract::Request,
    http::{Method, StatusCode as Code, header},
    response::{IntoResponse, Response},
};
use serde::{Deserialize, de::DeserializeOwned};
use std::convert::Infallible;
use synod_conversation::{Error, Feed, Submission, Uuid};
use tokio::sync::OwnedSemaphorePermit;

const MODEL_CHECK: &str = "/api/v1/preferences/chat-model/check";
const ROOT: &str = "/api/v1/conversations";
pub(crate) fn matches(path: &str) -> bool {
    path == MODEL_CHECK
        || path == ROOT
        || path.starts_with("/api/v1/conversations/")
        || path == model_preference::PATH
}

pub(crate) fn limit(req: &Request) -> usize {
    let path = req.uri().path();
    if !matches(path) {
        return 0;
    }
    match *req.method() {
        Method::POST if path == MODEL_CHECK => 256,
        Method::PUT if path == model_preference::PATH => 256,
        Method::POST if path == ROOT => 32 * 1024,
        Method::POST if path.ends_with("/messages") => 400 * 1024,
        Method::POST if path.ends_with("/stop") => 1024,
        Method::PATCH => 2048,
        _ => 0,
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Create {
    workspace: Option<String>,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Rename {
    title: String,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Stop {
    message_id: Option<Uuid>,
}

fn failure(reason: Error) -> Response {
    use Error::*;
    let status = match reason {
        InvalidInput | UnsupportedModel => Code::BAD_REQUEST,
        NotFound => Code::NOT_FOUND,
        RequestConflict | GenerationBusy | GenerationMismatch | StoreBusy => Code::CONFLICT,
        ConversationFull => Code::PAYLOAD_TOO_LARGE,
        Capacity => Code::TOO_MANY_REQUESTS,
        ShuttingDown | ProviderConfiguration => Code::SERVICE_UNAVAILABLE,
        _ => Code::INTERNAL_SERVER_ERROR,
    };
    error(status, reason)
}

async fn json<T: DeserializeOwned>(req: Request) -> Result<T, Response> {
    let mut types = req.headers().get_all(header::CONTENT_TYPE).iter();
    if !types
        .next()
        .and_then(|v| v.to_str().ok())
        .and_then(|s| s.split(';').next())
        .is_some_and(|s| s.trim().eq_ignore_ascii_case("application/json"))
        || types.next().is_some()
        || req.headers().contains_key(header::CONTENT_ENCODING)
    {
        return Err(error(Code::UNSUPPORTED_MEDIA_TYPE, "expected_json"));
    }
    let max = limit(&req);
    let bytes = to_bytes(req.into_body(), max)
        .await
        .map_err(|_| error(Code::PAYLOAD_TOO_LARGE, "body_too_large"))?;
    serde_json::from_slice(&bytes).map_err(|_| error(Code::BAD_REQUEST, "invalid_json"))
}

#[derive(Clone)]
pub(crate) struct Streaming;
fn stream(feed: Feed, permit: OwnedSemaphorePermit) -> Response {
    let body = futures_util::stream::unfold((feed, permit), |(mut feed, permit)| async move {
        let event = feed.next().await?;
        let data = serde_json::to_string(&event).ok()?;
        Some((
            Ok::<_, Infallible>(format!("data: {data}\n\n")),
            (feed, permit),
        ))
    });
    let mut response = (
        [(header::CONTENT_TYPE, "text/event-stream; charset=utf-8")],
        Body::from_stream(body),
    )
        .into_response();
    response.extensions_mut().insert(Streaming);
    response
}

pub(crate) async fn handle(ctx: &Context, req: Request) -> Response {
    match route(ctx, req).await {
        Ok(r) | Err(r) => r,
    }
}
async fn route(ctx: &Context, req: Request) -> Result<Response, Response> {
    let chat = &ctx.chat;
    let path = req.uri().path();
    let method = req.method().clone();
    let wrong = || error(Code::METHOD_NOT_ALLOWED, "method_not_allowed");
    let unknown = || error(Code::NOT_FOUND, "unknown_api");
    if path == MODEL_CHECK {
        if method != Method::POST {
            return Err(wrong());
        }
        #[derive(Deserialize)]
        #[serde(deny_unknown_fields)]
        struct Check {
            model: String,
        }
        let body: Check = json(req).await?;
        let _permit = ctx
            .streams
            .try_acquire()
            .map_err(|_| failure(Error::Capacity))?;
        return Ok(Json(chat.check_model(&body.model).await.map_err(failure)?).into_response());
    }
    if path == model_preference::PATH {
        let update = match method {
            Method::GET | Method::HEAD => None,
            Method::PUT => Some(json(req).await?),
            _ => return Err(wrong()),
        };
        let preference = tokio::task::spawn_blocking(move || model_preference::access(update))
            .await
            .map_err(|_| failure(Error::Storage))?
            .map_err(failure)?;
        return Ok(Json(preference).into_response());
    }
    if path == ROOT {
        return match method {
            Method::GET | Method::HEAD => {
                Ok(Json(chat.list().await.map_err(failure)?).into_response())
            }
            Method::POST => {
                let body: Create = json(req).await?;
                Ok((
                    Code::CREATED,
                    Json(chat.create(body.workspace).await.map_err(failure)?),
                )
                    .into_response())
            }
            _ => Err(wrong()),
        };
    }
    let mut parts = path[ROOT.len() + 1..].split('/');
    let segment = parts.next().ok_or_else(unknown)?;
    let action = parts.next();
    if parts.next().is_some() || !matches!(action, None | Some("messages" | "stop")) {
        return Err(unknown());
    }
    let id = Uuid::parse_str(segment)
        .ok()
        .filter(|_| segment.len() == 36)
        .ok_or_else(|| failure(Error::InvalidInput))?;
    match (method, action) {
        (Method::GET | Method::HEAD, None) => {
            let item = chat.get(id).await.map_err(failure)?;
            tokio::task::spawn_blocking(move || Json(item).into_response())
                .await
                .map_err(|_| failure(Error::Storage))
        }
        (Method::PATCH, None) => {
            let body: Rename = json(req).await?;
            Ok(Json(chat.rename(id, body.title).await.map_err(failure)?).into_response())
        }
        (Method::DELETE, None) => {
            chat.remove(id).await.map_err(failure)?;
            Ok(Code::NO_CONTENT.into_response())
        }
        (Method::POST, Some("messages")) => {
            let input: Submission = json(req).await?;
            let permit = ctx
                .streams
                .clone()
                .try_acquire_owned()
                .map_err(|_| failure(Error::Capacity))?;
            let feed = chat.submit(id, input).await.map_err(failure)?;
            Ok(stream(feed, permit))
        }
        (Method::POST, Some("stop")) => {
            let target = if req.headers().contains_key(header::TRANSFER_ENCODING)
                || req
                    .headers()
                    .get(header::CONTENT_LENGTH)
                    .is_some_and(|v| v != "0")
            {
                json::<Stop>(req).await?.message_id
            } else {
                None
            };
            chat.stop(id, target).await.map_err(failure)?;
            Ok(Code::NO_CONTENT.into_response())
        }
        _ => Err(wrong()),
    }
}
