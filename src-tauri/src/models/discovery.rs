//! The same metadata APIs used by the agents' model pickers. Neither starts a turn.
use super::{claude_models, codex_model, Model};
use crate::db::{err, Result};
use serde_json::{json, Value};
use std::{
    collections::HashSet,
    io::{BufRead, BufReader, Read, Write},
    path::Path,
    process::{ChildStdin, Command, Stdio},
    sync::mpsc,
    thread,
    time::Duration,
};

fn send(stdin: &mut impl Write, value: Value) -> Result<()> {
    serde_json::to_writer(&mut *stdin, &value).map_err(err)?;
    stdin
        .write_all(b"\n")
        .and_then(|_| stdin.flush())
        .map_err(err)
}

fn response(reader: &mut impl BufRead, matches: impl Fn(&Value) -> bool) -> Result<Value> {
    let mut line = String::new();
    loop {
        line.clear();
        if reader.read_line(&mut line).map_err(err)? == 0 {
            return Err("The agent closed the model catalog without a complete response".into());
        }
        let value: Value = serde_json::from_str(&line).map_err(err)?;
        if matches(&value) {
            return Ok(value);
        }
    }
}

fn rpc(
    stdin: &mut ChildStdin,
    out: &mut impl BufRead,
    id: u64,
    method: &str,
    params: Value,
) -> Result<Value> {
    send(stdin, json!({"id":id,"method":method,"params":params}))?;
    let mut reply = response(out, |v| v["id"] == id)?;
    if !reply["result"].is_object() {
        return Err(format!("Codex could not complete {method}"));
    }
    Ok(reply["result"].take())
}

fn codex(
    mut stdin: ChildStdin,
    out: &mut impl BufRead,
    subscription_only: bool,
) -> Result<Vec<Model>> {
    rpc(
        &mut stdin,
        out,
        1,
        "initialize",
        json!({"clientInfo":{"name":"eupalinos","version":env!("CARGO_PKG_VERSION")},"capabilities":{}}),
    )?;
    send(&mut stdin, json!({"method":"initialized"}))?;
    if subscription_only {
        let account = rpc(
            &mut stdin,
            out,
            2,
            "account/read",
            json!({"refreshToken":false}),
        )?;
        if !codex_subscription(&account) {
            return Ok(vec![]);
        }
    }
    let mut entries = Vec::new();
    let mut ids = HashSet::new();
    let mut cursors = HashSet::new();
    let mut params = json!({"limit":100,"includeHidden":false});
    for request in 3.. {
        let page = rpc(&mut stdin, out, request, "model/list", params.clone())?;
        for model in page["data"]
            .as_array()
            .ok_or("Invalid Codex model/list response")?
            .iter()
            .filter_map(codex_model)
        {
            if ids.insert(model.id.clone()) {
                entries.push(model);
            }
        }
        if page["nextCursor"].is_null() {
            break;
        }
        let next = page["nextCursor"]
            .as_str()
            .ok_or("Invalid Codex model cursor")?;
        if !cursors.insert(next.to_owned()) {
            return Err("Codex repeated a model catalog page".into());
        }
        params["cursor"] = json!(next);
    }
    Ok(entries)
}

fn claude(
    mut stdin: ChildStdin,
    out: &mut impl BufRead,
    selected: Option<&str>,
) -> Result<Vec<Model>> {
    send(
        &mut stdin,
        json!({"type":"control_request","request_id":"models","request":{"subtype":"initialize"}}),
    )?;
    drop(stdin);
    let reply = response(out, |v| {
        v["type"] == "control_response" && v["response"]["request_id"] == "models"
    })?;
    let data = &reply["response"]["response"];
    if reply["response"]["subtype"] != "success" || !data["models"].is_array() {
        return Err("Claude Code could not list its available models".into());
    }
    Ok(claude_models(data, selected))
}

