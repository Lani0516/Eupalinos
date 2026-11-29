use crate::db::{err, Result};
use rusqlite::{params, Connection};
use serde_json::{json, Value};
use std::{fs::File, io::Read, path::Path};

pub fn catalog(data: &Path) -> Value {
    let home = if cfg!(feature = "desktop-qa") {
        Some(data.to_path_buf())
    } else {
        std::env::var_os("CODEX_HOME")
            .filter(|p| !p.is_empty())
            .map(Into::into)
            .or_else(|| std::env::home_dir().map(|p| p.join(".codex")))
    };
    let file = home.and_then(|p| File::open(p.join("models_cache.json")).ok());
    let catalog = file
        .filter(|f| {
            f.metadata()
                .is_ok_and(|m| m.is_file() && m.len() <= 8 * 1024 * 1024)
        })
        .and_then(|f| serde_json::from_reader::<_, Value>(f.take(8 * 1024 * 1024)).ok());
    let entries = catalog.as_ref().and_then(|v| v["models"].as_array());
    Value::Array(
        entries
            .into_iter()
            .flatten()
            .filter_map(catalog_entry)
            .collect(),
    )
}

fn catalog_entry(m: &Value) -> Option<Value> {
    let id = m["slug"].as_str()?;
    if m["visibility"] != "list" || !valid_id(id) {
        return None;
    }
    let efforts: Vec<_> = m["supported_reasoning_levels"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|e| e["effort"].as_str())
        .filter(|e| valid_effort(e))
        .collect();
    let fast = match m["service_tiers"].as_array() {
        Some(tiers) => tiers
            .iter()
            .any(|t| t["id"] == "priority" || t["id"] == "fast"),
        None => m["additional_speed_tiers"]
            .as_array()
            .is_some_and(|v| v.iter().any(|t| t == "fast")),
    };
    Some(
        json!({ "id": id, "label": m["display_name"].as_str().unwrap_or(id), "efforts": efforts, "fast": fast }),
    )
}

fn valid_id(id: &str) -> bool {
    !id.trim().is_empty()
        && id.len() <= 256
        && !id.starts_with('-')
        && !id.chars().any(char::is_control)
}
pub fn valid_effort(e: &str) -> bool {
    matches!(
        e,
        "none" | "minimal" | "low" | "medium" | "high" | "xhigh" | "max" | "ultra"
    )
}

// A missing override follows Settings. An empty string explicitly uses the CLI default.
pub fn save(db: &Connection, chat: &str, options: &Value) -> Result<()> {
    let model = options["model"].as_str();
    let effort = options["effort"].as_str();
    if model.is_some_and(|m| !m.is_empty() && !valid_id(m)) {
        return Err("Invalid model ID".into());
    }
    if effort.is_some_and(|e| !e.is_empty() && !valid_effort(e)) {
        return Err("Invalid reasoning effort".into());
    }
    let fast = options["fast"].as_bool().unwrap_or(false);
    if model.is_none() && effort.is_none() && !fast {
        db.execute("DELETE FROM chat_model WHERE chat=?", [chat])
            .map_err(err)?;
    } else {
        db.execute("INSERT INTO chat_model(chat,model,effort,fast) VALUES(?,?,?,?) ON CONFLICT(chat) DO UPDATE SET model=excluded.model,effort=excluded.effort,fast=excluded.fast", params![chat,model,effort,fast]).map_err(err)?;
    }
    Ok(())
}
