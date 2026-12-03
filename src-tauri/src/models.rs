//! Model metadata comes from the selected CLI and account. Discovery never sends a user turn.
pub(crate) mod account;
mod discovery;
use crate::{
    agent,
    db::{err, Result},
};
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::{path::Path, process::Command};

#[derive(Debug, Default, Deserialize, Serialize, PartialEq)]
#[serde(default)]
pub struct Options {
    pub model: String,
    pub effort: String,
    pub speed: String,
}

impl Options {
    pub fn read(provider: &str, value: &Value) -> Result<Self> {
        let mut options: Self = serde_json::from_value(value.clone()).map_err(err)?;
        if value.get("speed").is_none() && !matches!(provider, "codex" | "claude") {
            options.effort.clear();
        }
        // Queued turns from the older picker stored Fast as a boolean.
        if value.get("speed").is_none() && value["fast"] == true && provider == "codex" {
            options.speed = "fast".into();
        }
        if !options.model.is_empty() && !valid_id(&options.model) {
            return Err("Invalid model ID".into());
        }
        if !options.effort.is_empty()
            && (!matches!(provider, "codex" | "claude") || !option_token(&options.effort))
        {
            return Err("Unsupported reasoning effort for this agent".into());
        }
        let valid_speed = match provider {
            "codex" => options.speed.is_empty() || option_token(&options.speed),
            "claude" => matches!(options.speed.as_str(), "" | "standard" | "fast"),
            _ => options.speed.is_empty(),
        };
        if !valid_speed {
            return Err("Unsupported speed for this agent".into());
        }
        Ok(options)
    }
}

fn valid_id(s: &str) -> bool {
    !s.is_empty()
        && s.len() <= 256
        && !s.starts_with('-')
        && !s.chars().any(|c| c.is_whitespace() || c.is_control())
}
// Values travel in argv and a quoted TOML override. Membership is checked against
// the chosen model at launch; new provider-defined tokens need no application release.
fn option_token(value: &str) -> bool {
    !value.is_empty()
        && value.len() <= 64
        && value.as_bytes()[0].is_ascii_alphanumeric()
        && value
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_'))
}
fn option_list<'a>(values: impl Iterator<Item = &'a str>) -> Vec<String> {
    let mut out = Vec::new();
    for e in values.filter(|v| option_token(v)) {
        if !out.iter().any(|v| v == e) {
            out.push(e.to_owned());
        }
    }
    out
}
fn initial_effort(levels: &[String], recommended: Option<&str>) -> String {
    recommended
        .and_then(|e| levels.iter().find(|v| v.as_str() == e))
        .or_else(|| levels.iter().find(|v| v.as_str() == "medium"))
        .or_else(|| levels.first())
        .cloned()
        .unwrap_or_default()
}

pub fn save(db: &Connection, chat: &str, provider: &str, value: &Value) -> Result<()> {
    if value.is_null() {
        return Ok(());
    }
    let o = Options::read(provider, value)?;
    db.execute("INSERT INTO chat_model(chat,model,effort,fast,speed) VALUES(?,?,?,?,?) ON CONFLICT(chat) DO UPDATE SET model=excluded.model,effort=excluded.effort,fast=excluded.fast,speed=excluded.speed",
        params![chat, o.model, o.effort, o.speed == "fast", o.speed]).map_err(err)?;
    Ok(())
}

pub fn for_turn(db: &Connection, chat: &str, provider: &str, request: &Value) -> Result<Options> {
    let mut choice = Options::read(provider, request)?;
    if !matches!(provider, "codex" | "claude") {
        return Ok(choice);
    }
    if request.get("model").is_some()
        && request.get("effort").is_some()
        && request.get("speed").is_some()
    {
        return Ok(choice);
    }
    let stored=db.query_row(
        "SELECT coalesce(model,''),coalesce(effort,''),coalesce(speed,case when fast=1 then 'fast' else '' end) FROM chat_model WHERE chat=?",
        [chat], |r|Ok(Options{model:r.get(0)?,effort:r.get(1)?,speed:r.get(2)?})).optional().map_err(err)?;
    if let Some(old) = stored {
        if request.get("model").is_none() {
            choice.model = old.model.clone();
        }
        if choice.model == old.model {
            if request.get("effort").is_none() {
                choice.effort = old.effort;
            }
            if request.get("speed").is_none() && request.get("fast").is_none() {
                choice.speed = old.speed;
            }
        }
    }
    Ok(choice)
}

