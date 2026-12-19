//! Shared project lease and journal for one-file proposals and repository tasks.
mod agent;
mod council;
pub(crate) mod repository;
mod review;
mod routes;
mod team;
pub(crate) use routes::{handle, limit, matches};
use team::Team;

use crate::{
    model_preference,
    workspace::{Workspace, revision},
};
use rusqlite::{Connection, OptionalExtension, params};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{
    io,
    path::{Path, PathBuf},
    sync::{Arc, Mutex},
    time::Duration,
};
use synod_conversation::{Service, Uuid};
use synod_runtime::CancellationToken;
use tokio::sync::watch;

type Result<T> = std::result::Result<T, &'static str>;
const STORAGE: &str = "storage";
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Create {
    task: String,
    path: String,
    revision: String,
    model: String,
    team: Team,
    guidance: Option<String>,
}

#[derive(Serialize, Deserialize, Clone, Copy, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
enum Status {
    Created,
    Planned,
    Running,
    Review,
    Rejected,
    Applying,
    Applied,
    Conflict,
    Recovery,
    Verified,
    VerificationFailed,
    Failed,
    Interrupted,
    Cancelled,
}

#[derive(Serialize, Deserialize)]
struct Record {
    id: String,
    task: String,
    path: String,
    model: String,
    revision: String,
    original: String,
    proposal: Option<String>,
    // ASTRA-013 reviews remain readable but cannot be started as Boss runs.
    #[serde(default)]
    team: Option<Team>,
    #[serde(default)]
    plan: Option<String>,
    #[serde(default)]
    advice: Vec<council::Opinion>,
    #[serde(default)]
    instructions: Option<String>,
    events: Vec<String>,
    status: Status,
    error: Option<String>,
}

fn is_guidance(path: &str) -> bool {
    path.rsplit('/')
        .next()
        .is_some_and(|name| name.eq_ignore_ascii_case("AGENTS.md"))
}

impl Record {
    fn summary(&self) -> Value {
        json!({"version":1,"id":self.id,"task":self.task,"path":self.path,"model":self.model,"revision":self.revision,"status":self.status,"events":self.events,"error":self.error,"advice":self.advice,"team":self.team,"plan":self.plan,"instructions":self.instructions})
    }
    fn event(&mut self, message: String) {
        if self.events.len() == 16 {
            self.events.remove(0);
        }
        self.events.push(message);
    }
}

struct Active {
    id: String,
    cancel: CancellationToken,
    updates: watch::Sender<Value>,
}
struct State {
    db: Connection,
    active: Option<Active>,
    closing: bool,
    repository: Option<(String, CancellationToken)>,
}
pub(crate) struct Workflows {
    pub(crate) workspace: Arc<Workspace>,
    engine: PathBuf,
    chat: Service,
    state: Mutex<State>,
}

impl State {
    fn save(&self, run: &Record) -> Result<()> {
        let data = serde_json::to_vec(run).map_err(|_| STORAGE)?;
        self.db
            .execute(
                "INSERT INTO reviews (id,data,pending) VALUES (?1,?2,?3)
 ON CONFLICT(id) DO UPDATE SET data=excluded.data,pending=excluded.pending",
                params![
                    run.id,
                    data,
                    matches!(run.status, Status::Running | Status::Applying)
                ],
            )
            .map_err(|_| STORAGE)?;
        Ok(())
    }
    fn load(&self, id: &str) -> Result<Record> {
        let bytes: Vec<u8> = self
            .db
            .query_row("SELECT data FROM reviews WHERE id=?1", [id], |row| {
                row.get(0)
            })
            .optional()
            .map_err(|_| STORAGE)?
            .ok_or("not_found")?;
        let run: Record = serde_json::from_slice(&bytes).map_err(|_| STORAGE)?;
        if run.id != id || revision(run.original.as_bytes()) != run.revision {
            return Err(STORAGE);
        }
        Ok(run)
    }
    fn summary(&self, id: &str) -> Result<Value> {
        if let Some(active) = self.active.as_ref().filter(|a| a.id == id) {
            return Ok(active.updates.borrow().clone());
        }
        Ok(self.load(id)?.summary())
    }
    fn ids(&self, pending: bool) -> Result<Vec<String>> {
        let mut statement = self.db.prepare(
            "SELECT id FROM reviews WHERE pending>=?1 AND (pending=1 OR json_extract(data, '$.status') IN ('recovery','conflict','interrupted') OR rowid IN (SELECT rowid FROM reviews ORDER BY rowid DESC LIMIT 50)) ORDER BY pending DESC,rowid DESC"
        ).map_err(|_| STORAGE)?;
        statement
            .query_map([pending], |row| row.get(0))
            .map_err(|_| STORAGE)?
            .collect::<rusqlite::Result<_>>()
            .map_err(|_| STORAGE)
    }
    fn recover(&self, workspace: &Workspace) -> Result<()> {
        for id in self.ids(true)? {
            let mut run = self.load(&id)?;
            if run.status == Status::Applying {
                run.reconcile(&workspace.project);
                self.save(&run)?;
                continue;
            }
            run.status = Status::Interrupted;
            run.error = Some("interrupted".into());
            run.event("Server stopped before completion. No task was replayed.".into());
            self.save(&run)?;
        }
        Ok(())
    }
}

