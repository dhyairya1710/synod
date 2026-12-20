//! Project-wide tasks. The journal stores the engine state and decisions together.
pub(crate) mod agents;
mod git;
mod json_values;
use super::{Result, STORAGE, State, Workflows, agent};
use crate::{
    http::{error, parse_json},
    workspace::{failure, reply},
};
use agents::executable;
use axum::{
    extract::Request,
    http::{Method, StatusCode},
    response::Response,
};
use git::Repo;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{path::Path, sync::Arc, time::Duration};
use synod_core::{RoleKind, RunnerKind, StepNode, VerifierReport, WorkflowEngine, WorkflowRun};
use synod_runtime::{CancellationToken, with_workspace_lock};

#[derive(Serialize, Deserialize, Clone, Copy, PartialEq, Debug)]
#[serde(rename_all = "lowercase")]
enum Check {
    Node,
    Npm,
    Cargo,
    Python,
}
#[derive(Serialize, Deserialize, Clone, Debug)]
struct CheckEvidence {
    base: String,
    tree: String,
    command: Check,
    exit: i32,
    log: String,
}
#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(deny_unknown_fields)]
struct Settings {
    runner: String,
    planner: String,
    reviewer: String,
    model: String,
    mode: String,
    profile: String,
    check: Check,
    retries: u32,
    budget: usize,
    window: usize,
    pins: Vec<String>,
    #[serde(default, rename = "limitToPins")]
    limit_to_pins: bool,
    #[serde(default, rename = "plannerModel")]
    planner_model: String,
    #[serde(default, rename = "reviewerModel")]
    reviewer_model: String,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Edit {
    path: String,
    find: String,
    replace: String,
}
#[derive(Deserialize)]
struct Plan {
    plan: String,
    paths: Vec<String>,
}
#[derive(Serialize, Deserialize, Clone, Debug)]
struct Task {
    id: String,
    goal: String,
    status: String,
    version: u32,
    config: Settings,
    base: String,
    plan: String,
    paths: Vec<String>,
    tree: String,
    diff: String,
    exit: Option<i32>,
    log: String,
    #[serde(default)]
    checks: Vec<CheckEvidence>,
    events: Vec<String>,
    branch: String,
    error: String,
    feedback: String,
    calls: usize,
    estimated: usize,
    #[serde(default)]
    charged: usize,
    last_input: usize,
    #[serde(default)]
    last_reported_input: usize,
    #[serde(default)]
    overhead: std::collections::BTreeMap<String, usize>,
    reported: usize,
    cached: usize,
    #[serde(default)]
    reported_input: usize,
    #[serde(default)]
    reported_output: usize,
    #[serde(default)]
    reported_calls: usize,
    dag: Option<WorkflowRun>,
}
impl Settings {
    // Also enforce on resumed journals. Disabled options remain deserializable.
    fn authorize(&self) -> Result<()> {
        if self.mode == "autonomous"
            || (self.mode != "ask" && (!cfg!(windows) || self.check != Check::Node))
        {
            return Err("isolation_unavailable");
        }
        // Isolation cannot be composed with a trusted role on the same task.
        // Recheck on resumed journals too.
        let roles = [&self.runner, &self.planner, &self.reviewer];
        if roles.iter().any(|r| r.as_str() == "codex-api")
            && (roles.iter().any(|r| r.as_str() != "codex-api")
                || self.mode != "guided"
                || self.profile != "efficient"
                || [&self.model, &self.planner_model, &self.reviewer_model]
                    .iter()
                    .any(|m| !matches!(m.as_str(), "" | "gpt-5.3-codex")))
        {
            return Err("agent_isolated_roles");
        }
        for id in roles {
            if !agents::supported(id) {
                return Err("agent_restricted");
            }
        }
        Ok(())
    }
}
impl Task {
    fn new(goal: String, config: Settings) -> Result<Self> {
        if goal.trim().is_empty()
            || goal.len() > 8000
            || [&config.model, &config.planner_model, &config.reviewer_model]
                .iter()
                .any(|m| agents::invalid_model(m))
            || !(2048..=2_000_000).contains(&config.budget)
            || !(8192..=2_000_000).contains(&config.window)
            || config.retries > 3
            || (config.limit_to_pins && config.pins.is_empty())
            || config.pins.len() > 8
            || config.pins.iter().any(|p| !git::allowed(p))
            || !matches!(
                config.profile.as_str(),
                "efficient" | "balanced" | "council" | "custom"
            )
            || !matches!(
                config.mode.as_str(),
                "ask" | "guided" | "autonomous" | "custom"
            )
            || [&config.runner, &config.planner, &config.reviewer]
                .iter()
                .any(|r| {
                    !matches!(
                        r.as_str(),
                        "local" | "codex" | "codex-api" | "claude" | "agy" | "opencode"
                    )
                })
        {
            return Err("invalid_input");
        }
        let handoff = RunnerKind::ManualHandoff;
        let dag = WorkflowRun::new(
            &goal,
            "isolated",
            handoff,
            None,
            1,
            vec![
                StepNode::new(
                    "plan",
                    "Plan",
                    RoleKind::Planner,
                    handoff,
                    "Discover paths and plan",
                )
                .with_requires_verification(false),
                StepNode::new(
                    "implement",
                    "Build",
                    RoleKind::Implementer,
                    handoff,
                    "Edit only planned files",
                )
                .with_depends_on(["plan"])
                .with_max_retries(config.retries)
                .with_requires_verification(true),
                StepNode::new(
                    "verify",
                    "Check",
                    RoleKind::Verifier,
                    handoff,
                    "Run host checks",
                )
                .with_depends_on(["implement"])
                .with_verify_command(format!("{:?}", config.check))
                .with_requires_verification(false),
            ],
        );
        let dag = WorkflowEngine::new(dag)
            .map_err(|_| "invalid_state")?
            .into_run();
        Ok(Self {
            id: dag.id.clone(),
            goal,
            config,
            dag: Some(dag),
            status: "running".into(),
            version: 1,
            plan: String::new(),
            base: String::new(),
            paths: vec![],
            tree: String::new(),
            diff: String::new(),
            exit: None,
            log: String::new(),
            checks: vec![],
            events: vec![],
            branch: String::new(),
            error: String::new(),
            feedback: String::new(),
            calls: 0,
            estimated: 0,
            charged: 0,
            last_input: 0,
            last_reported_input: 0,
            overhead: Default::default(),
            reported: 0,
            cached: 0,
            reported_input: 0,
            reported_output: 0,
            reported_calls: 0,
        })
    }
    fn record_check(&mut self, exit: i32, log: String) {
        self.checks.push(CheckEvidence {
            base: self.base.clone(),
            tree: self.tree.clone(),
            command: self.config.check,
            exit,
            log: log.clone(),
        });
        self.exit = Some(exit);
        self.log = log;
    }
    fn set_candidate(&mut self, candidate: (String, String)) {
        (self.tree, self.diff) = candidate;
        // A failed or interrupted verification must never display another tree's evidence.
        self.exit = None;
        self.log.clear();
    }
    fn source(&self) -> &str {
        if self.tree.is_empty() {
            &self.base
        } else {
            &self.tree
        }
    }
    fn public(&self) -> Value {
        let mut value = json!(self);
        value.as_object_mut().unwrap().remove("dag");
        value.as_object_mut().unwrap().remove("overhead");
        value
    }
    fn save(&self, state: &State) -> Result<()> {
        state.db.execute("INSERT INTO tasks(id,data) VALUES (?1,?2) ON CONFLICT(id) DO UPDATE SET data=excluded.data",
            rusqlite::params![self.id,serde_json::to_string(self).map_err(|_|STORAGE)?]).map_err(|_|STORAGE)?;
        Ok(())
    }
    fn event(&mut self, host: &Workflows, message: impl Into<String>) -> Result<()> {
        self.events.push(message.into());
        let s = host.state.lock().map_err(|_| STORAGE)?;
        self.save(&s)
    }
    fn run(&mut self, host: &Workflows, cancel: &CancellationToken, action: &str) -> Result<()> {
        ensure_grant(host)?;
        let repo = Repo {
            root: host.workspace.project.root(),
            cancel,
        };
        let mut engine =
            WorkflowEngine::from_existing(self.dag.clone().ok_or(STORAGE)?).map_err(|_| STORAGE)?;
        if action == "start" {
            self.event(host, "Reading committed Git paths")?;
            self.base = repo.base()?;
            engine
                .start_step("plan", None)
                .map_err(|_| "invalid_state")?;
            let mut plan: Plan = if self.config.mode == "custom"
                && self.config.limit_to_pins
                && self.config.profile == "efficient"
            {
                self.event(host, "Pinned scope · skipped model discovery")?;
                Plan {
                    plan: "Apply your instructions to the pinned files only. Run the selected check and present the diff for review.".into(),
                    paths: self.config.pins.clone(),
                }
            } else {
                let names = repo.files(&self.base, &self.goal)?;
                let cap = (self.config.window * 2).min(36000);
                let mut inventory = String::new();
                for p in &names {
                    if self.config.limit_to_pins && !self.config.pins.contains(p) {
                        continue;
                    }
                    if inventory.len() + p.len() + 1 > cap {
                        break;
                    }
                    inventory.push_str(p);
                    inventory.push('\n');
                }
                let request = json!({"task":self.goal,"rankedPaths":inventory,"pinnedPaths":self.config.pins});
                let raw=self.ask(host,cancel,"plan",r#"Choose the relevant source and test paths from the Git inventory. New UTF-8 files allowed. Return JSON only: {"plan":"concise steps and success criteria","paths":["path"]}. No tools."#,request)?;
                agents::parse(&raw)?
            };
            if self.config.limit_to_pins && plan.paths.iter().any(|p| !self.config.pins.contains(p))
            {
                return Err("outside_plan");
            }
            for pin in &self.config.pins {
                if !plan.paths.contains(pin) {
                    plan.paths.push(pin.clone());
                }
            }
            if plan.paths.is_empty()
                || plan.paths.len() > 32
                || plan.paths.iter().any(|p| !git::allowed(p))
                || plan.plan.trim().is_empty()
                || plan.plan.len() > 8000
            {
                return Err("invalid_plan");
            }
            let mut unique = std::collections::HashSet::new();
            if !plan.paths.iter().all(|p| unique.insert(p.to_lowercase())) {
                return Err("invalid_plan");
            }
            self.plan = plan.plan;
            self.paths = plan.paths;
            engine
                .complete_worker_step("plan", self.plan.clone(), None, None)
                .map_err(|_| "invalid_state")?;
            self.dag = Some(engine.run().clone());
            self.status = if self.config.mode == "ask" {
                "answered"
            } else {
                "planned"
            }
            .into();
            return Ok(());
        }
        if repo.base()? != self.base {
            return Err("stale_revision");
        }
        if action == "revise" {
            engine
                .steer_step("implement", &self.feedback)
                .map_err(|_| "invalid_state")?;
        } else {
            engine.approve_step("plan").map_err(|_| "invalid_state")?;
        }
        loop {
            cancel.check().map_err(|_| "cancelled")?;
            engine
                .start_step("implement", Some(self.source().to_string()))
                .map_err(|_| "invalid_state")?;
            self.dag = Some(engine.run().clone());
            ensure_grant(host)?;
            let names = repo.files(self.source(), &self.goal)?;
            let mut files = serde_json::Map::new();
            let mut total = 0;
            for path in &self.paths {
                let body = if names.contains(path) {
                    repo.read(self.source(), path)?
                } else {
                    String::new()
                };
                total += body.len();
                if total > 235000 {
                    return Err("context_limit");
                }
                files.insert(path.clone(), Value::String(body));
            }
            let mut request = json!({"task":self.goal,"approvedPlan":self.plan,"files":files,"feedback":self.feedback,"lastCheck":self.log});
            if self.config.profile == "council" && self.tree.is_empty() {
                let advice = self.ask(
                    host,
                    cancel,
                    "review",
                    "Find one risk in the proposed plan. Return a brief suggestion. No tools.",
                    request.clone(),
                )?;
                request["advice"] = json!(advice);
            }
            let typed = json_values::applies(&self.config.runner, &self.config.model, &request);
            let raw=self.ask(host,cancel,"implement",r#"Return a JSON array only: [{"path":"path","find":"exact unique source substring","replace":"new text"}]. One replacement per affected file. For example, changing port from 80 to 81 in server.json: [{"path":"server.json","find":"80","replace":"81"}]. Use the smallest unambiguous span covering the edits. Use an empty find only for empty or new files. Do not change unrelated code or weaken tests. No tools."#,request.clone())?;
            let edits: Vec<Edit> = if typed {
                json_values::edits(&request, &raw)?
            } else {
                agents::parse(&raw)?
            };
            ensure_grant(host)?;
            self.set_candidate(repo.candidate(self, edits)?);
            engine
                .complete_worker_step(
                    "implement",
                    "Candidate ready".into(),
                    Some(self.diff.clone()),
                    None,
                )
                .map_err(|_| "invalid_state")?;
            engine
                .start_step("verify", None)
                .map_err(|_| "invalid_state")?;
            self.dag = Some(engine.run().clone());
            self.event(host, "Running approved checks on a private copy")?;
            let (exit, log) = repo.verify(self)?;
            self.record_check(exit, log);
            self.events
                .push(format!("{} · exit {exit}", &self.tree[..10]));
            let mut notes = format!("Host checks exited with {exit}");
            let mut pass = exit == 0;
            if pass && self.config.profile != "efficient" {
                notes=self.ask(host,cancel,"review","Independently check the diff against the plan. Reply PASS on the first line if correct, otherwise FAIL and describe the problem. No tools.",json!({"task":self.goal,"plan":self.plan,"diff":self.diff,"check":self.log}))?;
                pass = notes.lines().next().is_some_and(|s| s.trim() == "PASS");
                self.log.push_str(&format!("\nReviewer: {notes}"));
            }
            let report = VerifierReport {
                command: Some(format!("{:?}", self.config.check)),
                exit_code: Some(exit),
                log: self.log.clone(),
                llm_verdict_passed: pass,
                notes,
            };
            let ok = engine
                .submit_verification("verify", report, None)
                .map_err(|_| "invalid_state")?;
            self.dag = Some(engine.run().clone());
            if ok {
                self.events
                    .push("Project checks passed. Waiting for branch approval.".into());
                self.status = "review".into();
                return Ok(());
            }
            self.event(host, "Check failed. Prior review invalidated.")?;
            if engine.request_bug_fix("implement", &self.log).is_err() {
                self.dag = Some(engine.into_run());
                self.status = "blocked".into();
                return Ok(());
            }
            self.event(host, "Repairing the implementation with the approved plan")?;
        }
    }
}

#[cfg(test)]
fn test_task() -> Task {
    let config = serde_json::from_value(json!({
        "runner":"local","planner":"local","reviewer":"local","mode":"guided","profile":"efficient",
        "check":"node","budget":3000,"window":16000,"retries":2,"pins":[],"model":"model"
    }))
    .unwrap();
    Task::new("Check the change".into(), config).unwrap()
}

#[cfg(windows)]
#[test]
fn isolated_roles_are_all_or_nothing() {
    let mut task = test_task().config;
    task.runner = "codex-api".into();
    task.model = String::new();
    assert_eq!(task.authorize(), Err("agent_isolated_roles"));
    task.planner = task.runner.clone();
    task.reviewer = task.runner.clone();
    if cfg!(windows) {
        assert_eq!(task.authorize(), Ok(()));
    }
    task.mode = "ask".into();
    assert_eq!(task.authorize(), Err("agent_isolated_roles"));
    task.mode = "guided".into();
    task.model = "unapproved".into();
    assert_eq!(task.authorize(), Err("agent_isolated_roles"));
}

#[test]
fn restricted_options_are_readable_but_cannot_execute() {
    let mut config = test_task().config;
    config.mode = "autonomous".into();
    assert_eq!(config.authorize(), Err("isolation_unavailable"));
    config.mode = "guided".into();
    for check in [Check::Cargo, Check::Npm, Check::Python] {
        config.check = check;
        assert_eq!(config.authorize(), Err("isolation_unavailable"));
    }
    config.mode = "ask".into();
    config.planner = "unsupported".into();
    assert_eq!(config.authorize(), Err("agent_restricted"));
    config.planner = "local".into();
    assert_eq!(config.authorize(), Ok(()));
}

#[test]
fn new_candidate_invalidates_previous_check_evidence_before_verification() {
    let mut task = test_task();
    task.set_candidate(("previous".into(), "old diff".into()));
    task.exit = Some(1);
    task.log = "previous check failed".into();
    task.set_candidate(("repair".into(), "new diff".into()));
    let saved = task.public();
    assert_eq!(saved["tree"], "repair");
    assert_eq!(saved["diff"], "new diff");
    assert_eq!(saved["log"], "");
    assert!(saved["exit"].is_null());
}

#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "lowercase", deny_unknown_fields)]
enum Operation {
    Start {
        goal: String,
        config: Box<Settings>,
    },
    Get {
        id: String,
    },
    Cancel {
        id: String,
    },
    Approve {
        id: String,
        version: u32,
    },
    Revise {
        id: String,
        version: u32,
        feedback: String,
    },
    Reject {
        id: String,
        version: u32,
    },
    Publish {
        id: String,
        version: u32,
        tree: String,
    },
}
fn ensure_grant(host: &Workflows) -> Result<()> {
    let current = crate::workspace::Workspace::open(host.workspace.project.root())
        .map_err(|_| "workspace_unavailable")?;
    if current.id != host.workspace.id {
        return Err("workspace_unavailable");
    }
    Ok(())
}

fn load(state: &State, id: &str) -> Result<Task> {
    let data: String = state
        .db
        .query_row("SELECT data FROM tasks WHERE id=?1", [id], |r| r.get(0))
        .map_err(|_| "not_found")?;
    serde_json::from_str(&data).map_err(|_| STORAGE)
}
// Recover a lost publication acknowledgement without replaying the Git operation.
// A real branch with a different tree or parent is never accepted or moved.
pub(super) fn recover_publications(state: &State, root: &Path) -> Result<()> {
    let ids = state
        .db
        .prepare("SELECT id FROM tasks WHERE json_extract(data,'$.status') = 'publishing'")
        .map_err(|_| STORAGE)?
        .query_map([], |row| row.get::<_, String>(0))
        .map_err(|_| STORAGE)?
        .collect::<rusqlite::Result<Vec<_>>>()
        .map_err(|_| STORAGE)?;
    for id in ids {
        let mut t = load(state, &id)?;
        let token = CancellationToken::new();
        let repo = Repo {
            root,
            cancel: &token,
        };
        let branch = format!("synod/{}", t.id);
        let actual = repo.git(&[
            "log",
            "-1",
            "--format=%T %P",
            &format!("refs/heads/{branch}"),
            "--",
        ]);
        if actual.is_ok_and(|v| v.trim() == format!("{} {}", t.tree, t.base)) {
            t.branch = branch;
            t.status = "published".into();
        } else {
            t.status = "interrupted".into();
            t.error = "branch_conflict".into();
            t.events.push(format!(
                "Inspect {branch} before retrying. No ref was changed during recovery."
            ));
        }
        t.version += 1;
        t.save(state)?;
    }
    Ok(())
}

fn dispatch(host: Arc<Workflows>, op: Option<Operation>) -> Result<Value> {
    let mut s = host.state.lock().map_err(|_| STORAGE)?;
    if s.closing {
        return Err(STORAGE);
    }
    let Some(op) = op else {
        let mut query=s.db.prepare("SELECT id,json_extract(data,'$.goal'),json_extract(data,'$.status') FROM tasks ORDER BY rowid DESC").map_err(|_|STORAGE)?;
        let rows=query.query_map([],|row|Ok(json!({"id":row.get::<_,String>(0)?,"goal":row.get::<_,String>(1)?,"status":row.get::<_,String>(2)?}))).map_err(|_|STORAGE)?
            .collect::<rusqlite::Result<Vec<_>>>().map_err(|_|STORAGE)?;
        return Ok(
            json!({"history":rows,"agents":agents::available(&host),"git":executable("git").is_some(),"isolatedNode":cfg!(windows) && executable("node").is_some()}),
        );
    };
    if let Operation::Get { id } = &op {
        return Ok(json!({"task":load(&s,id)?.public()}));
    }
    if let Operation::Cancel { id } = &op {
        let (_, token) = s
            .repository
            .as_ref()
            .filter(|(key, _)| key == id)
            .ok_or("invalid_state")?;
        token.cancel();
        return Ok(json!({"task":load(&s,id)?.public()}));
    }
    if s.repository.is_some() || s.active.is_some() {
        return Err("workspace_busy");
    }
    let (mut task, action) = match op {
        Operation::Start { goal, config } => {
            config.authorize()?;
            (Task::new(goal, *config)?, "start")
        }
        Operation::Get { .. } | Operation::Cancel { .. } => unreachable!(),
        other => {
            let (id, version) = match &other {
                Operation::Approve { id, version }
                | Operation::Publish { id, version, .. }
                | Operation::Revise { id, version, .. }
                | Operation::Reject { id, version } => (id, *version),
                _ => unreachable!(),
            };
            let mut t = load(&s, id)?;
            if version != t.version {
                return Err("stale_revision");
            }
            if !matches!(other, Operation::Reject { .. }) {
                t.config.authorize()?;
            }
            t.version += 1;
            match other {
                Operation::Approve { .. } if t.status == "planned" => (t, "approve"),
                Operation::Revise { feedback, .. }
                    if matches!(t.status.as_str(), "review" | "blocked")
                        && !feedback.trim().is_empty()
                        && feedback.len() <= 4000 =>
                {
                    t.feedback = feedback;
                    (t, "revise")
                }
                Operation::Publish { tree, .. } if t.status == "review" && tree != t.tree => {
                    return Err("stale_revision");
                }
                Operation::Publish { tree, .. } if t.status == "review" && tree == t.tree => {
                    ensure_grant(&host)?;
                    let root = host.workspace.project.root();
                    let mut engine = WorkflowEngine::from_existing(t.dag.clone().ok_or(STORAGE)?)
                        .map_err(|_| STORAGE)?;
                    engine
                        .approve_step("implement")
                        .map_err(|_| "invalid_state")?;
                    if !engine.is_complete() {
                        return Err("invalid_state");
                    }
                    t.status = "publishing".into();
                    t.save(&s)?;
                    let publish = with_workspace_lock(root, || {
                        Repo {
                            root,
                            cancel: &CancellationToken::new(),
                        }
                        .publish(&t)
                    })
                    .map_err(|_| "workspace_busy")
                    .and_then(|r| r);
                    match publish {
                        Ok(branch) => t.branch = branch,
                        Err(e) => {
                            t.status = "review".into();
                            t.save(&s)?;
                            return Err(e);
                        }
                    }
                    t.dag = Some(engine.into_run());
                    t.status = "published".into();
                    t.save(&s)?;
                    return Ok(json!({"task":t.public()}));
                }
                Operation::Reject { .. }
                    if matches!(t.status.as_str(), "planned" | "review" | "blocked") =>
                {
                    t.status = "rejected".into();
                    t.save(&s)?;
                    return Ok(json!({"task":t.public()}));
                }
                _ => return Err("invalid_state"),
            }
        }
    };
    task.status = "running".into();
    task.save(&s)?;
    let token = CancellationToken::new();
    s.repository = Some((task.id.clone(), token.clone()));
    let response = json!({"task":task.public()});
    drop(s);
    tokio::task::spawn_blocking(move || {
        let result = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
            task.run(&host, &token, action)
        }))
        .unwrap_or(Err("execution_failed"));
        if let Ok(mut state) = host.state.lock() {
            if token.is_cancelled() {
                task.status = "cancelled".into();
            } else if let Err(code) = result {
                task.status = "failed".into();
                task.error = code.into();
            }
            task.version += 1;
            if task.save(&state).is_err() {
                state.closing = true;
            }
            state.repository = None;
        }
    });
    Ok(response)
}

pub async fn handle(host: Arc<Workflows>, req: Request) -> std::result::Result<Response, Response> {
    let op = match *req.method() {
        Method::GET => None,
        Method::POST => Some(parse_json::<Operation>(req, 240 * 1024).await?),
        _ => return Err(error(StatusCode::METHOD_NOT_ALLOWED, "method_not_allowed")),
    };
    tokio::task::spawn_blocking(move || dispatch(host, op))
        .await
        .map_err(|_| failure(STORAGE))?
        .map(reply)
        .map_err(failure)
}
