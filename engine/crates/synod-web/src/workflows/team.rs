//! The host fixes the endpoint. Roles are saved per authorized project, never
//! inherited from chat, and checked against the live model list before use.
use super::{Result, STORAGE, State, Workflows};
use rusqlite::OptionalExtension;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use synod_conversation::Service;

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
pub(super) struct Team {
    pub boss: String,
    pub implementer: String,
    pub provider: String,
}

impl Team {
    pub fn matches(&self, origin: &str, models: &[String]) -> bool {
        self.provider == origin
            && [&self.boss, &self.implementer].iter().all(|name| {
                !name.is_empty() && crate::model_preference::valid(name) && models.contains(name)
            })
    }

    pub async fn check(&self, chat: &Service) -> Result<()> {
        let origin = chat.workflow_origin().ok_or("role_unavailable")?;
        let check = chat.check_model("").await.map_err(|_| "role_unavailable")?;
        if !self.matches(&origin, &check.models) {
            return Err("role_unavailable");
        }
        Ok(())
    }
}

impl State {
    pub(super) fn team(&self) -> Result<Option<Team>> {
        let raw: Option<String> = self
            .db
            .query_row("SELECT selection FROM roles WHERE id=1", [], |row| {
                row.get(0)
            })
            .optional()
            .map_err(|_| STORAGE)?;
        raw.map(|s| serde_json::from_str(&s).map_err(|_| STORAGE))
            .transpose()
    }
}

impl Workflows {
    pub(super) fn roles(
        &self,
        state: &State,
        input: Option<Team>,
        models: Vec<String>,
        status: &str,
    ) -> Result<Value> {
        let provider = self.chat.workflow_origin();
        if let Some(choice) = input {
            if state.active.is_some() {
                return Err("workspace_busy");
            }
            if !choice.matches(provider.as_deref().ok_or("role_unavailable")?, &models) {
                return Err("role_unavailable");
            }
            let raw = serde_json::to_string(&choice).map_err(|_| STORAGE)?;
            state
                .db
                .execute(
                    "INSERT INTO roles (id,selection) VALUES (1,?1)
                 ON CONFLICT(id) DO UPDATE SET selection=excluded.selection",
                    [raw],
                )
                .map_err(|_| STORAGE)?;
        }
        Ok(json!({"version":1, "provider":provider, "status":status,
            "models":models, "saved":state.team()?}))
    }
}

#[test]
fn roles_are_bound_to_the_exact_endpoint_and_both_models() {
    let team = Team {
        boss: "planner".into(),
        implementer: "editor".into(),
        provider: "http://127.0.0.1:11434".into(),
    };
    let models = ["planner".to_string(), "editor".to_string()];
    assert!(team.matches(&team.provider, &models));
    assert!(!team.matches("http://127.0.0.1:1234", &models));
    assert!(!team.matches(&team.provider, &models[..1]));
    assert!(!team.matches(&team.provider, &models[1..]));
}
