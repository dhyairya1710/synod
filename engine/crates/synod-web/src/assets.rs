use axum::http::header::CONTENT_TYPE;
use axum::response::{IntoResponse, Response};

#[cfg(feature = "embed-ui")]
const INDEX: &[u8] = include_bytes!(concat!(env!("OUT_DIR"), "/index.html"));
#[cfg(not(feature = "embed-ui"))]
const INDEX: &[u8] = br#"<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>Synod local server</title>
<script src="/bootstrap.js"></script></head>
<body><main><h1>Synod local server</h1>
<p id="session">No launch ticket. Use the private link from synod ui.</p>
<p>This development build has no embedded frontend. Browser conversations and workflows are unavailable.</p>
<p>See docs/contracts/web-runtime-v1.md for the production build.</p></main></body></html>"#;

pub(crate) fn serve(path: &str) -> Option<Response> {
    let (mime, bytes): (&str, &'static [u8]) = match path {
        "/" | "/index.html" => ("text/html; charset=utf-8", INDEX),
        "/bootstrap.js" => (
            "text/javascript; charset=utf-8",
            include_bytes!("bootstrap.js"),
        ),
        #[cfg(feature = "embed-ui")]
        "/synod.js" => (
            "text/javascript; charset=utf-8",
            include_bytes!(concat!(env!("OUT_DIR"), "/synod.js")),
        ),
        #[cfg(feature = "embed-ui")]
        "/synod.css" => (
            "text/css; charset=utf-8",
            include_bytes!(concat!(env!("OUT_DIR"), "/synod.css")),
        ),
        #[cfg(feature = "embed-ui")]
        "/favicon.svg" => (
            "image/svg+xml",
            include_bytes!(concat!(env!("OUT_DIR"), "/favicon.svg")),
        ),
        _ => return None,
    };
    Some(([(CONTENT_TYPE, mime)], bytes).into_response())
}
