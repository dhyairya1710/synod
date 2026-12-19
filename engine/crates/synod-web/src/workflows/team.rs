//! The host fixes the endpoint. Roles are saved per authorized project, never
//! inherited from chat, and checked against the live model list before use.
use super::{Result, STORAGE, State, Workflows};
use rusqlite::OptionalExtension;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use synod_conversation::Service;

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
pub(super) struct Specialist {
    pub name: String,
    pub model: String,
    pub enabled: bool,
    pub skills: Vec<String>,
    pub guidance: String,
}

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
pub(super) struct Team {
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub agents: Vec<Specialist>,
    pub boss: String,
    pub implementer: String,
    pub provider: String,
}

impl Team {
    pub(super) fn origin(&self, chat: &Service) -> Option<String> {
        if self.provider == "codex" {
            Some("codex".to_owned())
        } else {
            chat.workflow_origin()
        }
    }

    pub fn matches(&self, origin: &str, models: &[String]) -> bool {
        let mut names = std::collections::HashSet::new();
        let enabled = self.agents.iter().filter(|a| a.enabled).count();
        self.agents.len() <= 8
            && self.agents.iter().all(|a| {
                let name = a.name.trim().to_lowercase();
                let mut skills = std::collections::HashSet::new();
                !name.is_empty()
                    && name.len() <= 64
                    && !a.name.chars().any(char::is_control)
                    && !matches!(name.as_str(), "boss" | "boss ai" | "implementer")
                    && names.insert(name)
                    && !a.model.is_empty()
                    && crate::model_preference::valid(&a.model)
                    && (!a.enabled || models.contains(&a.model))
                    && a.guidance.len() <= 16384
                    && !a.guidance.contains('\0')
                    && (!a.guidance.trim().is_empty() || !a.skills.is_empty())
                    && a.skills.iter().all(|s| {
                        skills.insert(s)
                            && matches!(
                                s.as_str(),
                                "Architecture" | "Test strategy" | "Compatibility" | "LLM Council"
                            )
                            && (!a.enabled || s != "LLM Council" || enabled >= 2)
                    })
            })
            && self.agents.iter().map(|a| a.guidance.len()).sum::<usize>() <= 32768
            && self.provider == origin
            && models
                .iter()
                .all(|id| synod_conversation::codex_model(id) == (origin == "codex"))
            && [&self.boss, &self.implementer].iter().all(|name| {
                !name.is_empty() && crate::model_preference::valid(name) && models.contains(name)
            })
    }

    pub async fn check(&self, chat: &Service) -> Result<()> {
        let origin = self.origin(chat).ok_or("role_unavailable")?;
        let check = chat
            .check_model(if origin == "codex" { "@codex" } else { "" })
            .await
            .map_err(|_| "role_unavailable")?;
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
        hosted: bool,
    ) -> Result<Value> {
        let provider = if hosted {
            Some("codex".to_owned())
        } else {
            self.chat.workflow_origin()
        };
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
fn specialists_require_distinct_names_available_models_and_a_peer_for_council() {
    let mut team: Team = serde_json::from_value(json!({
        "provider":"local","boss":"q","implementer":"q",
        "agents":[
            {"name":"Architect","enabled":true,"model":"q","skills":["LLM Council"],"guidance":""},
            {"name":"Tester","enabled":true,"model":"t","skills":[],"guidance":"Check types"}
        ]
    }))
    .unwrap();
    let valid = |t: &Team| t.matches("local", &["q".into(), "t".into()]);
    assert!(valid(&team));
    assert!(!team.matches("local", &["q".into()]));
    team.agents[1].enabled = false;
    assert!(!valid(&team));
    team.agents[0].skills = vec!["Architecture".into()];
    assert!(team.matches("local", &["q".into()]));
    team.agents[1].name = " architect ".into();
    assert!(!valid(&team));
    team.agents[1].name = "Boss".into();
    assert!(!valid(&team));
    team.agents[1].name = "Reviewer".into();
    team.agents[1].guidance = "x".repeat(16385);
    assert!(!valid(&team));
    team.agents[1].guidance.clear();
    team.agents[1].skills = vec!["shell".into()];
    assert!(!valid(&team));
}

#[test]
fn roles_are_bound_to_the_exact_endpoint_and_both_models() {
    let team = Team {
        agents: vec![],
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
