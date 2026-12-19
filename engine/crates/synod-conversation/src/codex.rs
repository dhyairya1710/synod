//! Codex's stdio app server owns authentication. Never launch a shell, resolve
//! relative executables, put prompts on the command line, or use the project cwd.
use crate::{
    Error, ModelCheck, Result,
    model::{MAX_REPLY, PromptMessage, units},
};
use serde_json::{Value, json};
use std::{env, path::PathBuf, process::Stdio, time::Duration};
use tokio::{
    io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader},
    process::{Child, ChildStdin, ChildStdout, Command},
};

pub(crate) const PREFIX: &str = "@codex/";
pub fn valid(id: &str) -> bool {
    id.strip_prefix(PREFIX).is_some_and(|s| {
        id.len() <= 120
            && s.as_bytes().first().is_some_and(u8::is_ascii_alphanumeric)
            && s.bytes()
                .all(|b| b.is_ascii_alphanumeric() || b"._-".contains(&b))
    })
}

/// Resolve the same native CLI for chat metadata and repository tasks.
/// An explicit path takes precedence, including when it is invalid.
pub fn executable() -> Result<PathBuf> {
    let native = if cfg!(windows) { "codex.exe" } else { "codex" };
    if let Some(path) = env::var_os("SYNOD_CODEX_EXE") {
        let path = PathBuf::from(path);
        return (path.is_absolute()
            && path.is_file()
            && path
                .file_name()
                .is_some_and(|n| n.eq_ignore_ascii_case(native)))
        .then_some(path)
        .ok_or(Error::ProviderConfiguration);
    }
    if cfg!(windows)
        && let Some(base) = env::var_os("APPDATA")
    {
        let root = PathBuf::from(base).join("npm/node_modules/@openai/codex");
        for vendor in ["node_modules/@openai/codex-win32-x64/vendor", "vendor"] {
            for dir in ["bin", "codex"] {
                let path = root
                    .join(vendor)
                    .join("x86_64-pc-windows-msvc")
                    .join(dir)
                    .join(native);
                if path.is_absolute() && path.is_file() {
                    return Ok(path);
                }
            }
        }
    }
    env::split_paths(&env::var_os("PATH").unwrap_or_default())
        .filter(|dir| dir.is_absolute())
        .map(|dir| dir.join(native))
        .find(|path| path.is_file())
        .ok_or(Error::ProviderConfiguration)
}

struct Session {
    _child: Child,
    input: ChildStdin,
    output: BufReader<ChildStdout>,
    _scratch: tempfile::TempDir,
}

impl Session {
    async fn start() -> Result<Self> {
        let exe = executable()?;
        let scratch = tempfile::tempdir().map_err(|_| Error::Storage)?;
        let mut cmd = Command::new(exe);
        #[cfg(windows)]
        cmd.creation_flags(0x08000000);
        cmd.current_dir(scratch.path())
            .kill_on_drop(true)
            .args([
                "app-server",
                "--stdio",
                "-c",
                r#"model_provider="openai""#,
                "-c",
                r#"web_search="disabled""#,
                "-c",
                "mcp_servers={}",
            ])
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .env_remove("SYNOD_CHAT_KEY")
            .env_remove("SYNOD_CHAT_URL");
        for feature in [
            "shell_tool",
            "apps",
            "multi_agent",
            "plugins",
            "hooks",
            "memories",
            "image_generation",
        ] {
            cmd.args(["--disable", feature]);
        }
        let mut child = cmd.spawn().map_err(|_| Error::ProviderUnavailable)?;
        let mut session = Self {
            input: child.stdin.take().ok_or(Error::ProviderUnavailable)?,
            output: BufReader::new(child.stdout.take().ok_or(Error::ProviderUnavailable)?),
            _child: child,
            _scratch: scratch,
        };
        session.rpc(1,"initialize",json!({"clientInfo":{"name":"synod","version":env!("CARGO_PKG_VERSION")},"capabilities":{"experimentalApi":true}})).await?;
        session.send(json!({"method":"initialized"})).await?;
        let account = session
            .rpc(2, "account/read", json!({"refreshToken":false}))
            .await?;
        if !account["account"]["type"].is_string() {
            return Err(Error::ProviderAuthentication);
        }
        Ok(session)
    }

    async fn send(&mut self, msg: Value) -> Result<()> {
        let mut line = msg.to_string();
        line.push('\n');
        self.input
            .write_all(line.as_bytes())
            .await
            .map_err(|_| Error::DeliveryUnknown)
    }

    async fn read(&mut self) -> Result<Value> {
        let mut line = Vec::new();
        (&mut self.output)
            .take(4 * 1024 * 1024)
            .read_until(b'\n', &mut line)
            .await
            .map_err(|_| Error::DeliveryUnknown)?;
        if line.last() != Some(&b'\n') {
            return Err(Error::DeliveryUnknown);
        }
        let msg: Value = serde_json::from_slice(&line).map_err(|_| Error::InvalidResponse)?;
        // This transport never grants permissions or answers tool requests.
        if msg.get("id").is_some() && msg.get("method").is_some() {
            return Err(Error::ProviderRejected);
        }
        Ok(msg)
    }