// Fill only compatible, incomplete legacy selections in the same transaction as
// the first turn. A queued turn must never replace a later explicit user choice.
pub fn remember_resolved(db: &Connection, chat: &str, o: &Options) -> Result<()> {
    db.execute("INSERT INTO chat_model(chat,model,effort,fast,speed) VALUES(?1,?2,?3,?4,?5)
        ON CONFLICT(chat) DO UPDATE SET model=?2,effort=?3,fast=?4,speed=?5
        WHERE (nullif(chat_model.model,'') IS NULL OR chat_model.model=?2)
          AND (nullif(chat_model.effort,'') IS NULL OR chat_model.effort=?3)
          AND coalesce(nullif(chat_model.speed,''),case when chat_model.fast=1 then 'fast' end,?5)=?5
          AND (chat_model.model IS NOT ?2 OR chat_model.effort IS NOT ?3 OR chat_model.speed IS NOT ?5)",
        params![chat,o.model,o.effort,o.speed=="fast",o.speed]).map_err(err)?;
    Ok(())
}

pub fn validate_presets(raw: &str) -> Result<()> {
    let rows: Vec<Value> = serde_json::from_str(raw).map_err(err)?;
    let mut ids = std::collections::HashSet::new();
    for row in &rows {
        let id = crate::db::arg(row, "id")?;
        let provider = crate::db::arg(row, "provider")?;
        agent::validate_provider(provider)?;
        if !ids.insert(id) || !valid_id(id) || Options::read(provider, row)?.model.is_empty() {
            return Err("Invalid model preset".into());
        }
    }
    Ok(())
}

#[derive(Serialize, Debug, PartialEq)]
pub struct Model {
    pub id: String,
    label: String,
    pub efforts: Vec<String>,
    pub speeds: Vec<String>,
    aliases: Vec<String>,
    #[serde(rename = "defaultEffort")]
    default_effort: String,
    recommended: bool,
}
impl Model {
    pub fn matches(&self, id: &str) -> bool {
        self.id == id || self.aliases.iter().any(|alias| alias == id)
    }
}

fn codex_model(row: &Value) -> Option<Model> {
    let id = row["model"]
        .as_str()
        .or_else(|| row["id"].as_str())
        .filter(|id| valid_id(id))?;
    if row["hidden"] == true {
        return None;
    }
    let efforts = option_list(
        row["supportedReasoningEfforts"]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(|e| e["reasoningEffort"].as_str()),
    );
    let default_effort = initial_effort(&efforts, row["defaultReasoningEffort"].as_str());
    let tiers: Vec<_> = match row["serviceTiers"].as_array() {
        Some(tiers) => tiers.iter().filter_map(|t| t["id"].as_str()).collect(),
        None => row["additionalSpeedTiers"]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(Value::as_str)
            .collect(),
    };
    let speeds = option_list(
        std::iter::once("standard").chain(tiers.into_iter().map(|tier| match tier {
            "default" => "standard",
            "priority" => "fast",
            other => other,
        })),
    );
    Some(Model {
        id: id.into(),
        label: row["displayName"].as_str().unwrap_or(id).into(),
        efforts,
        speeds,
        default_effort,
        recommended: row["isDefault"] == true,
        aliases: row["id"]
            .as_str()
            .filter(|other| *other != id && valid_id(other))
            .map(str::to_owned)
            .into_iter()
            .collect(),
    })
}

