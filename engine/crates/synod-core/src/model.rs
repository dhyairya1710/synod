use std::fmt;

use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use uuid::Uuid;

/// Role contract assigned to a step or bot turn.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", content = "name", rename_all = "snake_case")]
pub enum RoleKind {
    Boss,
    Planner,
    Implementer,
    UiBot,
    Verifier,
    Custom(String),
}

impl RoleKind {
    /// Returns true when the role should be sandboxed read-only.
    pub fn is_read_only(&self) -> bool {
        matches!(self, Self::Boss | Self::Planner | Self::Verifier)
    }

    /// Returns true when the role is allowed to mutate workspace files.
    pub fn is_write_capable(&self) -> bool {
        !self.is_read_only()
    }

    pub fn label(&self) -> &str {
        match self {
            Self::Boss => "boss",
            Self::Planner => "planner",
            Self::Implementer => "implementer",
            Self::UiBot => "ui_bot",
            Self::Verifier => "verifier",
            Self::Custom(name) => name.as_str(),
        }
    }
}

impl fmt::Display for RoleKind {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(self.label())
    }
}

/// Execution backend used to run a bot turn.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum RunnerKind {
    CodexCli,
    ClaudeCli,
    ManualHandoff,
}

impl fmt::Display for RunnerKind {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::CodexCli => f.write_str("codex_cli"),
            Self::ClaudeCli => f.write_str("claude_cli"),
            Self::ManualHandoff => f.write_str("manual_handoff"),
        }
    }
}

/// Lifecycle state of a step inside the workflow DAG.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "state", content = "reason", rename_all = "snake_case")]
pub enum StepStatus {
    Pending,
    Ready,
    Running,
    #[serde(alias = "awaiting_verification")]
    NeedsVerification,
    NeedsApproval,
    Approved,
    Stale,
    Blocked(String),
    Failed(String),
}

impl StepStatus {
    pub fn is_approved(&self) -> bool {
        matches!(self, Self::Approved)
    }

    pub fn is_running(&self) -> bool {
        matches!(self, Self::Running)
    }

    pub fn is_blocked(&self) -> bool {
        matches!(self, Self::Blocked(_))
    }

    pub fn is_stale(&self) -> bool {
        matches!(self, Self::Stale)
    }

    pub fn needs_approval(&self) -> bool {
        matches!(self, Self::NeedsApproval)
    }

    pub fn needs_verification(&self) -> bool {
        matches!(self, Self::NeedsVerification)
    }
}

impl fmt::Display for StepStatus {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Pending => f.write_str("pending"),
            Self::Ready => f.write_str("ready"),
            Self::Running => f.write_str("running"),
            Self::NeedsVerification => f.write_str("needs_verification"),
            Self::NeedsApproval => f.write_str("needs_approval"),
            Self::Approved => f.write_str("approved"),
            Self::Stale => f.write_str("stale"),
            Self::Blocked(reason) => write!(f, "blocked({reason})"),
            Self::Failed(reason) => write!(f, "failed({reason})"),
        }
    }
}

/// Deterministic + reviewer verification result for a step.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct VerifierReport {
    pub command: Option<String>,
    pub exit_code: Option<i32>,
    pub log: String,
    pub llm_verdict_passed: bool,
    pub notes: String,
}

impl VerifierReport {
    /// Returns true only when both the deterministic exit code (if present) is 0
    /// and the verifier review passed. Never trusts an LLM over a failing exit code.
    pub fn passed(&self) -> bool {
        let shell_ok = self.exit_code.is_none_or(|code| code == 0);
        shell_ok && self.llm_verdict_passed
    }

    pub fn failure_summary(&self) -> String {
        match self.exit_code {
            Some(code) if code != 0 => {
                let cmd = self.command.as_deref().unwrap_or("verify command");
                format!("deterministic check `{cmd}` exited with status {code}")
            }
            _ if !self.llm_verdict_passed => {
                if self.notes.trim().is_empty() {
                    "verifier rejected changes".to_string()
                } else {
                    self.notes.clone()
                }
            }
            _ => "verification failed".to_string(),
        }
    }

    pub fn formatted_log(&self) -> String {
        let mut parts = Vec::new();
        if let Some(cmd) = &self.command {
            parts.push(format!("Command: {cmd}"));
        }
        if let Some(code) = self.exit_code {
            parts.push(format!("Exit Code: {code}"));
        }
        if !self.log.trim().is_empty() {
            parts.push(format!("Output:\n{}", self.log.trim_end()));
        }
        if !self.notes.trim().is_empty() {
            parts.push(format!("Reviewer Notes:\n{}", self.notes.trim_end()));
        }
        parts.join("\n")
    }
}

