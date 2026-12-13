mod clipboard;
mod runner;
mod process;

use std::path::{Path, PathBuf};
use std::process::ExitCode;

use clap::{Parser, Subcommand, ValueEnum};
use synod_core::{
    BotTurn, EngineEvent, RoleKind, RunSummary, RunnerKind, SqliteStore, StepNode, StepStatus,
    StreamKind, SynodError, VerifierReport, WorkflowEngine, WorkflowRun, parse_dag_json,
    select_ready_batch,
};

use crate::runner::{
    ChunkCallback, ClaudeConfig, CodexConfig, GitSnapshot, VerifierVerdict, capture_git_diff,
    create_git_snapshot, parse_verifier_verdict, parse_verifier_verdict_detail,
    rollback_git_snapshot, run_browser_handoff, run_claude_turn, run_codex_turn,
    run_manual_handoff, run_shell_verify,
};

fn default_db_path() -> PathBuf {
    if let Ok(xdg) = std::env::var("XDG_DATA_HOME")
        && !xdg.trim().is_empty()
    {
        return PathBuf::from(xdg).join("synod").join("synod.db");
    }
    if let Ok(home) = std::env::var("HOME")
        && !home.trim().is_empty()
    {
        return PathBuf::from(home)
            .join(".local")
            .join("share")
            .join("synod")
            .join("synod.db");
    }
    PathBuf::from(".synod").join("synod.db")
}

#[derive(Debug, Parser)]
#[command(name = "synod", version, about = "SYNOD local-first AI workflow runner")]
struct Cli {
    /// Path to the SQLite state database.
    #[arg(long, global = true, default_value_os_t = default_db_path())]
    db: PathBuf,

    #[command(subcommand)]
    command: Commands,
}

#[derive(Debug, Clone, Copy, ValueEnum)]
enum CliRunner {
    #[value(alias = "codex_cli")]
    Codex,
    #[value(alias = "claude_cli")]
    Claude,
    #[value(alias = "manual_handoff")]
    Manual,
    #[value(
        name = "browser_handoff",
        alias = "clipboard",
        alias = "browser",
        alias = "browser-handoff"
    )]
    BrowserHandoff,
}

impl From<CliRunner> for RunnerKind {
    fn from(value: CliRunner) -> Self {
        match value {
            CliRunner::Codex => RunnerKind::CodexCli,
            CliRunner::Claude => RunnerKind::ClaudeCli,
            CliRunner::Manual => RunnerKind::ManualHandoff,
            CliRunner::BrowserHandoff => RunnerKind::BrowserHandoff,
        }
    }
}

#[derive(Debug, Subcommand)]
enum Commands {
    /// Initialize a new Plan -> Implement -> Verify workflow run.
    Init {
        #[arg(long)]
        goal: String,
        #[arg(long, default_value = ".")]
        repo: PathBuf,
        #[arg(long, value_enum, default_value_t = CliRunner::Codex)]
        runner: CliRunner,
        #[arg(long, value_enum)]
        plan_runner: Option<CliRunner>,
        #[arg(long, value_enum)]
        implement_runner: Option<CliRunner>,
        #[arg(long, value_enum)]
        verify_runner: Option<CliRunner>,
        #[arg(long)]
        model: Option<String>,
        #[arg(long, default_value_t = 1)]
        max_concurrency: usize,
        #[arg(long, default_value_t = 2)]
        max_retries: u32,
        #[arg(long)]
        verify_cmd: Option<String>,
        #[arg(long)]
        dag_file: Option<PathBuf>,
        #[arg(
            long,
            default_value = "Analyze the goal and repository, and produce a concise, concrete implementation plan."
        )]
        plan_instructions: String,
        #[arg(
            long,
            default_value = "Implement the approved plan cleanly in the workspace. Keep changes focused and minimal."
        )]
        implement_instructions: String,
        #[arg(
            long,
            default_value = "Review the git diff and deterministic verification output against the approved plan and goal."
        )]
        verify_instructions: String,
        #[arg(long)]
        json: bool,
    },

    /// Fail interrupted steps after acquiring the exclusive workflow lock.
    Recover {
        #[arg(long)]
        run_id: Option<String>,
        #[arg(long)]
        json: bool,
    },

    /// Show current workflow DAG status.
    Status {
        #[arg(long)]
        run_id: Option<String>,
        #[arg(long)]
        json: bool,
    },

    /// Show detailed step output, diff, and verification logs.
    Show {
        #[arg(value_name = "STEP_ID")]
        step_id: Option<String>,
        #[arg(long, visible_alias = "step-id")]
        step: Option<String>,
        #[arg(long, visible_alias = "run")]
        run_id: Option<String>,
        #[arg(long)]
        json: bool,
    },

    /// List persisted workflow runs.
    Runs {
        #[arg(long, default_value_t = 20)]
        limit: usize,
        #[arg(long)]
        json: bool,
    },

    /// Show next schedulable steps under max_concurrency.
    Next {
        #[arg(long)]
        run_id: Option<String>,
        #[arg(long)]
        json: bool,
    },

    /// Print the verbatim context prompt for a step without executing it.
    Prompt {
        #[arg(value_name = "STEP_ID")]
        step_id: Option<String>,
        #[arg(long, visible_alias = "step-id")]
        step: Option<String>,
        #[arg(long, visible_alias = "run")]
        run_id: Option<String>,
        #[arg(long)]
        directive: Option<String>,
    },

    /// Execute the next Ready step (or a specified step) in the workflow.
    Run {
        #[arg(long)]
        run_id: Option<String>,
        #[arg(long)]
        step: Option<String>,
        #[arg(long)]
        directive: Option<String>,
        #[arg(long)]
        handoff_file: Option<PathBuf>,
        #[arg(long, default_value_t = false)]
        auto: bool,
        #[arg(long, default_value_t = 6)]
        max_turns: usize,
        #[arg(long)]
        json: bool,
        #[arg(long)]
        stream_json: bool,
    },

    /// Explicitly approve a step in NeedsApproval, promoting downstream Pending steps to Ready.
    Approve {
        #[arg(value_name = "STEP_ID")]
        step_id: Option<String>,
        #[arg(long, visible_alias = "step-id")]
        step: Option<String>,
        #[arg(long, visible_alias = "run-id")]
        run: Option<String>,
        #[arg(long)]
        json: bool,
    },

    /// Trigger the In-Place Bug Fix Protocol on a step, marking downstream steps Stale.
    Fix {
        #[arg(value_name = "STEP_ID")]
        step_id: Option<String>,
        #[arg(long, visible_alias = "step-id")]
        step: Option<String>,
        #[arg(long)]
        reason: String,
        #[arg(long, visible_alias = "run")]
        run_id: Option<String>,
        #[arg(long)]
        json: bool,
    },

    /// Direct user steering: increment step revision and mark downstream steps Stale.
    Steer {
        #[arg(value_name = "STEP_ID")]
        step_id: Option<String>,
        #[arg(long, visible_alias = "step-id")]
        step: Option<String>,
        #[arg(long)]
        directive: String,
        #[arg(long, visible_alias = "run")]
        run_id: Option<String>,
        #[arg(long)]
        json: bool,
    },

    /// Roll back workspace files to the git snapshot captured before a step ran.
    Rollback {
        #[arg(value_name = "STEP_ID")]
        step_id: Option<String>,
        #[arg(long, visible_alias = "step-id")]
        step: Option<String>,
        #[arg(long, visible_alias = "run")]
        run_id: Option<String>,
    },
}