fn claude_models(init: &Value, selected: Option<&str>) -> Vec<Model> {
    let mut models: Vec<Model> = vec![];
    let rows = init["models"].as_array().into_iter().flatten();
    let default_id = rows
        .clone()
        .find(|m| m["value"] == "default")
        .and_then(|m| m["resolvedModel"].as_str());
    // Prefer the concrete model row's label and capabilities. Some managed lineups
    // expose a resolved default only, so retain that row when it is the sole source.
    for row in rows
        .clone()
        .filter(|m| m["value"] != "default")
        .chain(rows.filter(|m| m["value"] == "default"))
    {
        let Some(alias) = row["value"].as_str().filter(|v| valid_id(v)) else {
            continue;
        };
        let id = row["resolvedModel"]
            .as_str()
            .filter(|v| valid_id(v))
            .unwrap_or(alias);
        if id == "default" {
            continue;
        }
        if let Some(model) = models.iter_mut().find(|m| m.id == id) {
            if alias != id && !model.aliases.iter().any(|v| v == alias) {
                model.aliases.push(alias.into());
            }
            continue;
        }
        let label = row["description"]
            .as_str()
            .and_then(|d| d.split_once(" · "))
            .map(|(s, _)| s)
            .filter(|s| s.len() <= 64 && s.to_lowercase().contains(alias))
            .or(row["displayName"].as_str())
            .unwrap_or(id);
        let efforts = if row["supportsEffort"] == false {
            vec![]
        } else {
            option_list(
                row["supportedEffortLevels"]
                    .as_array()
                    .into_iter()
                    .flatten()
                    .filter_map(Value::as_str),
            )
        };
        let default_effort = initial_effort(&efforts, row["defaultEffortLevel"].as_str());
        let mut speeds = vec!["standard".into()];
        if row["supportsFastMode"] == true
            && match init["fast_mode_disabled_reason"].as_str() {
                None | Some("sdk_opt_in_required" | "preference") => true,
                Some("model_not_allowed") => {
                    selected.or(default_id) != Some(alias) && selected.or(default_id) != Some(id)
                }
                _ => false,
            }
        {
            speeds.push("fast".into());
        }
        models.push(Model {
            id: id.into(),
            label: if alias == "default" {
                id.into()
            } else {
                label.into()
            },
            recommended: Some(id) == default_id,
            default_effort,
            efforts,
            speeds,
            aliases: vec![alias.into()],
        });
    }
    models
}

fn metadata_command(
    db: &Connection,
    dir: &Path,
    provider: &str,
    root: Option<&str>,
) -> Result<(Command, std::path::PathBuf)> {
    // The QA app can discover Claude fixture capabilities while chat execution remains Codex-only.
    #[cfg(feature = "desktop-qa")]
    let exe = if provider == "claude" {
        dir.join("fixture-agent")
    } else {
        agent::executable(db, provider)?
    };
    #[cfg(not(feature = "desktop-qa"))]
    let exe = agent::executable(db, provider)?;
    let mut cmd = Command::new(exe);
    if let Some(root) = root {
        cmd.envs(crate::db::workspace_environment(db, root)?);
        Ok((cmd, crate::db::root(db, root)?))
    } else {
        Ok((cmd, dir.to_path_buf()))
    }
}

fn read_catalog(
    db: &Connection,
    dir: &Path,
    provider: &str,
    root: Option<&str>,
    selected: Option<&str>,
) -> Result<Vec<Model>> {
    agent::validate_provider(provider)?;
    if selected.is_some_and(|id| !valid_id(id)) {
        return Err("Invalid model ID".into());
    }
    if !matches!(provider, "codex" | "claude") {
        return Ok(vec![]);
    }
    let (cmd, cwd) = metadata_command(db, dir, provider, root)?;
    discovery::discover(provider, cmd, &cwd, selected, false)
}

