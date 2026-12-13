use std::collections::{HashMap, HashSet, VecDeque};

use chrono::Utc;

use crate::error::{Result, SynodError};
use crate::model::{BotTurn, RoleKind, RunnerKind, StepNode, StepStatus, VerifierReport, WorkflowRun};

/// Validates a set of DAG steps and returns a deterministic topological ordering of step IDs.
pub fn validate_dag(steps: &[StepNode]) -> Result<Vec<String>> {
    if steps.is_empty() {
        return Err(SynodError::EmptyWorkflow);
    }

    let mut by_id: HashMap<&str, usize> = HashMap::with_capacity(steps.len());
    for (idx, step) in steps.iter().enumerate() {
        if by_id.insert(step.id.as_str(), idx).is_some() {
            return Err(SynodError::DuplicateStepId(step.id.clone()));
        }
    }

    let mut in_degree = vec![0usize; steps.len()];
    let mut dependents: Vec<Vec<usize>> = vec![Vec::new(); steps.len()];

    for (idx, step) in steps.iter().enumerate() {
        let mut seen_deps = HashSet::new();
        for dep in &step.depends_on {
            if dep == &step.id {
                return Err(SynodError::SelfDependency(step.id.clone()));
            }
            let Some(&dep_idx) = by_id.get(dep.as_str()) else {
                return Err(SynodError::MissingDependency {
                    step_id: step.id.clone(),
                    dep_id: dep.clone(),
                });
            };
            if seen_deps.insert(dep_idx) {
                dependents[dep_idx].push(idx);
                in_degree[idx] += 1;
            }
        }
    }

    let mut queue: VecDeque<usize> = VecDeque::new();
    for (idx, &deg) in in_degree.iter().enumerate() {
        if deg == 0 {
            queue.push_back(idx);
        }
    }

    let mut order = Vec::with_capacity(steps.len());
    while let Some(idx) = queue.pop_front() {
        order.push(steps[idx].id.clone());
        for &next in &dependents[idx] {
            in_degree[next] -= 1;
            if in_degree[next] == 0 {
                queue.push_back(next);
            }
        }
    }

    if order.len() != steps.len() {
        let cycle = find_cycle(steps, &by_id);
        return Err(SynodError::CycleDetected(cycle));
    }

    Ok(order)
}

fn find_cycle(steps: &[StepNode], by_id: &HashMap<&str, usize>) -> Vec<String> {
    #[derive(Clone, Copy, PartialEq, Eq)]
    enum Color {
        Unvisited,
        Visiting,
        Visited,
    }

    fn dfs(
        idx: usize,
        steps: &[StepNode],
        by_id: &HashMap<&str, usize>,
        colors: &mut [Color],
        stack: &mut Vec<usize>,
    ) -> Option<Vec<String>> {
        colors[idx] = Color::Visiting;
        stack.push(idx);

        for dep in &steps[idx].depends_on {
            if let Some(&dep_idx) = by_id.get(dep.as_str()) {
                match colors[dep_idx] {
                    Color::Visiting => {
                        let start = stack.iter().position(|&s| s == dep_idx).unwrap_or(0);
                        let mut cycle: Vec<String> =
                            stack[start..].iter().map(|&i| steps[i].id.clone()).collect();
                        cycle.push(steps[dep_idx].id.clone());
                        return Some(cycle);
                    }
                    Color::Unvisited => {
                        if let Some(found) = dfs(dep_idx, steps, by_id, colors, stack) {
                            return Some(found);
                        }
                    }
                    Color::Visited => {}
                }
            }
        }

        stack.pop();
        colors[idx] = Color::Visited;
        None
    }

    let mut colors = vec![Color::Unvisited; steps.len()];
    let mut stack = Vec::new();
    for idx in 0..steps.len() {
        if colors[idx] == Color::Unvisited
            && let Some(cycle) = dfs(idx, steps, by_id, &mut colors, &mut stack)
        {
            return cycle;
        }
    }
    Vec::new()
}

fn deps_satisfied_for_batch(run: &WorkflowRun, step: &StepNode) -> bool {
    if step.depends_on.is_empty() {
        return true;
    }
    if step.role == RoleKind::Verifier {
        step.depends_on.iter().all(|dep_id| {
            run.step(dep_id).is_some_and(|dep| {
                dep.status == StepStatus::NeedsVerification || dep.status.is_approved()
            })
        })
    } else {
        step.depends_on
            .iter()
            .all(|dep_id| run.step(dep_id).is_some_and(|dep| dep.status.is_approved()))
    }
}

/// Selects up to `run.max_concurrency` eligible `Ready` step IDs in deterministic order.
/// Enforces dependency satisfaction and allows at most one write-capable step (`Implementer`
/// or `UiBot`) per batch while letting read-only steps fill remaining concurrency slots.
pub fn select_ready_batch(run: &WorkflowRun) -> Vec<String> {
    let running = run.steps.iter().filter(|s| s.status.is_running()).count();
    let available = run.max_concurrency.saturating_sub(running);
    if available == 0 {
        return Vec::new();
    }

    let mut has_write_capable = run
        .steps
        .iter()
        .any(|s| s.status.is_running() && s.role.is_write_capable());
    let mut has_handoff = run.steps.iter().any(|s| s.status.is_running() && matches!(s.runner, RunnerKind::BrowserHandoff | RunnerKind::ManualHandoff));
    let mut selected = Vec::with_capacity(available.min(run.steps.len()));

    for step in &run.steps {
        if selected.len() >= available {
            break;
        }
        if step.status != StepStatus::Ready || !deps_satisfied_for_batch(run, step) {
            continue;
        }
        let handoff = matches!(step.runner, RunnerKind::BrowserHandoff | RunnerKind::ManualHandoff);
        if handoff && has_handoff { continue; }
        if step.role.is_write_capable() {
            if has_write_capable {
                continue;
            }
            has_write_capable = true;
        }
        has_handoff |= handoff;
        selected.push(step.id.clone());
    }

    selected
}

/// Deterministic Rust state machine governing a `WorkflowRun`.
#[derive(Debug, Clone)]
pub struct WorkflowEngine {
    run: WorkflowRun,
}

impl WorkflowEngine {
    /// Creates a new engine from a workflow definition, validating the DAG
    /// and initializing root steps to `Ready` and dependent steps to `Pending`.
    pub fn new(mut run: WorkflowRun) -> Result<Self> {
        if run.max_concurrency == 0 {
            return Err(SynodError::InvalidConcurrency(run.max_concurrency));
        }
        validate_dag(&run.steps)?;

        for step in &mut run.steps {
            step.status = if step.depends_on.is_empty() {
                StepStatus::Ready
            } else {
                StepStatus::Pending
            };
        }
        run.updated_at = Utc::now();
        Ok(Self { run })
    }

    /// Loads an existing persisted `WorkflowRun` while re-validating invariants.
    pub fn from_existing(run: WorkflowRun) -> Result<Self> {
        if run.max_concurrency == 0 {
            return Err(SynodError::InvalidConcurrency(run.max_concurrency));
        }
        validate_dag(&run.steps)?;
        Ok(Self { run })
    }

    pub fn run(&self) -> &WorkflowRun {
        &self.run
    }