fn main() -> ExitCode {
    let cli = Cli::parse();
    match dispatch(cli) {
        Ok(()) => ExitCode::SUCCESS,
        Err(err) => {
            eprintln!("error: {err}");
            ExitCode::FAILURE
        }
    }
}

fn expand_path(path: &Path) -> Result<PathBuf, Box<dyn std::error::Error>> {
    if path.as_os_str().to_string_lossy().trim().is_empty() {
        return Err("path cannot be blank".into());
    }
    if let Ok(relative) = path.strip_prefix("~") {
        let home = std::env::var_os("HOME").map(PathBuf::from)
            .filter(|dir| dir.is_absolute()).or_else(std::env::home_dir)
            .ok_or("home directory unavailable")?;
        return Ok(home.join(relative));
    }
    Ok(path.to_owned())
}

fn dispatch(cli: Cli) -> Result<(), Box<dyn std::error::Error>> {
    let mut store = SqliteStore::open(expand_path(&cli.db)?)?;

    match cli.command {
        Commands::Init {
            goal,
            repo,
            runner,
            plan_runner,
            implement_runner,
            verify_runner,
            model,
            max_concurrency,
            max_retries,
            verify_cmd,
            dag_file,
            plan_instructions,
            implement_instructions,
            verify_instructions,
            json,
        } => {
            let abs_repo = std::fs::canonicalize(expand_path(&repo)?)?;
            if !abs_repo.is_dir() { return Err("workspace must be a directory".into()); }
            let default_runner_kind: RunnerKind = runner.into();
            let run = if let Some(ref dag_path) = dag_file {
                let raw = std::fs::read_to_string(expand_path(dag_path)?)?;
                let parsed = parse_dag_json(
                    &raw,
                    default_runner_kind,
                    max_retries,
                    verify_cmd.as_deref(),
                )?;
                let effective_goal = if goal.trim().is_empty() {
                    parsed.goal.unwrap_or(goal)
                } else {
                    goal
                };
                WorkflowRun::new(
                    effective_goal,
                    abs_repo.to_string_lossy().into_owned(),
                    default_runner_kind,
                    model,
                    parsed.max_concurrency.unwrap_or(max_concurrency),
                    parsed.steps,
                )
            } else {
                build_init_run(
                    goal,
                    abs_repo,
                    default_runner_kind,
                    plan_runner.map(Into::into),
                    implement_runner.map(Into::into),
                    verify_runner.map(Into::into),
                    model,
                    max_concurrency,
                    max_retries,
                    verify_cmd,
                    plan_instructions,
                    implement_instructions,
                    verify_instructions,
                )
            };
            let engine = WorkflowEngine::new(run)?;
            let run = engine.into_run();
            store.save_run(&run)?;

            if json {
                println!("{}", serde_json::to_string_pretty(&run)?);
            } else {
                println!("Initialized workflow run {}", run.id);
                print_status(&run);
            }
        }

        Commands::Recover { run_id, json } => {
            let (_lock, run) = lock_target_run(&mut store, run_id.as_deref())?;
            if json {
                println!("{}", serde_json::to_string_pretty(&run)?);
            } else {
                print_status(&run);
            }
        }

        Commands::Status { run_id, json } => {
            let run = read_target_run(&mut store, run_id.as_deref())?;
            if json {
                println!("{}", serde_json::to_string_pretty(&run)?);
            } else {
                print_status(&run);
            }
        }

        Commands::Show {
            step_id,
            step,
            run_id,
            json,
        } => {
            let target_step_id = step
                .or(step_id)
                .ok_or("step ID is required (--step <STEP_ID> or positional argument)")?;
            let run = read_target_run(&mut store, run_id.as_deref())?;
            let node = run
                .step(&target_step_id)
                .ok_or_else(|| format!("step '{target_step_id}' not found in run {}", run.id))?;

            if json {
                println!("{}", serde_json::to_string_pretty(node)?);
            } else {
                println!("Step: {}", node.id);
                println!("Status: {}", node.status);
                println!("Revision: {}", node.revision);
                if let Some(ref out) = node.last_output {
                    println!("\n--- Output ---\n{}", out.trim_end());
                } else {
                    println!("\n--- Output ---\n(no output recorded)");
                }
                if let Some(ref diff) = node.last_diff
                    && !diff.trim().is_empty()
                {
                    println!("\n--- Git Diff ---\n{}", diff.trim_end());
                }
                if let Some(ref log) = node.last_verifier_log
                    && !log.trim().is_empty()
                {
                    println!("\n--- Verifier Log ---\n{}", log.trim_end());
                }
            }
        }

        Commands::Runs { limit, json } => {
            if limit > 0 {
                for id in store.running_run_ids()? {
                    if let Some(_lock) = try_run_lock(&store, &id)? {
                        recover_locked(&mut store, &id)?;
                    }
                }
            }
            let runs = store.list_runs(limit)?;
            if json {
                println!("{}", serde_json::to_string_pretty(&runs)?);
            } else {
                print!("{}", format_runs_table(&runs));
            }
        }

        Commands::Next { run_id, json } => {
            let run = read_target_run(&mut store, run_id.as_deref())?;
            let engine = WorkflowEngine::from_existing(run)?;
            let next = engine.next_schedulable_steps();
            if json {
                println!("{}", serde_json::to_string_pretty(&next)?);
            } else if next.is_empty() {
                println!("No schedulable steps right now.");
            } else {
                for step in next {
                    println!("{} ({}, {})", step.id, step.role, step.runner);
                }
            }
        }

        Commands::Prompt {
            step_id,
            step,
            run_id,
            directive,
        } => {
            let target_step_id = step
                .or(step_id)
                .ok_or("step ID is required (--step <STEP_ID> or positional argument)")?;
            let run = read_target_run(&mut store, run_id.as_deref())?;
            let engine = WorkflowEngine::from_existing(run)?;
            let prompt = engine.build_verbatim_context(&target_step_id, directive.as_deref())?;
            println!("{prompt}");
        }

        Commands::Run {
            run_id,
            step,
            directive,
            handoff_file,
            auto,
            max_turns,
            json,
            stream_json,
        } => {
            #[cfg(unix)]
            process::install_signal_handlers()?;
            let (_lock, run) = lock_target_run(&mut store, run_id.as_deref())?;
            let mut engine = WorkflowEngine::from_existing(run)?;
            let handoff_file = handoff_file.as_deref().map(expand_path).transpose()?;
            let mut executed_step_ids = Vec::new();
            let sink = stream_json.then(NdjsonSink::stdout);
            let turn_limit = if auto { max_turns } else { 1 };

            for _turn in 0..turn_limit {
                process::check_cancelled()?;
                let batch = if let Some(ref specific) = step {
                    vec![specific.clone()]
                } else {
                    let selected = select_ready_batch(engine.run());
                    if selected.is_empty() {
                        break;
                    }
                    selected
                };

                let batch_result = execute_batch(
                    &mut store,
                    &mut engine,
                    &batch,
                    directive.as_deref(),
                    handoff_file.as_deref(),
                    sink.as_ref(),
                );
                let batch_done = match batch_result {
                    Ok(done) => done,
                    Err(error) => {
                        // A fallible state transition may have aborted after the Running commit.
                        // Never save a partially applied in-memory batch.
                        recover_locked(&mut store, &engine.run().id)?;
                        return Err(error);
                    }
                };

                for id in &batch_done {
                    if !executed_step_ids.contains(id) {
                        executed_step_ids.push(id.clone());
                    }
                }

                if !auto || step.is_some() {
                    break;
                }

                let continue_auto = advance_auto_turn(&mut engine, &batch_done, sink.as_ref())?;
                store.save_run(engine.run())?;

                if !continue_auto || engine.is_complete() || engine.has_blocked() {
                    break;
                }
            }

            let incomplete = auto && step.is_none() && !engine.is_complete();
            let final_run = engine.into_run();
            if stream_json {
                // Events already streamed line-by-line as NDJSON.
            } else if json {
                println!("{}", serde_json::to_string_pretty(&final_run)?);
            } else {
                for id in &executed_step_ids {
                    if let Some(s) = final_run.step(id) {
                        print_step_output(s);
                    }
                }
                print_status(&final_run);
            }
            if incomplete {
                return Err("automatic execution stopped before completion; inspect status and retry budget".into());
            }
        }

        Commands::Approve {
            step_id,
            step,
            run,
            json,
        } => {
            let target_step_id = step
                .or(step_id)
                .ok_or("step ID is required (--step <STEP_ID> or positional argument)")?;
            let (_lock, target_run) = lock_target_run(&mut store, run.as_deref())?;
            let mut engine = WorkflowEngine::from_existing(target_run)?;
            engine.approve_step(&target_step_id)?;
            let updated = engine.into_run();
            store.save_run(&updated)?;

            if json {
                println!("{}", serde_json::to_string_pretty(&updated)?);
            } else {
                println!("Approved step `{target_step_id}`; downstream steps promoted if ready.");
                print_status(&updated);
            }
        }

        Commands::Fix {
            step_id,
            step,
            reason,
            run_id,
            json,
        } => {
            let target_step_id = step
                .or(step_id)
                .ok_or("step ID is required (--step <STEP_ID> or positional argument)")?;
            let (_lock, run) = lock_target_run(&mut store, run_id.as_deref())?;
            let mut engine = WorkflowEngine::from_existing(run)?;
            let res = engine.request_bug_fix(&target_step_id, &reason);
            let updated = engine.into_run();
            store.save_run(&updated)?;

            match res {
                Ok(attempt) => {
                    if json {
                        println!("{}", serde_json::to_string_pretty(&updated)?);
                    } else {
                        println!(
                            "Queued in-place bug fix for `{target_step_id}` (retry {attempt}); downstream steps marked stale."
                        );
                        print_status(&updated);
                    }
                }
                Err(err) => {
                    if json {
                        println!("{}", serde_json::to_string_pretty(&updated)?);
                    }
                    return Err(Box::new(err));
                }
            }
        }

        Commands::Steer {
            step_id,
            step,
            directive,
            run_id,
            json,
        } => {
            let target_step_id = step
                .or(step_id)
                .ok_or("step ID is required (--step <STEP_ID> or positional argument)")?;
            let (_lock, run) = lock_target_run(&mut store, run_id.as_deref())?;
            let mut engine = WorkflowEngine::from_existing(run)?;
            let rev = engine.steer_step(&target_step_id, &directive)?;
            let updated = engine.into_run();
            store.save_run(&updated)?;

            if json {
                println!("{}", serde_json::to_string_pretty(&updated)?);
            } else {
                println!(
                    "Steered `{target_step_id}` to revision {rev}; downstream steps marked stale. Run `synod run --step {target_step_id}` next."
                );
                print_status(&updated);
            }
        }

        Commands::Rollback {
            step_id,
            step,
            run_id,
        } => {
            let target_step_id = step
                .or(step_id)
                .ok_or("step ID is required (--step <STEP_ID> or positional argument)")?;
            let (_lock, run) = lock_target_run(&mut store, run_id.as_deref())?;
            let step_node = run
                .step(&target_step_id)
                .ok_or_else(|| format!("step '{target_step_id}' not found"))?;
            let snap_json = step_node
                .last_snapshot
                .as_deref()
                .ok_or_else(|| format!("step '{target_step_id}' has no recorded git snapshot"))?;
            let snapshot: GitSnapshot = serde_json::from_str(snap_json)?;
            let repo_path = run.repo_path.clone();
            let mut engine = WorkflowEngine::from_existing(run)?;
            engine.rollback_step(&target_step_id)?;
            rollback_git_snapshot(Path::new(&repo_path), &snapshot, Some(store.path()))?;
            let updated = engine.into_run();
            store.save_run(&updated)?;
            println!(
                "Rolled back '{}' to snapshot captured before step `{}`; reset `{}` to Ready.",
                repo_path, target_step_id, target_step_id
            );
            print_status(&updated);
        }
    }

    Ok(())
}

