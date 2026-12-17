use super::{Record, Result, State, Status, Workflows, revision};
use crate::project::Project;
use serde::Deserialize;
use serde_json::Value;
use synod_runtime::{WorkspaceLockError, with_workspace_lock};

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Decision {
    revision: String,
    digest: String,
}

impl Record {
    pub(super) fn reconcile(&mut self, project: &Project) {
        // A crash can occur before, during or after the write. Never overwrite
        // an unknown revision during recovery, even if it resembles a prefix.
        let live = project.read(&self.path);
        if live.is_ok() && live.as_ref().ok() == self.proposal.as_ref() {
            self.status = Status::Applied;
            self.event("Recovered the complete approved revision. Verification is pending.".into());
        } else if live.as_ref().ok() == Some(&self.original) {
            self.status = Status::Review;
            self.event("Recovered the original revision. A new approval is required.".into());
        } else {
            self.status = Status::Recovery;
            self.error = Some("partial_write".into());
            self.event(
                "Could not confirm the written revision. Inspect the file and saved original."
                    .into(),
            );
        }
    }

    fn verify(&mut self, project: &Project) -> Result<()> {
        if !matches!(
            self.status,
            Status::Applied | Status::VerificationFailed | Status::Verified
        ) {
            return Err("invalid_state");
        }
        let expected = self.proposal.as_ref().ok_or("invalid_state")?;
        let live = project.read(&self.path);
        let result = match live {
            Err(e) => Err(e),
            Ok(actual)
                if &actual != expected
                    || revision(actual.as_bytes()) != revision(expected.as_bytes()) =>
            {
                Err("verification_mismatch")
            }
            Ok(actual) => {
                let syntax = self.path.to_ascii_lowercase().ends_with(".json");
                if syntax && serde_json::from_str::<Value>(&actual).is_err() {
                    Err("invalid_json_file")
                } else {
                    Ok(format!(
                        "Reopened {} bytes. SHA-256 {}… matched the approved revision.{} No project tests ran.",
                        actual.len(),
                        &revision(actual.as_bytes())[..12],
                        if syntax {
                            " JSON parsed successfully."
                        } else {
                            ""
                        }
                    ))
                }
            }
        };
        match result {
            Ok(message) => {
                self.status = Status::Verified;
                self.error = None;
                self.event(message);
            }
            Err(code) => {
                self.status = Status::VerificationFailed;
                self.error = Some(code.into());
                self.event("Verification failed. No rollback was attempted.".into());
            }
        }
        Ok(())
    }
}

impl Workflows {
    pub(super) fn decide(
        &self,
        state: &mut State,
        id: &str,
        decision: Decision,
        apply: bool,
    ) -> Result<Value> {
        let mut run = state.load(id)?;
        if run.status != Status::Review {
            return Err("invalid_state");
        }
        let text = run.proposal.as_ref().ok_or("invalid_state")?;
        if decision.revision != run.revision || revision(text.as_bytes()) != decision.digest {
            return Err("stale_revision");
        }
        if !apply {
            run.status = Status::Rejected;
            run.event("Proposal rejected. No file was written.".into());
            state.save(&run)?;
            return Ok(run.summary());
        }
        #[cfg(not(windows))]
        return Err("read_only");
        #[cfg(windows)]
        self.coordinated(|| self.apply(state, run))
    }

    #[cfg(windows)]
    fn apply(&self, state: &mut State, mut run: Record) -> Result<Value> {
        if let Some(text) = &run.instructions
            && self.workspace.project.read("AGENTS.md").as_ref().ok() != Some(text)
        {
            run.status = Status::Conflict;
            run.error = Some("stale_guidance".into());
            run.event("Project instructions changed. Approval refused.".into());
            state.save(&run)?;
            return Ok(run.summary());
        }
        run.status = Status::Applying;
        state.save(&run)?;
        let result = self.workspace.project.apply(
            &run.path,
            &run.original,
            run.proposal.as_deref().ok_or("invalid_state")?,
        );
        match result {
            Ok(()) => {
                run.status = Status::Applied;
                run.event("Approved change saved. Verification is pending.".into());
            }
            Err("stale_revision") => {
                run.status = Status::Conflict;
                run.error = Some("stale_revision".into());
                run.event("The file changed. Approval refused without writing.".into());
            }
            Err("partial_write") => {
                run.status = Status::Recovery;
                run.error = Some("partial_write".into());
                run.event(
                    "Write and restore could not be confirmed. Inspect the file before continuing."
                        .into(),
                );
            }
            Err(code) => {
                run.status = Status::Review;
                self.finish_decision(state, &run)?;
                return Err(code);
            }
        }
        self.finish_decision(state, &run)?;
        Ok(run.summary())
    }

    #[cfg(windows)]
    fn finish_decision(&self, state: &mut State, run: &Record) -> Result<()> {
        if state.save(run).is_err() {
            // The prior durable Applying state must be reconciled before any retry.
            state.closing = true;
            return Err("apply_unconfirmed");
        }
        Ok(())
    }

    pub(super) fn verify(&self, state: &State, id: &str) -> Result<Value> {
        self.coordinated(|| {
            let mut run = state.load(id)?;
            run.verify(&self.workspace.project)?;
            state.save(&run)?;
            Ok(run.summary())
        })
    }

    fn coordinated<T>(&self, work: impl FnOnce() -> Result<T>) -> Result<T> {
        with_workspace_lock(self.workspace.project.root(), work).map_err(|err| match err {
            WorkspaceLockError::Busy => "workspace_busy",
            _ => "workspace_unavailable",
        })?
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::workspace::Workspace;
    use std::{fs, sync::Arc};
    use synod_conversation::Service;

    #[test]
    fn startup_compares_interrupted_writes_without_overwriting_any_bytes() {
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path().join("project");
        let profile = temp.path().join("profile");
        fs::create_dir(&root).unwrap();
        let file = root.join("file.json");
        let open = || {
            Workflows::open(
                Arc::new(Workspace::open(&root).unwrap()),
                Some(&profile),
                Service::from_env(),
            )
        };
        for (live, expected) in [
            ("old", Status::Review),
            ("new", Status::Applied),
            ("partial", Status::Recovery),
        ] {
            let service = open().unwrap();
            assert!(open().is_err());
            fs::write(&file, live).unwrap();
            let run = Record {
                id: synod_conversation::Uuid::new_v4().to_string(),
                task: "edit".into(),
                model: "fixture".into(),
                path: "file.json".into(),
                original: "old".into(),
                proposal: Some("new".into()),
                team: None,
                instructions: None,
                plan: None,
                advice: vec![],
                revision: revision(b"old"),
                status: Status::Applying,
                error: None,
                events: vec![],
            };
            service.state.lock().unwrap().save(&run).unwrap();
            drop(service);
            let service = open().unwrap();
            let mut recovered = service.state.lock().unwrap().load(&run.id).unwrap();
            assert!(recovered.status == expected);
            assert_eq!(recovered.original, "old");
            assert_eq!(fs::read_to_string(&file).unwrap(), live);
            if expected == Status::Applied {
                recovered.verify(&service.workspace.project).unwrap();
                assert!(recovered.status == Status::VerificationFailed);
                assert_eq!(recovered.error.as_deref(), Some("invalid_json_file"));
            }
        }
    }
}