    pub fn into_run(self) -> WorkflowRun {
        self.run
    }

    pub fn is_complete(&self) -> bool {
        self.run.steps.iter().all(|s| s.status.is_approved())
    }

    pub fn has_blocked(&self) -> bool {
        self.run.steps.iter().any(|s| s.status.is_blocked())
    }

    /// Returns currently `Ready` steps whose dependencies are satisfied under `can_schedule`,
    /// capped by remaining `max_concurrency` capacity.
    pub fn next_schedulable_steps(&self) -> Vec<&StepNode> {
        select_ready_batch(&self.run).iter().filter_map(|id| self.run.step(id)).collect()
    }

    /// Transitions a `Ready` step to `Running`, enforcing `max_concurrency` and dependency approval.
    pub fn start_step(&mut self, step_id: &str, snapshot_ref: Option<String>) -> Result<()> {
        let running = self
            .run
            .steps
            .iter()
            .filter(|s| s.status.is_running())
            .count();
        if running >= self.run.max_concurrency {
            return Err(SynodError::ConcurrencyLimitReached {
                running,
                max: self.run.max_concurrency,
            });
        }

        let step = self
            .run
            .step(step_id)
            .ok_or_else(|| SynodError::StepNotFound(step_id.to_string()))?;

        if step.status != StepStatus::Ready {
            return Err(SynodError::InvalidTransition {
                step_id: step_id.to_string(),
                from: step.status.to_string(),
                action: "start_step".to_string(),
            });
        }

        let pending_deps = self.unmet_dependencies(step);
        if !pending_deps.is_empty() {
            return Err(SynodError::UnmetDependencies {
                step_id: step_id.to_string(),
                pending_deps,
            });
        }

        let step = self.run.step_mut(step_id).expect("checked above");
        step.status = StepStatus::Running;
        // Context was built from the previous attempt before starting this one.
        step.last_snapshot = snapshot_ref;
        step.last_output = None;
        step.last_diff = None;
        step.last_verifier_log = None;
        step.last_verifier_exit_code = None;
        self.run.updated_at = Utc::now();
        Ok(())
    }

    /// Records the output of a running step.
    /// Steps requiring verification enter `NeedsVerification`.
    /// Others enter `NeedsApproval` (cannot auto-approve!).
    pub fn complete_worker_step(
        &mut self,
        step_id: &str,
        output: String,
        diff: Option<String>,
        session_id: Option<String>,
    ) -> Result<()> {
        let step = self
            .run
            .step_mut(step_id)
            .ok_or_else(|| SynodError::StepNotFound(step_id.to_string()))?;

        if step.status != StepStatus::Running {
            return Err(SynodError::InvalidTransition {
                step_id: step_id.to_string(),
                from: step.status.to_string(),
                action: "complete_worker_step".to_string(),
            });
        }

        step.last_output = Some(output);
        step.last_diff = diff.filter(|d| !d.trim().is_empty());
        if session_id.is_some() {
            step.session_id = session_id;
        }
        step.pending_directive = None;

        if step.requires_verification || (step.role.is_write_capable() && step.verify_command.is_some()) {
            step.status = StepStatus::NeedsVerification;
        } else {
            step.status = StepStatus::NeedsApproval;
        }
        self.recompute_readiness();
        self.run.updated_at = Utc::now();
        Ok(())
    }

    /// Evaluates a `VerifierReport` against a step in `NeedsVerification` or `Running`.
    /// Deterministic exit codes always override verbal LLM approvals.
    /// When passed, moves target step(s) into `NeedsApproval`.
    /// Also persists the verifier turn's session_id and output onto the verify StepNode.
    pub fn submit_verification(
        &mut self,
        step_id: &str,
        report: VerifierReport,
        session_id: Option<String>,
    ) -> Result<bool> {
        let step = self
            .run
            .step(step_id)
            .ok_or_else(|| SynodError::StepNotFound(step_id.to_string()))?;

        if !matches!(
            step.status,
            StepStatus::NeedsVerification | StepStatus::Running
        ) {
            return Err(SynodError::InvalidTransition {
                step_id: step_id.to_string(),
                from: step.status.to_string(),
                action: "submit_verification".to_string(),
            });
        }

        if step.verify_command.is_some() && report.exit_code.is_none() {
            return Err(SynodError::VerifierRequired {
                step_id: step_id.to_string(),
            });
        }

        let passed = report.passed();
        let formatted_log = report.formatted_log();
        let failure_summary = report.failure_summary();
        let exit_code = report.exit_code;

        let is_verifier_role = step.role == RoleKind::Verifier;
        let pending_review = !is_verifier_role && self.run.steps.iter().any(|candidate| {
            candidate.role == RoleKind::Verifier
                && candidate.depends_on.iter().any(|dep| dep == step_id)
                && !candidate.status.is_approved()
        });
        let target_ids: Vec<String> = if is_verifier_role {
            step.depends_on.clone()
        } else {
            vec![step_id.to_string()]
        };

        let step = self.run.step_mut(step_id).expect("checked above");
        step.last_output = Some(report.notes.clone());
        if session_id.is_some() {
            step.session_id = session_id;
        }
        step.last_verifier_log = Some(formatted_log.clone());
        step.last_verifier_exit_code = exit_code;
        step.pending_directive = None;

        if passed {
            if is_verifier_role {
                step.status = StepStatus::Approved;
                for tid in &target_ids {
                    let all_passed = self.run.steps.iter().filter(|s| {
                        s.role == RoleKind::Verifier && s.depends_on.contains(tid)
                    }).all(|s| s.status.is_approved());
                    if let Some(target) = self.run.step_mut(tid) {
                        if all_passed && target.status == StepStatus::NeedsVerification {
                            target.status = StepStatus::NeedsApproval;
                        }
                        if all_passed {
                            target.last_verifier_log = Some(formatted_log.clone());
                            target.last_verifier_exit_code = exit_code;
                        }
                    }
                }
            } else if pending_review {
                step.status = StepStatus::NeedsVerification;
            } else {
                step.status = StepStatus::NeedsApproval;
            }
            self.recompute_readiness();
        } else {
            step.status = StepStatus::Failed(failure_summary);
            if is_verifier_role {
                for tid in &target_ids {
                    if let Some(target) = self.run.step_mut(tid) {
                        target.last_verifier_log = Some(formatted_log.clone());
                        target.last_verifier_exit_code = exit_code;
                    }
                }
            }
            self.mark_downstream_stale(step_id);
        }

        self.run.updated_at = Utc::now();
        Ok(passed)
    }

    /// Explicitly approves a step that is in `NeedsApproval`, transitioning it to `Approved`
    /// and promoting downstream `Pending` steps to `Ready`.
    pub fn approve_step(&mut self, step_id: &str) -> Result<()> {
        let step = self
            .run
            .step(step_id)
            .ok_or_else(|| SynodError::StepNotFound(step_id.to_string()))?;

        if step.status != StepStatus::NeedsApproval {
            if step.status == StepStatus::NeedsVerification {
                return Err(SynodError::VerifierRequired {
                    step_id: step_id.to_string(),
                });
            }
            return Err(SynodError::InvalidTransition {
                step_id: step_id.to_string(),
                from: step.status.to_string(),
                action: "approve_step".to_string(),
            });
        }

        if step.requires_verification && self.run.steps.iter().any(|s|
            s.role == RoleKind::Verifier && s.depends_on.contains(&step.id) && !s.status.is_approved()
        ) {
            return Err(SynodError::VerifierRequired { step_id: step_id.to_owned() });
        }
        let step = self.run.step_mut(step_id).expect("checked above");
        step.status = StepStatus::Approved;
        self.recompute_readiness();
        self.run.updated_at = Utc::now();
        Ok(())
    }

