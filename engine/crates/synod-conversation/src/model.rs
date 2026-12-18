use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use std::collections::HashSet;
use uuid::Uuid;

pub(crate) const MAX_REPLY: usize = 500_000;
const DEFAULT_TITLE: &str = "New conversation";

#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Error {
    InvalidInput,
    UnsupportedModel,
    ConversationFull,
    NotFound,
    Storage,
    StoreBusy,
    CorruptRecord,
    RequestConflict,
    GenerationBusy,
    GenerationMismatch,
    Capacity,
    ShuttingDown,
    ProviderConfiguration,
    ProviderAuthentication,
    ProviderRateLimited,
    ProviderUnavailable,
    ProviderRejected,
    DeliveryUnknown,
    Interrupted,
    InvalidResponse,
    ResponseTooLarge,
    UnsupportedTool,
}
pub type Result<T> = std::result::Result<T, Error>;

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Summary {
    pub id: Uuid,
    pub title: String,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub workspace: Option<String>,
}

#[derive(Clone, Copy, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum Role {
    User,
    Assistant,
}
#[derive(Clone, Copy, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum Status {
    Complete,
    Streaming,
    Stopped,
    Error,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Message {
    pub id: Uuid,
    pub conversation_id: Uuid,
    pub role: Role,
    pub content: String,
    pub status: Status,
    pub created_at: DateTime<Utc>,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Submission {
    pub content: String,
    pub model: String,
    pub request_id: String,
}

#[derive(Serialize)]
pub struct Conversation {
    #[serde(flatten)]
    pub summary: Summary,
    pub messages: Vec<Message>,
}

#[derive(Clone, Serialize)]
#[serde(
    tag = "type",
    rename_all = "lowercase",
    rename_all_fields = "camelCase"
)]
pub enum Event {
    Message {
        message: Message,
    },
    Delta {
        conversation_id: Uuid,
        message_id: Uuid,
        text: String,
    },
    Error {
        conversation_id: Uuid,
        message_id: Uuid,
        code: Error,
        message: &'static str,
    },
}

impl Event {
    pub(crate) fn failure(id: Uuid, message_id: Uuid, code: Error) -> Self {
        let message = match code {
            Error::DeliveryUnknown | Error::Interrupted => {
                "The model request may have reached the provider. Check the saved reply before sending again."
            }
            Error::Storage => "Could not save the response. Check local storage.",
            Error::ProviderAuthentication => "The provider rejected authentication.",
            Error::ProviderRateLimited => "The provider rate limit was reached.",
            Error::ProviderUnavailable => "The model server is unavailable.",
            _ => "The model could not complete this reply.",
        };
        Self::Error {
            conversation_id: id,
            message_id,
            code,
            message,
        }
    }
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Request {
    pub key: String,
    pub model: String,
    pub error: Option<Error>,
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Record {
    pub version: u8,
    pub summary: Summary,
    pub messages: Vec<Message>,
    pub requests: Vec<Request>,
}

pub(crate) fn units(s: &str) -> usize {
    s.encode_utf16().count()
}
fn valid(s: &str, max: usize) -> bool {
    !s.trim().is_empty() && !s.contains('\0') && units(s) <= max
}

pub(crate) fn clean(s: String, max: usize) -> Result<String> {
    valid(&s, max)
        .then(|| s.trim().to_owned())
        .ok_or(Error::InvalidInput)
}
fn request_id(s: &str) -> bool {
    (1..=128).contains(&s.len())
        && s.bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"_.:-".contains(&b))
}
pub(crate) fn model(s: &str) -> bool {
    if crate::codex::valid(s) {
        return true;
    }
    (1..=120).contains(&s.len())
        && (s.as_bytes()[0].is_ascii_alphanumeric() || s.starts_with('_'))
        && s.bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"_./:@-".contains(&b))
        && !matches!(
            s,
            "manual"
                | "manual_handoff"
                | "browser_handoff"
                | "clipboard"
                | "codex_cli"
                | "claude_cli"
                | "local"
        )
}
impl Submission {
    pub(crate) fn validate(&mut self) -> Result<()> {
        if !valid(&self.content, 65_536)
            || !request_id(&self.request_id)
            || !valid(&self.model, 120)
        {
            return Err(Error::InvalidInput);
        }
        self.model = self.model.trim().to_owned();
        if !model(&self.model) {
            return Err(Error::UnsupportedModel);
        }
        Ok(())
    }
}