pub fn catalog(
    db: &Connection,
    dir: &Path,
    provider: &str,
    root: Option<&str>,
) -> Result<Vec<Model>> {
    read_catalog(db, dir, provider, root, None)
}

fn economical_choice(provider: &str, models: &[Model]) -> Option<Options> {
    let model = models.iter().find(|m| match provider {
        "codex" => m.id == "gpt-6-luna",
        "claude" => m.matches("haiku") || m.id.starts_with("claude-haiku-"),
        _ => false,
    })?;
    let effort = if model.efforts.is_empty() {
        String::new()
    } else {
        ["none", "minimal", "low"]
            .iter()
            .find(|level| model.efforts.iter().any(|e| e == **level))?
            .to_string()
    };
    Some(Options {
        model: model.id.clone(),
        effort,
        speed: "standard".into(),
    })
}

pub(crate) fn for_naming(
    db: &Connection,
    root: &str,
    provider: &str,
    dir: &Path,
) -> Result<Option<Options>> {
    let exe = agent::executable(db, provider)?;
    let environment = crate::db::workspace_environment(db, root)?;
    let command = || {
        let mut cmd = Command::new(&exe);
        cmd.envs(environment.clone());
        cmd
    };
    if provider == "claude" && !discovery::claude_subscribed(command(), dir)? {
        return Ok(None);
    }
    let models = discovery::discover(provider, command(), dir, None, true)?;
    Ok(economical_choice(provider, &models))
}