    /// In-Place Bug Fix Protocol + Loop Circuit Breaker.
    /// Re-queues only the offending step in place while leaving upstream steps `Approved`
    /// and flipping downstream dependent steps to `Stale`.
    pub fn request_bug_fix(&mut self, target_step_id: &str, reason: &str) -> Result<u32> {
        let active: Vec<String> = self
            .run
            .steps
            .iter()
            .filter(|s| s.status.is_running())
            .map(|s| s.id.clone())
            .collect();
        if !active.is_empty() {
            return Err(SynodError::ActiveStepsRunning(active));
        }

        let step = self
            .run
            .step(target_step_id)
            .ok_or_else(|| SynodError::StepNotFound(target_step_id.to_string()))?;

        let pending_deps = self.unapproved_deps(step);
        if !pending_deps.is_empty() {
            return Err(SynodError::UnmetDependencies {
                step_id: target_step_id.to_string(),
                pending_deps,
            });
        }

        if step.retry_count >= step.max_retries {
            let attempts = step.retry_count;
            let max_retries = step.max_retries;
            let step = self.run.step_mut(target_step_id).expect("checked above");
            step.status = StepStatus::Blocked("Max retries reached".to_string());
            self.invalidate_after_edit(target_step_id);
            self.run.updated_at = Utc::now();
            return Err(SynodError::MaxRetriesReached {
                step_id: target_step_id.to_string(),
                attempts,
                max_retries,
            });
        }

        let step = self.run.step_mut(target_step_id).expect("checked above");
        step.retry_count += 1;
        step.revision += 1;
        step.status = StepStatus::Ready;
        let trimmed = reason.trim();
        if !trimmed.is_empty() {
            step.pending_directive = Some(trimmed.to_string());
        }
        let retries = step.retry_count;

        self.invalidate_after_edit(target_step_id);
        self.run.updated_at = Utc::now();
        Ok(retries)
    }

    /// Direct User Steering: increments a step's revision, marks it `Ready`,
    /// persists `pending_directive`, and invalidates downstream steps as `Stale`.
    pub fn steer_step(&mut self, step_id: &str, directive: &str) -> Result<u32> {
        let active: Vec<String> = self
            .run
            .steps
            .iter()
            .filter(|s| s.status.is_running())
            .map(|s| s.id.clone())
            .collect();
        if !active.is_empty() {
            return Err(SynodError::ActiveStepsRunning(active));
        }

        let step = self
            .run
            .step(step_id)
            .ok_or_else(|| SynodError::StepNotFound(step_id.to_string()))?;

        let pending_deps = self.unapproved_deps(step);
        if !pending_deps.is_empty() {
            return Err(SynodError::UnmetDependencies {
                step_id: step_id.to_string(),
                pending_deps,
            });
        }

        let step = self.run.step_mut(step_id).expect("checked above");
        step.revision += 1;
        step.status = StepStatus::Ready;
        step.last_diff = None;
        step.last_snapshot = None;
        let trimmed = directive.trim();
        step.pending_directive = if trimmed.is_empty() {
            None
        } else {
            Some(trimmed.to_string())
        };
        let revision = step.revision;

        self.invalidate_after_edit(step_id);
        self.run.updated_at = Utc::now();
        Ok(revision)
    }

    /// Synchronizes state after restoring a git snapshot for `step_id`.
    /// Resets the step to `Ready`, clears `last_diff`, and invalidates downstream steps.
    pub fn rollback_step(&mut self, step_id: &str) -> Result<()> {
        let active: Vec<String> = self
            .run
            .steps
            .iter()
            .filter(|s| s.status.is_running())
            .map(|s| s.id.clone())
            .collect();
        if !active.is_empty() {
            return Err(SynodError::ActiveStepsRunning(active));
        }

        let step = self
            .run
            .step_mut(step_id)
            .ok_or_else(|| SynodError::StepNotFound(step_id.to_string()))?;

        step.status = StepStatus::Ready;
        step.last_diff = None;

        self.invalidate_after_edit(step_id);
        self.run.updated_at = Utc::now();
        Ok(())
    }

    /// Only the exclusive run owner may recover abandoned work. Never replay writes.
    pub fn recover_interrupted_steps(&mut self) -> Result<usize> {
        let mut interrupted = Vec::new();
        for step in &mut self.run.steps {
            if step.status.is_running() {
                step.status = StepStatus::Failed(
                    "Execution interrupted. Inspect workspace changes before retrying.".into(),
                );
                step.pending_directive = None;
                interrupted.push(step.id.clone());
            }
        }
        let count = interrupted.len();
        if count > 0 {
            // A damaged run can contain both a running parent and a running child.
            // Seed all roots together so neither failure is overwritten as stale.
            self.invalidate_descendants(interrupted);
            self.run.updated_at = Utc::now();
        }
        Ok(count)
    }

    /// Marks a `Running` step as `Failed(error)`, clears `pending_directive`,
    /// and marks downstream dependent steps `Stale`.
    pub fn fail_step(&mut self, step_id: &str, error: impl Into<String>) -> Result<()> {
        let step = self
            .run
            .step_mut(step_id)
            .ok_or_else(|| SynodError::StepNotFound(step_id.to_string()))?;

        if step.status != StepStatus::Running {
            return Err(SynodError::InvalidTransition {
                step_id: step_id.to_string(),
                from: step.status.to_string(),
                action: "fail_step".to_string(),
            });
        }

        step.status = StepStatus::Failed(error.into());
        step.pending_directive = None;

        self.mark_downstream_stale(step_id);
        self.run.updated_at = Utc::now();
        Ok(())
    }

    /// Appends a completed turn record to the workflow history.
    pub fn record_turn(&mut self, turn: BotTurn) -> Result<()> {
        if self.run.step(&turn.step_id).is_none() {
            return Err(SynodError::StepNotFound(turn.step_id));
        }
        self.run.turns.push(turn);
        self.run.updated_at = Utc::now();
        Ok(())
    }

    pub fn next_turn_index(&self) -> u32 {
        self.run.turns.iter().map(|turn| turn.turn_index).max().unwrap_or(0) + 1
    }

