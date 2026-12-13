use std::fs;
use std::path::{Path, PathBuf};

#[cfg(unix)]
use std::os::unix::fs::PermissionsExt;

use chrono::{DateTime, Utc};
use rusqlite::{Connection, ErrorCode, OptionalExtension, TransactionBehavior, params};

use crate::error::{Result, SynodError};
use crate::model::{BotTurn, RoleKind, RunnerKind, StepNode, StepStatus, WorkflowRun};

/// Lightweight metadata summary for listing persisted workflow runs.
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
pub struct RunSummary {
    pub id: String,
    pub goal: String,
    pub repo_path: String,
    pub default_runner: RunnerKind,
    pub max_concurrency: usize,
    pub total_steps: usize,
    pub approved_steps: usize,
    pub active_status: Option<String>,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
}

/// Embedded SQLite persistence using WAL mode and `0600` file permissions.
pub struct SqliteStore {
    conn: Connection,
    path: PathBuf,
}

impl SqliteStore {
    /// Opens (or creates) a SQLite database at `path`, enables WAL mode,
    /// enforces `0600` file permissions on Unix, and applies schema migrations.
    pub fn open(path: impl AsRef<Path>) -> Result<Self> {
        let path = path.as_ref().to_path_buf();
        if let Some(parent) = path.parent()
            && !parent.as_os_str().is_empty()
        {
            let mut dirs = fs::DirBuilder::new();
            dirs.recursive(true);
            #[cfg(unix)]
            std::os::unix::fs::DirBuilderExt::mode(&mut dirs, 0o700);
            dirs.create(parent)?;
        }
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            let file = fs::OpenOptions::new().create(true).truncate(false).write(true)
                .mode(0o600).open(&path)?;
            file.set_permissions(fs::Permissions::from_mode(0o600))?;
        }

        let conn = Connection::open(&path)?;
        conn.busy_timeout(std::time::Duration::from_secs(5))?;
        // Concurrent first opens can receive BUSY immediately during the WAL
        // mode transition even with an installed SQLite busy handler.
        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(5);
        loop {
            match conn.pragma_update(None, "journal_mode", "WAL") {
                Err(err) if err.sqlite_error_code() == Some(ErrorCode::DatabaseBusy)
                    && std::time::Instant::now() < deadline => std::thread::sleep(std::time::Duration::from_millis(10)),
                result => { result?; break; }
            }
        }
        conn.pragma_update(None, "synchronous", "NORMAL")?;
        conn.pragma_update(None, "foreign_keys", "ON")?;

