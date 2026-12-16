//! Browser policy around a single read-only DAG turn. SQLite holds the
//! review decision separately from the core engine's step state.
mod agent;
mod review;
mod routes;
pub(crate) use routes::{handle, limit, matches};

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
}

#[derive(Serialize, Deserialize, Clone, Copy, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
enum Status {
    Created,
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
    events: Vec<String>,
    status: Status,
    error: Option<String>,
}

impl Record {
    fn summary(&self) -> Value {
        json!({"version":1,"id":self.id,"task":self.task,"path":self.path,"model":self.model,"revision":self.revision,"status":self.status,"events":self.events,"error":self.error})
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
}
pub(crate) struct Workflows {
    workspace: Arc<Workspace>,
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
            "SELECT id FROM reviews WHERE pending>=?1 ORDER BY pending DESC,rowid DESC LIMIT 50"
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
        };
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
        } = input;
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
            status: Status::Created,
            events: vec!["Saved original revision".into()],
            error: None,
        };
        state.save(&run)?;
        Ok(run.summary())
    }

    fn start(self: &Arc<Self>, state: &mut State, id: &str) -> Result<Value> {
        let mut run = state.load(id)?;
        if run.status != Status::Created {
            return Err("invalid_state");
        }
        if state.active.is_some() {
            return Err("workspace_busy");
        }
        if !self.chat.provider_status().valid {
            return Err("provider_configuration");
        }
        if self.workspace.project.read(&run.path)? != run.original {
            return Err("stale_revision");
        }
        run.status = Status::Running;
        run.event("Starting native workflow".into());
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
        let progress = |message: String| {
            updates.send_modify(|snapshot| {
                if let Some(events) = snapshot["events"].as_array_mut()
                    && events.len() < 14
                {
                    events.push(Value::String(message))
                }
            })
        };
        let result = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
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
            Ok(text) => {
                run.proposal = Some(text);
                run.status = Status::Review;
                run.event("Ready for your review".into());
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
