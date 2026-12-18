use crate::{
    Error, Result,
    model::{MAX_REPLY, PromptMessage, units},
};
use reqwest::{
    Client, Url,
    header::{AUTHORIZATION, CONTENT_TYPE, HeaderValue},
};
use serde::Serialize;
use serde_json::{Value, json};
use std::{
    env,
    sync::atomic::{AtomicU8, Ordering},
    time::Duration,
};

const DEFAULT: &str = "http://127.0.0.1:11434/v1/chat/completions";
const WIRE_LIMIT: usize = 4 * 1024 * 1024;
const UNKNOWN: u8 = 0;
const REACHABLE: u8 = 1;
const UNREACHABLE: u8 = 2;

/// Counts returned by the provider for one completed request. Input includes
/// any cached tokens. Missing usage is distinct from zero usage.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Usage {
    pub input_tokens: usize,
    pub output_tokens: usize,
    pub cached_input_tokens: usize,
}

impl Usage {
    fn parse(raw: &Value) -> Option<Self> {
        // Ignore malformed or implausible optional metadata. It must never
        // invalidate the response or overflow downstream aggregate counters.
        let count = |value: &Value| {
            value
                .as_u64()
                .filter(|n| *n <= 1_000_000_000)
                .map(|n| n as usize)
        };
        let input_tokens = count(&raw["prompt_tokens"])?;
        let output_tokens = count(&raw["completion_tokens"])?;
        let cached_input_tokens = count(&raw["prompt_tokens_details"]["cached_tokens"])
            .filter(|cached| *cached <= input_tokens)
            .unwrap_or_default();
        Some(Self {
            input_tokens,
            output_tokens,
            cached_input_tokens,
        })
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProviderStatus {
    pub configured: bool,
    pub valid: bool,
    pub stream_requested: bool,
    pub reachability: &'static str,
}

/// A metadata check never generates tokens or proves a model can answer.
#[derive(Serialize)]
pub struct ModelCheck {
    pub version: u8,
    pub status: &'static str,
    pub models: Vec<String>,
}

impl ModelCheck {
    fn only(status: &'static str) -> Self {
        Self {
            version: 1,
            status,
            models: Vec::new(),
        }
    }

    fn from_metadata(bytes: &[u8], selected: &str) -> Self {
        let fallback = Self::only("reachable");
        let Ok(metadata) = serde_json::from_slice::<Value>(bytes) else {
            return fallback;
        };
        let Some(entries) = metadata.get("data").and_then(Value::as_array) else {
            return fallback;
        };
        let mut models = Vec::new();
        let mut found = false;
        for entry in entries {
            let Some(id) = entry.get("id").and_then(Value::as_str) else {
                return fallback;
            };
            if !selected.is_empty() && id == selected {
                found = true;
            }
            if models.len() < 100
                && !id.starts_with('@')
                && crate::model::model(id)
                && !models.iter().any(|m| m == id)
            {
                models.push(id.to_owned());
            }
        }
        let status = if found {
            "available"
        } else if selected.is_empty() || metadata.get("has_more") == Some(&Value::Bool(true)) {
            "reachable"
        } else {
            "missing"
        };
        Self {
            version: 1,
            models,
            status,
        }
    }
}

struct Endpoint {
    url: Url,
    auth: Option<HeaderValue>,
}
impl Endpoint {
    fn parse(raw: &str, key: Option<&str>) -> Option<Self> {
        let mut url = Url::parse(raw).ok()?;
        if !url.username().is_empty() || url.password().is_some() || url.fragment().is_some() {
            return None;
        }
        match (url.scheme(), url.host_str()?) {
            ("https", _) | ("http", "127.0.0.1" | "[::1]") => (),
            ("http", "localhost") => url.set_host(Some("127.0.0.1")).ok()?,
            _ => return None,
        }
        let auth = match key.filter(|s| !s.is_empty()) {
            Some(key) => {
                let mut header = HeaderValue::from_str(&format!("Bearer {key}")).ok()?;
                header.set_sensitive(true);
                Some(header)
            }
            None => None,
        };
        Some(Self { url, auth })
    }
}

// No Debug/Serialize on endpoint or credentials. Only a completed connection
// attempt updates reachability. Neither configuration nor a model implies access.
pub struct Provider {
    endpoint: Option<Endpoint>,
    configured: bool,
    stream: bool,
    reach: AtomicU8,
    max_tokens: u32,
    input_budget: Option<usize>,
}

impl Provider {
    pub fn new(url: Option<&str>, key: Option<&str>, stream: bool) -> Self {
        let url = url.filter(|s| !s.is_empty());
        Self {
            endpoint: Endpoint::parse(url.unwrap_or(DEFAULT), key),
            configured: url.is_some(),
            stream,
            reach: AtomicU8::new(UNKNOWN),
            max_tokens: 4096,
            input_budget: None,
        }
    }

    /// Match the host's SYNOD_CONTEXT_TOKENS hint. Smaller or absent values
    /// preserve the existing default output bound and UTF-16 history limit.
    pub fn with_context_tokens(mut self, tokens: u32) -> Self {
        if tokens >= 8192 {
            self.max_tokens = tokens.saturating_mul(15).div_ceil(100).min(4096);
            self.input_budget = Some((tokens - self.max_tokens) as usize);
        }
        self
    }

    pub(crate) fn input_budget(&self) -> Option<usize> {
        self.input_budget
    }

    pub fn from_env() -> Self {
        let url = env::var("SYNOD_CHAT_URL");
        let key = env::var("SYNOD_CHAT_KEY");
        let mut config = Self::new(
            url.as_deref().ok(),
            key.as_deref().ok(),
            env::var("SYNOD_CHAT_STREAM").as_deref() != Ok("0"),
        );
        if matches!(url, Err(env::VarError::NotUnicode(_)))
            || matches!(key, Err(env::VarError::NotUnicode(_)))
        {
            config.endpoint = None
        }
        if let Some(tokens) = env::var("SYNOD_CONTEXT_TOKENS")
            .ok()
            .and_then(|v| v.parse::<u32>().ok())
        {
            config = config.with_context_tokens(tokens);
        }
        config
    }

    // Project file sharing is limited to a standard, local model API. Do not
    // expose credentials, custom paths, or query parameters to the renderer.
    pub(crate) fn workflow_origin(&self) -> Option<String> {
        let url = &self.endpoint.as_ref()?.url;
        (matches!(url.host_str(), Some("127.0.0.1" | "[::1]"))
            && url.path() == "/v1/chat/completions"
            && url.query().is_none())
        .then(|| url.origin().ascii_serialization())
    }

    pub fn status(&self) -> ProviderStatus {
        ProviderStatus {
            configured: self.configured,
            valid: self.endpoint.is_some(),
            stream_requested: self.stream,
            reachability: match self.reach.load(Ordering::Relaxed) {
                REACHABLE => "reachable",
                UNREACHABLE => "unreachable",
                _ => "unknown",
            },
        }
    }
    pub(crate) fn client(&self, model: &str) -> Result<Client> {
        if self.endpoint.is_none() && !crate::codex::valid(model) {
            return Err(Error::ProviderConfiguration);
        }
        Client::builder()
            .no_proxy()
            .redirect(reqwest::redirect::Policy::none())
            .retry(reqwest::retry::never())
            .connect_timeout(Duration::from_secs(10))
            .build()
            .map_err(|_| Error::ProviderConfiguration)
    }

    // Only the server's configured origin is reachable. No browser URL,
    // query parameters, redirects, generation request or raw HTTP errors.
    pub(crate) async fn check(&self, selected: &str) -> ModelCheck {
        if selected == "@codex" || crate::codex::valid(selected) {
            return crate::codex::check(selected).await;
        }
        let (Some(endpoint), Ok(client)) = (&self.endpoint, self.client(selected)) else {
            return ModelCheck::only("configuration");
        };
        let mut url = endpoint.url.clone();
        url.set_query(None);
        let mut request = if let Some(prefix) = url
            .path()
            .trim_end_matches('/')
            .strip_suffix("/chat/completions")
        {
            url.set_path(&format!("{prefix}/models"));
            client.get(url)
        } else {
            // A custom completion URL has no defined model-list route.
            client.head(url)
        };
        if let Some(header) = &endpoint.auth {
            request = request.header(AUTHORIZATION, header);
        }
        let Ok(mut response) = request.timeout(Duration::from_secs(3)).send().await else {
            self.reach.store(UNREACHABLE, Ordering::Relaxed);
            return ModelCheck::only("unreachable");
        };
        self.reach.store(REACHABLE, Ordering::Relaxed);
        match response.status().as_u16() {
            200 => (),
            401 | 403 => return ModelCheck::only("authentication"),
            _ => return ModelCheck::only("reachable"),
        }
        let mut bytes = Vec::new();
        loop {
            let chunk = match response.chunk().await {
                Ok(Some(chunk)) => chunk,
                Ok(None) => break,
                Err(_) => return ModelCheck::only("reachable"),
            };
            if chunk.len() > 256 * 1024 - bytes.len() {
                return ModelCheck::only("reachable");
            }
            bytes.extend_from_slice(&chunk);
        }
        ModelCheck::from_metadata(&bytes, selected)
    }

    pub(crate) async fn generate(
        &self,
        client: Client,
        model: String,
        messages: Vec<PromptMessage>,
        mut emit: impl FnMut(&str),
    ) -> Result<Option<Usage>> {
        if crate::codex::valid(&model) {
            return crate::codex::generate(&model, messages, emit)
                .await
                .map(|()| None);
        }
        let endpoint = self.endpoint.as_ref().ok_or(Error::ProviderConfiguration)?;
        let mut request = client.post(endpoint.url.clone()).json(&json!({
            "model": model,
            "messages": messages,
            "stream": self.stream,
            "max_tokens": self.max_tokens
        }));
        if let Some(header) = &endpoint.auth {
            request = request.header(AUTHORIZATION, header)
        }
        let mut response = request.send().await.map_err(|err| {
            if err.is_connect() {
                self.reach.store(UNREACHABLE, Ordering::Relaxed);
                Error::ProviderUnavailable
            } else {
                self.reach.store(UNKNOWN, Ordering::Relaxed);
                Error::DeliveryUnknown
            }
        })?;
        self.reach.store(REACHABLE, Ordering::Relaxed);
        match response.status().as_u16() {
            200..=299 => (),
            401 | 403 => return Err(Error::ProviderAuthentication),
            429 => return Err(Error::ProviderRateLimited),
            500..=599 => return Err(Error::ProviderUnavailable),
            _ => return Err(Error::ProviderRejected),
        }
        if response
            .content_length()
            .is_some_and(|n| n > WIRE_LIMIT as u64)
        {
            return Err(Error::ResponseTooLarge);
        }
        let sse = response
            .headers()
            .get(CONTENT_TYPE)
            .and_then(|v| v.to_str().ok())
            .and_then(|v| v.split(';').next())
            .is_some_and(|v| v.trim().eq_ignore_ascii_case("text/event-stream"));
        let mut decoder = Decoder::default();
        let mut bytes = Vec::new();
        let mut start = 0;
        while let Some(chunk) = response.chunk().await.map_err(|_| Error::Interrupted)? {
            if chunk.len() > WIRE_LIMIT - bytes.len() {
                return Err(Error::ResponseTooLarge);
            }
            let old = bytes.len();
            bytes.extend_from_slice(&chunk);
            if sse {
                // Split on ASCII line endings before UTF-8 decoding. Scan each byte once.
                for (offset, byte) in chunk.iter().enumerate() {
                    if matches!(byte, b'\n' | b'\r') {
                        let end = old + offset;
                        if decoder.line(&bytes[start..end], &mut emit)? {
                            return decoder.finish();
                        }
                        start = end + 1;
                    }
                }
                tokio::task::yield_now().await;
            }
        }
        if sse {
            decoder.line(&bytes[start..], &mut emit)?;
        } else {
            decoder.payload(&bytes, false, &mut emit)?;
        }
        decoder.finish()
    }
}

#[cfg(test)]
mod discovery_tests {
    use super::*;

    #[test]
    fn metadata_is_bounded_and_never_proves_generation() {
        let catalog = br#"{"data":[{"id":"model:1"},{"id":"model:1"},{"id":"bad id"}]}"#;
        let result = ModelCheck::from_metadata(catalog, "model:1");
        assert_eq!(result.status, "available");
        assert_eq!(result.models, ["model:1"]);
        assert_eq!(
            ModelCheck::from_metadata(catalog, "Model:1").status,
            "missing"
        );
        for body in [
            b"garbage".as_slice(),
            br#"{"data":[{}]}"#,
            br#"{"data":[],"has_more":true}"#,
        ] {
            assert_eq!(ModelCheck::from_metadata(body, "x").status, "reachable");
        }
        let many = (0..125)
            .map(|i| json!({"id": format!("m{i}")}))
            .collect::<Vec<_>>();
        let result =
            ModelCheck::from_metadata(&serde_json::to_vec(&json!({"data":many})).unwrap(), "m124");
        assert_eq!(result.models.len(), 100);
        assert_eq!(result.status, "available");
    }

    #[tokio::test]
    async fn check_only_requests_metadata_on_configured_origin() {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        for (code, expected) in [
            (200, "available"),
            (302, "reachable"),
            (404, "reachable"),
            (401, "authentication"),
        ] {
            let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
            let url = format!(
                "http://{}/openai/v1/chat/completions?private=omit",
                listener.local_addr().unwrap()
            );
            let provider = Provider::new(Some(&url), Some("sentinel"), true);
            let task = tokio::spawn(async move {
                let (mut conn, _) = listener.accept().await.unwrap();
                let mut req = Vec::new();
                while !req.ends_with(b"\r\n\r\n") && req.len() < 4096 {
                    req.push(conn.read_u8().await.unwrap());
                }
                let req = String::from_utf8(req).unwrap().to_ascii_lowercase();
                assert!(req.starts_with("get /openai/v1/models http/1.1\r\n"));
                assert!(req.contains("authorization: bearer sentinel\r\n"));
                let body = r#"{"data":[{"id":"m"}]}"#;
                let response = format!(
                    "HTTP/1.1 {code} Test\r\nLocation: /other\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                    body.len()
                );
                conn.write_all(response.as_bytes()).await.unwrap();
            });
            let reply = provider.check("m").await;
            task.await.unwrap();
            assert_eq!(reply.status, expected);
            assert!(!serde_json::to_string(&reply).unwrap().contains("sentinel"));
        }
        assert_eq!(
            Provider::new(Some("invalid"), None, true)
                .check("x")
                .await
                .status,
            "configuration"
        );
    }
}

#[derive(Default)]
struct Decoder {
    lines: usize,
    units: usize,
    nonblank: bool,
    finished: bool,
    usage: Option<Usage>,
}
impl Decoder {
    fn finish(&self) -> Result<Option<Usage>> {
        if !self.finished {
            return Err(Error::Interrupted);
        }
        if !self.nonblank {
            return Err(Error::InvalidResponse);
        }
        Ok(self.usage)
    }

    fn line(&mut self, bytes: &[u8], emit: &mut impl FnMut(&str)) -> Result<bool> {
        let line = std::str::from_utf8(bytes).map_err(|_| Error::InvalidResponse)?;
        let Some(data) = line.strip_prefix("data:") else {
            return Ok(false);
        };
        self.lines += 1;
        if self.lines > 32768 {
            return Err(Error::ResponseTooLarge);
        }
        let data = data.trim();
        if data == "[DONE]" {
            self.finished = true;
            return Ok(true);
        }
        if !data.is_empty() {
            self.payload(data.as_bytes(), true, emit)?
        }
        Ok(false)
    }

    fn payload(&mut self, bytes: &[u8], stream: bool, emit: &mut impl FnMut(&str)) -> Result<()> {
        let root: Value = serde_json::from_slice(bytes).map_err(|_| Error::InvalidResponse)?;
        if !root["error"].is_null() {
            return Err(Error::ProviderRejected);
        }
        let choices = root["choices"].as_array().ok_or(Error::InvalidResponse)?;
        if let Some(usage) = Usage::parse(&root["usage"]) {
            self.usage = Some(usage);
        }
        if stream && choices.is_empty() && root["usage"].is_object() {
            return Ok(());
        }
        if self.finished || choices.len() != 1 {
            return Err(Error::InvalidResponse);
        }
        let choice = &choices[0];
        for part in [&choice["delta"], &choice["message"]] {
            if !part["tool_calls"].is_null() || !part["function_call"].is_null() {
                return Err(Error::UnsupportedTool);
            }
        }
        let part = if stream && !choice["delta"].is_null() {
            &choice["delta"]
        } else {
            &choice["message"]
        };
        if !part.is_object() || (!part["role"].is_null() && part["role"] != "assistant") {
            return Err(Error::InvalidResponse);
        }
        let content = match &part["content"] {
            Value::String(s) => s.as_str(),
            Value::Null if stream => "",
            _ => return Err(Error::InvalidResponse),
        };
        if content.contains('\0') {
            return Err(Error::InvalidResponse);
        }
        self.units += units(content);
        if self.units > MAX_REPLY {
            return Err(Error::ResponseTooLarge);
        }
        if !content.is_empty() {
            self.nonblank |= !content.trim().is_empty();
            emit(content);
        }
        match &choice["finish_reason"] {
            Value::Null => self.finished = !stream,
            reason if reason == "stop" => self.finished = true,
            reason if reason == "tool_calls" || reason == "function_call" => {
                return Err(Error::UnsupportedTool);
            }
            _ => return Err(Error::Interrupted),
        }
        Ok(())
    }
}
