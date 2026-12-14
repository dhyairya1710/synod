use std::path::{Path, PathBuf};

use synod_core::{
    BotTurn, EngineEvent, RoleKind, RunnerKind, SqliteStore, StepNode, StepStatus, StreamKind,
    SynodError, VerifierReport, WorkflowEngine, WorkflowRun, select_ready_batch,
};

use crate::runner::{self, ProviderContext, ShellCheckResult};
use crate::runner::{
    ChunkCallback, ClaudeConfig, CodexConfig, GitSnapshot, VerifierVerdict, capture_git_diff,
    create_git_snapshot, parse_verifier_verdict, parse_verifier_verdict_detail,
    run_browser_handoff, run_claude_turn, run_codex_turn, run_manual_handoff, run_shell_verify,
};
use crate::{
    CancellationToken, Cancelled, EventSink, ExecutionOptions, ExecutionResult, Handoff, LockedRun,
    RuntimeError, WorkspaceGuard, recover_locked,
};

impl LockedRun<'_> {
    /// Execute on this thread with scoped workers. A failed verdict is recorded in the
    /// returned run. Provider and infrastructure failures return an error instead.
    pub fn execute(
        &mut self,
        options: ExecutionOptions<'_>,
        sink: Option<&dyn EventSink>,
    ) -> Result<ExecutionResult<'_>, RuntimeError> {
        self.execute_cancellable(options, sink, &CancellationToken::new())
    }

    /// Clones of the supplied token may request cancellation from any thread.
    /// Return only after workers have joined and their outcomes have been reconciled.
    pub fn execute_cancellable(
        &mut self,
        options: ExecutionOptions<'_>,
        sink: Option<&dyn EventSink>,
        cancel: &CancellationToken,
    ) -> Result<ExecutionResult<'_>, RuntimeError> {
        cancel.check()?;
        let mut workspace = WorkspaceGuard::acquire(Path::new(&self.run().repo_path))?;
        cancel.check()?;
        let ExecutionOptions {
            step, auto_turns, ..
        } = options;
        let engine = &mut self.engine;
        let store = &mut *self.store;
        let mut executed_step_ids = Vec::new();
        let auto = auto_turns.is_some();
        let turn_limit = auto_turns.unwrap_or(1);

        for _turn in 0..turn_limit {
            cancel.check()?;
            let batch = if let Some(specific) = step {
                vec![specific.to_owned()]
            } else {
                let selected = select_ready_batch(engine.run());
                if selected.is_empty() {
                    break;
                }
                selected
            };

            let batch_result = execute_batch(
                store,
                engine,
                &batch,
                &options,
                sink,
                cancel,
                &mut workspace,
            );
            let batch_done = match batch_result {
                Ok(done) => done,
                Err(error) => {
                    // A fallible state transition may have aborted after the Running commit.
                    // Never save a partially applied in-memory batch.
                    workspace.observe(&error);
                    *engine = recover_locked(store, &engine.run().id)
                        .map_err(|e| workspace.failure(e))?;
                    return Err(workspace.failure(error));
                }
            };

            for id in &batch_done {
                if !executed_step_ids.contains(id) {
                    executed_step_ids.push(id.clone());
                }
            }

            // A final durable outcome wins. Cancellation can still veto any new decision.
            if !auto || step.is_some() || engine.is_complete() || engine.has_blocked() {
                break;
            }
            let continue_auto = match advance_auto_turn(engine, &batch_done, sink, cancel) {
                Err(error) if error.is_cancelled() => {
                    // An auto note may have triggered cancellation between decisions.
                    // Persist the decisions already made before reporting cancellation.
                    store.save_run(engine.run())?;
                    return Err(error);
                }
                result => result?,
            };
            store.save_run(engine.run())?;
            if engine.is_complete() || engine.has_blocked() {
                break;
            }
            cancel.check()?;
            if !continue_auto {
                break;
            }
        }

        let incomplete = auto && step.is_none() && !engine.is_complete();
        Ok(ExecutionResult {
            run: engine.run(),
            executed_step_ids,
            incomplete,
        })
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
    handoff: Handoff<'_>,
    sink: Option<&dyn EventSink>,
    cancel: &CancellationToken,
) -> Result<WorkerOutcome, runner::RunnerError> {
    cancel.check()?;
    let run_id = prep.run_id.clone();
    let step_id = prep.step.id.clone();

    if prep.step.role == RoleKind::Verifier {
        let shell_check = if let Some(cmd) = &prep.step.verify_command {
            cancel.check()?;
            if let Some(s) = sink {
                s.emit(&EngineEvent::verify_shell_started(&run_id, &step_id, cmd));
            }
            let mut shell_chunk = |stream: StreamKind, text: &str| {
                if let Some(s) = sink {
                    s.emit(&EngineEvent::runner_chunk(&run_id, &step_id, stream, text));
                }
            };
            let check = run_shell_verify(
                cancel,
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

        let live_diff = capture_git_diff(cancel, &prep.repo_path, None, Some(&prep.database))?;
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
            handoff,
            sink.map(|_| &mut runner_chunk as ChunkCallback<'_>),
            cancel,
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
            handoff,
            sink.map(|_| &mut runner_chunk as ChunkCallback<'_>),
            cancel,
        )?;

        let diff = if prep.step.role.is_write_capable() {
            let captured = capture_git_diff(
                cancel,
                &prep.repo_path,
                prep.snapshot.as_ref(),
                Some(&prep.database),
            )?;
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
            cancel.check()?;
            if let Some(s) = sink {
                s.emit(&EngineEvent::verify_shell_started(&run_id, &step_id, cmd));
            }
            let mut shell_chunk = |stream: StreamKind, text: &str| {
                if let Some(s) = sink {
                    s.emit(&EngineEvent::runner_chunk(&run_id, &step_id, stream, text));
                }
            };
            let check = run_shell_verify(
                cancel,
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

fn emit_step_outcome(sink: Option<&dyn EventSink>, run: &WorkflowRun, step_id: &str, passed: bool) {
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
    options: &ExecutionOptions<'_>,
    sink: Option<&dyn EventSink>,
    cancel: &CancellationToken,
    workspace: &mut WorkspaceGuard,
) -> Result<Vec<String>, RuntimeError> {
    let (directive, handoff) = (options.directive, options.handoff);
    cancel.check()?;
    if step_ids.is_empty() {
        return Ok(Vec::new());
    }

    let repo_path = workspace.directory().to_owned();
    let base_turn_index = engine.next_turn_index();
    let mut prepared = Vec::with_capacity(step_ids.len());

    for (idx, step_id) in step_ids.iter().enumerate() {
        cancel.check()?;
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
            Some(create_git_snapshot(cancel, &repo_path, Some(store.path()))?)
        } else {
            None
        };
        let snapshot_json = snapshot.as_ref().map(serde_json::to_string).transpose()?;
        let prompt = engine.build_verbatim_context(step_id, effective_directive.as_deref())?;

        cancel.check()?;
        engine.start_step(step_id, snapshot_json.clone())?;
        let step = engine
            .run()
            .step(step_id)
            .expect("step exists after start_step")
            .clone();
        let effective_model = engine.run().effective_model(&step).map(str::to_string);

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

    cancel.check()?;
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

    let outcomes: Vec<(String, Result<WorkerOutcome, RuntimeError>)> =
        std::thread::scope(|scope| {
            let handles: Vec<_> = prepared
                .into_iter()
                .map(|prep| {
                    let step_id = prep.step.id.clone();
                    // All prepared steps are durable Running records, including those
                    // skipped after cancellation. Give each exactly one outcome.
                    let handle = (!cancel.is_cancelled()).then(|| {
                        scope.spawn(move || run_prepared_step(prep, handoff, sink, cancel))
                    });
                    (step_id, handle)
                })
                .collect();

            handles
                .into_iter()
                .map(|(step_id, handle)| {
                    let worker = |source| RuntimeError::Worker {
                        step_id: step_id.clone(),
                        source,
                    };
                    let res = match handle.map(|h| h.join()) {
                        None => Err(worker(Cancelled.into())),
                        Some(Ok(inner)) => inner.map_err(worker),
                        Some(Err(_)) => Err(RuntimeError::WorkerPanic(step_id.clone())),
                    };
                    (step_id, res)
                })
                .collect()
        });

    for (_, outcome) in &outcomes {
        if let Err(error) = outcome {
            workspace.observe(error);
        }
    }

    let mut completed_ids = Vec::new();
    let mut results_for_events = Vec::with_capacity(outcomes.len());
    let mut first_error = None;
    let mut cancellation = None;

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
            Err(error) => {
                engine.fail_step(&step_id, error.to_string())?;
                if error.is_cancelled() {
                    cancellation.get_or_insert(error);
                } else {
                    first_error.get_or_insert(error);
                }
                results_for_events.push((step_id, false));
            }
        }
    }

    store.save_run(engine.run())?;

    for (step_id, passed) in &results_for_events {
        emit_step_outcome(sink, engine.run(), step_id, *passed);
    }

    if let Some(err) = first_error.or(cancellation) {
        return Err(err);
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

fn emit_auto_note(sink: Option<&dyn EventSink>, run_id: &str, step_id: &str, msg: &str) {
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
    sink: Option<&dyn EventSink>,
    cancel: &CancellationToken,
) -> Result<bool, RuntimeError> {
    cancel.check()?;
    let attempt = match engine.request_bug_fix(target_step_id, reason) {
        Ok(attempt) => attempt,
        Err(SynodError::MaxRetriesReached { .. }) => {
            emit_auto_note(
                sink,
                &engine.run().id,
                target_step_id,
                &format!("[auto] `{target_step_id}` blocked at the retry limit"),
            );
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
    sink: Option<&dyn EventSink>,
    cancel: &CancellationToken,
) -> Result<bool, RuntimeError> {
    cancel.check()?;

    // 1. Inspect completed Verifier steps first (failures or rejections trigger bounded upstream fix).
    for step_id in executed_ids {
        cancel.check()?;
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
                if !queue_auto_fix_on_step(engine, &dep_id, &reason, sink, cancel)? {
                    return Ok(false);
                }
            }
        }
    }

    // 2. Retry write-capable steps whose own deterministic `--verify-cmd` failed.
    for step_id in executed_ids {
        cancel.check()?;
        let Some(step) = engine.run().step(step_id).cloned() else {
            continue;
        };
        if step.role.is_write_capable() && matches!(step.status, StepStatus::Failed(_)) {
            let reason = format_verify_failure_reason(&step);
            if !queue_auto_fix_on_step(engine, step_id, &reason, sink, cancel)? {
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
        cancel.check()?;
        engine.approve_step(&id)?;
        let run_id = engine.run().id.clone();
        emit_auto_note(sink, &run_id, &id, &format!("[auto] approved step `{id}`"));
    }

    // The caller saves these decisions and checks for completion before the
    // next turn selects its ready batch.
    Ok(true)
}

fn invoke_runner(
    step: &StepNode,
    repo_path: &Path,
    model: Option<&str>,
    prompt: &str,
    handoff: Handoff<'_>,
    on_chunk: Option<ChunkCallback<'_>>,
    cancel: &CancellationToken,
) -> Result<runner::RunnerOutput, runner::RunnerError> {
    cancel.check()?;
    let output = match step.runner {
        RunnerKind::CodexCli => {
            let cfg = CodexConfig::default();
            run_codex_turn(
                &cfg,
                ProviderContext { repo_path, cancel },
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
                ProviderContext { repo_path, cancel },
                &step.role,
                model,
                step.session_id.as_deref(),
                prompt,
                on_chunk,
            )
        }
        RunnerKind::ManualHandoff => run_manual_handoff(cancel, step, prompt, handoff),
        RunnerKind::BrowserHandoff => run_browser_handoff(cancel, step, prompt, handoff, on_chunk),
    }?;
    cancel.check()?;
    Ok(output)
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

#[cfg(test)]
mod retry_tests {
    use super::*;
    #[test]
    fn auto_exhaustion_blocks_the_target() {
        let node = StepNode::new(
            "work",
            "Work",
            RoleKind::Implementer,
            RunnerKind::ManualHandoff,
            "",
        )
        .with_max_retries(0);
        let mut engine = WorkflowEngine::new(WorkflowRun::new(
            "test",
            ".",
            RunnerKind::ManualHandoff,
            None,
            1,
            vec![node],
        ))
        .unwrap();
        engine.start_step("work", None).unwrap();
        engine.fail_step("work", "failed").unwrap();
        assert!(
            !queue_auto_fix_on_step(
                &mut engine,
                "work",
                "retry",
                None,
                &CancellationToken::new()
            )
            .unwrap()
        );
        assert!(engine.has_blocked());
    }
}
