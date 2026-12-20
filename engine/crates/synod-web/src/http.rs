use crate::{assets, auth::Session, conversations, workflows, workspace};
use axum::{
    Json, Router,
    extract::{Request, State},
    http::{HeaderMap, HeaderName, HeaderValue, Method, StatusCode, header},
    middleware::{self, Next},
    response::{IntoResponse, Response},
    routing::{get, post},
};
use serde_json::json;
use std::sync::Arc;

const BOOTSTRAP: &str = "/api/v1/bootstrap";
pub(crate) struct Context {
    pub authority: String,
    pub origin: String,
    pub session: Session,
    pub chat: synod_conversation::Service,
    pub workflows: std::sync::OnceLock<Arc<workflows::Workflows>>,
    pub profile: Option<std::path::PathBuf>,
    pub probing: std::sync::Mutex<Option<synod_runtime::CancellationToken>>,
    pub picking: std::sync::Mutex<&'static str>,
    pub streams: Arc<tokio::sync::Semaphore>,
}

pub(crate) fn router(ctx: Arc<Context>) -> Router {
    Router::new()
        .route(BOOTSTRAP, post(exchange))
        .route(
            "/api/v1/health",
            get(async || Json(json!({"version": 1, "status": "ok"}))),
        )
        .route(
            "/api/v1/session",
            get(async || Json(json!({"version": 1, "authenticated": true}))),
        )
        .route(
            "/api/v1/capabilities",
            get(async |State(ctx): State<Arc<Context>>| {
                Json(json!({
                    "version": 1,
                    "embeddedFrontend": cfg!(feature = "embed-ui"),
                    "conversation": true, "workflows": ctx.workflows.get().is_some(), "streaming": true,
                    "provider": ctx.chat.provider_status(),
                    "terminal": false, "fileModification": cfg!(windows) && ctx.workflows.get().is_some(), "workspaceInspection": ctx.workflows.get().is_some()
                }))
            }),
        )
        .fallback(fallback)
        .method_not_allowed_fallback(method_error)
        .layer(middleware::from_fn_with_state(ctx.clone(), guard))
        .with_state(ctx)
}

async fn exchange(State(ctx): State<Arc<Context>>, headers: HeaderMap) -> Response {
    match ctx.session.exchange(&headers) {
        Some(token) => Json(json!({"version": 1, "token": token})).into_response(),
        None => error(StatusCode::UNAUTHORIZED, "unauthorized"),
    }
}

fn is_api(path: &str) -> bool {
    path == "/api" || path.starts_with("/api/")
}

async fn fallback(State(ctx): State<Arc<Context>>, req: Request) -> Response {
    if workflows::matches(req.uri().path()) {
        return workflows::handle(&ctx, req)
            .await
            .unwrap_or_else(|response| response);
    }
    if workspace::matches(req.uri().path()) {
        return workspace::handle(&ctx, req)
            .await
            .unwrap_or_else(|response| response);
    }
    if conversations::matches(req.uri().path()) {
        return conversations::handle(&ctx, req).await;
    }
    if is_api(req.uri().path()) {
        return error(StatusCode::NOT_FOUND, "unknown_api");
    }
    if !matches!(*req.method(), Method::GET | Method::HEAD) {
        return method_error().await;
    }
    assets::serve(req.uri().path())
        .unwrap_or_else(|| error(StatusCode::NOT_FOUND, "asset_not_found"))
}

async fn method_error() -> Response {
    error(StatusCode::METHOD_NOT_ALLOWED, "method_not_allowed")
}

pub(crate) fn error(status: StatusCode, code: impl serde::Serialize) -> Response {
    let mut response = (status, Json(json!({"error":{"code":code}}))).into_response();
    if status == StatusCode::UNAUTHORIZED {
        response
            .headers_mut()
            .insert(header::WWW_AUTHENTICATE, HeaderValue::from_static("Bearer"));
    }
    response
}

fn single(headers: &HeaderMap, name: HeaderName, expected: &str) -> bool {
    let mut values = headers.get_all(name).iter();
    values
        .next()
        .is_some_and(|v| v.as_bytes() == expected.as_bytes())
        && values.next().is_none()
}

fn validate(req: &Request, ctx: &Context) -> Result<(), Response> {
    let uri = req.uri();
    let headers = req.headers();
    if uri.authority().is_some() || !single(headers, header::HOST, &ctx.authority) {
        return Err(error(StatusCode::BAD_REQUEST, "invalid_host"));
    }
    let bootstrap = uri.path() == BOOTSTRAP && req.method() == Method::POST;
    let mutation = (conversations::matches(uri.path())
        || workspace::matches(uri.path())
        || workflows::matches(uri.path()))
        && !matches!(*req.method(), Method::GET | Method::HEAD);
    if (bootstrap || mutation || headers.contains_key(header::ORIGIN))
        && !single(headers, header::ORIGIN, &ctx.origin)
    {
        return Err(error(StatusCode::FORBIDDEN, "invalid_origin"));
    }
    if uri.query().is_some() {
        return Err(error(StatusCode::BAD_REQUEST, "unexpected_query"));
    }
    if is_api(uri.path()) && !bootstrap && !ctx.session.permits(headers) {
        return Err(error(StatusCode::UNAUTHORIZED, "unauthorized"));
    }
    if conversations::limit(req) == 0
        && workspace::limit(req) == 0
        && workflows::limit(req) == 0
        && (headers.contains_key(header::TRANSFER_ENCODING)
            || (headers.contains_key(header::CONTENT_LENGTH)
                && !single(headers, header::CONTENT_LENGTH, "0")))
    {
        return Err(error(StatusCode::PAYLOAD_TOO_LARGE, "body_not_allowed"));
    }
    Ok(())
}

async fn guard(State(ctx): State<Arc<Context>>, req: Request, next: Next) -> Response {
    let mut response = match validate(&req, &ctx) {
        Ok(()) => next.run(req).await,
        Err(error) => error,
    };
    let headers = response.headers_mut();
    for (name, value) in [
        ("cache-control", "no-store"),
        (
            "content-security-policy",
            "default-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self' data:; connect-src 'self'",
        ),
        ("x-content-type-options", "nosniff"),
        ("x-frame-options", "DENY"),
        ("referrer-policy", "no-referrer"),
        ("cross-origin-resource-policy", "same-origin"),
        ("cross-origin-opener-policy", "same-origin"),
        (
            "permissions-policy",
            "camera=(), microphone=(), geolocation=()",
        ),
    ] {
        headers.insert(name, HeaderValue::from_static(value));
    }
    response
}
pub(crate) async fn parse_json<T: serde::de::DeserializeOwned>(
    req: Request,
    max: usize,
) -> Result<T, Response> {
    let mut types = req.headers().get_all(header::CONTENT_TYPE).iter();
    if !types
        .next()
        .and_then(|v| v.to_str().ok())
        .and_then(|s| s.split(';').next())
        .is_some_and(|s| s.trim().eq_ignore_ascii_case("application/json"))
        || types.next().is_some()
        || req.headers().contains_key(header::CONTENT_ENCODING)
    {
        return Err(error(StatusCode::UNSUPPORTED_MEDIA_TYPE, "expected_json"));
    }
    let bytes = axum::body::to_bytes(req.into_body(), max)
        .await
        .map_err(|_| error(StatusCode::PAYLOAD_TOO_LARGE, "body_too_large"))?;
    serde_json::from_slice(&bytes).map_err(|_| error(StatusCode::BAD_REQUEST, "invalid_json"))
}