    /// Builds a prompt with verbatim injection of approved plans, upstream outputs,
    /// real git diffs, and verifier error logs. Only appends the Boss/User directive on top.
    pub fn build_verbatim_context(
        &self,
        step_id: &str,
        boss_directive: Option<&str>,
    ) -> Result<String> {
        let step = self
            .run
            .step(step_id)
            .ok_or_else(|| SynodError::StepNotFound(step_id.to_string()))?;

        let mut sections = Vec::new();
        sections.push(format!("## Workflow Goal\n{}", self.run.goal));
        sections.push(format!(
            "## Step Contract\n- Step ID: {}\n- Title: {}\n- Role: {}\n- Revision: {}\n- Attempt: {} (retries used: {}/{})\n\n### Instructions\n{}",
            step.id,
            step.title,
            step.role,
            step.revision,
            step.retry_count + 1,
            step.retry_count,
            step.max_retries,
            step.instructions
        ));

        // 1. Verbatim approved plan(s)
        let mut plan_blocks = Vec::new();
        for s in &self.run.steps {
            if s.id != step.id
                && s.role == RoleKind::Planner
                && s.status == StepStatus::Approved
                && let Some(output) = &s.last_output
            {
                plan_blocks.push(format!(
                    "### Approved Plan (`{}` rev {})\n{}",
                    s.id, s.revision, output
                ));
            }
        }
        if !plan_blocks.is_empty() {
            sections.push(format!(
                "## Verbatim Approved Plan\n{}",
                plan_blocks.join("\n\n")
            ));
        }

        // 2. Other verbatim approved upstream outputs
        let mut upstream_blocks = Vec::new();
        for dep_id in &step.depends_on {
            if let Some(dep) = self.run.step(dep_id)
                && dep.role != RoleKind::Planner
                && dep.status == StepStatus::Approved
                && let Some(output) = &dep.last_output
            {
                upstream_blocks.push(format!(
                    "### Upstream Step `{}` ({}, rev {})\n{}",
                    dep.id, dep.role, dep.revision, output
                ));
            }
        }
        if !upstream_blocks.is_empty() {
            sections.push(format!(
                "## Verbatim Upstream Outputs\n{}",
                upstream_blocks.join("\n\n")
            ));
        }

        // 3. Verbatim git diff (from current step or upstream implementer/UI steps)
        let mut diff_blocks = Vec::new();
        if let Some(diff) = &step.last_diff
            && !diff.trim().is_empty()
        {
            diff_blocks.push(format!(
                "### Current Step `{}` Diff\n```diff\n{}\n```",
                step.id,
                diff.trim_end()
            ));
        }
        for dep_id in &step.depends_on {
            if let Some(dep) = self.run.step(dep_id) {
                if let Some(diff) = &dep.last_diff
                    && !diff.trim().is_empty()
                {
                    diff_blocks.push(format!(
                        "### Upstream Step `{}` Diff\n```diff\n{}\n```",
                        dep.id,
                        diff.trim_end()
                    ));
                } else if step.role == RoleKind::Verifier && dep.role.is_write_capable() {
                    diff_blocks.push(format!(
                        "### Upstream Step `{}` Diff\n(empty diff — no files were modified in the workspace)",
                        dep.id
                    ));
                }
            }
        }
        if !diff_blocks.is_empty() {
            sections.push(format!(
                "## Verbatim Git Diff\n{}",
                diff_blocks.join("\n\n")
            ));
        }

        // 4. Verbatim verifier error logs (own log or downstream verifier logs)
        let mut verifier_blocks = Vec::new();
        if let Some(log) = &step.last_verifier_log {
            verifier_blocks.push(format!(
                "### Step `{}` Verifier Log (exit {:?})\n```\n{}\n```",
                step.id,
                step.last_verifier_exit_code,
                log.trim_end()
            ));
        }
        for candidate in &self.run.steps {
            if candidate.id != step.id
                && candidate.depends_on.iter().any(|d| d == &step.id)
                && candidate.role == RoleKind::Verifier
                && let Some(log) = &candidate.last_verifier_log
            {
                verifier_blocks.push(format!(
                    "### Downstream Verifier `{}` Log (exit {:?})\n```\n{}\n```",
                    candidate.id,
                    candidate.last_verifier_exit_code,
                    log.trim_end()
                ));
            }
        }
        if !verifier_blocks.is_empty() {
            sections.push(format!(
                "## Verbatim Verifier Error Log\n{}",
                verifier_blocks.join("\n\n")
            ));
        }

        if step.role == RoleKind::Verifier {
            sections.push(
                "## Verification Rules\n\
                 - The `Deterministic Shell Check` supplied by Synod is the authoritative test/verification run.\n\
                 - Do NOT fail a valid diff over minor command-invocation aliases (e.g. `npx vitest run` vs `./node_modules/.bin/vitest run`) or extra optional manual checks mentioned in the plan.\n\
                 - Base your verdict on code correctness against the workflow goal/approved plan and the authoritative `Deterministic Shell Check` output."
                    .to_string(),
            );
        }

        let effective_directive = boss_directive
            .map(str::trim)
            .filter(|d| !d.is_empty())
            .or_else(|| {
                step.pending_directive
                    .as_deref()
                    .map(str::trim)
                    .filter(|d| !d.is_empty())
            });

        if let Some(directive) = effective_directive {
            sections.push(format!("## Boss / User Directive\n{directive}"));
        }

        Ok(sections.join("\n\n"))
    }

    fn can_schedule(&self, step: &StepNode) -> bool {
        deps_satisfied_for_batch(&self.run, step)
    }

    fn unmet_dependencies(&self, step: &StepNode) -> Vec<String> {
        if step.role == RoleKind::Verifier {
            step.depends_on
                .iter()
                .filter(|dep_id| {
                    !self.run.step(dep_id).is_some_and(|dep| {
                        dep.status == StepStatus::NeedsVerification || dep.status.is_approved()
                    })
                })
                .cloned()
                .collect()
        } else {
            step.depends_on
                .iter()
                .filter(|dep_id| {
                    !self
                        .run
                        .step(dep_id)
                        .is_some_and(|dep| dep.status.is_approved())
                })
                .cloned()
                .collect()
        }
    }

    fn unapproved_deps(&self, step: &StepNode) -> Vec<String> {
        self.unmet_dependencies(step)
    }

    fn recompute_readiness(&mut self) {
        loop {
            let mut promoted = Vec::new();
            for step in &self.run.steps {
                if matches!(step.status, StepStatus::Pending | StepStatus::Stale)
                    && self.can_schedule(step)
                {
                    promoted.push(step.id.clone());
                }
            }
            if promoted.is_empty() {
                break;
            }
            for id in promoted {
                if let Some(step) = self.run.step_mut(&id) {
                    step.status = StepStatus::Ready;
                }
            }
        }
    }

    fn invalidate_after_edit(&mut self, id: &str) {
        self.mark_downstream_stale(id);
        let Some(review) = self.run.step(id).filter(|s| s.role == RoleKind::Verifier) else { return };
        for parent_id in review.depends_on.clone() {
            if let Some(parent) = self.run.step_mut(&parent_id)
                && parent.requires_verification
                && matches!(parent.status, StepStatus::Approved | StepStatus::NeedsApproval)
            {
                parent.status = StepStatus::NeedsVerification;
                parent.last_verifier_exit_code = None;
                parent.last_verifier_log = None;
                self.mark_downstream_stale(&parent_id);
            }
        }
        self.recompute_readiness();
    }

    fn mark_downstream_stale(&mut self, root_step_id: &str) {
        self.invalidate_descendants(vec![root_step_id.to_string()]);
    }