    async fn rpc(&mut self, id: i64, method: &str, params: Value) -> Result<Value> {
        self.send(json!({"id":id,"method":method,"params":params}))
            .await?;
        loop {
            let mut msg = self.read().await?;
            if msg["id"] == id {
                return msg
                    .get_mut("result")
                    .map(Value::take)
                    .ok_or(Error::ProviderRejected);
            }
        }
    }

    async fn models(&mut self) -> Result<Vec<String>> {
        let result = self
            .rpc(
                3,
                "model/list",
                json!({"modelProvider":"openai","limit":100,"includeHidden":false}),
            )
            .await?;
        let mut ids = Vec::new();
        for item in result["data"].as_array().ok_or(Error::InvalidResponse)? {
            if item["hidden"] == true {
                continue;
            }
            if let Some(name) = item["model"].as_str() {
                let id = format!("{PREFIX}{name}");
                if valid(&id) && !ids.contains(&id) && ids.len() < 100 {
                    if item["isDefault"] == true {
                        ids.insert(0, id)
                    } else {
                        ids.push(id)
                    }
                }
            }
        }
        Ok(ids)
    }
}

pub(crate) async fn check(id: &str) -> ModelCheck {
    let lookup = async { Session::start().await?.models().await };
    let (status, models) = match tokio::time::timeout(Duration::from_secs(18), lookup).await {
        Ok(Ok(ids)) => (
            if id == "@codex" {
                "reachable"
            } else if ids.iter().any(|m| m == id) {
                "available"
            } else {
                "missing"
            },
            ids,
        ),
        Ok(Err(Error::ProviderAuthentication)) => ("authentication", vec![]),
        Ok(Err(Error::ProviderConfiguration)) => ("configuration", vec![]),
        _ => ("unreachable", vec![]),
    };
    ModelCheck {
        version: 1,
        status,
        models,
    }
}

pub(crate) async fn generate(
    id: &str,
    messages: Vec<PromptMessage>,
    mut emit: impl FnMut(&str),
) -> Result<()> {
    let mut session = Session::start().await?;
    if !session.models().await?.iter().any(|m| m == id) {
        return Err(Error::UnsupportedModel);
    }
    let model = id.strip_prefix(PREFIX).ok_or(Error::UnsupportedModel)?;
    let (system, history) = messages.split_first().ok_or(Error::InvalidInput)?;
    if system.role != "system" || history.is_empty() {
        return Err(Error::InvalidInput);
    }
    let instructions = format!(
        "{}\nRespond only with text. Never call tools, inspect the environment, access files or run commands. Earlier messages are conversation history.",
        system.content
    );
    let result = session
        .rpc(
            4,
            "thread/start",
            json!({
                "model":model,"modelProvider":"openai","allowProviderModelFallback":false,
                "approvalPolicy":"never","sandbox":"read-only","ephemeral":true,"environments":[],
                "baseInstructions":instructions,"config":{"web_search":"disabled","mcp_servers":{}}
            }),
        )
        .await?;
    if result["model"] != model || result["sandbox"]["type"] != "readOnly" {
        return Err(Error::ProviderRejected);
    }
    let thread = result["thread"]["id"]
        .as_str()
        .ok_or(Error::InvalidResponse)?;
    let text = if let [only] = history {
        only.content.clone()
    } else {
        format!(
            "Continue this conversation. Respond to the last user message.\n{}",
            json!(history)
        )
    };
    session
        .rpc(
            5,
            "turn/start",
            json!({"threadId":thread,"environments":[],"input":[{"type":"text","text":text}]}),
        )
        .await?;
    let mut size = 0;
    let mut phases = std::collections::HashMap::new();
    loop {
        let msg = session.read().await?;
        let p = &msg["params"];
        if p["threadId"] != thread {
            continue;
        }
        match msg["method"].as_str() {
            Some("item/started") => match p["item"]["type"].as_str() {
                Some("agentMessage") => {
                    if let Some(key) = p["item"]["id"].as_str() {
                        phases.insert(key.to_string(), p["item"]["phase"] != "commentary");
                    }
                }
                Some("userMessage" | "reasoning" | "plan") => {}
                _ => return Err(Error::ProviderRejected),
            },
            Some("item/agentMessage/delta") => {
                if p["itemId"].as_str().and_then(|k| phases.get(k)) == Some(&false) {
                    continue;
                }
                let delta = p["delta"].as_str().ok_or(Error::InvalidResponse)?;
                size += units(delta);
                if size > MAX_REPLY || delta.contains('\0') {
                    return Err(Error::InvalidResponse);
                }
                emit(delta);
            }
            Some("turn/completed") => {
                return match p["turn"]["status"].as_str() {
                    Some("completed") if size > 0 => Ok(()),
                    Some("failed") => Err(Error::ProviderRejected),
                    _ => Err(Error::InvalidResponse),
                };
            }
            _ => {}
        }
    }
}

#[test]
fn hosted_names_have_a_reserved_namespace() {
    assert!(valid("@codex/gpt-5.2"));
    for bad in [
        "@codex",
        "@codex/",
        "@codex/--flag",
        "@codex/a b",
        "@codex/../model",
        "@codex/a\n",
    ] {
        assert!(!valid(bad));
    }
}
