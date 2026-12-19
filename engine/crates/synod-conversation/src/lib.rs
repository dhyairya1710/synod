//! Persistent, cancellable conversations with an OpenAI-compatible HTTP provider.
mod codex;
pub use codex::{executable as codex_executable, valid as codex_model};
mod model;
mod provider;
mod service;
mod store;

pub use model::{Conversation, Error, Event, Message, Result, Role, Status, Submission, Summary};
pub use provider::{ModelCheck, Provider, ProviderStatus, Usage};
pub use service::{Feed, Service};
pub use store::profile_root;
pub use uuid::Uuid;