fn title(content: &str) -> String {
    let text = content.split_whitespace().collect::<Vec<_>>().join(" ");
    if units(&text) <= 60 {
        return text;
    }
    let prefix: String = text.chars().take(59).collect();
    let cut = prefix
        .rsplit_once(' ')
        .map(|(s, _)| s)
        .filter(|s| units(s) >= 20)
        .unwrap_or(&prefix);
    format!("{}…", cut.trim_end())
}

impl Record {
    pub fn new(workspace: Option<String>) -> Result<Self> {
        let now = Utc::now();
        Ok(Self {
            version: 1,
            summary: Summary {
                id: Uuid::new_v4(),
                title: DEFAULT_TITLE.into(),
                created_at: now,
                updated_at: now,
                workspace: workspace.map(|s| clean(s, 4096)).transpose()?,
            },
            messages: vec![],
            requests: vec![],
        })
    }

    pub fn check(&self, id: Uuid) -> bool {
        let mut ids = HashSet::new();
        let mut keys = HashSet::new();
        self.version == 1
            && self.summary.id == id
            && valid(&self.summary.title, 120)
            && self
                .summary
                .workspace
                .as_ref()
                .is_none_or(|s| valid(s, 4096))
            && self.requests.len() <= 500
            && self.messages.len() == 2 * self.requests.len()
            && self
                .messages
                .iter()
                .map(|m| units(&m.content))
                .sum::<usize>()
                <= 2_000_000
            && self
                .messages
                .iter()
                .all(|m| m.conversation_id == id && ids.insert(m.id))
            && self
                .requests
                .iter()
                .zip(self.messages.as_chunks::<2>().0)
                .enumerate()
                .all(|(i, (req, [user, reply]))| {
                    keys.insert(&req.key)
                        && request_id(&req.key)
                        && model(&req.model)
                        && user.role == Role::User
                        && user.status == Status::Complete
                        && valid(&user.content, 65_536)
                        && reply.role == Role::Assistant
                        && !reply.content.contains('\0')
                        && units(&reply.content) <= MAX_REPLY
                        && (reply.status != Status::Complete || !reply.content.trim().is_empty())
                        && (reply.status != Status::Streaming || i + 1 == self.requests.len())
                        && (reply.status == Status::Error) == req.error.is_some()
                })
    }

    pub fn admit(&mut self, input: Submission) -> Result<()> {
        if self.requests.len() >= 500
            || self
                .messages
                .iter()
                .map(|m| units(&m.content))
                .sum::<usize>()
                + units(&input.content)
                + MAX_REPLY
                > 2_000_000
        {
            return Err(Error::ConversationFull);
        }
        if self.messages.is_empty() && self.summary.title == DEFAULT_TITLE {
            self.summary.title = title(&input.content)
        }
        let user = Message {
            id: Uuid::new_v4(),
            conversation_id: self.summary.id,
            role: Role::User,
            content: input.content,
            status: Status::Complete,
            created_at: Utc::now(),
        };
        let reply = Message {
            id: Uuid::new_v4(),
            conversation_id: self.summary.id,
            role: Role::Assistant,
            content: String::new(),
            status: Status::Streaming,
            created_at: Utc::now(),
        };
        self.summary.updated_at = reply.created_at;
        self.messages.extend([user, reply]);
        self.requests.push(Request {
            key: input.request_id,
            model: input.model,
            error: None,
        });
        Ok(())
    }
    pub fn public(self) -> Conversation {
        Conversation {
            summary: self.summary,
            messages: self.messages,
        }
    }
}

#[derive(Serialize)]
pub(crate) struct PromptMessage {
    pub role: &'static str,
    pub content: String,
}

// Approximate the text in UTF-8 with room for role and message framing.
// The actual tokenizer and any hidden template are provider-specific.
fn estimated_tokens(content: &str) -> usize {
    content.len().div_ceil(3) + 8
}