pub(super) fn discover(
    provider: &str,
    mut cmd: Command,
    dir: &Path,
    selected: Option<&str>,
    subscription_only: bool,
) -> Result<Vec<Model>> {
    cmd.current_dir(dir)
        .env("PATH", crate::agent::search_path())
        .env_remove("CLAUDECODE")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null());
    let is_codex = provider == "codex";
    if is_codex {
        cmd.args(["app-server", "--listen", "stdio://"]);
    } else {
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
        ]);
        if let Some(id) = selected {
            cmd.args(["--model", id]);
        }
    }
    let mut child = cmd.spawn().map_err(err)?;
    let stdin = child.stdin.take().unwrap();
    let stdout = child.stdout.take().unwrap();
    let selected = selected.map(str::to_owned);
    let (tx, rx) = mpsc::channel();
    thread::spawn(move || {
        let mut out = BufReader::new(stdout.take(8 * 1024 * 1024));
        let result = if is_codex {
            codex(stdin, &mut out, subscription_only)
        } else {
            claude(stdin, &mut out, selected.as_deref())
        };
        let _ = tx.send(result);
    });
    let result = rx
        .recv_timeout(Duration::from_secs(10))
        .map_err(|e| format!("{provider} model catalog: {e}"));
    // This subprocess owns only the temporary metadata connection. Reap it even on timeout.
    let _ = child.kill();
    let _ = child.wait();
    result?
}

fn codex_subscription(value: &Value) -> bool {
    value["account"]["type"] == "chatgpt"
        && matches!(
            value["account"]["planType"].as_str(),
            Some("plus" | "pro" | "team" | "business" | "enterprise" | "edu" | "education")
        )
}

fn claude_subscription(value: &Value) -> bool {
    value["loggedIn"] == true
        && matches!(
            value["authMethod"].as_str(),
            Some("claude.ai" | "oauth_token")
        )
        && value["apiProvider"] == "firstParty"
        && matches!(
            value["subscriptionType"].as_str(),
            Some("pro" | "max" | "team" | "enterprise" | "ultra")
        )
}

pub(super) fn claude_subscribed(mut cmd: Command, dir: &Path) -> Result<bool> {
    cmd.current_dir(dir)
        .args(["auth", "status", "--json"])
        .env("PATH", crate::agent::search_path())
        .env_remove("CLAUDECODE")
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null());
    let mut child = cmd.spawn().map_err(err)?;
    let out = child.stdout.take().unwrap();
    let (tx, rx) = mpsc::channel();
    thread::spawn(move || {
        let _ = tx.send(serde_json::from_reader::<_, Value>(out.take(65536)));
    });
    let result = rx.recv_timeout(Duration::from_secs(10));
    let _ = child.kill();
    let status = child.wait();
    Ok(status.is_ok_and(|s| s.success())
        && result
            .ok()
            .and_then(std::result::Result::ok)
            .is_some_and(|v| claude_subscription(&v)))
}

#[cfg(test)]
mod subscription_tests {
    use super::*;

    #[test]
    fn claude_auth_requires_a_successful_process_and_complete_subscription_metadata() {
        let dir = tempfile::tempdir().unwrap();
        let paid = json!({"loggedIn":true,"authMethod":"claude.ai","apiProvider":"firstParty","subscriptionType":"max"}).to_string();
        for (body, status, expected) in [
            (paid.as_str(), "0", true),
            (paid.as_str(), "1", false),
            ("{}", "0", false),
        ] {
            let mut cmd = Command::new("/bin/sh");
            cmd.args([
                "-c",
                "printf '%s' \"$1\"; exit \"$2\"",
                "auth-fixture",
                body,
                status,
            ]);
            assert_eq!(claude_subscribed(cmd, dir.path()).unwrap(), expected);
        }
    }

    #[test]
    fn only_confirmed_subscription_accounts_can_name_workspaces() {
        for plan in ["plus", "pro", "business", "enterprise", "edu"] {
            assert!(codex_subscription(
                &json!({"account":{"type":"chatgpt","planType":plan}})
            ));
        }
        for account in [
            Value::Null,
            json!({"type":"apiKey"}),
            json!({"type":"chatgpt","planType":"free"}),
            json!({"type":"chatgpt"}),
        ] {
            assert!(!codex_subscription(&json!({"account":account})));
        }
        let paid = json!({"loggedIn":true,"authMethod":"claude.ai","apiProvider":"firstParty","subscriptionType":"max"});
        assert!(claude_subscription(&paid));
        for (field, value) in [
            ("loggedIn", json!(false)),
            ("authMethod", json!("api_key")),
            ("authMethod", json!("api_key_helper")),
            ("apiProvider", json!("bedrock")),
            ("subscriptionType", Value::Null),
            ("subscriptionType", json!("free")),
        ] {
            let mut v = paid.clone();
            v[field] = value;
            assert!(!claude_subscription(&v));
        }
    }
}
