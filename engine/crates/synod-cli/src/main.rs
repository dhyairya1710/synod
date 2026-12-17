#[cfg(windows)]
mod windows;
use std::path::{Path, PathBuf};
use std::process::ExitCode;
#[cfg(windows)]
use windows::install_signal_handlers;

use clap::{Parser, Subcommand, ValueEnum};
use synod_core::{
    EngineEvent, RoleKind, RunSummary, RunnerKind, SqliteStore, StepNode, StepStatus,
    WorkflowEngine, WorkflowRun, parse_dag_json,
};
use synod_runtime::{
    CancellationToken, EventSink, ExecutionOptions, Handoff, Interaction, RunnerError, list_runs,
    lock_target_run, read_target_run,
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
#[cfg_attr(
    feature = "embed-ui",
    command(
        override_usage = "synod [OPTIONS] [COMMAND]",
        after_help = "Run synod with no arguments to open the browser UI. Press Ctrl+C to stop."
    )
)]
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
    /// Serve the local browser UI on IPv4 loopback.
    Ui {
        /// Authorize browser inspection of this local project only.
        #[arg(long)]
        workspace: Option<PathBuf>,
        /// Print a private launch link to the terminal instead of opening a browser.
        #[arg(long)]
        no_open: bool,
        /// Listen on this port (0 lets the OS select a free port).
        #[arg(long, default_value_t = 0)]
        port: u16,
    },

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

fn parse_launch(args: impl ExactSizeIterator<Item = std::ffi::OsString>) -> clap::error::Result<Cli> {
    // Only an empty command line is shorthand. Let clap validate all explicit arguments.
    let open_ui = cfg!(feature = "embed-ui") && args.len() == 1;
    Cli::try_parse_from(args.chain(open_ui.then(|| "ui".into())))
}