pub(crate) fn prompt(
    previous: &[Message],
    newest: &str,
    input_tokens: Option<usize>,
) -> Result<Vec<PromptMessage>> {
    let system = include_str!("system.txt").replace("\r\n", "\n");
    // The output reservation is already removed from input_tokens. Preserve the
    // existing content limit too, including when there is no model window hint.
    let mut tokens_left = input_tokens
        .unwrap_or(usize::MAX)
        .checked_sub(estimated_tokens(&system) + estimated_tokens(newest))
        .ok_or(Error::InvalidInput)?;
    let mut units_left = 96_000usize
        .checked_sub(units(&system) + units(newest))
        .ok_or(Error::InvalidInput)?;
    let mut history = Vec::new();
    for pair in previous.as_chunks::<2>().0.iter().rev() {
        if pair.iter().any(|m| m.status != Status::Complete) {
            continue;
        }
        let size = pair.iter().map(|m| units(&m.content)).sum::<usize>();
        let tokens = pair
            .iter()
            .map(|m| estimated_tokens(&m.content))
            .sum::<usize>();
        if size > units_left || tokens > tokens_left {
            break;
        }
        units_left -= size;
        tokens_left -= tokens;
        for m in pair.iter().rev() {
            history.push(PromptMessage {
                role: if m.role == Role::User {
                    "user"
                } else {
                    "assistant"
                },
                content: m.content.clone(),
            });
        }
    }
    history.push(PromptMessage {
        role: "system",
        content: system,
    });
    history.reverse();
    history.push(PromptMessage {
        role: "user",
        content: newest.to_owned(),
    });
    Ok(history)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn bounds_whole_exchanges_by_utf16_and_skips_partial_turns() {
        let mut r = Record::new(None).unwrap();
        for i in 0..6 {
            r.admit(Submission {
                content: format!("prompt{i}"),
                model: "chat".into(),
                request_id: i.to_string(),
            })
            .unwrap();
            let reply = r.messages.last_mut().unwrap();
            reply.content = "🍎".repeat(15_000);
            reply.status = if i == 3 {
                Status::Stopped
            } else {
                Status::Complete
            };
        }
        let history = prompt(&r.messages[..10], &r.messages[10].content, None).unwrap();
        assert_eq!(history.len(), 8);
        assert_eq!(history[0].role, "system");
        assert_eq!(history[1].content, "prompt1");
        assert_eq!(history[3].content, "prompt2");
        assert_eq!(history[5].content, "prompt4");
        assert_eq!(history[7].content, "prompt5");
        assert!(history.iter().map(|m| units(&m.content)).sum::<usize>() <= 96_000);
    }
    #[test]
    fn window_reserves_system_and_latest_input_before_whole_exchanges() {
        let mut r = Record::new(None).unwrap();
        for (key, question, answer) in [
            ("1", "earliest", "skip"),
            ("2", "small", "🌿"),
            ("3", "bad", "stopped"),
        ] {
            r.admit(Submission {
                content: question.into(),
                model: "chat".into(),
                request_id: key.into(),
            })
            .unwrap();
            let reply = r.messages.last_mut().unwrap();
            reply.content = answer.into();
            reply.status = if key == "3" {
                Status::Stopped
            } else {
                Status::Complete
            };
        }
        let latest = "  new message 🌐\n";
        let system = include_str!("system.txt").replace("\r\n", "\n");
        let required = estimated_tokens(&system) + estimated_tokens(latest);
        let with_pair = required + estimated_tokens("small") + estimated_tokens("🌿");
        let messages = prompt(&r.messages, latest, Some(with_pair)).unwrap();
        assert_eq!(
            messages
                .iter()
                .map(|m| m.content.as_str())
                .collect::<Vec<_>>(),
            [system.as_str(), "small", "🌿", latest]
        );
        let messages = prompt(&r.messages, latest, Some(with_pair - 1)).unwrap();
        assert_eq!(messages.len(), 2);
        assert_eq!(messages.last().unwrap().content, latest);
        assert!(prompt(&r.messages, latest, Some(required)).is_ok());
        assert!(matches!(
            prompt(&r.messages, latest, Some(required - 1)),
            Err(Error::InvalidInput)
        ));
    }
    #[test]
    fn validates_bounds_and_unicode_titles() {
        assert!(valid(&"😊".repeat(32_768), 65_536));
        assert!(!valid(&"😊".repeat(32_769), 65_536));
        assert!(!request_id("bad key"));
        assert!(title(&"🍎".repeat(100)).ends_with('…'));
        assert!(clean("   ".into(), 120).is_err());
        assert!(Record::new(Some("a\0b".into())).is_err());
    }
}
