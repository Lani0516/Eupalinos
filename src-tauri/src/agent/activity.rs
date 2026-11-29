// Public CLI events used in the transcript. Tool results, file contents and reasoning
// are never part of a tool preview.
use crate::db::{self, err, Result};
use rusqlite::{params, Connection};
use serde_json::Value;
use std::{
    collections::HashMap,
    time::{SystemTime, UNIX_EPOCH},
};

pub(super) fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as i64
}

#[derive(Debug)]
pub(super) struct Tool {
    id: Option<String>,
    body: String,
    label: String,
    kind: &'static str,
    detail: String,
    lines: Option<u64>,
    state: &'static str,
}

#[derive(Debug)]
pub(super) enum Event {
    Message(&'static str, String),
    Tool(Tool),
    ToolResult(String, &'static str),
}

#[derive(Default)]
pub(super) struct Parsed {
    pub session: Option<String>,
    pub events: Vec<Event>,
}

impl Parsed {
    fn message(&mut self, role: &'static str, text: Option<&str>) {
        if let Some(text) = text.filter(|s| !s.trim().is_empty()) {
            if let Some(Event::Message("assistant", previous)) = self.events.last_mut() {
                if role == "assistant" {
                    previous.push_str("\n\n");
                    previous.push_str(text);
                    return;
                }
            }
            self.events.push(Event::Message(role, text.to_owned()));
        }
    }
}

fn field<'a>(v: &'a Value, keys: &[&str]) -> &'a str {
    keys.iter().find_map(|key| v[*key].as_str()).unwrap_or("")
}

fn preview(s: &str) -> String {
    let mut chars = s.chars();
    let mut text: String = chars.by_ref().take(2048).collect();
    if chars.next().is_some() {
        text.push('…');
    }
    text
}

fn tool(name: &str, input: &Value, id: Option<&str>, state: &'static str) -> Tool {
    let body = if name == "command_execution" {
        input["command"].as_str().unwrap_or(name)
    } else {
        name
    }
    .to_owned();
    let name = name.strip_suffix("ToolCall").unwrap_or(name);
    let lower = name.to_ascii_lowercase();
    let (kind, label, detail) = match lower.as_str() {
        "bash" | "shell" | "command_execution" => (
            "shell",
            if lower == "bash" { "Bash" } else { "Shell" },
            field(input, &["command"]),
        ),
        "read" | "read_file" => (
            "read",
            "Read",
            field(input, &["file_path", "filePath", "path"]),
        ),
        "write" | "write_file" => (
            "write",
            "Write",
            field(input, &["file_path", "filePath", "path"]),
        ),
        "edit" | "multiedit" | "strreplace" => (
            "edit",
            "Edit",
            field(input, &["file_path", "filePath", "path"]),
        ),
        "glob" | "grep" | "search" | "web_search" | "websearch" => (
            "search",
            name,
            field(input, &["pattern", "query", "globPattern", "searchTerm"]),
        ),
        _ if lower.starts_with("mcp__") => (
            "mcp",
            name,
            field(input, &["command", "cmd", "path", "query"]),
        ),
        _ => ("tool", name, ""),
    };
    let mut label = preview(label);
    let mut detail = if kind == "shell" {
        detail.to_owned()
    } else {
        preview(detail)
    };
    if kind == "shell" && detail.starts_with('/') {
        if let Ok(words) = shell_words::split(&detail) {
            if let [shell, flag, command] = words.as_slice() {
                let shell = shell.rsplit('/').next().unwrap_or(shell);
                if matches!(shell, "bash" | "zsh" | "sh") && matches!(flag.as_str(), "-c" | "-lc") {
                    label = if shell == "bash" { "Bash" } else { shell }.into();
                    detail = command.to_owned();
                }
            }
        }
    }
    let lines = if kind == "write" {
        ["content", "fileText"]
            .iter()
            .find_map(|key| input[*key].as_str())
            .map(|text| text.lines().count() as u64)
    } else {
        None
    };
    Tool {
        id: id.map(str::to_owned),
        body,
        kind,
        label,
        detail,
        lines,
        state,
    }
}