fn resolve(options: &mut Options, list: &[Model]) -> Result<()> {
    let model = if options.model.is_empty() {
        list.iter()
            .find(|m| m.recommended)
            .or_else(|| list.first())
            .ok_or("No models available for this account")?
    } else {
        list.iter()
            .find(|m| m.matches(&options.model))
            .ok_or_else(|| {
                format!(
                    "Model {} is unavailable. Choose a model from the current catalog.",
                    options.model
                )
            })?
    };
    if options.effort.is_empty() {
        options.effort = model.default_effort.clone();
    } else if !model.efforts.contains(&options.effort) {
        return Err(format!(
            "{} does not offer reasoning effort {}. Choose an available effort.",
            model.id, options.effort
        ));
    }
    if options.speed.is_empty() {
        options.speed = "standard".into();
    }
    if !model.speeds.contains(&options.speed) {
        return Err(format!(
            "{} does not offer speed {}. Choose an available speed.",
            model.id, options.speed
        ));
    }
    options.model = model.id.clone();
    Ok(())
}
pub fn resolve_for_launch(
    db: &Connection,
    dir: &Path,
    provider: &str,
    root: &str,
    options: &mut Options,
) -> Result<()> {
    if matches!(provider, "codex" | "claude") {
        let list = catalog(db, dir, provider, Some(root))?;
        resolve(options, &list)?;
        if provider == "claude" && options.speed == "fast" {
            // The account-wide list may be initialized on a different model.
            // Check the selected model's fast-mode policy only after matching its real ID.
            let scoped = read_catalog(db, dir, provider, Some(root), Some(&options.model))?;
            resolve(options, &scoped)?;
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn naming_uses_only_the_requested_economical_models_at_standard_speed() {
        let catalog = vec![
            codex_model(&json!({"model":"gpt-6.2-sol","isDefault":true})).unwrap(),
            codex_model(&json!({"model":"gpt-6-luna","supportedReasoningEfforts":[{"reasoningEffort":"high"},{"reasoningEffort":"low"}],"defaultReasoningEffort":"high"})).unwrap(),
        ];
        assert_eq!(
            economical_choice("codex", &catalog),
            Some(Options {
                model: "gpt-6-luna".into(),
                effort: "low".into(),
                speed: "standard".into(),
            })
        );
        assert!(economical_choice("codex", &catalog[..1]).is_none());
        let claude = claude_models(
            &json!({"models":[
                {"value":"opus","resolvedModel":"claude-opus-fixture","supportsEffort":true,"supportedEffortLevels":["high"]},
                {"value":"haiku","resolvedModel":"claude-haiku-fixture","supportsEffort":false}
            ]}),
            None,
        );
        assert_eq!(
            economical_choice("claude", &claude),
            Some(Options {
                model: "claude-haiku-fixture".into(),
                effort: String::new(),
                speed: "standard".into(),
            })
        );
        assert!(economical_choice("claude", &claude[..1]).is_none());
        assert!(economical_choice("opencode", &catalog).is_none());
    }

    #[test]
    fn codex_tiers_follow_each_model_and_account_catalog() {
        let mut row = json!({"model":"gpt-6.2-sol","supportedReasoningEfforts":[{"reasoningEffort":"ultra"},{"reasoningEffort":"future-level"},{"reasoningEffort":"bad value"}],"additionalSpeedTiers":["fast","ultrafast"]});
        assert_eq!(
            codex_model(&row).unwrap().speeds,
            ["standard", "fast", "ultrafast"]
        );
        row["serviceTiers"] = json!([{"id":"default"},{"id":"priority"},{"id":"flex"},{"id":"fast"},{"id":"bad tier"}]);
        let model = codex_model(&row).unwrap();
        assert_eq!(model.speeds, ["standard", "fast", "flex"]);
        assert_eq!(model.efforts, ["ultra", "future-level"]);
        row["serviceTiers"] = json!([]);
        assert_eq!(codex_model(&row).unwrap().speeds, ["standard"]);
        row["hidden"] = json!(true);
        assert!(codex_model(&row).is_none());
    }
    #[test]
    fn claude_reads_resolved_ids_efforts_and_fast_policy() {
        let mut reply = json!({"models":[{"value":"opus","resolvedModel":"claude-opus-5-5","supportsFastMode":true,"supportedEffortLevels":["low","max"]},{"value":"sonnet","displayName":"Sonnet","supportedEffortLevels":["low","high"]}]});
        let models = claude_models(&reply, None);
        assert!(models[0].matches("opus") && models[0].matches("claude-opus-5-5"));
        assert_eq!(models[0].efforts, ["low", "max"]);
        assert_eq!(models[0].speeds, ["standard", "fast"]);
        assert_eq!(models[1].speeds, ["standard"]);
        reply["fast_mode_disabled_reason"] = json!("org_disabled");
        assert_eq!(claude_models(&reply, None)[0].speeds, ["standard"]);
    }
    #[test]
    fn resolves_concrete_recommendations_and_accepts_new_advertised_efforts() {
        let old = codex_model(&json!({"model":"first","hidden":false})).unwrap();
        let next=codex_model(&json!({"model":"future","isDefault":true,"supportedReasoningEfforts":[{"reasoningEffort":"low"},{"reasoningEffort":"future-effort"}],"defaultReasoningEffort":"future-effort"})).unwrap();
        let list = [old, next];
        let mut choice = Options::default();
        resolve(&mut choice, &list).unwrap();
        assert_eq!(
            choice,
            Options {
                model: "future".into(),
                effort: "future-effort".into(),
                speed: "standard".into()
            }
        );
        choice.effort = "not-offered".into();
        assert!(resolve(&mut choice, &list).is_err());
        choice.model = "retired".into();
        assert!(resolve(&mut choice, &list).is_err());
        choice.model = "first".into();
        choice.effort.clear();
        resolve(&mut choice, &list).unwrap();
        assert!(choice.effort.is_empty());
        assert!(resolve(&mut Options::default(), &[]).is_err());
        assert!(Options::read(
            "codex",
            &json!({"effort":"future-effort","speed":"standard"})
        )
        .is_ok());
        assert!(Options::read("codex", &json!({"effort":"high\"","speed":"standard"})).is_err());
    }
    #[test]
    fn claude_resolves_the_default_alias_and_respects_reported_capabilities() {
        let r = json!({"models":[{"value":"default","resolvedModel":"v-next"},
            {"value":"other","resolvedModel":"v-old","supportsEffort":false,"supportedEffortLevels":["high"]},
            {"value":"fable","resolvedModel":"v-next","supportedEffortLevels":["light","medium","future-level"]}]});
        let list = claude_models(&r, None);
        assert_eq!(list.len(), 2);
        assert!(list[0].efforts.is_empty());
        let mut o = Options {
            model: "default".into(),
            ..Options::default()
        };
        resolve(&mut o, &list).unwrap();
        assert_eq!((&*o.model, &*o.effort), ("v-next", "medium"));
        o.effort = "future-level".into();
        assert!(resolve(&mut o, &list).is_ok());
        let only = claude_models(
            &json!({"models":[{"value":"default","resolvedModel":"managed-only","supportedEffortLevels":["limited"]}]}),
            None,
        );
        assert_eq!(only[0].default_effort, "limited");
        assert!(only[0].recommended);
    }
    #[test]
    #[ignore = "opt-in read-only check against locally installed, signed-in agents"]
    fn installed_agent_catalogs() {
        let temp = tempfile::tempdir().unwrap();
        for provider in ["codex", "claude"] {
            let list =
                discovery::discover(provider, Command::new(provider), temp.path(), None, false)
                    .unwrap();
            let mut o = Options::default();
            resolve(&mut o, &list).unwrap();
            println!("{provider} recommendation: {} {}", o.model, o.effort);
            for model in list {
                println!(
                    "{}: {} | {}",
                    model.id,
                    model.efforts.join(", "),
                    model.speeds.join(", ")
                );
            }
        }
    }
    #[test]
    fn legacy_chat_fast_and_queue_overrides_survive_upgrade() {
        let tmp = tempfile::tempdir().unwrap();
        let db = crate::db::open(tmp.path()).unwrap();
        db.execute_batch("CREATE TABLE chat_model(chat TEXT PRIMARY KEY,model TEXT,effort TEXT,fast INTEGER NOT NULL); INSERT INTO chat_model VALUES('c','gpt-6.2-sol','max',1);").unwrap();
        crate::db::init(tmp.path()).unwrap();
        db.execute_batch("INSERT INTO repos(id,name,path) VALUES('p','p','/tmp/p'); INSERT INTO spaces(id,name) VALUES('s','s'); INSERT INTO roots VALUES('r','s','p','/tmp/r','b','main'); INSERT INTO chats(id,root,name) VALUES('c','r','Chat');").unwrap();
        let state = crate::db::dispatch(&db, "state", &Value::Null).unwrap();
        assert_eq!(state["chats"][0]["speed"], "fast");
        assert_eq!(
            Options::read("codex", &json!({"model":"m","fast":true}))
                .unwrap()
                .speed,
            "fast"
        );
        assert_eq!(
            Options::read("claude", &json!({"effort":"xhigh"}))
                .unwrap()
                .effort,
            "xhigh"
        );
        let prior = for_turn(&db, "c", "codex", &json!({})).unwrap();
        assert_eq!(
            (
                prior.model.as_str(),
                prior.effort.as_str(),
                prior.speed.as_str()
            ),
            ("gpt-6.2-sol", "max", "fast")
        );
        let queued = Options {
            model: "other".into(),
            effort: "medium".into(),
            speed: "standard".into(),
        };
        remember_resolved(&db, "c", &queued).unwrap();
        assert_eq!(for_turn(&db, "c", "codex", &json!({})).unwrap(), prior);
        db.execute(
            "UPDATE chat_model SET effort=NULL,fast=0,speed=NULL WHERE chat='c'",
            [],
        )
        .unwrap();
        let current = Options {
            model: prior.model,
            effort: "low".into(),
            speed: "standard".into(),
        };
        remember_resolved(&db, "c", &current).unwrap();
        assert_eq!(for_turn(&db, "c", "codex", &json!({})).unwrap(), current);
        assert!(Options::read("claude", &json!({"speed":"ultrafast"})).is_err());
    }
}