struct NdjsonSink {
    writer: std::sync::Mutex<Box<dyn std::io::Write + Send>>,
}

impl NdjsonSink {
    fn stdout() -> Self {
        Self {
            writer: std::sync::Mutex::new(Box::new(std::io::stdout())),
        }
    }

    fn emit(&self, event: &EngineEvent) {
        if let Ok(line) = serde_json::to_string(event)
            && let Ok(mut guard) = self.writer.lock()
        {
            use std::io::Write;
            let _ = writeln!(guard, "{line}");
            let _ = guard.flush();
        }
    }
}

struct PreparedStep {
    run_id: String,
    step: StepNode,
    repo_path: PathBuf,
    database: PathBuf,
    effective_model: Option<String>,
    effective_directive: Option<String>,
    prompt: String,
    snapshot: Option<GitSnapshot>,
    snapshot_json: Option<String>,
    turn_index: u32,
}

enum WorkerOutcome {
    Verifier {
        step_id: String,
        turn_index: u32,
        step: StepNode,
        effective_model: Option<String>,
        effective_directive: Option<String>,
        prompt: String,
        snapshot_json: Option<String>,
        live_diff: String,
        report: VerifierReport,
        runner_out: runner::RunnerOutput,
    },
    Worker {
        step_id: String,
        turn_index: u32,
        step: StepNode,
        effective_model: Option<String>,
        effective_directive: Option<String>,
        prompt: String,
        snapshot_json: Option<String>,
        diff: Option<String>,
        shell_check: Option<ShellCheckResult>,
        runner_out: runner::RunnerOutput,
    },
}

