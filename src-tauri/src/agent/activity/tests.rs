use super::*;
use serde_json::json;

struct Chat {
    _dir: tempfile::TempDir,
    db: Connection,
    turn: Turn,
}
impl Chat {
    fn new() -> Self {
        let dir = tempfile::tempdir().unwrap();
        db::init(dir.path()).unwrap();
        let db = db::open(dir.path()).unwrap();
        db.execute("INSERT INTO chats(id,name) VALUES('test','Test')", [])
            .unwrap();
        let seq = db::add_message(&db, "test", "user", "Test prompt").unwrap();
        db.execute(
            "INSERT INTO agent_turns(seq,started_ms) VALUES(?,?)",
            params![seq, now_ms()],
        )
        .unwrap();
        Self {
            _dir: dir,
            db,
            turn: Turn::new(seq),
        }
    }
    fn emit(&mut self, provider: &str, event: Value) {
        for e in parse(provider, &event).events {
            self.turn.record(&self.db, "test", e).unwrap();
        }
    }
    fn entries(&self) -> Vec<Value> {
        db::dispatch(&self.db, "transcript", &json!({"chat":"test"})).unwrap()["entries"]
            .as_array()
            .unwrap()
            .clone()
    }
}

#[test]
fn public_text_and_session_events_from_all_providers() {
    assert_eq!(
        parse("codex", &json!({"type":"thread.started","thread_id":"abc"}))
            .session
            .as_deref(),
        Some("abc")
    );
    for (p, v) in [
        (
            "codex",
            json!({"type":"item.completed","item":{"type":"agent_message","text":"ok"}}),
        ),
        (
            "claude",
            json!({"type":"assistant","message":{"content":[{"type":"text","text":"ok"}]}}),
        ),
        (
            "cursor",
            json!({"type":"assistant","message":{"content":[{"type":"text","text":"ok"}]}}),
        ),
        ("opencode", json!({"type":"text","part":{"text":"ok"}})),
    ] {
        assert!(
            matches!(&parse(p,&v).events[..], [Event::Message("assistant",text)] if text=="ok")
        );
    }
    assert!(parse(
        "codex",
        &json!({"type":"item.completed","item":{"type":"reasoning","text":"private"}})
    )
    .events
    .is_empty());
}

#[test]
fn overlapping_commands_and_mcp_calls_keep_one_row_per_invocation() {
    let mut chat = Chat::new();
    let mcp = json!({"type":"mcp_tool_call","id":"m","server":"nac","tool":"capture_web_preview",
        "result":{"content":[{"data":"unused pixels"}]}});
    let cmd =
        json!({"type":"command_execution","id":"c","command":"/bin/zsh -lc 'git status --short'"});
    for item in [&mcp, &cmd] {
        chat.emit("codex", json!({"type":"item.started","item":item}));
    }
    let before = chat.entries();
    let raw = db::dispatch(&chat.db, "history", &json!({"chat":"test"})).unwrap();
    assert_eq!(raw[2]["body"], cmd["command"]);
    assert_eq!(before[1]["state"], "running");
    assert_eq!(before[2]["detail"], "git status --short");
    chat.emit("codex", json!({"type":"item.completed","item":cmd}));
    assert_eq!(chat.entries()[1]["state"], "running");
    for _ in 0..2 {
        chat.emit("codex", json!({"type":"item.completed","item":mcp}));
    }
    chat.emit("codex",json!({"type":"item.completed","item":{"type":"mcp_tool_call","id":"other","server":"nac","tool":"read_run"}}));
    let after = chat.entries();
    assert_eq!(after.len(), 4);
    assert_eq!(after[1]["body"], "nac.capture_web_preview");
    assert_eq!(after[2]["seq"], before[2]["seq"]);
    assert!(after[1..].iter().all(|v| v["state"] == "done"));
    assert!(!json!(after).to_string().contains("unused pixels"));
}

#[test]
fn file_previews_show_reported_paths_and_line_counts_without_file_contents() {
    let mut chat = Chat::new();
    chat.emit("claude",json!({"type":"assistant","message":{"content":[{"type":"tool_use","id":"w","name":"Write",
        "input":{"file_path":"src/app.js","content":"private first line\nprivate second line\n"}}]}}));
    chat.emit("claude",json!({"type":"user","message":{"content":[{"type":"tool_result","tool_use_id":"w","is_error":true,"content":"private output"}]}}));
    let cursor = json!({"writeToolCall":{"args":{"path":"docs/test.md"},"result":{"success":{"linesCreated":37}}}});
    for ty in ["started", "completed"] {
        chat.emit(
            "cursor",
            json!({"type":"tool_call","subtype":ty,"call_id":"write","tool_call":cursor}),
        );
    }
    for state in ["running", "completed"] {
        chat.emit("opencode",json!({"type":"tool_use","part":{"callID":"r","tool":"read","state":{"status":state,"input":{"filePath":"pkg/main.rs"},"output":"private bytes"}}}));
    }
    let entries = chat.entries();
    assert_eq!(entries.len(), 4);
    assert_eq!(entries[1]["state"], "failed");
    assert_eq!(entries[1]["line_count"], 2);
    assert_eq!(entries[2]["detail"], "docs/test.md");
    assert_eq!(entries[2]["line_count"], 37);
    assert_eq!(entries[3]["detail"], "pkg/main.rs");
    assert!(entries[3]["line_count"].is_null());
    assert!(!json!(entries).to_string().contains("private"));
}

