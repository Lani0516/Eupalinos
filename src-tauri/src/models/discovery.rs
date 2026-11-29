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

fn codex(mut stdin: ChildStdin, out: &mut impl BufRead) -> Result<Vec<Model>> {
    rpc(
        &mut stdin,
        out,
        1,
        "initialize",
        json!({"clientInfo":{"name":"eupalinos","version":env!("CARGO_PKG_VERSION")},"capabilities":{}}),
    )?;
    send(&mut stdin, json!({"method":"initialized"}))?;
    let mut entries = Vec::new();
    let mut ids = HashSet::new();
    let mut cursors = HashSet::new();
    let mut params = json!({"limit":100,"includeHidden":false});
    for request in 2.. {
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
            codex(stdin, &mut out)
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
