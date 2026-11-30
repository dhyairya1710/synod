use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};

use crate::model::{RoleKind, RunnerKind, StepStatus};

/// Output stream source for incremental runner chunks.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum StreamKind {
    Stdout,
    Stderr,
}

/// Typed live execution events emitted as NDJSON (`synod run --stream-json`)
/// and shared with the Electron desktop IPC shell.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum EngineEvent {
    StepStarted {
        timestamp: DateTime<Utc>,
        run_id: String,
        step_id: String,
        role: RoleKind,
        runner: RunnerKind,
        revision: u32,
    },
    RunnerChunk {
        timestamp: DateTime<Utc>,
        run_id: String,
        step_id: String,
        stream: StreamKind,
        text: String,
    },
    VerifyShellStarted {
        timestamp: DateTime<Utc>,
        run_id: String,
        step_id: String,
        command: String,
    },
    VerifyShellFinished {
        timestamp: DateTime<Utc>,
        run_id: String,
        step_id: String,
        command: String,
        exit_code: i32,
        output: String,
    },
    StepFinished {
        timestamp: DateTime<Utc>,
        run_id: String,
        step_id: String,
        status: StepStatus,
        revision: u32,
        retries: u32,
        output_preview: String,
    },
    StepFailed {
        timestamp: DateTime<Utc>,
        run_id: String,
        step_id: String,
        error: String,
    },
}

impl EngineEvent {
    pub fn step_started(
        run_id: impl Into<String>,
        step_id: impl Into<String>,
        role: RoleKind,
        runner: RunnerKind,
        revision: u32,
    ) -> Self {
        Self::StepStarted {
            timestamp: Utc::now(),
            run_id: run_id.into(),
            step_id: step_id.into(),
            role,
            runner,
            revision,
        }
    }

    pub fn runner_chunk(
        run_id: impl Into<String>,
        step_id: impl Into<String>,
        stream: StreamKind,
        text: impl Into<String>,
    ) -> Self {
        Self::RunnerChunk {
            timestamp: Utc::now(),
            run_id: run_id.into(),
            step_id: step_id.into(),
            stream,
            text: text.into(),
        }
    }

    pub fn verify_shell_started(
        run_id: impl Into<String>,
        step_id: impl Into<String>,
        command: impl Into<String>,
    ) -> Self {
        Self::VerifyShellStarted {
            timestamp: Utc::now(),
            run_id: run_id.into(),
            step_id: step_id.into(),
            command: command.into(),
        }
    }

    pub fn verify_shell_finished(
        run_id: impl Into<String>,
        step_id: impl Into<String>,
        command: impl Into<String>,
        exit_code: i32,
        output: impl Into<String>,
    ) -> Self {
        Self::VerifyShellFinished {
            timestamp: Utc::now(),
            run_id: run_id.into(),
            step_id: step_id.into(),
            command: command.into(),
            exit_code,
            output: output.into(),
        }
    }

    pub fn step_finished(
        run_id: impl Into<String>,
        step_id: impl Into<String>,
        status: StepStatus,
        revision: u32,
        retries: u32,
        output_preview: impl Into<String>,
    ) -> Self {
        Self::StepFinished {
            timestamp: Utc::now(),
            run_id: run_id.into(),
            step_id: step_id.into(),
            status,
            revision,
            retries,
            output_preview: output_preview.into(),
        }
    }

    pub fn step_failed(
        run_id: impl Into<String>,
        step_id: impl Into<String>,
        error: impl Into<String>,
    ) -> Self {
        Self::StepFailed {
            timestamp: Utc::now(),
            run_id: run_id.into(),
            step_id: step_id.into(),
            error: error.into(),
        }
    }

    pub fn timestamp(&self) -> DateTime<Utc> {
        match self {
            Self::StepStarted { timestamp, .. }
            | Self::RunnerChunk { timestamp, .. }
            | Self::VerifyShellStarted { timestamp, .. }
            | Self::VerifyShellFinished { timestamp, .. }
            | Self::StepFinished { timestamp, .. }
            | Self::StepFailed { timestamp, .. } => *timestamp,
        }
    }

    pub fn run_id(&self) -> &str {
        match self {
            Self::StepStarted { run_id, .. }
            | Self::RunnerChunk { run_id, .. }
            | Self::VerifyShellStarted { run_id, .. }
            | Self::VerifyShellFinished { run_id, .. }
            | Self::StepFinished { run_id, .. }
            | Self::StepFailed { run_id, .. } => run_id,
        }
    }

    pub fn step_id(&self) -> Option<&str> {
        match self {
            Self::StepStarted { step_id, .. }
            | Self::RunnerChunk { step_id, .. }
            | Self::VerifyShellStarted { step_id, .. }
            | Self::VerifyShellFinished { step_id, .. }
            | Self::StepFinished { step_id, .. }
            | Self::StepFailed { step_id, .. } => Some(step_id.as_str()),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::Value;

    #[test]
    fn engine_event_serializes_with_expected_tag_and_fields_for_all_variants() {
        let events = [
            EngineEvent::step_started(
                "run-1",
                "plan",
                RoleKind::Planner,
                RunnerKind::ClaudeCli,
                1,
            ),
            EngineEvent::runner_chunk("run-1", "plan", StreamKind::Stdout, "line 1"),
            EngineEvent::runner_chunk("run-1", "plan", StreamKind::Stderr, "warn 1"),
            EngineEvent::verify_shell_started("run-1", "verify", "cargo test"),
            EngineEvent::verify_shell_finished(
                "run-1",
                "verify",
                "cargo test",
                0,
                "all passed",
            ),
            EngineEvent::step_finished(
                "run-1",
                "plan",
                StepStatus::NeedsApproval,
                1,
                0,
                "Plan output...",
            ),
            EngineEvent::step_failed("run-1", "verify", "tests failed"),
        ];

        let expected_types = [
            "step_started",
            "runner_chunk",
            "runner_chunk",
            "verify_shell_started",
            "verify_shell_finished",
            "step_finished",
            "step_failed",
        ];

        for (ev, expected_type) in events.iter().zip(expected_types.iter()) {
            let json = serde_json::to_string(ev).unwrap();
            assert!(!json.contains('\n'), "NDJSON event must be single-line");

            let val: Value = serde_json::from_str(&json).unwrap();
            assert_eq!(val["type"], *expected_type);
            assert_eq!(val["run_id"], "run-1");
            assert!(val["step_id"].is_string());
            let ts = val["timestamp"].as_str().expect("timestamp string");
            DateTime::parse_from_rfc3339(ts).expect("valid RFC3339 timestamp");

            let roundtrip: EngineEvent = serde_json::from_str(&json).unwrap();
            assert_eq!(&roundtrip, ev);
        }

        let chunk_val: Value = serde_json::to_value(&events[1]).unwrap();
        assert_eq!(chunk_val["stream"], "stdout");
        assert_eq!(chunk_val["text"], "line 1");

        let stderr_val: Value = serde_json::to_value(&events[2]).unwrap();
        assert_eq!(stderr_val["stream"], "stderr");

        let finished_val: Value = serde_json::to_value(&events[5]).unwrap();
        assert_eq!(finished_val["revision"], 1);
        assert_eq!(finished_val["retries"], 0);
        assert_eq!(finished_val["output_preview"], "Plan output...");
    }
}