#[test]
fn final_replies_and_stopped_commentary_are_distinct() {
    let mut chat = Chat::new();
    let text = |s| json!({"type":"item.completed","item":{"type":"agent_message","text":s}});
    chat.emit("codex", text("Starting work."));
    chat.emit(
        "codex",
        json!({"type":"item.completed","item":{"type":"command_execution","command":"pwd"}}),
    );
    chat.turn.finish(&chat.db, "stopped").unwrap();
    let stopped = chat.entries();
    assert!(stopped[0]["reply_seq"].is_null());
    assert_eq!(stopped[0]["outcome"], "stopped");
    assert!(stopped[0]["ended_ms"].as_i64().unwrap() >= stopped[0]["started_ms"].as_i64().unwrap());
    let mut done = Chat::new();
    done.emit("codex", text("Starting work."));
    done.emit("codex", text("Finished."));
    done.turn.finish(&done.db, "done").unwrap();
    let entries = done.entries();
    assert_eq!(entries[0]["reply_seq"], entries[2]["seq"]);
    let mut echoed = Chat::new();
    echoed.emit(
        "claude",
        json!({"type":"assistant","message":{"content":[{"type":"text","text":"Finished."}]}}),
    );
    echoed.emit("claude", json!({"type":"result","result":"Finished."}));
    let entries = echoed.entries();
    assert_eq!(entries.len(), 2);
    assert_eq!(entries[0]["reply_seq"], entries[1]["seq"]); // Visible as soon as result arrives.
}

#[test]
fn paging_a_long_turn_includes_its_start_and_keeps_legacy_history_readable() {
    let chat = Chat::new();
    let seq = db::add_message(&chat.db, "test", "user", "Legacy prompt").unwrap();
    for _ in 0..92 {
        db::add_message(&chat.db, "test", "tool", "git status").unwrap();
    }
    db::add_message(&chat.db, "test", "assistant", "**Done**").unwrap();
    let page = |args| db::dispatch(&chat.db, "transcript", &args).unwrap();
    let current = page(json!({"chat":"test"}));
    assert_eq!(current["entries"].as_array().unwrap().len(), 94);
    assert_eq!(current["older"], true);
    assert_eq!(current["entries"][0]["seq"], seq);
    assert!(current["entries"][0]["started_ms"].is_null());
    let older = page(json!({"chat":"test","before":seq}));
    assert_eq!(older["older"], false);
    assert_eq!(older["entries"].as_array().unwrap().len(), 1);
    assert_eq!(
        page(json!({"chat":"test","from":chat.turn.seq}))["entries"]
            .as_array()
            .unwrap()
            .len(),
        95
    );
}

#[test]
fn an_oversized_mcp_result_closes_only_its_tool_and_preserves_the_next_event() {
    let mut chat = Chat::new();
    let mut item =
        json!({"type":"mcp_tool_call","server":"nac","tool":"capture_web_preview","id":"capture"});
    chat.emit("codex", json!({"type":"item.started","item":item}));
    chat.emit("codex",json!({"type":"item.started","item":{"type":"command_execution","id":"other","command":"make"}}));
    item["result"] = json!({"content":[{"type":"image","data":"x".repeat(2*1024*1024)}]});
    let large = json!({"type":"item.completed","item":item}).to_string();
    let message =
        json!({"type":"item.completed","item":{"type":"agent_message","text":"Captured."}});
    // A malformed oversized packet between two valid events must not consume the latter.
    let stream = format!("{large}\n{}\n{message}\n", "x".repeat(1024 * 1024));
    super::super::protocol::events(stream.as_bytes(), "codex", &chat.db, "test", |packet| {
        for event in packet.events {
            chat.turn.record(&chat.db, "test", event).unwrap();
        }
    });
    let rows = chat.entries();
    assert_eq!(rows.len(), 4);
    assert_eq!(rows[1]["state"], "done");
    assert_eq!(rows[2]["state"], "running");
    assert_eq!(rows[3]["body"], "Captured.");
}