fn main() -> ExitCode {
    let cli = parse_launch(std::env::args_os()).unwrap_or_else(|err| err.exit());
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
    if let Commands::Ui { port, no_open, workspace } = cli.command {
        return Ok(synod_web::run(synod_web::Config { port, no_open, workspace })?);
    }
    let mut store = SqliteStore::open(expand_path(&cli.db)?)?;

    match cli.command {
        Commands::Ui { .. } => unreachable!("UI startup precedes workflow database access"),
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
            let locked = lock_target_run(&mut store, run_id.as_deref())?;
            if json {
                println!("{}", serde_json::to_string_pretty(locked.run())?);
            } else {
                print_status(locked.run());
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
            let runs = list_runs(&mut store, limit)?;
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
            install_signal_handlers()?;
            let mut locked = lock_target_run(&mut store, run_id.as_deref())?;
            let handoff_file = handoff_file.as_deref().map(expand_path).transpose()?;
            let sink = stream_json.then(NdjsonSink::stdout);
            let cancel = CancellationToken::new();
            let terminal = Terminal {
                cancel: &cancel,
                #[cfg(unix)]
                input: Default::default(),
            };
            let options = ExecutionOptions {
                step: step.as_deref(),
                directive: directive.as_deref(),
                handoff: handoff_file
                    .as_deref()
                    .map_or(Handoff::Interactive(&terminal), Handoff::File),
                auto_turns: auto.then_some(max_turns),
            };
            let result = std::thread::scope(|scope| {
                let _shutdown = relay_signals(scope, &cancel);
                locked.execute_cancellable(
                    options,
                    sink.as_ref().map(|sink| sink as &dyn EventSink),
                    &cancel,
                )
            })?;
            if stream_json {
                // Events already streamed line-by-line as NDJSON.
            } else if json {
                println!("{}", serde_json::to_string_pretty(result.run)?);
            } else {
                for id in &result.executed_step_ids {
                    if let Some(s) = result.run.step(id) {
                        print_step_output(s);
                    }
                }
                print_status(result.run);
            }
            if result.incomplete {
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
            let mut locked = lock_target_run(&mut store, run.as_deref())?;
            locked.approve(&target_step_id)?;
            let updated = locked.run();

            if json {
                println!("{}", serde_json::to_string_pretty(updated)?);
            } else {
                println!("Approved step `{target_step_id}`; downstream steps promoted if ready.");
                print_status(updated);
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
            let mut locked = lock_target_run(&mut store, run_id.as_deref())?;
            let res = locked.fix(&target_step_id, &reason)?;
            let updated = locked.run();

            match res {
                Ok(attempt) => {
                    if json {
                        println!("{}", serde_json::to_string_pretty(updated)?);
                    } else {
                        println!(
                            "Queued in-place bug fix for `{target_step_id}` (retry {attempt}); downstream steps marked stale."
                        );
                        print_status(updated);
                    }
                }
                Err(err) => {
                    if json {
                        println!("{}", serde_json::to_string_pretty(updated)?);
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
            let mut locked = lock_target_run(&mut store, run_id.as_deref())?;
            let rev = locked.steer(&target_step_id, &directive)?;
            let updated = locked.run();

            if json {
                println!("{}", serde_json::to_string_pretty(updated)?);
            } else {
                println!(
                    "Steered `{target_step_id}` to revision {rev}; downstream steps marked stale. Run `synod run --step {target_step_id}` next."
                );
                print_status(updated);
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
            let mut locked = lock_target_run(&mut store, run_id.as_deref())?;
            locked.rollback(&target_step_id)?;
            let updated = locked.run();
            let repo_path = &updated.repo_path;
            println!(
                "Rolled back '{}' to snapshot captured before step `{}`; reset `{}` to Ready.",
                repo_path, target_step_id, target_step_id
            );
            print_status(updated);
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
}

impl EventSink for NdjsonSink {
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

struct Terminal<'a> {
    cancel: &'a CancellationToken,
    #[cfg(unix)]
    input: std::sync::Mutex<Option<std::io::BufReader<std::fs::File>>>,
}

#[cfg(unix)]
impl Terminal<'_> {
    // Keep read-ahead for the next handoff. Poll again even in the middle of a
    // partial line, without leaving a background thread blocked on stdin.
    fn read_line(&self, line: &mut String) -> Result<usize, RunnerError> {
        use std::io::{self, BufRead};
        use std::os::fd::{AsFd, AsRawFd};
        let mut input = self.input.lock().expect("stdin lock poisoned");
        if input.is_none() {
            let fd = io::stdin().as_fd().try_clone_to_owned()?;
            *input = Some(io::BufReader::new(std::fs::File::from(fd)));
        }
        let reader = input.as_mut().expect("initialized stdin");
        let mut bytes = Vec::new();
        loop {
            self.cancel.check()?;
            if reader.buffer().is_empty() {
                let mut fd = libc::pollfd {
                    fd: reader.get_ref().as_raw_fd(),
                    events: libc::POLLIN,
                    revents: 0,
                };
                // SAFETY: one valid descriptor, backed by the reader for the whole call.
                match unsafe { libc::poll(&mut fd, 1, 50) } {
                    0 => continue,
                    -1 => {
                        let error = io::Error::last_os_error();
                        if error.kind() == io::ErrorKind::Interrupted {
                            continue;
                        }
                        return Err(error.into());
                    }
                    _ => self.cancel.check()?,
                }
            }
            let available = reader.fill_buf()?;
            if available.is_empty() {
                break;
            }
            let end = available.iter().position(|&b| b == b'\n');
            let count = end.map_or(available.len(), |n| n + 1);
            bytes.extend_from_slice(&available[..count]);
            reader.consume(count);
            if end.is_some() {
                break;
            }
        }
        *line =
            String::from_utf8(bytes).map_err(|e| io::Error::new(io::ErrorKind::InvalidData, e))?;
        Ok(line.len())
    }
}

impl Interaction for Terminal<'_> {
    fn manual(&self, step: &StepNode, prompt: &str) -> Result<String, RunnerError> {
        self.cancel.check()?;
        eprintln!(
            "\n========== SYNOD MANUAL HANDOFF: `{}` ({}) ==========",
            step.id, step.role
        );
        eprintln!("{prompt}");
        eprintln!("========== END PROMPT ==========");
        eprintln!(
            "Paste response below. End with a line containing `<<<END_SYNOD>>>` (or Ctrl-D):"
        );

        #[cfg(unix)]
        {
            read_reply(self.cancel, |line| self.read_line(line))
        }
        #[cfg(windows)]
        windows::manual(self.cancel)
    }

    fn waiting(&self, message: &str) {
        eprintln!("{message}");
    }
}

fn read_reply(
    cancel: &CancellationToken,
    mut read_line: impl FnMut(&mut String) -> Result<usize, RunnerError>,
) -> Result<String, RunnerError> {
    let mut lines = Vec::new();
    loop {
        cancel.check()?;
        let mut line = String::new();
        let count = read_line(&mut line)?;
        cancel.check()?;
        if count == 0 || line.trim() == "<<<END_SYNOD>>>" {
            break;
        }
        if line.ends_with('\n') {
            line.pop();
            if line.ends_with('\r') {
                line.pop();
            }
        }
        lines.push(line);
    }
    Ok(lines.join("\n"))
}

// This CLI handles one command per process. The signal handler only notifies
// ordinary code, which owns the active execution's token.
static SIGNAL_PENDING: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

fn relay_signals<'scope>(
    scope: &'scope std::thread::Scope<'scope, '_>,
    cancel: &'scope CancellationToken,
) -> std::sync::mpsc::SyncSender<()> {
    use std::sync::atomic::Ordering;
    use std::sync::mpsc::{RecvTimeoutError, sync_channel};
    let (shutdown, rx) = sync_channel(0);
    if SIGNAL_PENDING.load(Ordering::Relaxed) {
        cancel.cancel();
    }
    scope.spawn(move || {
        while !SIGNAL_PENDING.load(Ordering::Relaxed) {
            if rx.recv_timeout(std::time::Duration::from_millis(10))
                != Err(RecvTimeoutError::Timeout)
            {
                return;
            }
        }
        cancel.cancel();
    });
    shutdown
}

#[cfg(unix)]
fn install_signal_handlers() -> std::io::Result<()> {
    extern "C" fn cancel(_: libc::c_int) {
        SIGNAL_PENDING.store(true, std::sync::atomic::Ordering::Relaxed);
    }
    for sig in [libc::SIGINT, libc::SIGTERM] {
        // SAFETY: the static callback has the signal ABI and only stores a lock-free atomic flag.
        if unsafe { libc::signal(sig, cancel as *const () as libc::sighandler_t) } == libc::SIG_ERR
        {
            return Err(std::io::Error::last_os_error());
        }
    }
    Ok(())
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_bare_embedded_launch_defaults_to_ui() {
        use clap::error::ErrorKind;
        let parse = |args: &[&str]| parse_launch(args.iter().map(std::ffi::OsString::from));
        if cfg!(feature = "embed-ui") {
            assert!(matches!(
                parse(&["synod.exe"]).unwrap().command,
                Commands::Ui { workspace: None, no_open: false, port: 0 }
            ));
        } else {
            assert!(parse(&["synod"]).is_err());
        }
        assert_eq!(parse(&["synod", "--help"]).unwrap_err().kind(), ErrorKind::DisplayHelp);
        assert!(parse(&["synod", "--db", "file.db"]).is_err());
        assert!(parse(&["synod", "--no-open"]).is_err());
        assert!(matches!(
            parse(&["synod", "ui", "--no-open"]).unwrap().command,
            Commands::Ui { no_open: true, .. }
        ));
    }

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