/// Single DAG node representing a role-bound step in a workflow.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct StepNode {
    pub id: String,
    pub title: String,
    pub role: RoleKind,
    pub runner: RunnerKind,
    pub model_override: Option<String>,
    pub instructions: String,
    pub depends_on: Vec<String>,
    pub status: StepStatus,
    pub revision: u32,
    pub retry_count: u32,
    pub max_retries: u32,
    pub verify_command: Option<String>,
    pub requires_verification: bool,
    pub session_id: Option<String>,
    pub last_snapshot: Option<String>,
    pub last_output: Option<String>,
    pub last_diff: Option<String>,
    pub last_verifier_log: Option<String>,
    pub last_verifier_exit_code: Option<i32>,
    pub pending_directive: Option<String>,
}

impl StepNode {
    /// Creates a new step with safe defaults.
    pub fn new(
        id: impl Into<String>,
        title: impl Into<String>,
        role: RoleKind,
        runner: RunnerKind,
        instructions: impl Into<String>,
    ) -> Self {
        let requires_verification = role.is_write_capable();
        Self {
            id: id.into(),
            title: title.into(),
            role,
            runner,
            model_override: None,
            instructions: instructions.into(),
            depends_on: Vec::new(),
            status: StepStatus::Pending,
            revision: 1,
            retry_count: 0,
            max_retries: 2,
            verify_command: None,
            requires_verification,
            session_id: None,
            last_snapshot: None,
            last_output: None,
            last_diff: None,
            last_verifier_log: None,
            last_verifier_exit_code: None,
            pending_directive: None,
        }
    }

    pub fn with_depends_on(mut self, deps: impl IntoIterator<Item = impl Into<String>>) -> Self {
        self.depends_on = deps.into_iter().map(Into::into).collect();
        self
    }

    pub fn with_model(mut self, model: impl Into<String>) -> Self {
        self.model_override = Some(model.into());
        self
    }

    pub fn with_max_retries(mut self, max_retries: u32) -> Self {
        self.max_retries = max_retries;
        self
    }

    pub fn with_verify_command(mut self, cmd: impl Into<String>) -> Self {
        self.verify_command = Some(cmd.into());
        self.requires_verification = true;
        self
    }

    pub fn with_requires_verification(mut self, required: bool) -> Self {
        self.requires_verification = required;
        self
    }
}

/// Recorded execution/review/steering turn for auditability and replay.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct BotTurn {
    pub id: String,
    pub run_id: String,
    pub step_id: String,
    pub turn_index: u32,
    pub revision: u32,
    pub role: RoleKind,
    pub runner: RunnerKind,
    pub model: Option<String>,
    pub session_id: Option<String>,
    pub boss_directive: Option<String>,
    pub prompt: String,
    pub output: String,
    pub git_snapshot: Option<String>,
    pub git_diff: Option<String>,
    pub verifier_exit_code: Option<i32>,
    pub verifier_log: Option<String>,
    pub passed: Option<bool>,
    pub created_at: DateTime<Utc>,
}

impl BotTurn {
    #[allow(clippy::too_many_arguments)]
    pub fn new(
        run_id: impl Into<String>,
        step_id: impl Into<String>,
        turn_index: u32,
        revision: u32,
        role: RoleKind,
        runner: RunnerKind,
        prompt: impl Into<String>,
        output: impl Into<String>,
    ) -> Self {
        Self {
            id: Uuid::new_v4().to_string(),
            run_id: run_id.into(),
            step_id: step_id.into(),
            turn_index,
            revision,
            role,
            runner,
            model: None,
            session_id: None,
            boss_directive: None,
            prompt: prompt.into(),
            output: output.into(),
            git_snapshot: None,
            git_diff: None,
            verifier_exit_code: None,
            verifier_log: None,
            passed: None,
            created_at: Utc::now(),
        }
    }
}

/// Top-level persisted workflow run.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct WorkflowRun {
    pub id: String,
    pub goal: String,
    pub repo_path: String,
    pub default_runner: RunnerKind,
    pub default_model: Option<String>,
    pub max_concurrency: usize,
    pub steps: Vec<StepNode>,
    pub turns: Vec<BotTurn>,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
}

impl WorkflowRun {
    pub fn new(
        goal: impl Into<String>,
        repo_path: impl Into<String>,
        default_runner: RunnerKind,
        default_model: Option<String>,
        max_concurrency: usize,
        steps: Vec<StepNode>,
    ) -> Self {
        let now = Utc::now();
        Self {
            id: Uuid::new_v4().to_string(),
            goal: goal.into(),
            repo_path: repo_path.into(),
            default_runner,
            default_model,
            max_concurrency,
            steps,
            turns: Vec::new(),
            created_at: now,
            updated_at: now,
        }
    }

    pub fn step(&self, step_id: &str) -> Option<&StepNode> {
        self.steps.iter().find(|s| s.id == step_id)
    }

    pub fn step_mut(&mut self, step_id: &str) -> Option<&mut StepNode> {
        self.steps.iter_mut().find(|s| s.id == step_id)
    }

    pub fn effective_model<'a>(&'a self, step: &'a StepNode) -> Option<&'a str> {
        step.model_override
            .as_deref()
            .or(self.default_model.as_deref())
    }
}