pub(super) fn parse(provider: &str, v: &Value) -> Parsed {
    let mut out = Parsed {
        session: ["thread_id", "session_id", "sessionID"]
            .iter()
            .find_map(|key| v[*key].as_str())
            .map(str::to_owned),
        events: Vec::new(),
    };
    let ty = v["type"].as_str().unwrap_or("");
    match (provider, ty) {
        ("codex", "item.started" | "item.updated" | "item.completed") => {
            let item = &v["item"];
            let name = field(item, &["type"]);
            let state = if ty != "item.completed" {
                "running"
            } else if matches!(item["status"].as_str(), Some("failed" | "declined"))
                || item["exit_code"].as_i64().is_some_and(|c| c != 0)
            {
                "failed"
            } else {
                "done"
            };
            match name {
                "agent_message" if ty == "item.completed" => {
                    let role = match item["phase"].as_str() {
                        Some("commentary") => "commentary",
                        Some("final_answer") => "final",
                        _ => "assistant",
                    };
                    out.message(role, item["text"].as_str());
                }
                "error" => out.message("notice", item["message"].as_str()),
                "agent_message" | "reasoning" | "todo_list" | "" => (),
                _ => {
                    let mut call = tool(name, item, item["id"].as_str(), state);
                    match name {
                        "mcp_tool_call" => {
                            call.kind = "mcp";
                            call.detail = preview(field(
                                &item["arguments"],
                                &["command", "cmd", "path", "query"],
                            ));
                            call.label = preview(&format!(
                                "{}.{}",
                                item["server"].as_str().unwrap_or("MCP"),
                                item["tool"].as_str().unwrap_or("tool")
                            ));
                            call.body.clone_from(&call.label);
                        }
                        "file_change" => {
                            let changes = item["changes"]
                                .as_array()
                                .map(Vec::as_slice)
                                .unwrap_or_default();
                            let added =
                                !changes.is_empty() && changes.iter().all(|c| c["kind"] == "add");
                            call.kind = if added { "write" } else { "edit" };
                            call.label = if added { "Write" } else { "Edit" }.into();
                            call.detail = preview(
                                &changes
                                    .iter()
                                    .filter_map(|c| c["path"].as_str())
                                    .collect::<Vec<_>>()
                                    .join(", "),
                            );
                        }
                        "web_search" => call.label = "Search".into(),
                        "collab_tool_call" => {
                            call.kind = "agent";
                            call.label = preview(item["tool"].as_str().unwrap_or("Agent"));
                        }
                        _ => (),
                    }
                    out.events.push(Event::Tool(call));
                }
            }
        }
        (_, "error") | ("codex", "turn.failed") => out.message(
            "error",
            v["message"]
                .as_str()
                .or(v["error"]["message"].as_str())
                .or(v["error"].as_str()),
        ),
        ("claude" | "cursor", "assistant" | "user") => {
            for part in v["message"]["content"].as_array().into_iter().flatten() {
                match (ty, part["type"].as_str()) {
                    ("assistant", Some("text")) => out.message("assistant", part["text"].as_str()),
                    ("assistant", Some("tool_use")) => {
                        if let Some(name) = part["name"].as_str() {
                            out.events.push(Event::Tool(tool(
                                name,
                                &part["input"],
                                part["id"].as_str(),
                                "running",
                            )));
                        }
                    }
                    ("user", Some("tool_result")) => {
                        if let Some(id) = part["tool_use_id"].as_str() {
                            out.events.push(Event::ToolResult(
                                id.into(),
                                if part["is_error"] == true {
                                    "failed"
                                } else {
                                    "done"
                                },
                            ));
                        }
                    }
                    _ => (),
                }
            }
        }
        ("cursor", "tool_call") => {
            if let Some((name, data)) = v["tool_call"].as_object().and_then(|o| o.iter().next()) {
                let state = match v["subtype"].as_str() {
                    Some("started") => "running",
                    Some("completed")
                        if !data["result"]["error"].is_null()
                            || !data["result"]["failure"].is_null() =>
                    {
                        "failed"
                    }
                    Some("completed") => "done",
                    _ => return out,
                };
                let id = v["call_id"]
                    .as_str()
                    .or(data["args"]["toolCallId"].as_str());
                let mut call = tool(name, &data["args"], id, state);
                if call.kind == "write" {
                    call.lines = data["result"]["success"]["linesCreated"]
                        .as_u64()
                        .or(call.lines);
                }
                out.events.push(Event::Tool(call));
            }
        }
        ("opencode", "text") => out.message("assistant", v["part"]["text"].as_str()),
        ("opencode", "tool_use") => {
            let part = &v["part"];
            if let Some(name) = part["tool"].as_str() {
                let state = match part["state"]["status"].as_str() {
                    Some("pending" | "running") => "running",
                    Some("error") => "failed",
                    _ => "done",
                };
                let id = part["callID"].as_str().or(part["id"].as_str());
                out.events
                    .push(Event::Tool(tool(name, &part["state"]["input"], id, state)));
            }
        }
        (_, "result") => out.message(
            if v["is_error"] == true {
                "error"
            } else {
                "result"
            },
            v["result"].as_str(),
        ),
        _ => (),
    }
    out
}

