use std::collections::HashSet;
use std::fmt;

use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use uuid::Uuid;

use crate::error::{Result, SynodError};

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
    #[serde(alias = "clipboard", alias = "browser")]
    BrowserHandoff,
}

impl fmt::Display for RunnerKind {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::CodexCli => f.write_str("codex_cli"),
            Self::ClaudeCli => f.write_str("claude_cli"),
            Self::ManualHandoff => f.write_str("manual_handoff"),
            Self::BrowserHandoff => f.write_str("browser_handoff"),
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

/// Number of steps in a run, overall and by current status.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct RunProgress {
    pub total: usize,
    pub pending: usize,
    pub ready: usize,
    pub running: usize,
    pub needs_verification: usize,
    pub needs_approval: usize,
    pub approved: usize,
    pub stale: usize,
    pub blocked: usize,
    pub failed: usize,
}

impl RunProgress {
    /// Returns true when the run contains at least one step and all steps are approved.
    pub fn is_complete(&self) -> bool {
        self.total > 0 && self.approved == self.total
    }
}

/// Counts each step under its current status.
pub fn summarize_progress(steps: &[StepNode]) -> RunProgress {
    let mut progress = RunProgress {
        total: steps.len(),
        ..RunProgress::default()
    };
    for step in steps {
        match &step.status {
            StepStatus::Pending => progress.pending += 1,
            StepStatus::Ready => progress.ready += 1,
            StepStatus::Running => progress.running += 1,
            StepStatus::NeedsVerification => progress.needs_verification += 1,
            StepStatus::NeedsApproval => progress.needs_approval += 1,
            StepStatus::Approved => progress.approved += 1,
            StepStatus::Stale => progress.stale += 1,
            StepStatus::Blocked(_) => progress.blocked += 1,
            StepStatus::Failed(_) => progress.failed += 1,
        }
    }
    progress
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

/// Role field accepted in custom `--dag-file` JSON specs.
#[derive(Debug, Clone, Deserialize)]
#[serde(untagged)]
pub enum CustomRoleSpec {
    Name(String),
    Tagged(RoleKind),
}

impl CustomRoleSpec {
    pub fn to_role(&self) -> Result<RoleKind> {
        match self {
            Self::Tagged(r) => Ok(r.clone()),
            Self::Name(raw) => {
                let normalized = raw.trim().to_ascii_lowercase().replace('-', "_");
                if normalized.is_empty() {
                    return Err(SynodError::InvalidData("step role cannot be empty".into()));
                }
                Ok(match normalized.as_str() {
                    "boss" => RoleKind::Boss,
                    "planner" | "plan" => RoleKind::Planner,
                    "implementer" | "implement" => RoleKind::Implementer,
                    "ui_bot" | "uibot" => RoleKind::UiBot,
                    "verifier" | "verify" => RoleKind::Verifier,
                    _ => RoleKind::Custom(raw.trim().to_string()),
                })
            }
        }
    }
}

/// Runner field accepted in custom `--dag-file` JSON specs.
#[derive(Debug, Clone, Deserialize)]
#[serde(untagged)]
pub enum CustomRunnerSpec {
    Name(String),
    Tagged(RunnerKind),
}

impl CustomRunnerSpec {
    pub fn to_runner(&self) -> Result<RunnerKind> {
        match self {
            Self::Tagged(r) => Ok(*r),
            Self::Name(raw) => {
                let normalized = raw.trim().to_ascii_lowercase().replace('-', "_");
                match normalized.as_str() {
                    "codex" | "codex_cli" => Ok(RunnerKind::CodexCli),
                    "claude" | "claude_cli" => Ok(RunnerKind::ClaudeCli),
                    "manual" | "manual_handoff" => Ok(RunnerKind::ManualHandoff),
                    "browser" | "browser_handoff" | "clipboard" => Ok(RunnerKind::BrowserHandoff),
                    _ => Err(SynodError::InvalidData(format!(
                        "unknown runner '{raw}' in DAG spec"
                    ))),
                }
            }
        }
    }
}

/// Single step entry inside a custom `--dag-file` JSON definition.
#[derive(Debug, Clone, Deserialize)]
pub struct CustomStepSpec {
    pub id: String,
    pub title: Option<String>,
    pub role: CustomRoleSpec,
    pub runner: Option<CustomRunnerSpec>,
    #[serde(default, alias = "depends_on")]
    pub deps: Vec<String>,
    #[serde(alias = "prompt_override", alias = "prompt")]
    pub instructions: Option<String>,
    #[serde(alias = "model_override")]
    pub model: Option<String>,
    pub max_retries: Option<u32>,
    #[serde(alias = "verify_cmd")]
    pub verify_command: Option<String>,
    pub requires_verification: Option<bool>,
}

/// Top-level JSON payload accepted by `--dag-file` (either a step array or `{ "steps": [...] }`).
#[derive(Debug, Clone, Deserialize)]
#[serde(untagged)]
pub enum DagFilePayload {
    Steps(Vec<CustomStepSpec>),
    Object {
        #[serde(default)]
        goal: Option<String>,
        #[serde(default)]
        max_concurrency: Option<usize>,
        steps: Vec<CustomStepSpec>,
    },
}

/// Parsed custom DAG definition from JSON.
#[derive(Debug, Clone)]
pub struct ParsedDag {
    pub goal: Option<String>,
    pub max_concurrency: Option<usize>,
    pub steps: Vec<StepNode>,
}

fn default_instructions_for_role(role: &RoleKind, id: &str) -> String {
    match role {
        RoleKind::Planner => format!(
            "Analyze the goal and repository for step `{id}`, and produce a concise, concrete plan."
        ),
        RoleKind::Implementer | RoleKind::UiBot => format!(
            "Implement step `{id}` cleanly in the workspace. Keep changes focused and minimal."
        ),
        RoleKind::Verifier => format!(
            "Review the git diff and deterministic verification output for step `{id}` against the plan and goal."
        ),
        RoleKind::Boss | RoleKind::Custom(_) => format!("Execute step `{id}`."),
    }
}

/// Parses and validates a custom `--dag-file` JSON string into `StepNode`s.
pub fn parse_dag_json(
    raw: &str,
    default_runner: RunnerKind,
    default_max_retries: u32,
    default_verify_cmd: Option<&str>,
) -> Result<ParsedDag> {
    let payload: DagFilePayload = serde_json::from_str(raw)?;
    let (goal, max_concurrency, specs) = match payload {
        DagFilePayload::Steps(steps) => (None, None, steps),
        DagFilePayload::Object {
            goal,
            max_concurrency,
            steps,
        } => (goal, max_concurrency, steps),
    };

    let mut resolved = Vec::with_capacity(specs.len());
    let mut verified_targets: HashSet<String> = HashSet::new();

    for spec in specs {
        let id = spec.id.trim().to_string();
        if id.is_empty() {
            return Err(SynodError::InvalidData("step id cannot be empty".into()));
        }
        let role = spec.role.to_role()?;
        let runner = match &spec.runner {
            Some(r) => r.to_runner()?,
            None => default_runner,
        };
        if role == RoleKind::Verifier {
            for dep in &spec.deps {
                verified_targets.insert(dep.clone());
            }
        }
        resolved.push((id, role, runner, spec));
    }

    let steps: Vec<StepNode> = resolved
        .into_iter()
        .map(|(id, role, runner, spec)| {
            let instructions = spec
                .instructions
                .unwrap_or_else(|| default_instructions_for_role(&role, &id));
            let title = spec.title.unwrap_or_else(|| id.clone());
            let verify_cmd = spec.verify_command.or_else(|| {
                if role == RoleKind::Verifier {
                    default_verify_cmd.map(str::to_string)
                } else {
                    None
                }
            });
            let requires_verification = spec.requires_verification.unwrap_or_else(|| {
                role.is_write_capable()
                    && (verified_targets.contains(&id) || verify_cmd.is_some())
            });

            let mut node = StepNode::new(id, title, role, runner, instructions)
                .with_depends_on(spec.deps)
                .with_max_retries(spec.max_retries.unwrap_or(default_max_retries))
                .with_requires_verification(requires_verification);
            if let Some(m) = spec.model {
                node = node.with_model(m);
            }
            if let Some(cmd) = verify_cmd {
                node.verify_command = Some(cmd);
            }
            node
        })
        .collect();

    crate::engine::validate_dag(&steps)?;

    Ok(ParsedDag {
        goal,
        max_concurrency,
        steps,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn step_with_status(status: StepStatus) -> StepNode {
        let mut step = StepNode::new("step", "Step", RoleKind::Planner, RunnerKind::CodexCli, "");
        step.status = status;
        step
    }

    fn non_approved_statuses() -> [StepStatus; 8] {
        [
            StepStatus::Pending,
            StepStatus::Ready,
            StepStatus::Running,
            StepStatus::NeedsVerification,
            StepStatus::NeedsApproval,
            StepStatus::Stale,
            StepStatus::Blocked("waiting on dependency".into()),
            StepStatus::Failed("command failed".into()),
        ]
    }

    #[test]
    fn empty_run_has_zero_counts_and_is_incomplete() {
        let progress = summarize_progress(&[]);
        assert_eq!(progress, RunProgress::default());
        assert!(!progress.is_complete());
    }

    #[test]
    fn progress_counts_one_step_of_each_status() {
        let mut steps = Vec::from(non_approved_statuses().map(step_with_status));
        steps.push(step_with_status(StepStatus::Approved));
        let progress = summarize_progress(&steps);
        assert_eq!(
            progress,
            RunProgress {
                total: 9,
                pending: 1,
                ready: 1,
                running: 1,
                needs_verification: 1,
                needs_approval: 1,
                approved: 1,
                stale: 1,
                blocked: 1,
                failed: 1,
            }
        );
        assert!(!progress.is_complete());
    }

    #[test]
    fn all_approved_steps_complete_a_nonempty_run() {
        let steps = [StepStatus::Approved, StepStatus::Approved].map(step_with_status);
        let progress = summarize_progress(&steps);
        assert_eq!(progress.total, 2);
        assert_eq!(progress.approved, 2);
        assert!(progress.is_complete());
    }

    #[test]
    fn each_non_approved_status_prevents_completion() {
        for status in non_approved_statuses() {
            let steps = [StepStatus::Approved, status].map(step_with_status);
            let progress = summarize_progress(&steps);
            assert!(
                !progress.is_complete(),
                "mixed run with {}",
                steps[1].status
            );
        }
    }

    #[test]
    fn parse_dag_json_supports_array_and_object_with_defaults() {
        let raw = r#"[
            {"id": "plan_a", "role": "planner", "prompt_override": "Plan A"},
            {"id": "plan_b", "role": "planner", "runner": "claude"},
            {"id": "plan_c", "role": "planner", "runner": "clipboard"},
            {"id": "impl", "role": "implementer", "deps": ["plan_a", "plan_b", "plan_c"]}
        ]"#;
        let parsed = parse_dag_json(raw, RunnerKind::CodexCli, 3, None).unwrap();
        assert_eq!(parsed.steps.len(), 4);
        assert_eq!(parsed.steps[0].runner, RunnerKind::CodexCli);
        assert_eq!(parsed.steps[0].instructions, "Plan A");
        assert_eq!(parsed.steps[1].runner, RunnerKind::ClaudeCli);
        assert_eq!(parsed.steps[2].runner, RunnerKind::BrowserHandoff);
        assert_eq!(parsed.steps[3].depends_on, vec!["plan_a", "plan_b", "plan_c"]);
        assert_eq!(parsed.steps[3].max_retries, 3);
        assert!(!parsed.steps[3].requires_verification);

        let obj_raw = r#"{
            "goal": "From file",
            "max_concurrency": 2,
            "steps": [
                {"id": "impl", "role": "implementer"},
                {"id": "verify", "role": "verifier", "deps": ["impl"]}
            ]
        }"#;
        let parsed_obj =
            parse_dag_json(obj_raw, RunnerKind::CodexCli, 2, Some("cargo test")).unwrap();
        assert_eq!(parsed_obj.goal.as_deref(), Some("From file"));
        assert_eq!(parsed_obj.max_concurrency, Some(2));
        assert!(parsed_obj.steps[0].requires_verification);
        assert_eq!(
            parsed_obj.steps[1].verify_command.as_deref(),
            Some("cargo test")
        );
    }

    #[test]
    fn parse_dag_json_rejects_cycles_missing_deps_and_duplicates() {
        let dup = r#"[
            {"id": "a", "role": "planner"},
            {"id": "a", "role": "verifier"}
        ]"#;
        assert!(matches!(
            parse_dag_json(dup, RunnerKind::CodexCli, 2, None).unwrap_err(),
            SynodError::DuplicateStepId(_)
        ));

        let missing = r#"[{"id": "a", "role": "implementer", "deps": ["ghost"]}]"#;
        assert!(matches!(
            parse_dag_json(missing, RunnerKind::CodexCli, 2, None).unwrap_err(),
            SynodError::MissingDependency { .. }
        ));

        let cycle = r#"[
            {"id": "a", "role": "planner", "deps": ["b"]},
            {"id": "b", "role": "planner", "deps": ["a"]}
        ]"#;
        assert!(matches!(
            parse_dag_json(cycle, RunnerKind::CodexCli, 2, None).unwrap_err(),
            SynodError::CycleDetected(_)
        ));
    }
}
