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

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProviderStatus {
    pub configured: bool,
    pub valid: bool,
    pub stream_requested: bool,
    pub reachability: &'static str,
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
        }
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
            .filter(|t| *t >= 8192)
        {
            config.max_tokens = (tokens.saturating_mul(15)).div_ceil(100).min(4096);
        }
        config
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
    pub(crate) fn client(&self) -> Result<Client> {
        if self.endpoint.is_none() {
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

    pub(crate) async fn generate(
        &self,
        client: Client,
        model: String,
        messages: Vec<PromptMessage>,
        mut emit: impl FnMut(&str),
    ) -> Result<()> {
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

#[derive(Default)]
struct Decoder {
    lines: usize,
    units: usize,
    nonblank: bool,
    finished: bool,
}
impl Decoder {
    fn finish(&self) -> Result<()> {
        if !self.finished {
            return Err(Error::Interrupted);
        }
        if !self.nonblank {
            return Err(Error::InvalidResponse);
        }
        Ok(())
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
