//! Persistent, cancellable conversations with an OpenAI-compatible HTTP provider.
mod model;
mod provider;
mod service;
mod store;

pub use model::{Conversation, Error, Event, Message, Result, Role, Status, Submission, Summary};
pub use provider::{Provider, ProviderStatus};
pub use service::{Feed, Service};
pub use uuid::Uuid;