    fn invalidate_descendants(&mut self, roots: Vec<String>) {
        let mut visited: HashSet<_> = roots.iter().cloned().collect();
        let mut queue = VecDeque::from(roots);

        let mut to_mark = Vec::new();
        while let Some(current) = queue.pop_front() {
            for step in &self.run.steps {
                if step.depends_on.iter().any(|d| d == &current)
                    && visited.insert(step.id.clone())
                {
                    to_mark.push(step.id.clone());
                    queue.push_back(step.id.clone());
                }
            }
        }

        for id in to_mark {
            if let Some(step) = self.run.step_mut(&id)
                && !matches!(step.status, StepStatus::Pending | StepStatus::Blocked(_))
            {
                step.status = StepStatus::Stale;
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::model::RunnerKind;

    fn sample_plan_impl_verify() -> WorkflowRun {
        let plan = StepNode::new(
            "plan",
            "Plan change",
            RoleKind::Planner,
            RunnerKind::CodexCli,
            "Write a concise plan.",
        )
        .with_requires_verification(false);
        let implement = StepNode::new(
            "implement",
            "Implement change",
            RoleKind::Implementer,
            RunnerKind::CodexCli,
            "Apply the plan.",
        )
        .with_depends_on(["plan"])
        .with_max_retries(2)
        .with_requires_verification(true);
        let verify = StepNode::new(
            "verify",
            "Verify change",
            RoleKind::Verifier,
            RunnerKind::CodexCli,
            "Verify against cargo test.",
        )
        .with_depends_on(["implement"])
        .with_verify_command("cargo test")
        .with_requires_verification(false);

        WorkflowRun::new(
            "Fix solar zenith angle",
            "/tmp/albedo",
            RunnerKind::CodexCli,
            Some("gpt-5.4".to_string()),
            1,
            vec![plan, implement, verify],
        )
    }

    #[test]
    fn recovery_handles_interrupted_dependencies_in_either_storage_order() {
        for reverse in [false, true] {
            let mut run = sample_plan_impl_verify();
            for node in &mut run.steps {
                if node.id == "verify" {
                    node.status = StepStatus::Approved;
                } else {
                    node.status = StepStatus::Running;
                    node.pending_directive = Some("do not replay".into());
                }
            }
            if reverse { run.steps.reverse(); }
            let mut engine = WorkflowEngine::from_existing(run).unwrap();
            assert_eq!(engine.recover_interrupted_steps().unwrap(), 2);
            for id in ["plan", "implement"] {
                let node = engine.run().step(id).unwrap();
                assert!(matches!(node.status, StepStatus::Failed(_)));
                assert!(node.pending_directive.is_none());
            }
            assert_eq!(engine.run().step("verify").unwrap().status, StepStatus::Stale);
            assert_eq!(engine.recover_interrupted_steps().unwrap(), 0);
        }
    }

    #[test]
    fn implement_stays_pending_until_plan_approved() {
        let mut engine = WorkflowEngine::new(sample_plan_impl_verify()).unwrap();

        // 0. Initial DAG state: root 'plan' is Ready, dependents are Pending
        assert_eq!(engine.run().step("plan").unwrap().status, StepStatus::Ready);
        assert_eq!(engine.run().step("implement").unwrap().status, StepStatus::Pending);
        assert_eq!(engine.run().step("verify").unwrap().status, StepStatus::Pending);

        // 1. Run plan to completion
        engine.start_step("plan", None).unwrap();
        assert_eq!(engine.run().step("plan").unwrap().status, StepStatus::Running);
        engine
            .complete_worker_step("plan", "Plan contents v1".into(), None, None)
            .unwrap();

        // Plan MUST finish in NeedsApproval (cannot auto-approve!)
        assert_eq!(
            engine.run().step("plan").unwrap().status,
            StepStatus::NeedsApproval
        );

        // 2. Implement MUST stay Pending and cannot be scheduled or started
        assert_eq!(
            engine.run().step("implement").unwrap().status,
            StepStatus::Pending
        );
        let schedulable = engine.next_schedulable_steps();
        assert!(schedulable.is_empty(), "No steps should be schedulable while plan is in NeedsApproval");

        let err = engine.start_step("implement", None).unwrap_err();
        assert!(matches!(err, SynodError::InvalidTransition { .. }));

        // Premature approval on unverified implement must fail
        let premature_err = engine.approve_step("implement").unwrap_err();
        assert!(matches!(premature_err, SynodError::InvalidTransition { .. }));

        // 3. Explicitly approve plan
        engine.approve_step("plan").unwrap();
        assert_eq!(
            engine.run().step("plan").unwrap().status,
            StepStatus::Approved
        );

        // 4. Implement is now unlocked and promoted to Ready
        assert_eq!(
            engine.run().step("implement").unwrap().status,
            StepStatus::Ready
        );
        let next = engine.next_schedulable_steps();
        assert_eq!(next.len(), 1);
        assert_eq!(next[0].id, "implement");
    }

    #[test]
    fn dag_rejects_cycles_and_missing_deps() {
        let a = StepNode::new("a", "A", RoleKind::Planner, RunnerKind::CodexCli, "a")
            .with_depends_on(["b"]);
        let b = StepNode::new("b", "B", RoleKind::Implementer, RunnerKind::CodexCli, "b")
            .with_depends_on(["a"]);
        let err = validate_dag(&[a, b]).unwrap_err();
        assert!(matches!(err, SynodError::CycleDetected(_)));

        let bad = StepNode::new("a", "A", RoleKind::Planner, RunnerKind::CodexCli, "a")
            .with_depends_on(["missing"]);
        let err = validate_dag(&[bad]).unwrap_err();
        assert!(matches!(err, SynodError::MissingDependency { .. }));

        let dup1 = StepNode::new("dup", "D1", RoleKind::Planner, RunnerKind::CodexCli, "d1");
        let dup2 = StepNode::new("dup", "D2", RoleKind::Verifier, RunnerKind::CodexCli, "d2");
        let err = validate_dag(&[dup1, dup2]).unwrap_err();
        assert!(matches!(err, SynodError::DuplicateStepId(_)));
    }

    #[test]
    fn concurrency_cap_enforced_for_parallel_branches() {
        let branch_a = StepNode::new("a", "A", RoleKind::Implementer, RunnerKind::CodexCli, "a");
        let branch_b = StepNode::new("b", "B", RoleKind::UiBot, RunnerKind::CodexCli, "b");
        let run = WorkflowRun::new(
            "Parallel test",
            "/tmp/repo",
            RunnerKind::CodexCli,
            None,
            1,
            vec![branch_a, branch_b],
        );
        let mut engine = WorkflowEngine::new(run).unwrap();
        assert_eq!(engine.next_schedulable_steps().len(), 1);

        engine.start_step("a", None).unwrap();
        assert!(engine.next_schedulable_steps().is_empty());
        let err = engine.start_step("b", None).unwrap_err();
        assert!(matches!(err, SynodError::ConcurrencyLimitReached { .. }));
    }

    #[test]
    fn bug_fix_rerun_keeps_plan_approved_and_marks_verify_stale() {
        let mut engine = WorkflowEngine::new(sample_plan_impl_verify()).unwrap();

        // 1. Plan runs and finishes in NeedsApproval, then is explicitly approved
        engine.start_step("plan", None).unwrap();
        engine
            .complete_worker_step("plan", "VERBATIM_PLAN_V1".into(), None, Some("s1".into()))
            .unwrap();
        assert_eq!(
            engine.run().step("plan").unwrap().status,
            StepStatus::NeedsApproval
        );
        assert_eq!(
            engine.run().step("implement").unwrap().status,
            StepStatus::Pending
        );

        engine.approve_step("plan").unwrap();
        assert_eq!(engine.run().step("plan").unwrap().status, StepStatus::Approved);
        assert_eq!(engine.run().step("implement").unwrap().status, StepStatus::Ready);

        // 2. Implement runs and finishes in NeedsVerification
        engine.start_step("implement", Some("snap-1".into())).unwrap();
        engine
            .complete_worker_step(
                "implement",
                "Applied edit".into(),
                Some("diff --git a/x b/x\n+buggy".into()),
                Some("s2".into()),
            )
            .unwrap();
        assert_eq!(
            engine.run().step("implement").unwrap().status,
            StepStatus::NeedsVerification
        );
        assert_eq!(engine.run().step("verify").unwrap().status, StepStatus::Ready);

        // Implement cannot unlock approval while in NeedsVerification
        let approve_err = engine.approve_step("implement").unwrap_err();
        assert!(matches!(approve_err, SynodError::VerifierRequired { .. }));

        // 3. Verify runs and catches a deterministic test failure
        engine.start_step("verify", None).unwrap();
        let passed = engine
            .submit_verification(
                "verify",
                VerifierReport {
                    command: Some("cargo test".into()),
                    exit_code: Some(101),
                    log: "test zenith_noon ... FAILED".into(),
                    llm_verdict_passed: true, // LLM hallucinated pass, exit code must win!
                    notes: "Looks fine to me".into(),
                },
                None,
            )
            .unwrap();
        assert!(!passed);
        assert!(matches!(
            engine.run().step("verify").unwrap().status,
            StepStatus::Failed(_)
        ));
        assert_eq!(
            engine.run().step("implement").unwrap().status,
            StepStatus::NeedsVerification
        );

        // 4. Boss triggers in-place bug fix on implement
        let retry = engine
            .request_bug_fix("implement", "Fix zenith_noon assertion")
            .unwrap();
        assert_eq!(retry, 1);
        assert_eq!(engine.run().step("plan").unwrap().status, StepStatus::Approved);
        assert_eq!(
            engine.run().step("implement").unwrap().status,
            StepStatus::Ready
        );
        assert_eq!(engine.run().step("implement").unwrap().revision, 2);
        assert_eq!(engine.run().step("verify").unwrap().status, StepStatus::Stale);

        // 5. Verbatim context contains exact plan, diff, and verifier error log
        let ctx = engine
            .build_verbatim_context("implement", Some("Fix only the sign error"))
            .unwrap();
        assert!(ctx.contains("VERBATIM_PLAN_V1"));
        assert!(ctx.contains("+buggy"));
        assert!(ctx.contains("test zenith_noon ... FAILED"));
        assert!(ctx.contains("Fix only the sign error"));

        // 6. Implement fixes the bug, finishes in NeedsVerification
        engine.start_step("implement", None).unwrap();
        engine
            .complete_worker_step("implement", "Fixed zenith".into(), None, None)
            .unwrap();
        assert_eq!(
            engine.run().step("implement").unwrap().status,
            StepStatus::NeedsVerification
        );
        assert_eq!(engine.run().step("verify").unwrap().status, StepStatus::Ready);

        // 7. Verify passes with exit code 0, moving implement to NeedsApproval
        engine.start_step("verify", None).unwrap();
        let passed = engine
            .submit_verification(
                "verify",
                VerifierReport {
                    command: Some("cargo test".into()),
                    exit_code: Some(0),
                    log: "test zenith_noon ... ok".into(),
                    llm_verdict_passed: true,
                    notes: "All checks passed".into(),
                },
                Some("sess-v1".into()),
            )
            .unwrap();
        assert!(passed);
        assert_eq!(engine.run().step("verify").unwrap().status, StepStatus::Approved);
        assert_eq!(
            engine.run().step("verify").unwrap().last_output.as_deref(),
            Some("All checks passed")
        );
        assert_eq!(
            engine.run().step("verify").unwrap().session_id.as_deref(),
            Some("sess-v1")
        );
        assert_eq!(
            engine.run().step("implement").unwrap().status,
            StepStatus::NeedsApproval
        );

        // 8. Explicitly approve implement
        engine.approve_step("implement").unwrap();
        assert_eq!(
            engine.run().step("implement").unwrap().status,
            StepStatus::Approved
        );
        assert!(engine.is_complete());
    }

    #[test]
    fn circuit_breaker_blocks_after_max_retries() {
        let mut engine = WorkflowEngine::new(sample_plan_impl_verify()).unwrap();
        engine.start_step("plan", None).unwrap();
        engine
            .complete_worker_step("plan", "plan".into(), None, None)
            .unwrap();
        engine.approve_step("plan").unwrap();

        assert_eq!(engine.request_bug_fix("implement", "fix 1").unwrap(), 1);
        assert_eq!(engine.request_bug_fix("implement", "fix 2").unwrap(), 2);

        let err = engine.request_bug_fix("implement", "fix 3").unwrap_err();
        assert!(matches!(
            err,
            SynodError::MaxRetriesReached {
                attempts: 2,
                max_retries: 2,
                ..
            }
        ));
        assert_eq!(
            engine.run().step("implement").unwrap().status,
            StepStatus::Blocked("Max retries reached".to_string())
        );
        assert!(engine.has_blocked());
    }

    #[test]
    fn verifier_requires_shell_check_when_configured() {
        let mut engine = WorkflowEngine::new(sample_plan_impl_verify()).unwrap();
        engine.start_step("plan", None).unwrap();
        engine
            .complete_worker_step("plan", "plan".into(), None, None)
            .unwrap();
        engine.approve_step("plan").unwrap();

        engine.start_step("implement", None).unwrap();
        engine
            .complete_worker_step("implement", "done".into(), None, None)
            .unwrap();
        assert_eq!(
            engine.run().step("implement").unwrap().status,
            StepStatus::NeedsVerification
        );
        assert_eq!(engine.run().step("verify").unwrap().status, StepStatus::Ready);

        engine.start_step("verify", None).unwrap();

        let err = engine
            .submit_verification(
                "verify",
                VerifierReport {
                    command: Some("cargo test".into()),
                    exit_code: None,
                    log: String::new(),
                    llm_verdict_passed: true,
                    notes: "Skipped tests".into(),
                },
                None,
            )
            .unwrap_err();
        assert!(matches!(err, SynodError::VerifierRequired { .. }));
    }

    #[test]
    fn submit_verification_persists_session_id_and_output_on_verify_step() {
        let mut engine = WorkflowEngine::new(sample_plan_impl_verify()).unwrap();
        engine.start_step("plan", None).unwrap();
        engine
            .complete_worker_step("plan", "plan".into(), None, None)
            .unwrap();
        engine.approve_step("plan").unwrap();

        engine.start_step("implement", None).unwrap();
        engine
            .complete_worker_step("implement", "code".into(), None, Some("sess-impl".into()))
            .unwrap();

        engine.start_step("verify", None).unwrap();
        let report = VerifierReport {
            command: Some("cargo test".into()),
            exit_code: Some(0),
            log: "test ok".into(),
            llm_verdict_passed: true,
            notes: "Verifier notes and review output".into(),
        };
        let passed = engine
            .submit_verification("verify", report, Some("sess-verify-123".into()))
            .unwrap();
        assert!(passed);

        let verify_step = engine.run().step("verify").unwrap();
        assert_eq!(
            verify_step.last_output.as_deref(),
            Some("Verifier notes and review output")
        );
        assert_eq!(
            verify_step.session_id.as_deref(),
            Some("sess-verify-123")
        );
        assert_eq!(verify_step.status, StepStatus::Approved);

        let implement_step = engine.run().step("implement").unwrap();
        assert_eq!(implement_step.status, StepStatus::NeedsApproval);
    }

    #[test]
    fn steer_step_bumps_revision_by_one_and_handles_pending_directive() {
        let mut engine = WorkflowEngine::new(sample_plan_impl_verify()).unwrap();
        let initial_rev = engine.run().step("plan").unwrap().revision;
        assert_eq!(initial_rev, 1);
        assert_eq!(engine.run().step("plan").unwrap().pending_directive, None);

        // Steer plan step with a directive
        let new_rev = engine
            .steer_step("plan", "Redo plan with focus on telemetry")
            .unwrap();
        assert_eq!(new_rev, 2);
        assert_eq!(engine.run().step("plan").unwrap().revision, 2);
        assert_eq!(
            engine.run().step("plan").unwrap().pending_directive.as_deref(),
            Some("Redo plan with focus on telemetry")
        );

        // Context without explicit directive consumes pending_directive
        let ctx = engine.build_verbatim_context("plan", None).unwrap();
        assert!(ctx.contains("## Boss / User Directive\nRedo plan with focus on telemetry"));

        // Context with explicit directive override takes precedence
        let ctx_override = engine
            .build_verbatim_context("plan", Some("Explicit override directive"))
            .unwrap();
        assert!(ctx_override.contains("## Boss / User Directive\nExplicit override directive"));
        assert!(!ctx_override.contains("Redo plan with focus on telemetry"));

        // Complete the step and ensure pending_directive is cleared
        engine.start_step("plan", None).unwrap();
        engine
            .complete_worker_step("plan", "Telemetry plan v2".into(), None, None)
            .unwrap();
        assert_eq!(engine.run().step("plan").unwrap().pending_directive, None);
    }

    #[test]
    fn rollback_step_resets_to_ready_clears_diff_and_propagates_staleness() {
        let mut engine = WorkflowEngine::new(sample_plan_impl_verify()).unwrap();

        // 1. Run plan (without running implement yet) and roll back plan:
        //    downstream Pending steps stay Pending.
        engine.start_step("plan", Some("snap-plan".into())).unwrap();
        engine
            .complete_worker_step("plan", "Plan v1".into(), Some("diff-plan".into()), None)
            .unwrap();
        assert_eq!(
            engine.run().step("plan").unwrap().status,
            StepStatus::NeedsApproval
        );
        assert_eq!(
            engine.run().step("implement").unwrap().status,
            StepStatus::Pending
        );

        engine.rollback_step("plan").unwrap();
        let plan_after = engine.run().step("plan").unwrap();
        assert_eq!(plan_after.status, StepStatus::Ready);
        assert_eq!(plan_after.last_diff, None);
        assert_eq!(
            engine.run().step("implement").unwrap().status,
            StepStatus::Pending
        );
        assert_eq!(
            engine.run().step("verify").unwrap().status,
            StepStatus::Pending
        );

        // 2. Approve plan, complete implement (with diff), fail verify, then rollback implement:
        //    implement resets to Ready, last_diff cleared, verify becomes Stale.
        engine.start_step("plan", None).unwrap();
        engine
            .complete_worker_step("plan", "Plan v1".into(), None, None)
            .unwrap();
        engine.approve_step("plan").unwrap();

        engine.start_step("implement", Some("snap-impl".into())).unwrap();
        engine
            .complete_worker_step(
                "implement",
                "Applied edit".into(),
                Some("diff --git a/x b/x\n+bad".into()),
                None,
            )
            .unwrap();
        engine.start_step("verify", None).unwrap();
        engine
            .submit_verification(
                "verify",
                VerifierReport {
                    command: Some("cargo test".into()),
                    exit_code: Some(1),
                    log: "FAILED".into(),
                    llm_verdict_passed: false,
                    notes: "Failed".into(),
                },
                None,
            )
            .unwrap();

        engine.rollback_step("implement").unwrap();
        let impl_after = engine.run().step("implement").unwrap();
        assert_eq!(impl_after.status, StepStatus::Ready);
        assert_eq!(impl_after.last_diff, None);
        assert_eq!(engine.run().step("plan").unwrap().status, StepStatus::Approved);
        assert_eq!(engine.run().step("verify").unwrap().status, StepStatus::Stale);
    }

    #[test]
    fn verifier_prompt_marks_deterministic_shell_check_authoritative() {
        let engine = WorkflowEngine::new(sample_plan_impl_verify()).unwrap();
        let verify_prompt = engine.build_verbatim_context("verify", None).unwrap();
        assert!(verify_prompt.contains("Deterministic Shell Check"));
        assert!(verify_prompt.contains("authoritative"));
        assert!(verify_prompt.contains("command-invocation aliases"));

        let impl_prompt = engine.build_verbatim_context("implement", None).unwrap();
        assert!(!impl_prompt.contains("## Verification Rules"));
    }

    #[test]
    fn steer_and_complete_prevent_stale_ghost_diffs() {
        let mut engine = WorkflowEngine::new(sample_plan_impl_verify()).unwrap();
        engine.start_step("plan", None).unwrap();
        engine
            .complete_worker_step("plan", "Plan v1".into(), None, None)
            .unwrap();
        engine.approve_step("plan").unwrap();

        // 1. First implement run captures a diff and snapshot
        engine.start_step("implement", Some("snap-v1".into())).unwrap();
        engine
            .complete_worker_step(
                "implement",
                "Applied edit v1".into(),
                Some("diff --git a/x b/x\n+v1".into()),
                None,
            )
            .unwrap();
        assert!(engine.run().step("implement").unwrap().last_diff.is_some());
        assert!(
            engine
                .run()
                .step("implement")
                .unwrap()
                .last_snapshot
                .is_some()
        );

        // 2. Steer implement clears last_diff and last_snapshot
        engine.steer_step("implement", "Revert and try clean approach").unwrap();
        assert_eq!(engine.run().step("implement").unwrap().last_diff, None);
        assert_eq!(engine.run().step("implement").unwrap().last_snapshot, None);

        // 3. Also test complete_worker_step overwriting a pre-existing Some(diff) with None
        engine.start_step("implement", Some("snap-v2".into())).unwrap();
        engine
            .complete_worker_step(
                "implement",
                "Applied edit v2".into(),
                Some("diff --git a/x b/x\n+v2".into()),
                None,
            )
            .unwrap();
        assert!(engine.run().step("implement").unwrap().last_diff.is_some());

        // Trigger bug fix (which does not clear last_diff on its own), then complete with None diff
        engine.request_bug_fix("implement", "retry").unwrap();
        engine.start_step("implement", None).unwrap();
        engine
            .complete_worker_step("implement", "No edits made".into(), None, None)
            .unwrap();
        assert_eq!(engine.run().step("implement").unwrap().last_diff, None);

        // 4. Verifier prompt explicitly states empty diff when upstream implementer modified no files
        let verify_prompt = engine.build_verbatim_context("verify", None).unwrap();
        assert!(verify_prompt.contains("### Upstream Step `implement` Diff"));
        assert!(verify_prompt.contains("(empty diff — no files were modified in the workspace)"));
        assert!(!verify_prompt.contains("+v2"));
    }

    #[test]
    fn select_ready_batch_respects_concurrency_and_serializes_writers() {
        // 1. Multiple ready read-only steps run in parallel up to max_concurrency
        let mut plan_a = StepNode::new("plan_a", "Plan A", RoleKind::Planner, RunnerKind::CodexCli, "a");
        plan_a.status = StepStatus::Ready;
        let mut plan_b = StepNode::new("plan_b", "Plan B", RoleKind::Planner, RunnerKind::ClaudeCli, "b");
        plan_b.status = StepStatus::Ready;
        let mut verify_c = StepNode::new("verify_c", "Verify C", RoleKind::Verifier, RunnerKind::CodexCli, "c");
        verify_c.status = StepStatus::Ready;

        let run_ro = WorkflowRun::new(
            "Parallel RO",
            "/tmp/repo",
            RunnerKind::CodexCli,
            None,
            2,
            vec![plan_a, plan_b, verify_c],
        );
        assert_eq!(select_ready_batch(&run_ro), vec!["plan_a", "plan_b"]);

        // 2. Write-capable steps are serialized (at most 1 per batch), while read-only
        //    steps still fill remaining concurrency slots.
        let mut impl_a =
            StepNode::new("impl_a", "Impl A", RoleKind::Implementer, RunnerKind::CodexCli, "ia");
        impl_a.status = StepStatus::Ready;
        let mut ui_b = StepNode::new("ui_b", "UI B", RoleKind::UiBot, RunnerKind::CodexCli, "ub");
        ui_b.status = StepStatus::Ready;
        let mut plan_c =
            StepNode::new("plan_c", "Plan C", RoleKind::Planner, RunnerKind::ClaudeCli, "pc");
        plan_c.status = StepStatus::Ready;

        let mut run_mixed = WorkflowRun::new(
            "Mixed batch",
            "/tmp/repo",
            RunnerKind::CodexCli,
            None,
            3,
            vec![impl_a, ui_b, plan_c],
        );
        assert_eq!(select_ready_batch(&run_mixed), vec!["impl_a", "plan_c"]);

        // If a write-capable step is already Running, no second write-capable step can join.
        run_mixed.steps[0].status = StepStatus::Running;
        assert_eq!(select_ready_batch(&run_mixed), vec!["plan_c"]);

        // 3. Steps with unapproved dependencies are excluded even if marked Ready
        let mut dep_unapproved =
            StepNode::new("dep", "Dep", RoleKind::Planner, RunnerKind::CodexCli, "d");
        dep_unapproved.status = StepStatus::NeedsApproval;
        let mut child =
            StepNode::new("child", "Child", RoleKind::Planner, RunnerKind::CodexCli, "ch")
                .with_depends_on(["dep"]);
        child.status = StepStatus::Ready;
        let run_unmet = WorkflowRun::new(
            "Unmet deps",
            "/tmp/repo",
            RunnerKind::CodexCli,
            None,
            2,
            vec![dep_unapproved, child],
        );
        assert!(select_ready_batch(&run_unmet).is_empty());
    }
    #[test]
    fn batch_reserves_single_handoff_and_bounds_capacity_by_steps() {
        let make = |id, runner| StepNode::new(id, id, RoleKind::Planner, runner, "");
        let run = WorkflowRun::new("goal", ".", RunnerKind::CodexCli, None, usize::MAX, vec![
            make("a", RunnerKind::BrowserHandoff), make("b", RunnerKind::BrowserHandoff),
            make("c", RunnerKind::CodexCli),
        ]);
        let engine = WorkflowEngine::new(run).unwrap();
        assert_eq!(select_ready_batch(engine.run()), ["a", "c"]);
    }

    #[test]
    fn sibling_reviews_must_all_pass_before_target_can_be_approved() {
        for results in [[true, false], [false, true], [true, true]] {
            let worker = StepNode::new("work", "Work", RoleKind::Implementer, RunnerKind::CodexCli, "")
                .with_requires_verification(true);
            let review = |id| StepNode::new(id, id, RoleKind::Verifier, RunnerKind::ClaudeCli, "")
                .with_depends_on(["work"]);
            let run = WorkflowRun::new("goal", ".", RunnerKind::CodexCli, None, 2,
                                       vec![worker, review("a"), review("b")]);
            let mut engine = WorkflowEngine::new(run).unwrap();
            engine.start_step("work", None).unwrap();
            engine.complete_worker_step("work", "done".into(), None, None).unwrap();
            for (id, passed) in ["a", "b"].into_iter().zip(results) {
                engine.start_step(id, None).unwrap();
                engine.submit_verification(id, VerifierReport {
                    command: None, exit_code: Some(0), log: String::new(),
                    llm_verdict_passed: passed, notes: String::new(),
                }, None).unwrap();
                if id == "a" { assert!(engine.approve_step("work").is_err()); }
            }
            if results == [true,true] {
                engine.approve_step("work").unwrap();
                engine.request_bug_fix("b","check again").unwrap();
                assert_eq!(engine.run().step("work").unwrap().status,StepStatus::NeedsVerification);
                assert!(engine.approve_step("work").is_err());
                engine.start_step("b",None).unwrap();
                assert!(engine.run().step("b").unwrap().last_verifier_log.is_none());
                engine.fail_step("b","interrupted").unwrap();
                assert!(engine.approve_step("work").is_err());
            } else {
                assert!(engine.approve_step("work").is_err());
            }
        }
    }

    #[test]
    fn configured_inline_command_cannot_be_bypassed_by_optional_review() {
        let step = StepNode::new("work", "Work", RoleKind::Implementer, RunnerKind::CodexCli, "")
            .with_verify_command("false").with_requires_verification(false);
        let mut e = WorkflowEngine::new(WorkflowRun::new("test", ".", RunnerKind::CodexCli, None, 1, vec![step])).unwrap();
        e.start_step("work", None).unwrap();
        e.complete_worker_step("work", "output".into(), None, None).unwrap();
        assert!(e.approve_step("work").is_err());
        assert!(!e.submit_verification("work", VerifierReport {
            command: Some("false".into()), exit_code: Some(1),
            log: String::new(), notes: String::new(), llm_verdict_passed: true,
        }, None).unwrap());
        assert!(e.approve_step("work").is_err());
    }

    #[test]
    fn next_turn_index_preserves_gaps_from_partial_batches() {
        let mut e = WorkflowEngine::new(sample_plan_impl_verify()).unwrap();
        let turn = BotTurn::new(e.run().id.clone(), "plan", 2, 1, RoleKind::Planner,
            RunnerKind::CodexCli, "prompt", "output");
        e.record_turn(turn).unwrap();
        assert_eq!(e.next_turn_index(), 3);
    }

}