        let mut store = Self { conn, path };
        store.migrate()?;
        store.enforce_private_permissions()?;
        Ok(store)
    }

    pub fn path(&self) -> &Path {
        &self.path
    }

    pub fn journal_mode(&self) -> Result<String> {
        let mode: String = self
            .conn
            .query_row("PRAGMA journal_mode;", [], |row| row.get(0))?;
        Ok(mode)
    }

    fn enforce_private_permissions(&self) -> Result<()> {
        #[cfg(unix)]
        {
            let perms = fs::Permissions::from_mode(0o600);
            if self.path.exists() {
                fs::set_permissions(&self.path, perms.clone())?;
            }
            for suffix in ["-wal", "-shm"] {
                let mut sidecar = self.path.as_os_str().to_os_string();
                sidecar.push(suffix);
                let sidecar_path = PathBuf::from(sidecar);
                if sidecar_path.exists() {
                    fs::set_permissions(&sidecar_path, perms.clone())?;
                }
            }
        }
        Ok(())
    }

    fn migrate(&mut self) -> Result<()> {
        let tx = self.conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
        tx.execute_batch(
            r#"
            CREATE TABLE IF NOT EXISTS workflow_runs (
                id TEXT PRIMARY KEY,
                goal TEXT NOT NULL,
                repo_path TEXT NOT NULL,
                default_runner TEXT NOT NULL,
                default_model TEXT,
                max_concurrency INTEGER NOT NULL,
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS workflow_steps (
                run_id TEXT NOT NULL,
                step_index INTEGER NOT NULL,
                id TEXT NOT NULL,
                title TEXT NOT NULL,
                role_json TEXT NOT NULL,
                runner_json TEXT NOT NULL,
                model_override TEXT,
                instructions TEXT NOT NULL,
                depends_on_json TEXT NOT NULL,
                status_json TEXT NOT NULL,
                revision INTEGER NOT NULL,
                retry_count INTEGER NOT NULL,
                max_retries INTEGER NOT NULL,
                verify_command TEXT,
                requires_verification INTEGER NOT NULL,
                session_id TEXT,
                last_snapshot TEXT,
                last_output TEXT,
                last_diff TEXT,
                last_verifier_log TEXT,
                last_verifier_exit_code INTEGER,
                pending_directive TEXT,
                PRIMARY KEY (run_id, id),
                FOREIGN KEY (run_id) REFERENCES workflow_runs(id) ON DELETE CASCADE
            );

            CREATE TABLE IF NOT EXISTS bot_turns (
                id TEXT PRIMARY KEY,
                run_id TEXT NOT NULL,
                step_id TEXT NOT NULL,
                turn_index INTEGER NOT NULL,
                revision INTEGER NOT NULL,
                role_json TEXT NOT NULL,
                runner_json TEXT NOT NULL,
                model TEXT,
                session_id TEXT,
                boss_directive TEXT,
                prompt TEXT NOT NULL,
                output TEXT NOT NULL,
                git_snapshot TEXT,
                git_diff TEXT,
                verifier_exit_code INTEGER,
                verifier_log TEXT,
                passed INTEGER,
                created_at TEXT NOT NULL,
                FOREIGN KEY (run_id) REFERENCES workflow_runs(id) ON DELETE CASCADE
            );

            CREATE INDEX IF NOT EXISTS idx_workflow_steps_run_order
                ON workflow_steps (run_id, step_index);
            CREATE INDEX IF NOT EXISTS idx_bot_turns_run_order
                ON bot_turns (run_id, turn_index);
            "#,
        )?;

        let has_directive: bool = tx.query_row(
            "SELECT EXISTS(SELECT 1 FROM pragma_table_info('workflow_steps') WHERE name = 'pending_directive')",
            [], |row| row.get(0),
        )?;
        if !has_directive {
            tx.execute("ALTER TABLE workflow_steps ADD COLUMN pending_directive TEXT", [])?;
        }
        tx.commit()?;
        Ok(())
    }

    /// Saves or updates a complete `WorkflowRun` atomically inside an ACID transaction.
    pub fn save_run(&mut self, run: &WorkflowRun) -> Result<()> {
        let tx = self.conn.transaction()?;
        let default_runner_json = serde_json::to_string(&run.default_runner)?;

        tx.execute(
            r#"
            INSERT INTO workflow_runs (
                id, goal, repo_path, default_runner, default_model,
                max_concurrency, created_at, updated_at
            ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)
            ON CONFLICT(id) DO UPDATE SET
                goal = excluded.goal,
                repo_path = excluded.repo_path,
                default_runner = excluded.default_runner,
                default_model = excluded.default_model,
                max_concurrency = excluded.max_concurrency,
                updated_at = excluded.updated_at
            "#,
            params![
                run.id,
                run.goal,
                run.repo_path,
                default_runner_json,
                run.default_model,
                i64::try_from(run.max_concurrency).map_err(|_| SynodError::InvalidData("max_concurrency exceeds SQLite integer range".into()))?,
                run.created_at.to_rfc3339(),
                run.updated_at.to_rfc3339(),
            ],
        )?;

        tx.execute("DELETE FROM workflow_steps WHERE run_id = ?1", params![run.id])?;

        {
            let mut stmt = tx.prepare(
                r#"
                INSERT INTO workflow_steps (
                    run_id, step_index, id, title, role_json, runner_json,
                    model_override, instructions, depends_on_json, status_json,
                    revision, retry_count, max_retries, verify_command,
                    requires_verification, session_id, last_snapshot, last_output,
                    last_diff, last_verifier_log, last_verifier_exit_code, pending_directive
                ) VALUES (
                    ?1, ?2, ?3, ?4, ?5, ?6,
                    ?7, ?8, ?9, ?10,
                    ?11, ?12, ?13, ?14,
                    ?15, ?16, ?17, ?18,
                    ?19, ?20, ?21, ?22
                )
                "#,
            )?;

            for (idx, step) in run.steps.iter().enumerate() {
                stmt.execute(params![
                    run.id,
                    idx as i64,
                    step.id,
                    step.title,
                    serde_json::to_string(&step.role)?,
                    serde_json::to_string(&step.runner)?,
                    step.model_override,
                    step.instructions,
                    serde_json::to_string(&step.depends_on)?,
                    serde_json::to_string(&step.status)?,
                    step.revision as i64,
                    step.retry_count as i64,
                    step.max_retries as i64,
                    step.verify_command,
                    if step.requires_verification { 1i64 } else { 0i64 },
                    step.session_id,
                    step.last_snapshot,
                    step.last_output,
                    step.last_diff,
                    step.last_verifier_log,
                    step.last_verifier_exit_code,
                    step.pending_directive,
                ])?;
            }
        }

        tx.execute("DELETE FROM bot_turns WHERE run_id = ?1", params![run.id])?;
        {
            let mut stmt = tx.prepare(
                r#"
                INSERT INTO bot_turns (
                    id, run_id, step_id, turn_index, revision, role_json,
                    runner_json, model, session_id, boss_directive, prompt,
                    output, git_snapshot, git_diff, verifier_exit_code,
                    verifier_log, passed, created_at
                ) VALUES (
                    ?1, ?2, ?3, ?4, ?5, ?6,
                    ?7, ?8, ?9, ?10, ?11,
                    ?12, ?13, ?14, ?15,
                    ?16, ?17, ?18
                )
                "#,
            )?;

            for turn in &run.turns {
                stmt.execute(params![
                    turn.id,
                    turn.run_id,
                    turn.step_id,
                    turn.turn_index as i64,
                    turn.revision as i64,
                    serde_json::to_string(&turn.role)?,
                    serde_json::to_string(&turn.runner)?,
                    turn.model,
                    turn.session_id,
                    turn.boss_directive,
                    turn.prompt,
                    turn.output,
                    turn.git_snapshot,
                    turn.git_diff,
                    turn.verifier_exit_code,
                    turn.verifier_log,
                    turn.passed.map(|b| if b { 1i64 } else { 0i64 }),
                    turn.created_at.to_rfc3339(),
                ])?;
            }
        }

        tx.commit()?;
        self.enforce_private_permissions()?;
        Ok(())
    }

    /// Loads a `WorkflowRun` by ID along with its ordered steps and turns.
    pub fn load_run(&self, run_id: &str) -> Result<WorkflowRun> {
        let _snapshot = self.conn.unchecked_transaction()?;
        let row = self
            .conn
            .query_row(
                r#"
                SELECT id, goal, repo_path, default_runner, default_model,
                       max_concurrency, created_at, updated_at
                FROM workflow_runs
                WHERE id = ?1
                "#,
                params![run_id],
                |row| {
                    Ok((
                        row.get::<_, String>(0)?,
                        row.get::<_, String>(1)?,
                        row.get::<_, String>(2)?,
                        row.get::<_, String>(3)?,
                        row.get::<_, Option<String>>(4)?,
                        row.get::<_, i64>(5)?,
                        row.get::<_, String>(6)?,
                        row.get::<_, String>(7)?,
                    ))
                },
            )
            .optional()?;

        let Some((
            id,
            goal,
            repo_path,
            default_runner_json,
            default_model,
            max_concurrency_i64,
            created_at_str,
            updated_at_str,
        )) = row
        else {
            return Err(SynodError::RunNotFound(run_id.to_string()));
        };

        let default_runner: RunnerKind = serde_json::from_str(&default_runner_json)?;
        let created_at = parse_ts(&created_at_str)?;
        let updated_at = parse_ts(&updated_at_str)?;
        let max_concurrency = usize::try_from(max_concurrency_i64)
            .map_err(|_| SynodError::InvalidData("negative max_concurrency".into()))?;

        let steps = self.load_steps(run_id)?;
        let turns = self.load_turns(run_id)?;

        Ok(WorkflowRun {
            id,
            goal,
            repo_path,
            default_runner,
            default_model,
            max_concurrency,
            steps,
            turns,
            created_at,
            updated_at,
        })
    }

    /// Loads the most recently updated `WorkflowRun`, if any exists.
    pub fn latest_run(&self) -> Result<Option<WorkflowRun>> {
        let latest_id: Option<String> = self
            .conn
            .query_row(
                "SELECT id FROM workflow_runs ORDER BY updated_at DESC LIMIT 1",
                [],
                |row| row.get(0),
            )
            .optional()?;

        match latest_id {
            Some(id) => self.load_run(&id).map(Some),
            None => Ok(None),
        }
    }

    /// Candidate IDs only. The CLI must re-read under the run lock.
    pub fn running_run_ids(&self) -> Result<Vec<String>> {
        let mut stmt = self.conn.prepare("SELECT DISTINCT run_id FROM workflow_steps WHERE status_json = ?1")?;
        let rows = stmt.query_map([serde_json::to_string(&StepStatus::Running)?], |row| row.get(0))?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    }

    /// Lists persisted runs ordered most-recently-updated first, capped at `limit`.
    pub fn list_runs(&self, limit: usize) -> Result<Vec<RunSummary>> {
        if limit == 0 {
            return Ok(Vec::new());
        }
        let _snapshot = self.conn.unchecked_transaction()?;
        let limit_i64 = i64::try_from(limit).unwrap_or(i64::MAX);
        let mut stmt = self.conn.prepare(
            r#"
            SELECT id, goal, repo_path, default_runner, max_concurrency, created_at, updated_at
            FROM workflow_runs
            ORDER BY updated_at DESC
            LIMIT ?1
            "#,
        )?;
        let rows = stmt.query_map(params![limit_i64], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, String>(2)?,
                row.get::<_, String>(3)?,
                row.get::<_, i64>(4)?,
                row.get::<_, String>(5)?,
                row.get::<_, String>(6)?,
            ))
        })?;

        let mut raw_runs = Vec::new();
        for item in rows {
            raw_runs.push(item?);
        }
        drop(stmt);

        let mut summaries = Vec::with_capacity(raw_runs.len());
        for (id, goal, repo_path, default_runner_json, max_conc, created_str, updated_str) in raw_runs {
            let default_runner: RunnerKind = serde_json::from_str(&default_runner_json)?;
            let steps = self.load_steps(&id)?;
            let (total_steps, approved_steps, active_status) = summarize_run_steps(&steps);
            summaries.push(RunSummary {
                id,
                goal,
                repo_path,
                default_runner,
                max_concurrency: usize::try_from(max_conc)
                    .map_err(|_| SynodError::InvalidData("negative max_concurrency".into()))?,
                total_steps,
                approved_steps,
                active_status,
                created_at: parse_ts(&created_str)?,
                updated_at: parse_ts(&updated_str)?,
            });
        }
        Ok(summaries)
    }

    fn load_steps(&self, run_id: &str) -> Result<Vec<StepNode>> {
        let mut stmt = self.conn.prepare(
            r#"
            SELECT id, title, role_json, runner_json, model_override, instructions,
                   depends_on_json, status_json, revision, retry_count, max_retries,
                   verify_command, requires_verification, session_id, last_snapshot,
                   last_output, last_diff, last_verifier_log, last_verifier_exit_code,
                   pending_directive
            FROM workflow_steps
            WHERE run_id = ?1
            ORDER BY step_index ASC
            "#,
        )?;

        let rows = stmt.query_map(params![run_id], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, String>(2)?,
                row.get::<_, String>(3)?,
                row.get::<_, Option<String>>(4)?,
                row.get::<_, String>(5)?,
                row.get::<_, String>(6)?,
                row.get::<_, String>(7)?,
                row.get::<_, i64>(8)?,
                row.get::<_, i64>(9)?,
                row.get::<_, i64>(10)?,
                row.get::<_, Option<String>>(11)?,
                row.get::<_, i64>(12)?,
                row.get::<_, Option<String>>(13)?,
                row.get::<_, Option<String>>(14)?,
                row.get::<_, Option<String>>(15)?,
                row.get::<_, Option<String>>(16)?,
                row.get::<_, Option<String>>(17)?,
                row.get::<_, Option<i32>>(18)?,
                row.get::<_, Option<String>>(19)?,
            ))
        })?;

        let mut steps = Vec::new();
        for item in rows {
            let (
                id,
                title,
                role_json,
                runner_json,
                model_override,
                instructions,
                depends_on_json,
                status_json,
                revision,
                retry_count,
                max_retries,
                verify_command,
                requires_verification,
                session_id,
                last_snapshot,
                last_output,
                last_diff,
                last_verifier_log,
                last_verifier_exit_code,
                pending_directive,
            ) = item?;

            let role: RoleKind = serde_json::from_str(&role_json)?;
            let runner: RunnerKind = serde_json::from_str(&runner_json)?;
            let depends_on: Vec<String> = serde_json::from_str(&depends_on_json)?;
            let status: StepStatus = serde_json::from_str(&status_json)?;

            steps.push(StepNode {
                id,
                title,
                role,
                runner,
                model_override,
                instructions,
                depends_on,
                status,
                revision: u32::try_from(revision)
                    .map_err(|_| SynodError::InvalidData("invalid revision".into()))?,
                retry_count: u32::try_from(retry_count)
                    .map_err(|_| SynodError::InvalidData("invalid retry_count".into()))?,
                max_retries: u32::try_from(max_retries)
                    .map_err(|_| SynodError::InvalidData("invalid max_retries".into()))?,
                verify_command,
                requires_verification: requires_verification != 0,
                session_id,
                last_snapshot,
                last_output,
                last_diff,
                last_verifier_log,
                last_verifier_exit_code,
                pending_directive,
            });
        }
        Ok(steps)
    }

    fn load_turns(&self, run_id: &str) -> Result<Vec<BotTurn>> {
        let mut stmt = self.conn.prepare(
            r#"
            SELECT id, run_id, step_id, turn_index, revision, role_json, runner_json,
                   model, session_id, boss_directive, prompt, output, git_snapshot,
                   git_diff, verifier_exit_code, verifier_log, passed, created_at
            FROM bot_turns
            WHERE run_id = ?1
            ORDER BY turn_index ASC
            "#,
        )?;

        let rows = stmt.query_map(params![run_id], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, String>(2)?,
                row.get::<_, i64>(3)?,
                row.get::<_, i64>(4)?,
                row.get::<_, String>(5)?,
                row.get::<_, String>(6)?,
                row.get::<_, Option<String>>(7)?,
                row.get::<_, Option<String>>(8)?,
                row.get::<_, Option<String>>(9)?,
                row.get::<_, String>(10)?,
                row.get::<_, String>(11)?,
                row.get::<_, Option<String>>(12)?,
                row.get::<_, Option<String>>(13)?,
                row.get::<_, Option<i32>>(14)?,
                row.get::<_, Option<String>>(15)?,
                row.get::<_, Option<i64>>(16)?,
                row.get::<_, String>(17)?,
            ))
        })?;

        let mut turns = Vec::new();
        for item in rows {
            let (
                id,
                run_id,
                step_id,
                turn_index,
                revision,
                role_json,
                runner_json,
                model,
                session_id,
                boss_directive,
                prompt,
                output,
                git_snapshot,
                git_diff,
                verifier_exit_code,
                verifier_log,
                passed_i64,
                created_at_str,
            ) = item?;

            let role: RoleKind = serde_json::from_str(&role_json)?;
            let runner: RunnerKind = serde_json::from_str(&runner_json)?;

            turns.push(BotTurn {
                id,
                run_id,
                step_id,
                turn_index: u32::try_from(turn_index)
                    .map_err(|_| SynodError::InvalidData("invalid turn_index".into()))?,
                revision: u32::try_from(revision)
                    .map_err(|_| SynodError::InvalidData("invalid turn revision".into()))?,
                role,
                runner,
                model,
                session_id,
                boss_directive,
                prompt,
                output,
                git_snapshot,
                git_diff,
                verifier_exit_code,
                verifier_log,
                passed: passed_i64.map(|v| v != 0),
                created_at: parse_ts(&created_at_str)?,
            });
        }
        Ok(turns)
    }
}

