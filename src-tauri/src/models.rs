//! Model metadata comes from the selected CLI and account. Discovery never sends a user turn.
use crate::{
    agent,
    db::{err, Result},
};
use rusqlite::{params, Connection};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::{
    io::{BufRead, BufReader, Read, Write},
    path::Path,
    process::{Command, Stdio},
    thread,
    time::{Duration, Instant},
};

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
        // Older queued turns copied the global Codex effort to every provider. Those
        // other CLIs ignored it, even when the old picker included a Fast boolean.
        if value.get("speed").is_none() && provider != "codex" {
            options.effort.clear();
        }
        // Queued turns from the older picker stored Fast as a boolean.
        if value.get("speed").is_none() && value["fast"] == true && provider == "codex" {
            options.speed = "fast".into();
        }
        if !options.model.is_empty() && !valid_id(&options.model) {
            return Err("Invalid model ID".into());
        }
        if !options.effort.is_empty() && !valid_effort(provider, &options.effort) {
            return Err("Unsupported reasoning effort for this agent".into());
        }
        let valid_speed = match provider {
            "codex" => matches!(
                options.speed.as_str(),
                "" | "standard" | "fast" | "ultrafast"
            ),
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
fn valid_effort(provider: &str, level: &str) -> bool {
    match provider {
        "codex" => matches!(
            level,
            "none" | "minimal" | "low" | "medium" | "high" | "xhigh" | "max" | "ultra"
        ),
        "claude" => matches!(level, "low" | "medium" | "high" | "xhigh" | "max"),
        _ => false,
    }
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
}
impl Model {
    pub fn matches(&self, id: &str) -> bool {
        self.id == id || self.aliases.iter().any(|alias| alias == id)
    }
}

fn codex_model(row: &Value) -> Option<Model> {
    let id = row["slug"].as_str().filter(|id| valid_id(id))?;
    if row["visibility"] != "list" {
        return None;
    }
    let efforts = row["supported_reasoning_levels"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|item| item["effort"].as_str())
        .filter(|e| valid_effort("codex", e))
        .map(str::to_owned)
        .collect();
    // New catalogs explicitly advertise service-tier IDs. A present empty list is authoritative.
    let tiers: Vec<_> = match row["service_tiers"].as_array() {
        Some(tiers) => tiers.iter().filter_map(|t| t["id"].as_str()).collect(),
        None => row["additional_speed_tiers"]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(Value::as_str)
            .collect(),
    };
    let mut speeds = vec!["standard".into()];
    if tiers.contains(&"priority") || tiers.contains(&"fast") {
        speeds.push("fast".into());
    }
    if tiers.contains(&"ultrafast") {
        speeds.push("ultrafast".into());
    }
    Some(Model {
        id: id.into(),
        label: row["display_name"].as_str().unwrap_or(id).into(),
        efforts,
        speeds,
        aliases: vec![],
    })
}

fn claude_models(init: &Value, selected: Option<&str>) -> Vec<Model> {
    let mut models: Vec<Model> = vec![];
    for row in init["models"].as_array().into_iter().flatten() {
        let Some(alias) = row["value"]
            .as_str()
            .filter(|s| valid_id(s) && *s != "default")
        else {
            continue;
        };
        let id = row["resolvedModel"]
            .as_str()
            .filter(|s| valid_id(s))
            .unwrap_or(alias);
        if let Some(model) = models.iter_mut().find(|m| m.id == id) {
            model.aliases.push(alias.to_owned());
            continue;
        }
        let label = row["description"]
            .as_str()
            .and_then(|d| d.split_once(" · "))
            .map(|(s, _)| s)
            .filter(|s| s.len() <= 64 && s.to_lowercase().contains(alias))
            .or(row["displayName"].as_str())
            .unwrap_or(id);
        let efforts = row["supportedEffortLevels"]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(Value::as_str)
            .filter(|e| valid_effort("claude", e))
            .map(str::to_owned)
            .collect();
        let mut speeds = vec!["standard".into()];
        if row["supportsFastMode"] == true
            && match init["fast_mode_disabled_reason"].as_str() {
                None | Some("sdk_opt_in_required" | "preference") => true,
                Some("model_not_allowed") => selected != Some(alias) && selected != Some(id),
                _ => false,
            }
        {
            speeds.push("fast".into());
        }
        models.push(Model {
            id: id.into(),
            label: label.into(),
            efforts,
            speeds,
            aliases: vec![alias.into()],
        });
    }
    models
}

const INIT: &[u8] = b"{\"type\":\"control_request\",\"request_id\":\"models\",\"request\":{\"subtype\":\"initialize\"}}\n";

fn discover(
    provider: &str,
    mut cmd: Command,
    dir: &Path,
    selected: Option<&str>,
) -> Result<Vec<Model>> {
    cmd.current_dir(dir)
        .env("PATH", agent::search_path())
        .env_remove("CLAUDECODE")
        .stdout(Stdio::piped())
        .stderr(Stdio::null());
    match provider {
        "codex" => {
            cmd.args(["debug", "models"]).stdin(Stdio::null());
        }
        "claude" => {
            cmd.args([
                "-p",
                "--input-format",
                "stream-json",
                "--output-format",
                "stream-json",
                "--verbose",
                "--no-session-persistence",
                "--strict-mcp-config",
                "--tools",
                "",
                "--disable-slash-commands",
                "--settings",
                r#"{"disableAllHooks":true,"fastMode":true}"#,
            ])
            .stdin(Stdio::piped());
            if let Some(model) = selected {
                cmd.args(["--model", model]);
            }
        }
        _ => return Ok(vec![]),
    }
    let mut child = cmd.spawn().map_err(err)?;
    let input = child
        .stdin
        .take()
        .map(|mut stdin| stdin.write_all(INIT))
        .transpose();
    let pipe = child.stdout.take().unwrap();
    let reader = thread::spawn(move || {
        let mut bytes = Vec::new();
        pipe.take(8 * 1024 * 1024 + 1).read_to_end(&mut bytes)?;
        Ok::<_, std::io::Error>(bytes)
    });
    let start = Instant::now();
    let status = loop {
        if let Some(status) = child.try_wait().map_err(err)? {
            break status;
        }
        if start.elapsed() > Duration::from_secs(8) {
            let _ = child.kill();
            let _ = child.wait();
            return Err(format!("{provider} model lookup timed out"));
        }
        thread::sleep(Duration::from_millis(20));
    };
    input.map_err(err)?;
    let bytes = reader
        .join()
        .map_err(|_| "Model lookup interrupted")?
        .map_err(err)?;
    if !status.success() || bytes.len() > 8 * 1024 * 1024 {
        return Err(format!("{provider} model lookup failed"));
    }
    if provider == "codex" {
        let v: Value = serde_json::from_slice(&bytes).map_err(err)?;
        return Ok(v["models"]
            .as_array()
            .ok_or("Invalid Codex model catalog")?
            .iter()
            .filter_map(codex_model)
            .collect());
    }
    for line in BufReader::new(&bytes[..]).lines() {
        let v: Value = serde_json::from_str(&line.map_err(err)?).map_err(err)?;
        let reply = &v["response"];
        if v["type"] == "control_response"
            && reply["request_id"] == "models"
            && reply["subtype"] == "success"
        {
            return Ok(claude_models(&reply["response"], selected));
        }
    }
    Err("Claude Code did not report its models".into())
}

pub fn catalog(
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
        discover(provider, cmd, &crate::db::root(db, root)?, selected)
    } else {
        discover(provider, cmd, dir, selected)
    }
}