impl Workflows {
    pub fn open(
        workspace: Arc<Workspace>,
        profile: Option<&Path>,
        chat: Service,
    ) -> io::Result<Arc<Self>> {
        let profile =
            profile.ok_or_else(|| io::Error::other("Local application data unavailable"))?;
        let root = workspace.project.root();
        // Refuse to put private state or chat storage under the authorized tree.
        let dir = profile.join("workflows").join(&workspace.id);
        let parent = dir
            .ancestors()
            .find(|p| p.exists())
            .ok_or_else(|| io::Error::other("Profile unavailable"))?
            .canonicalize()?;
        if !dir.is_absolute()
            || parent.starts_with(root)
            || profile
                .parent()
                .filter(|p| p.ends_with("synod"))
                .and_then(|p| p.canonicalize().ok())
                .is_some_and(|p| root.starts_with(&p))
        {
            return Err(io::Error::other(
                "Choose a project separate from Synod application data",
            ));
        }
        let mut builder = std::fs::DirBuilder::new();
        #[cfg(unix)]
        {
            use std::os::unix::fs::DirBuilderExt;
            builder.mode(0o700);
        }
        builder.recursive(true).create(&dir)?;
        let db = Connection::open(dir.join("review.sqlite3"))
            .map_err(|_| io::Error::other("Workflow history unavailable"))?;
        // Keep exclusive ownership across recovery, admission and all review
        // transitions. A second process must never recover a live owner's run.
        db.busy_timeout(Duration::ZERO)
            .and_then(|_| {
                db.execute_batch(
                    "PRAGMA trusted_schema=OFF;
                 PRAGMA locking_mode=EXCLUSIVE;
                 PRAGMA synchronous=FULL;
                 BEGIN EXCLUSIVE;
                 CREATE TABLE IF NOT EXISTS tasks(id TEXT PRIMARY KEY, data TEXT NOT NULL);
                 UPDATE tasks SET data=json_set(data, '$.status', 'interrupted', '$.error', 'interrupted') WHERE json_extract(data, '$.status')='running';
                 CREATE TABLE IF NOT EXISTS roles(
                    id INTEGER PRIMARY KEY CHECK(id=1), selection TEXT NOT NULL
                 );
                 CREATE TABLE IF NOT EXISTS reviews(
                    id TEXT PRIMARY KEY, data BLOB NOT NULL, pending INTEGER NOT NULL
                 );
                 COMMIT;",
                )
            })
            .map_err(|_| {
                io::Error::other(
                    "Workflow history busy or unavailable. Close other sessions for this project.",
                )
            })?;
        let state = State {
            db,
            active: None,
            closing: false,
            repository: None,
        };
        repository::recover_publications(&state, workspace.project.root())
            .map_err(|_| io::Error::other("Cannot reconcile repository tasks"))?;
        let engine = dir.join("runs.sqlite3");
        if engine.try_exists()? {
            let mut core = synod_core::SqliteStore::open(&engine)
                .map_err(|_| io::Error::other("Cannot open the workflow database"))?;
            // Reconcile abandoned running steps under the existing run locks.
            synod_runtime::list_runs(&mut core, 1)
                .map_err(|_| io::Error::other("Cannot recover native runs"))?;
        }
        state
            .recover(&workspace)
            .map_err(|_| io::Error::other("Cannot recover workflow history"))?;
        Ok(Arc::new(Self {
            workspace,
            engine,
            chat,
            state: Mutex::new(state),
        }))
    }

    fn create(&self, state: &State, input: Create) -> Result<Value> {
        let Create {
            task,
            model,
            path,
            revision: expected,
            team,
            guidance,
        } = input;
        let editing_rules = is_guidance(&path);
        let assignee = if editing_rules {
            &team.boss
        } else {
            &team.implementer
        };
        if &model != assignee
            || state.team()?.as_ref() != Some(&team)
            || team.origin(&self.chat).as_ref() != Some(&team.provider)
        {
            return Err("role_unavailable");
        }
        let instructions = match guidance {
            None => None,
            Some(_) if editing_rules => return Err("invalid_input"),
            Some(hash) => {
                let text = self.workspace.project.read("AGENTS.md")?;
                if revision(text.as_bytes()) != hash {
                    return Err("stale_guidance");
                }
                Some(text)
            }
        };
        if task.trim().is_empty()
            || task.encode_utf16().count() > 2000
            || task.contains('\0')
            || model.is_empty()
            || !model_preference::valid(&model)
        {
            return Err("invalid_input");
        }
        let original = self.workspace.project.read(&path)?;
        if revision(original.as_bytes()) != expected {
            return Err("stale_revision");
        }
        let run = Record {
            id: Uuid::new_v4().to_string(),
            task,
            path,
            model,
            revision: expected,
            original,
            proposal: None,
            team: Some(team),
            instructions,
            plan: None,
            advice: vec![],
            status: Status::Created,
            events: vec!["Saved original revision".into()],
            error: None,
        };
        state.save(&run)?;
        Ok(run.summary())
    }