fn summarize_run_steps(steps: &[StepNode]) -> (usize, usize, Option<String>) {
    let total = steps.len();
    let approved = steps.iter().filter(|s| s.status.is_approved()).count();
    if total > 0 && approved == total {
        return (total, approved, None);
    }

    let priority_step = steps
        .iter()
        .find(|s| s.status.is_running())
        .or_else(|| steps.iter().find(|s| s.status.is_blocked()))
        .or_else(|| steps.iter().find(|s| matches!(s.status, StepStatus::Failed(_))))
        .or_else(|| steps.iter().find(|s| s.status.needs_verification()))
        .or_else(|| steps.iter().find(|s| s.status.needs_approval()))
        .or_else(|| steps.iter().find(|s| s.status == StepStatus::Ready))
        .or_else(|| steps.iter().find(|s| s.status.is_stale()));

    let active_status = priority_step.map(|s| {
        let label = match &s.status {
            StepStatus::Blocked(_) => "blocked",
            StepStatus::Failed(_) => "failed",
            StepStatus::Running => "running",
            StepStatus::NeedsVerification => "needs_verification",
            StepStatus::NeedsApproval => "needs_approval",
            StepStatus::Ready => "ready",
            StepStatus::Stale => "stale",
            StepStatus::Pending => "pending",
            StepStatus::Approved => "approved",
        };
        format!("{}: {label}", s.id)
    });

    (total, approved, active_status)
}