pub fn check_accelerated(
    db: &Connection,
    dir: &Path,
    provider: &str,
    root: &str,
    options: &Options,
) -> Result<()> {
    if !matches!(options.speed.as_str(), "fast" | "ultrafast") {
        return Ok(());
    }
    if !catalog(db, dir, provider, Some(root), Some(&options.model))?
        .iter()
        .any(|m| m.matches(&options.model) && m.speeds.contains(&options.speed))
    {
        return Err(format!(
            "{} does not currently offer {} for {}. Choose another speed in Model options.",
            provider, options.speed, options.model
        ));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn codex_tiers_follow_each_model_and_account_catalog() {
        let mut row = json!({"slug":"gpt-6.2-sol","visibility":"list","supported_reasoning_levels":[{"effort":"ultra"},{"effort":"bogus"}],"additional_speed_tiers":["fast","ultrafast"]});
        assert_eq!(
            codex_model(&row).unwrap().speeds,
            ["standard", "fast", "ultrafast"]
        );
        row["service_tiers"] = json!([{"id":"priority"}]);
        let model = codex_model(&row).unwrap();
        assert_eq!(model.speeds, ["standard", "fast"]);
        assert_eq!(model.efforts, ["ultra"]);
        row["service_tiers"] = json!([]);
        assert_eq!(codex_model(&row).unwrap().speeds, ["standard"]);
        row["visibility"] = json!("hide");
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
        assert!(Options::read("claude", &json!({"effort":"xhigh"}))
            .unwrap()
            .effort
            .is_empty());
        assert!(Options::read("claude", &json!({"speed":"ultrafast"})).is_err());
    }
}