    fn start(
        self: &Arc<Self>,
        state: &mut State,
        id: &str,
        approved: Option<String>,
    ) -> Result<Value> {
        let mut run = state.load(id)?;
        match (run.status, approved) {
            (Status::Created, None) if run.plan.is_none() => {}
            (Status::Planned, Some(plan)) if run.plan.as_ref() == Some(&plan) => {}
            _ => return Err("invalid_state"),
        }
        if run.team.is_none() || run.team != state.team()? {
            return Err("role_unavailable");
        }
        if let Some(text) = &run.instructions
            && self.workspace.project.read("AGENTS.md").as_ref().ok() != Some(text)
        {
            return Err("stale_guidance");
        }
        if state.active.is_some() || state.repository.is_some() {
            return Err("workspace_busy");
        }
        if !self.chat.provider_status().valid
            && !run.team.as_ref().is_some_and(|t| t.provider == "codex")
        {
            return Err("provider_configuration");
        }
        if self.workspace.project.read(&run.path)? != run.original {
            return Err("stale_revision");
        }
        run.status = Status::Running;
        run.event(
            if run.plan.is_some() {
                "Plan approved. Starting the Implementer."
            } else if is_guidance(&run.path) {
                "Boss AI is drafting one new instruction."
            } else {
                "Boss AI is planning the change."
            }
            .into(),
        );
        state.save(&run)?;
        let cancel = CancellationToken::new();
        let initial = run.summary();
        let (updates, _) = watch::channel(initial.clone());
        state.active = Some(Active {
            id: run.id.clone(),
            cancel: cancel.clone(),
            updates: updates.clone(),
        });
        let owner = self.clone();
        tokio::task::spawn_blocking(move || owner.execute(run, cancel, updates));
        Ok(initial)
    }

    fn execute(&self, mut run: Record, cancel: CancellationToken, updates: watch::Sender<Value>) {
        let speaker = if run.plan.is_none() {
            "Boss AI"
        } else {
            "Implementer"
        };
        let progress = |message: String| {
            updates.send_modify(|snapshot| {
                if let Some(events) = snapshot["events"].as_array_mut()
                    && events.len() < 14
                {
                    events.push(Value::String(format!("{speaker} · {message}")))
                }
            })
        };
        let result = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
            let team = run.team.as_ref().ok_or("role_unavailable")?;
            let handle = tokio::runtime::Handle::current();
            handle.block_on(team.check(&self.chat))?;
            cancel.check().map_err(|_| "cancelled")?;
            if run.plan.is_none() {
                if !is_guidance(&run.path) {
                    run.advice =
                        handle.block_on(council::consult(&run, &self.chat, &cancel, &progress))?;
                }
                return handle.block_on(agent::boss(&run, &self.chat, &cancel, &progress));
            }
            agent::execute(
                &self.engine,
                self.workspace.project.root(),
                &run,
                &self.chat,
                &cancel,
                &progress,
            )
        }))
        .unwrap_or(Err("execution_failed"));
        let Ok(mut state) = self.state.lock() else {
            return;
        };
        run.events = serde_json::from_value(updates.borrow()["events"].clone()).unwrap_or_default();
        match result {
            _ if cancel.is_cancelled() => {
                run.status = Status::Cancelled;
                run.event("Cancelled without applying changes".into());
            }
            Ok(text) if run.plan.is_none() && !is_guidance(&run.path) => {
                run.plan = Some(text);
                run.status = Status::Planned;
                run.event("Boss AI finished the plan. Waiting for your approval.".into());
            }
            Ok(text) => {
                run.proposal = Some(text);
                run.status = Status::Review;
                let author = if run.plan.is_some() {
                    "Implementer"
                } else {
                    "Boss AI"
                };
                run.event(format!("{author} proposal ready for your review."));
            }
            Err(code) => {
                run.status = Status::Failed;
                run.error = Some(code.into());
                run.event("Execution failed".into());
            }
        }
        if state.save(&run).is_err() {
            run.status = Status::Failed;
            run.error = Some(STORAGE.into());
            state.closing = true;
        }
        state.active = None;
        updates.send_replace(run.summary());
    }

    pub async fn shutdown(self: Arc<Self>) {
        let receiver = tokio::task::spawn_blocking(move || {
            let mut state = self.state.lock().ok()?;
            state.closing = true;
            if let Some((_, cancel)) = &state.repository {
                cancel.cancel();
            }
            let active = state.active.as_ref()?;
            active.cancel.cancel();
            Some(active.updates.subscribe())
        })
        .await;
        if let Ok(Some(mut rx)) = receiver {
            let _ = rx.wait_for(|v| v["status"] != "running").await;
        }
    }
}
