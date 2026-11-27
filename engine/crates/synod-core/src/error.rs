use thiserror::Error;

/// Result alias for `synod-core` operations.
pub type Result<T> = std::result::Result<T, SynodError>;

/// Typed errors produced by the SYNOD workflow engine and SQLite store.
#[derive(Debug, Error)]
pub enum SynodError {
    #[error("workflow must contain at least one step")]
    EmptyWorkflow,

    #[error("max_concurrency must be at least 1, got {0}")]
    InvalidConcurrency(usize),

    #[error("duplicate step id '{0}'")]
    DuplicateStepId(String),

    #[error("step '{step_id}' depends on unknown step '{dep_id}'")]
    MissingDependency { step_id: String, dep_id: String },

    #[error("step '{0}' cannot depend on itself")]
    SelfDependency(String),

    #[error("cycle detected in workflow DAG: {0:?}")]
    CycleDetected(Vec<String>),

    #[error("step '{0}' not found")]
    StepNotFound(String),

    #[error("workflow run '{0}' not found")]
    RunNotFound(String),

    #[error("invalid transition on step '{step_id}' from {from} during '{action}'")]
    InvalidTransition {
        step_id: String,
        from: String,
        action: String,
    },

    #[error("concurrency limit reached ({running}/{max} steps running)")]
    ConcurrencyLimitReached { running: usize, max: usize },

    #[error("step '{step_id}' has unapproved dependencies: {pending_deps:?}")]
    UnmetDependencies {
        step_id: String,
        pending_deps: Vec<String>,
    },

    #[error("step '{step_id}' requires deterministic verification before approval")]
    VerifierRequired { step_id: String },

    #[error("step '{step_id}' failed verification: {reason}")]
    VerificationFailed { step_id: String, reason: String },

    #[error(
        "circuit breaker tripped for step '{step_id}': reached max_retries ({attempts}/{max_retries})"
    )]
    MaxRetriesReached {
        step_id: String,
        attempts: u32,
        max_retries: u32,
    },

    #[error("active steps are still running: {0:?}")]
    ActiveStepsRunning(Vec<String>),

    #[error("sqlite storage error: {0}")]
    Storage(#[from] rusqlite::Error),

    #[error("serialization error: {0}")]
    Serialization(#[from] serde_json::Error),

    #[error("i/o error: {0}")]
    Io(#[from] std::io::Error),

    #[error("corrupted or invalid stored data: {0}")]
    InvalidData(String),
}