fn run_prepared_step(
    mut prep: PreparedStep,
    handoff_file: Option<&Path>,
    sink: Option<&NdjsonSink>,
) -> Result<WorkerOutcome, Box<dyn std::error::Error + Send + Sync>> {
    let run_id = prep.run_id.clone();
    let step_id = prep.step.id.clone();

    if prep.step.role == RoleKind::Verifier {
        let shell_check = if let Some(cmd) = &prep.step.verify_command {
            if let Some(s) = sink {
                s.emit(&EngineEvent::verify_shell_started(&run_id, &step_id, cmd));
            }
            let mut shell_chunk = |stream: StreamKind, text: &str| {
                if let Some(s) = sink {
                    s.emit(&EngineEvent::runner_chunk(&run_id, &step_id, stream, text));
                }
            };
            let check = run_shell_verify(
                &prep.repo_path,
                cmd,
                sink.map(|_| &mut shell_chunk as ChunkCallback<'_>),
            )?;
            if let Some(s) = sink {
                s.emit(&EngineEvent::verify_shell_finished(
                    &run_id,
                    &step_id,
                    &check.command,
                    check.exit_code,
                    check.combined_log(),
                ));
            }
            Some(check)
        } else {
            None
        };

        let live_diff = capture_git_diff(&prep.repo_path, None, Some(&prep.database))?;
        if !live_diff.trim().is_empty() && !prep.prompt.contains("```diff") {
            prep.prompt.push_str(&format!(
                "\n\n## Verbatim Live Working Tree Diff\n```diff\n{}\n```",
                live_diff.trim_end()
            ));
        }

        if let Some(ref check) = shell_check {
            prep.prompt.push_str(&format!(
                "\n\n## Deterministic Shell Check\n- Command: `{}`\n- Exit Code: {}\n- Duration: {} ms\n```\n{}\n```",
                check.command,
                check.exit_code,
                check.duration_ms,
                check.combined_log().trim_end()
            ));
        }

        if prep.step.runner != RunnerKind::BrowserHandoff {
            prep.prompt.push_str(
                "\n\n## Verifier Output Format\nInspect the diff and shell output above. End your response with `VERDICT: PASS` or `VERDICT: FAIL`.",
            );
        }

        let mut runner_chunk = |stream: StreamKind, text: &str| {
            if let Some(s) = sink {
                s.emit(&EngineEvent::runner_chunk(&run_id, &step_id, stream, text));
            }
        };
        let runner_out = invoke_runner(
            &prep.step,
            &prep.repo_path,
            prep.effective_model.as_deref(),
            &prep.prompt,
            handoff_file,
            sink.map(|_| &mut runner_chunk as ChunkCallback<'_>),
        )?;

        let report = VerifierReport {
            command: prep.step.verify_command.clone(),
            exit_code: shell_check.as_ref().map(|c| c.exit_code),
            log: shell_check
                .as_ref()
                .map(ShellCheckResult::combined_log)
                .unwrap_or_default(),
            llm_verdict_passed: parse_verifier_verdict(&runner_out.text),
            notes: runner_out.text.clone(),
        };

        Ok(WorkerOutcome::Verifier {
            step_id,
            turn_index: prep.turn_index,
            step: prep.step,
            effective_model: prep.effective_model,
            effective_directive: prep.effective_directive,
            prompt: prep.prompt,
            snapshot_json: prep.snapshot_json,
            live_diff,
            report,
            runner_out,
        })
    } else {
        let mut runner_chunk = |stream: StreamKind, text: &str| {
            if let Some(s) = sink {
                s.emit(&EngineEvent::runner_chunk(&run_id, &step_id, stream, text));
            }
        };
        let runner_out = invoke_runner(
            &prep.step,
            &prep.repo_path,
            prep.effective_model.as_deref(),
            &prep.prompt,
            handoff_file,
            sink.map(|_| &mut runner_chunk as ChunkCallback<'_>),
        )?;

        let diff = if prep.step.role.is_write_capable() {
            let captured = capture_git_diff(&prep.repo_path, prep.snapshot.as_ref(), Some(&prep.database))?;
            if captured.trim().is_empty() {
                None
            } else {
                Some(captured)
            }
        } else {
            None
        };

        let shell_check = if prep.step.role.is_write_capable()
            && let Some(ref cmd) = prep.step.verify_command
        {
            if let Some(s) = sink {
                s.emit(&EngineEvent::verify_shell_started(&run_id, &step_id, cmd));
            }
            let mut shell_chunk = |stream: StreamKind, text: &str| {
                if let Some(s) = sink {
                    s.emit(&EngineEvent::runner_chunk(&run_id, &step_id, stream, text));
                }
            };
            let check = run_shell_verify(
                &prep.repo_path,
                cmd,
                sink.map(|_| &mut shell_chunk as ChunkCallback<'_>),
            )?;
            if let Some(s) = sink {
                s.emit(&EngineEvent::verify_shell_finished(
                    &run_id,
                    &step_id,
                    &check.command,
                    check.exit_code,
                    check.combined_log(),
                ));
            }
            Some(check)
        } else {
            None
        };

        Ok(WorkerOutcome::Worker {
            step_id,
            turn_index: prep.turn_index,
            step: prep.step,
            effective_model: prep.effective_model,
            effective_directive: prep.effective_directive,
            prompt: prep.prompt,
            snapshot_json: prep.snapshot_json,
            diff,
            shell_check,
            runner_out,
        })
    }
}

fn emit_step_outcome(sink: Option<&NdjsonSink>, run: &WorkflowRun, step_id: &str, passed: bool) {
    let Some(s) = sink else {
        return;
    };
    let Some(step) = run.step(step_id) else {
        return;
    };
    if passed {
        let preview = truncate_single_line(step.last_output.as_deref().unwrap_or(""), 200);
        s.emit(&EngineEvent::step_finished(
            &run.id,
            step_id,
            step.status.clone(),
            step.revision,
            step.retry_count,
            preview,
        ));
    } else {
        let err_msg = match &step.status {
            StepStatus::Failed(reason) => reason.clone(),
            other => format!("step failed ({other})"),
        };
        s.emit(&EngineEvent::step_failed(&run.id, step_id, err_msg));
    }
}

fn execute_batch(
    store: &mut SqliteStore,
    engine: &mut WorkflowEngine,
    step_ids: &[String],
    directive: Option<&str>,
    handoff_file: Option<&Path>,
    sink: Option<&NdjsonSink>,
) -> Result<Vec<String>, Box<dyn std::error::Error>> {
    if step_ids.is_empty() {
        return Ok(Vec::new());
    }

    let repo_path = PathBuf::from(&engine.run().repo_path);
    let base_turn_index = engine.next_turn_index();
    let mut prepared = Vec::with_capacity(step_ids.len());

    for (idx, step_id) in step_ids.iter().enumerate() {
        let (step_snapshot_needed, effective_directive) = {
            let target_step = engine
                .run()
                .step(step_id)
                .ok_or_else(|| SynodError::StepNotFound(step_id.to_string()))?;
            let eff = directive
                .map(str::trim)
                .filter(|d| !d.is_empty())
                .map(str::to_string)
                .or_else(|| {
                    target_step
                        .pending_directive
                        .as_deref()
                        .map(str::trim)
                        .filter(|d| !d.is_empty())
                        .map(str::to_string)
                });
            (target_step.role.is_write_capable(), eff)
        };

        let snapshot = if step_snapshot_needed {
            Some(create_git_snapshot(&repo_path, Some(store.path()))?)
        } else {
            None
        };
        let snapshot_json = snapshot.as_ref().map(serde_json::to_string).transpose()?;
        let prompt = engine.build_verbatim_context(step_id, effective_directive.as_deref())?;

        engine.start_step(step_id, snapshot_json.clone())?;
        let step = engine
            .run()
            .step(step_id)
            .expect("step exists after start_step")
            .clone();
        let effective_model = engine
            .run()
            .effective_model(&step)
            .map(str::to_string);

        prepared.push(PreparedStep {
            run_id: engine.run().id.clone(),
            step,
            repo_path: repo_path.clone(),
            database: store.path().to_owned(),
            effective_model,
            effective_directive,
            prompt,
            snapshot,
            snapshot_json,
            turn_index: base_turn_index + idx as u32,
        });
    }

    // Persist all selected steps as `Running` before spawning worker threads.
    store.save_run(engine.run())?;

    if let Some(s) = sink {
        for prep in &prepared {
            s.emit(&EngineEvent::step_started(
                &prep.run_id,
                &prep.step.id,
                prep.step.role.clone(),
                prep.step.runner,
                prep.step.revision,
            ));
        }
    }

    let outcomes: Vec<(String, std::result::Result<WorkerOutcome, String>)> =
        std::thread::scope(|scope| {
            let handles: Vec<_> = prepared
                .into_iter()
                .map(|prep| {
                    let step_id = prep.step.id.clone();
                    let handle = scope.spawn(move || run_prepared_step(prep, handoff_file, sink));
                    (step_id, handle)
                })
                .collect();

            handles
                .into_iter()
                .map(|(step_id, handle)| {
                    let res = match handle.join() {
                        Ok(inner) => inner.map_err(|e| e.to_string()),
                        Err(_) => Err(format!("worker thread for step `{step_id}` panicked")),
                    };
                    (step_id, res)
                })
                .collect()
        });

    let mut completed_ids = Vec::new();
    let mut results_for_events = Vec::with_capacity(outcomes.len());
    let mut first_error: Option<String> = None;

    for (step_id, outcome) in outcomes {
        match outcome {
            Ok(WorkerOutcome::Verifier {
                step_id,
                turn_index,
                step,
                effective_model,
                effective_directive,
                prompt,
                snapshot_json,
                live_diff,
                report,
                runner_out,
            }) => {
                let passed = engine.submit_verification(
                    &step_id,
                    report.clone(),
                    runner_out.session_id.clone(),
                )?;
                let mut turn = BotTurn::new(
                    engine.run().id.clone(),
                    &step_id,
                    turn_index,
                    step.revision,
                    step.role,
                    step.runner,
                    prompt,
                    runner_out.text,
                );
                turn.model = effective_model;
                turn.session_id = runner_out.session_id;
                turn.boss_directive = effective_directive;
                turn.git_snapshot = snapshot_json;
                turn.git_diff = if live_diff.trim().is_empty() {
                    None
                } else {
                    Some(live_diff)
                };
                turn.verifier_exit_code = report.exit_code;
                turn.verifier_log = Some(report.formatted_log());
                turn.passed = Some(passed);
                engine.record_turn(turn)?;
                completed_ids.push(step_id.clone());
                results_for_events.push((step_id, passed));
            }
            Ok(WorkerOutcome::Worker {
                step_id,
                turn_index,
                step,
                effective_model,
                effective_directive,
                prompt,
                snapshot_json,
                diff,
                shell_check,
                runner_out,
            }) => {
                engine.complete_worker_step(
                    &step_id,
                    runner_out.text.clone(),
                    diff.clone(),
                    runner_out.session_id.clone(),
                )?;
                let mut turn = BotTurn::new(
                    engine.run().id.clone(),
                    &step_id,
                    turn_index,
                    step.revision,
                    step.role,
                    step.runner,
                    prompt,
                    runner_out.text,
                );
                turn.model = effective_model;
                turn.session_id = runner_out.session_id;
                turn.boss_directive = effective_directive;
                turn.git_snapshot = snapshot_json;
                turn.git_diff = diff;

                let step_passed = if let Some(check) = shell_check {
                    let report = VerifierReport {
                        command: Some(check.command.clone()),
                        exit_code: Some(check.exit_code),
                        log: check.combined_log(),
                        llm_verdict_passed: true,
                        notes: turn.output.clone(),
                    };
                    turn.verifier_exit_code = Some(check.exit_code);
                    turn.verifier_log = Some(report.formatted_log());
                    engine.submit_verification(&step_id, report, turn.session_id.clone())?
                } else {
                    true
                };

                turn.passed = Some(step_passed);
                engine.record_turn(turn)?;
                completed_ids.push(step_id.clone());
                results_for_events.push((step_id, step_passed));
            }
            Err(err_msg) => {
                let _ = engine.fail_step(&step_id, err_msg.clone());
                results_for_events.push((step_id, false));
                if first_error.is_none() {
                    first_error = Some(err_msg);
                }
            }
        }
    }

    store.save_run(engine.run())?;

    for (step_id, passed) in &results_for_events {
        emit_step_outcome(sink, engine.run(), step_id, *passed);
    }

    if let Some(err) = first_error {
        return Err(err.into());
    }
    Ok(completed_ids)
}

fn format_verify_failure_reason(step: &StepNode) -> String {
    if let Some(code) = step.last_verifier_exit_code
        && code != 0
    {
        if let Some(ref log) = step.last_verifier_log
            && !log.trim().is_empty()
        {
            return format!(
                "Deterministic verification exited with status {code}:\n{}",
                log.trim()
            );
        }
        return format!("Deterministic verification exited with status {code}");
    }

    if let Some(ref output) = step.last_output {
        if let VerifierVerdict::Reject(Some(reason)) = parse_verifier_verdict_detail(output) {
            return reason;
        }
        if !output.trim().is_empty() {
            return output.trim().to_string();
        }
    }

    match &step.status {
        StepStatus::Failed(reason) if !reason.trim().is_empty() => reason.clone(),
        _ => "Verification failed".to_string(),
    }
}

fn emit_auto_note(sink: Option<&NdjsonSink>, run_id: &str, step_id: &str, msg: &str) {
    if let Some(s) = sink {
        s.emit(&EngineEvent::runner_chunk(
            run_id,
            step_id,
            StreamKind::Stdout,
            msg,
        ));
    }
}

fn queue_auto_fix_on_step(
    engine: &mut WorkflowEngine,
    target_step_id: &str,
    reason: &str,
    sink: Option<&NdjsonSink>,
) -> Result<bool, Box<dyn std::error::Error>> {
    let attempt = match engine.request_bug_fix(target_step_id, reason) {
        Ok(attempt) => attempt,
        Err(SynodError::MaxRetriesReached { .. }) => {
            emit_auto_note(sink, &engine.run().id, target_step_id,
                &format!("[auto] `{target_step_id}` blocked at the retry limit"));
            return Ok(false);
        }
        Err(err) => return Err(err.into()),
    };
    let run_id = engine.run().id.clone();
    emit_auto_note(
        sink,
        &run_id,
        target_step_id,
        &format!("[auto] queued fix retry {attempt} for `{target_step_id}`"),
    );
    Ok(true)
}

/// Evaluates post-batch `--auto` state transitions (auto-approve or bounded retry).
/// Returns `Ok(true)` if autonomous execution should proceed to the next ready batch.
fn advance_auto_turn(
    engine: &mut WorkflowEngine,
    executed_ids: &[String],
    sink: Option<&NdjsonSink>,
) -> Result<bool, Box<dyn std::error::Error>> {
    if engine.is_complete() || engine.has_blocked() {
        return Ok(false);
    }

    // 1. Inspect completed Verifier steps first (failures or rejections trigger bounded upstream fix).
    for step_id in executed_ids {
        let Some(step) = engine.run().step(step_id).cloned() else {
            continue;
        };
        if step.role != RoleKind::Verifier {
            continue;
        }

        let rejection_reason = match &step.status {
            StepStatus::Failed(_) => Some(format_verify_failure_reason(&step)),
            StepStatus::NeedsApproval => {
                match parse_verifier_verdict_detail(step.last_output.as_deref().unwrap_or("")) {
                    VerifierVerdict::Approve => None,
                    VerifierVerdict::Reject(reason_opt) => Some(
                        reason_opt
                            .filter(|r| !r.trim().is_empty())
                            .unwrap_or_else(|| format_verify_failure_reason(&step)),
                    ),
                }
            }
            _ => None,
        };

        if let Some(reason) = rejection_reason {
            let upstream_ids: Vec<String> = step
                .depends_on
                .iter()
                .filter(|dep_id| {
                    engine
                        .run()
                        .step(dep_id)
                        .is_some_and(|dep| dep.role.is_write_capable())
                })
                .cloned()
                .collect();

            let targets = if upstream_ids.is_empty() {
                step.depends_on.clone()
            } else {
                upstream_ids
            };
            if targets.is_empty() {
                return Ok(false);
            }
            for dep_id in targets {
                if !queue_auto_fix_on_step(engine, &dep_id, &reason, sink)? {
                    return Ok(false);
                }
            }
        }
    }

    // 2. Retry write-capable steps whose own deterministic `--verify-cmd` failed.
    for step_id in executed_ids {
        let Some(step) = engine.run().step(step_id).cloned() else {
            continue;
        };
        if step.role.is_write_capable() && matches!(step.status, StepStatus::Failed(_)) {
            let reason = format_verify_failure_reason(&step);
            if !queue_auto_fix_on_step(engine, step_id, &reason, sink)? {
                return Ok(false);
            }
        }
    }

    // 3. Auto-approve steps currently awaiting approval (Planner, Implementer, passing Verifier).
    let needs_approval_ids: Vec<String> = engine
        .run()
        .steps
        .iter()
        .filter(|s| s.status == StepStatus::NeedsApproval)
        .map(|s| s.id.clone())
        .collect();

    for id in needs_approval_ids {
        let Some(step) = engine.run().step(&id).cloned() else {
            continue;
        };
        if step.status != StepStatus::NeedsApproval {
            continue;
        }
        if step.role == RoleKind::Verifier
            && matches!(
                parse_verifier_verdict_detail(step.last_output.as_deref().unwrap_or("")),
                VerifierVerdict::Reject(_)
            )
        {
            return Ok(false);
        }
        engine.approve_step(&id)?;
        let run_id = engine.run().id.clone();
        emit_auto_note(sink, &run_id, &id, &format!("[auto] approved step `{id}`"));
    }

    Ok(!engine.is_complete() && !engine.has_blocked() && !select_ready_batch(engine.run()).is_empty())
}

#[allow(clippy::too_many_arguments)]
fn build_init_run(
    goal: String,
    abs_repo: PathBuf,
    default_runner: RunnerKind,
    plan_runner: Option<RunnerKind>,
    implement_runner: Option<RunnerKind>,
    verify_runner: Option<RunnerKind>,
    model: Option<String>,
    max_concurrency: usize,
    max_retries: u32,
    verify_cmd: Option<String>,
    plan_instructions: String,
    implement_instructions: String,
    verify_instructions: String,
) -> WorkflowRun {
    let plan = StepNode::new(
        "plan",
        "Plan",
        RoleKind::Planner,
        plan_runner.unwrap_or(default_runner),
        plan_instructions,
    )
    .with_requires_verification(false);

    let implement = StepNode::new(
        "implement",
        "Implement",
        RoleKind::Implementer,
        implement_runner.unwrap_or(default_runner),
        implement_instructions,
    )
    .with_depends_on(["plan"])
    .with_max_retries(max_retries)
    .with_requires_verification(true);

    let mut verify = StepNode::new(
        "verify",
        "Verify",
        RoleKind::Verifier,
        verify_runner.unwrap_or(default_runner),
        verify_instructions,
    )
    .with_depends_on(["implement"])
    .with_requires_verification(false);

    if let Some(cmd) = verify_cmd {
        verify = verify.with_verify_command(cmd);
    }

    WorkflowRun::new(
        goal,
        abs_repo.to_string_lossy().into_owned(),
        default_runner,
        model,
        max_concurrency,
        vec![plan, implement, verify],
    )
}

fn invoke_runner(
    step: &StepNode,
    repo_path: &Path,
    model: Option<&str>,
    prompt: &str,
    handoff_file: Option<&Path>,
    on_chunk: Option<ChunkCallback<'_>>,
) -> Result<runner::RunnerOutput, runner::RunnerError> {
    match step.runner {
        RunnerKind::CodexCli => {
            let cfg = CodexConfig::default();
            run_codex_turn(
                &cfg,
                repo_path,
                &step.role,
                model,
                step.session_id.as_deref(),
                prompt,
                on_chunk,
            )
        }
        RunnerKind::ClaudeCli => {
            let cfg = ClaudeConfig::default();
            run_claude_turn(
                &cfg,
                repo_path,
                &step.role,
                model,
                step.session_id.as_deref(),
                prompt,
                on_chunk,
            )
        }
        RunnerKind::ManualHandoff => run_manual_handoff(step, prompt, handoff_file, None),
        RunnerKind::BrowserHandoff => run_browser_handoff(step, prompt, handoff_file, on_chunk),
    }
}

fn load_target_run(
    store: &SqliteStore,
    run_id: Option<&str>,
) -> Result<WorkflowRun, Box<dyn std::error::Error>> {
    match run_id {
        Some(id) => Ok(store.load_run(id)?),
        None => store
            .latest_run()?
            .ok_or_else(|| "no workflow runs found in database; run `synod init` first".into()),
    }
}

// Keep a run's read/execute/save sequence exclusive without holding a SQLite
// write transaction while waiting for a model or a human.
fn try_run_lock(store: &SqliteStore, id: &str)
    -> Result<Option<std::fs::File>, Box<dyn std::error::Error>> {
    let suffix = uuid::Uuid::parse_str(id)?;
    let mut lock_path = store.path().canonicalize()?.into_os_string();
    lock_path.push(".locks");
    std::fs::create_dir_all(&lock_path)?;
    let lock_path = PathBuf::from(lock_path).join(suffix.to_string());
    let file = std::fs::OpenOptions::new().create(true).truncate(false).write(true).open(lock_path)?;
    match file.try_lock() {
        Ok(()) => Ok(Some(file)),
        Err(std::fs::TryLockError::WouldBlock) => Ok(None),
        Err(std::fs::TryLockError::Error(err)) => Err(err.into()),
    }
}

fn recover_locked(store: &mut SqliteStore, id: &str)
    -> Result<WorkflowRun, Box<dyn std::error::Error>> {
    let mut engine = WorkflowEngine::from_existing(store.load_run(id)?)?;
    if engine.recover_interrupted_steps()? > 0 {
        store.save_run(engine.run())?;
    }
    Ok(engine.into_run())
}

fn read_target_run(store: &mut SqliteStore, run_id: Option<&str>)
    -> Result<WorkflowRun, Box<dyn std::error::Error>> {
    let run = load_target_run(store,run_id)?;
    if run.steps.iter().any(|s| s.status.is_running())
        && let Some(_lock) = try_run_lock(store,&run.id)? {
        return recover_locked(store,&run.id);
    }
    Ok(run)
}

fn lock_target_run(store: &mut SqliteStore, run_id: Option<&str>)
    -> Result<(std::fs::File, WorkflowRun), Box<dyn std::error::Error>> {
    let id = match run_id {
        Some(id) => id.to_owned(),
        None => load_target_run(store, None)?.id,
    };
    let file = try_run_lock(store,&id)?.ok_or_else(|| format!("cannot lock workflow {id}: busy"))?;
    Ok((file, recover_locked(store,&id)?))
}

fn verifier_verdict_label(status: &StepStatus) -> &'static str {
    match status {
        StepStatus::Approved | StepStatus::NeedsApproval => "PASS",
        StepStatus::Failed(_) | StepStatus::Blocked(_) => "FAIL",
        _ => "UNKNOWN",
    }
}

fn format_step_output(step: &StepNode) -> String {
    let mut out = String::new();
    out.push_str(&format!(
        "\n=== Step `{}` Output (rev {}) ===\n",
        step.id, step.revision
    ));
    if step.role == RoleKind::Verifier {
        let verdict = verifier_verdict_label(&step.status);
        if let Some(code) = step.last_verifier_exit_code {
            out.push_str(&format!("Shell Exit Code: {code} | Verdict: {verdict}\n"));
        } else {
            out.push_str(&format!("Verdict: {verdict}\n"));
        }
        if let Some(ref log) = step.last_verifier_log
            && !log.trim().is_empty()
        {
            out.push_str(&format!("--- Verification Log ---\n{}\n", log.trim_end()));
        }
    }
    if let Some(ref text) = step.last_output {
        if step.role == RoleKind::Verifier {
            out.push_str("--- Verifier Notes ---\n");
        }
        out.push_str(&format!("{}\n", text.trim_end()));
    } else {
        out.push_str("(no output recorded)\n");
    }
    out.push_str("==================================================\n");
    out
}

fn print_step_output(step: &StepNode) {
    print!("{}", format_step_output(step));
}

fn format_failed_status_label(step_id: &str, reason: &str) -> String {
    let collapsed = reason.split_whitespace().collect::<Vec<_>>().join(" ");
    const MAX_LEN: usize = 80;
    let prefix = "failed: ";
    if prefix.len() + collapsed.chars().count() <= MAX_LEN {
        return format!("{prefix}{collapsed}");
    }

    let suffix = format!("... (run 'synod show --step {step_id}')");
    let budget = MAX_LEN
        .saturating_sub(prefix.len() + suffix.chars().count())
        .max(12);
    let snippet: String = collapsed.chars().take(budget).collect();
    let snippet = snippet.trim_end();
    format!("{prefix}{snippet}{suffix}")
}

fn format_run_progress(summary: &RunSummary) -> String {
    if summary.total_steps > 0 && summary.approved_steps == summary.total_steps {
        return format!("{}/{} approved", summary.approved_steps, summary.total_steps);
    }
    match &summary.active_status {
        Some(active) => format!("{}/{} ({active})", summary.approved_steps, summary.total_steps),
        None => format!("{}/{} approved", summary.approved_steps, summary.total_steps),
    }
}

fn truncate_single_line(text: &str, max_chars: usize) -> String {
    let collapsed = text.split_whitespace().collect::<Vec<_>>().join(" ");
    if collapsed.chars().count() <= max_chars {
        return collapsed;
    }
    let keep = max_chars.saturating_sub(3).max(1);
    let snippet: String = collapsed.chars().take(keep).collect();
    format!("{}...", snippet.trim_end())
}

fn format_runs_table(runs: &[RunSummary]) -> String {
    if runs.is_empty() {
        return "No workflow runs found.\n".to_string();
    }
    let mut out = String::new();
    for r in runs {
        let progress = format_run_progress(r);
        let updated = r.updated_at.format("%Y-%m-%d %H:%M:%SZ");
        let goal = truncate_single_line(&r.goal, 48);
        out.push_str(&format!(
            "{} | {:<28} | {:<11} | {} | {}\n",
            r.id, progress, r.default_runner, updated, goal
        ));
    }
    out
}

fn format_status(run: &WorkflowRun) -> String {
    let mut out = String::new();
    out.push_str(&format!("Run: {} | Goal: {}\n", run.id, run.goal));
    out.push_str(&format!(
        "Repo: {} | Default: {} | Max Concurrency: {}\n",
        run.repo_path, run.default_runner, run.max_concurrency
    ));
    out.push_str("Steps:\n");
    for step in &run.steps {
        let deps = if step.depends_on.is_empty() {
            "-".to_string()
        } else {
            step.depends_on.join(",")
        };
        let status_label = match &step.status {
            StepStatus::Blocked(r) => {
                let collapsed = r.split_whitespace().collect::<Vec<_>>().join(" ");
                format!("blocked: {collapsed}")
            }
            StepStatus::Failed(r) => format_failed_status_label(&step.id, r),
            other => other.to_string(),
        };
        out.push_str(&format!(
            "  - {:<12} [{}] role={:<11} runner={} rev={} retries={}/{} deps=[{}]\n",
            step.id,
            status_label,
            step.role,
            step.runner,
            step.revision,
            step.retry_count,
            step.max_retries,
            deps
        ));
    }
    out
}

fn print_status(run: &WorkflowRun) {
    print!("{}", format_status(run));
}

use crate::runner::ShellCheckResult;

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn print_step_output_derives_verdict_from_step_status_not_exit_code() {
        let mut step = StepNode::new(
            "verify",
            "Verify",
            RoleKind::Verifier,
            RunnerKind::CodexCli,
            "Verify changes",
        );
        step.last_verifier_exit_code = Some(0);
        step.last_output = Some("LLM rejected diff".into());
        step.status = StepStatus::Failed("LLM rejected diff".into());

        let failed_banner = format_step_output(&step);
        assert!(failed_banner.contains("Shell Exit Code: 0 | Verdict: FAIL"));
        assert!(!failed_banner.contains("Verdict: PASS"));

        step.status = StepStatus::Approved;
        let passed_banner = format_step_output(&step);
        assert!(passed_banner.contains("Shell Exit Code: 0 | Verdict: PASS"));
        assert!(!passed_banner.contains("Verdict: FAIL"));
    }

    #[test]
    fn status_table_collapses_newlines_and_truncates_failed_summary() {
        let mut verify = StepNode::new(
            "verify",
            "Verify",
            RoleKind::Verifier,
            RunnerKind::CodexCli,
            "Verify",
        );
        verify.status = StepStatus::Failed(
            "Verifier rejected changes:\nLine 1: something failed\nLine 2: many more details explaining what went wrong across multiple lines"
                .into(),
        );

        let run = WorkflowRun::new(
            "Goal",
            "/tmp/repo",
            RunnerKind::CodexCli,
            None,
            1,
            vec![verify],
        );

        let table = format_status(&run);
        let verify_line = table
            .lines()
            .find(|line| line.contains("verify"))
            .expect("verify line present");

        assert!(verify_line.contains("[failed: "));
        assert!(verify_line.contains("... (run 'synod show --step verify')"));
        assert!(!verify_line.contains('\n'));
        assert!(verify_line.contains("role=verifier"));

        // Ensure the bracketed status label stays compact (~80 chars)
        let start = verify_line.find('[').unwrap() + 1;
        let end = verify_line.find(']').unwrap();
        let label_len = verify_line[start..end].chars().count();
        assert!(label_len <= 80, "label_len was {label_len}: {}", &verify_line[start..end]);
    }

    #[test]
    fn init_assigns_per_step_runners_and_defaults() {
        let cli = Cli::try_parse_from([
            "synod",
            "init",
            "--goal",
            "Mixed runner workflow",
            "--runner",
            "codex",
            "--plan-runner",
            "claude",
            "--verify-runner",
            "claude_cli",
        ])
        .unwrap();

        match cli.command {
            Commands::Init {
                goal,
                runner,
                plan_runner,
                implement_runner,
                verify_runner,
                max_concurrency,
                max_retries,
                plan_instructions,
                implement_instructions,
                verify_instructions,
                ..
            } => {
                let run = build_init_run(
                    goal,
                    PathBuf::from("/tmp/repo"),
                    runner.into(),
                    plan_runner.map(Into::into),
                    implement_runner.map(Into::into),
                    verify_runner.map(Into::into),
                    None,
                    max_concurrency,
                    max_retries,
                    None,
                    plan_instructions,
                    implement_instructions,
                    verify_instructions,
                );
                assert_eq!(run.default_runner, RunnerKind::CodexCli);
                assert_eq!(run.step("plan").unwrap().runner, RunnerKind::ClaudeCli);
                assert_eq!(run.step("implement").unwrap().runner, RunnerKind::CodexCli);
                assert_eq!(run.step("verify").unwrap().runner, RunnerKind::ClaudeCli);
            }
            other => panic!("unexpected command parsed: {other:?}"),
        }
    }

    #[test]
    fn runs_table_formats_progress_runner_timestamp_and_truncated_goal() {
        let now = chrono::Utc::now();
        let runs = vec![
            RunSummary {
                id: "11111111-2222-3333-4444-555555555555".into(),
                goal: "A very long goal string that exceeds forty eight characters and should be truncated cleanly".into(),
                repo_path: "/tmp/repo".into(),
                default_runner: RunnerKind::ClaudeCli,
                max_concurrency: 1,
                total_steps: 3,
                approved_steps: 3,
                active_status: None,
                created_at: now,
                updated_at: now,
            },
            RunSummary {
                id: "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee".into(),
                goal: "Short goal".into(),
                repo_path: "/tmp/repo".into(),
                default_runner: RunnerKind::CodexCli,
                max_concurrency: 1,
                total_steps: 3,
                approved_steps: 1,
                active_status: Some("implement: needs_verification".into()),
                created_at: now,
                updated_at: now,
            },
        ];

        let table = format_runs_table(&runs);
        let lines: Vec<&str> = table.lines().collect();
        assert_eq!(lines.len(), 2);
        assert!(lines[0].contains("11111111-2222-3333-4444-555555555555"));
        assert!(lines[0].contains("3/3 approved"));
        assert!(lines[0].contains("claude_cli"));
        assert!(lines[0].contains("..."));
        assert!(lines[1].contains("1/3 (implement: needs_verification)"));
        assert!(lines[1].contains("codex_cli"));
        assert!(lines[1].contains("Short goal"));
    }

    #[test]
    fn cli_parses_clipboard_aliases_and_auto_max_turns() {
        for alias in ["browser_handoff", "clipboard", "browser"] {
            let cli = Cli::try_parse_from([
                "synod",
                "init",
                "--goal",
                "Test clipboard alias",
                "--plan-runner",
                alias,
            ])
            .unwrap();
            match cli.command {
                Commands::Init { plan_runner, .. } => {
                    assert_eq!(
                        plan_runner.map(RunnerKind::from),
                        Some(RunnerKind::BrowserHandoff)
                    );
                }
                other => panic!("unexpected command: {other:?}"),
            }
        }

        let default_run = Cli::try_parse_from(["synod", "run"]).unwrap();
        match default_run.command {
            Commands::Run { auto, max_turns, .. } => {
                assert!(!auto);
                assert_eq!(max_turns, 6);
            }
            other => panic!("unexpected command: {other:?}"),
        }

        let auto_run =
            Cli::try_parse_from(["synod", "run", "--auto", "--max-turns", "9"]).unwrap();
        match auto_run.command {
            Commands::Run { auto, max_turns, .. } => {
                assert!(auto);
                assert_eq!(max_turns, 9);
            }
            other => panic!("unexpected command: {other:?}"),
        }
    }

    #[test]
    fn init_with_dag_file_honors_dag_max_concurrency() {
        let dir = tempfile::tempdir().unwrap();
        let db_path = dir.path().join("test.db");
        let dag_path = dir.path().join("dag.json");
        std::fs::write(
            &dag_path,
            r#"{"goal":"From DAG","max_concurrency":3,"steps":[{"id":"plan","role":"planner"}]}"#,
        )
        .unwrap();

        let cli = Cli::try_parse_from([
            "synod",
            "--db",
            db_path.to_str().unwrap(),
            "init",
            "--goal",
            "",
            "--repo",
            dir.path().to_str().unwrap(),
            "--dag-file",
            dag_path.to_str().unwrap(),
        ])
        .unwrap();
        dispatch(cli).unwrap();

        let store = SqliteStore::open(&db_path).unwrap();
        let run = store.latest_run().unwrap().unwrap();
        assert_eq!(run.goal, "From DAG");
        assert_eq!(run.max_concurrency, 3);
    }
}

#[cfg(test)]
mod retry_tests {
    use super::*;
    #[test]
    fn auto_exhaustion_blocks_the_target() {
        let node = StepNode::new("work","Work",RoleKind::Implementer,RunnerKind::ManualHandoff,"")
            .with_max_retries(0);
        let mut engine = WorkflowEngine::new(WorkflowRun::new("test",".",RunnerKind::ManualHandoff,None,1,vec![node])).unwrap();
        engine.start_step("work",None).unwrap();
        engine.fail_step("work","failed").unwrap();
        assert!(!queue_auto_fix_on_step(&mut engine,"work","retry",None).unwrap());
        assert!(engine.has_blocked());
    }
}