#[derive(Default)]
pub(super) struct Turn {
    seq: i64,
    tools: HashMap<String, i64>,
    last_answer: Option<(i64, String)>,
    final_answer: Option<i64>,
    pub spoke: bool,
    pub failed: bool,
}

impl Turn {
    pub fn new(seq: i64) -> Self {
        Self {
            seq,
            ..Self::default()
        }
    }

    pub fn record(&mut self, db: &Connection, chat: &str, event: Event) -> Result<()> {
        match event {
            Event::Message(role, text) => {
                self.spoke = true;
                match role {
                    "assistant" | "final" | "result" => {
                        // Claude and Cursor also echo their last assistant message in result.
                        let echoed = self
                            .last_answer
                            .as_ref()
                            .filter(|(_, last)| role != "assistant" && last == &text);
                        let seq = match echoed {
                            Some((seq, _)) => *seq,
                            None => db::add_message(db, chat, "assistant", &text)?,
                        };
                        self.last_answer = Some((seq, text));
                        if role != "assistant" {
                            db.execute(
                                "UPDATE agent_turns SET reply_seq=? WHERE seq=?",
                                params![seq, self.seq],
                            )
                            .map_err(err)?;
                            self.final_answer = Some(seq);
                        }
                    }
                    _ => {
                        db::add_message(
                            db,
                            chat,
                            if role == "notice" { "error" } else { role },
                            &text,
                        )?;
                        self.last_answer = None;
                        if role == "error" {
                            self.failed = true;
                        }
                    }
                }
            }
            Event::Tool(call) => {
                let keyed = call.id.is_some();
                let key = call
                    .id
                    .unwrap_or_else(|| format!("anonymous:{}:{}", call.label, call.detail));
                let tx = db.unchecked_transaction().map_err(err)?;
                let existing = self.tools.get(&key).copied();
                let seq = match existing {
                    Some(seq) => seq,
                    None => db::add_message(&tx, chat, "tool", &call.body)?,
                };
                tx.execute("INSERT INTO tool_activity(seq,label,kind,detail,line_count,state) VALUES(?,?,?,?,?,?)
                    ON CONFLICT(seq) DO UPDATE SET label=CASE WHEN excluded.detail='' THEN label ELSE excluded.label END,kind=excluded.kind,detail=COALESCE(NULLIF(excluded.detail,''),detail),
                    line_count=COALESCE(excluded.line_count,line_count),state=excluded.state",
                    params![seq,call.label,call.kind,call.detail,call.lines,call.state]).map_err(err)?;
                tx.commit().map_err(err)?;
                if existing.is_none() {
                    self.last_answer = None;
                }
                if keyed || call.state == "running" {
                    self.tools.insert(key, seq);
                } else {
                    self.tools.remove(&key);
                }
            }
            Event::ToolResult(id, state) => {
                if let Some(seq) = self.tools.get(&id) {
                    db.execute(
                        "UPDATE tool_activity SET state=? WHERE seq=?",
                        params![state, seq],
                    )
                    .map_err(err)?;
                }
            }
        }
        Ok(())
    }

    pub fn finish(&self, db: &Connection, outcome: &str) -> Result<()> {
        let reply = self.final_answer.or_else(|| {
            self.last_answer
                .as_ref()
                .filter(|_| outcome == "done")
                .map(|(seq, _)| *seq)
        });
        db.execute(
            "UPDATE agent_turns SET ended_ms=?,outcome=?,reply_seq=? WHERE seq=?",
            params![now_ms(), outcome, reply, self.seq],
        )
        .map_err(err)?;
        Ok(())
    }
}

#[cfg(test)]
mod tests;