fn parse_ts(raw: &str) -> Result<DateTime<Utc>> {
    DateTime::parse_from_rfc3339(raw)
        .map(|dt| dt.with_timezone(&Utc))
        .map_err(|e| SynodError::InvalidData(format!("invalid timestamp '{raw}': {e}")))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::engine::WorkflowEngine;
    use tempfile::tempdir;

    #[test]
    fn sqlite_enforces_wal_and_0600_and_roundtrips_run() {
        let dir = tempdir().unwrap();
        let db_path = dir.path().join("synod.db");
        let mut store = SqliteStore::open(&db_path).unwrap();

        assert_eq!(store.journal_mode().unwrap().to_lowercase(), "wal");

        #[cfg(unix)]
        {
            let mode = fs::metadata(&db_path).unwrap().permissions().mode() & 0o777;
            assert_eq!(mode, 0o600);
        }

        let plan = StepNode::new(
            "plan",
            "Plan",
            RoleKind::Planner,
            RunnerKind::CodexCli,
            "Plan it",
        );
        let impl_step = StepNode::new(
            "implement",
            "Implement",
            RoleKind::Implementer,
            RunnerKind::ManualHandoff,
            "Build it",
        )
        .with_depends_on(["plan"]);

        let run = WorkflowRun::new(
            "Test goal",
            "/tmp/repo",
            RunnerKind::CodexCli,
            Some("gpt-5.4".into()),
            1,
            vec![plan, impl_step],
        );

        let mut engine = WorkflowEngine::new(run).unwrap();
        engine.start_step("plan", None).unwrap();
        engine
            .complete_worker_step("plan", "Approved plan".into(), None, Some("thr-1".into()))
            .unwrap();
        engine.approve_step("plan").unwrap();
        let turn = BotTurn::new(
            engine.run().id.clone(),
            "plan",
            1,
            1,
            RoleKind::Planner,
            RunnerKind::CodexCli,
            "prompt",
            "Approved plan",
        );
        engine.record_turn(turn).unwrap();

        let saved = engine.into_run();
        store.save_run(&saved).unwrap();

        let loaded = store.load_run(&saved.id).unwrap();
        assert_eq!(loaded.id, saved.id);
        assert_eq!(loaded.steps.len(), 2);
        assert_eq!(loaded.steps[0].status, StepStatus::Approved);
        assert_eq!(loaded.steps[1].status, StepStatus::Ready);
        assert_eq!(loaded.turns.len(), 1);
        assert_eq!(loaded.turns[0].output, "Approved plan");
        assert_eq!(store.latest_run().unwrap().unwrap().id, saved.id);
    }

    #[test]
    fn list_runs_orders_by_updated_desc_and_respects_limit() {
        let dir = tempdir().unwrap();
        let db_path = dir.path().join("synod.db");
        let mut store = SqliteStore::open(&db_path).unwrap();

        let base = Utc::now();
        let make_run = |goal: &str, runner: RunnerKind, offset_secs: i64, approve_plan: bool| {
            let mut plan = StepNode::new("plan", "Plan", RoleKind::Planner, runner, "Plan");
            if approve_plan {
                plan.status = StepStatus::Approved;
            }
            let impl_step =
                StepNode::new("implement", "Implement", RoleKind::Implementer, runner, "Build")
                    .with_depends_on(["plan"]);
            let mut run = WorkflowRun::new(
                goal,
                "/tmp/repo",
                runner,
                None,
                1,
                vec![plan, impl_step],
            );
            run.updated_at = base + chrono::TimeDelta::seconds(offset_secs);
            run
        };

        let r1 = make_run("Older run", RunnerKind::CodexCli, 10, false);
        let r2 = make_run("Middle run", RunnerKind::ClaudeCli, 20, true);
        let r3 = make_run("Newest run", RunnerKind::ManualHandoff, 30, false);

        store.save_run(&r1).unwrap();
        store.save_run(&r2).unwrap();
        store.save_run(&r3).unwrap();

        let all = store.list_runs(10).unwrap();
        assert_eq!(all.len(), 3);
        assert_eq!(all[0].id, r3.id);
        assert_eq!(all[1].id, r2.id);
        assert_eq!(all[2].id, r1.id);
        assert_eq!(all[0].default_runner, RunnerKind::ManualHandoff);
        assert_eq!(all[1].default_runner, RunnerKind::ClaudeCli);
        assert_eq!(all[1].total_steps, 2);
        assert_eq!(all[1].approved_steps, 1);

        let top_two = store.list_runs(2).unwrap();
        assert_eq!(top_two.len(), 2);
        assert_eq!(top_two[0].id, r3.id);
        assert_eq!(top_two[1].id, r2.id);

        assert!(store.list_runs(0).unwrap().is_empty());
    }
    #[cfg(unix)]
    #[test]
    fn opening_a_db_preserves_existing_parent_directory_permissions() {
        let dir = tempdir().unwrap();
        fs::set_permissions(dir.path(), fs::Permissions::from_mode(0o750)).unwrap();
        SqliteStore::open(dir.path().join("state.db")).unwrap();
        assert_eq!(fs::metadata(dir.path()).unwrap().permissions().mode() & 0o777, 0o750);
    }

}
