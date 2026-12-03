use crate::db::{self, arg, err, Result};
use base64::{engine::general_purpose::STANDARD, Engine};
use rusqlite::{params, Connection};
use serde_json::{json, Value};
use std::{fs, path::Path, process::Command};

mod codex_usage;

#[derive(Clone, Copy, Default)]
struct UsageStatus {
    used: Option<i64>,
    max: Option<i64>,
    percent: Option<f64>,
    window: Option<i64>,
}

impl UsageStatus {
    fn observe(&mut self, v: &Value) {
        let event = if v["type"] == "event_msg" {
            &v["payload"]
        } else {
            v
        };
        let info = if event["type"] == "token_count" {
            &event["info"]
        } else {
            &Value::Null
        };
        self.used = info["last_token_usage"]["total_tokens"]
            .as_i64()
            .or(v["context"]["used_tokens"].as_i64())
            .or(self.used);
        self.max = info["model_context_window"]
            .as_i64()
            .or(v["context"]["window_tokens"].as_i64())
            .or(self.max);
        let limit = &event["rate_limits"]["primary"];
        if let Some(percent) = limit["used_percent"]
            .as_f64()
            .filter(|p| (0.0..=100.0).contains(p))
        {
            self.percent = Some(percent);
            self.window = limit["window_minutes"].as_i64();
        } else if let Some(window) = limit["window_minutes"].as_i64() {
            self.window = Some(window);
        }
    }

    fn fill_missing(self, last: &mut Value) {
        for (key, value) in [
            ("context_used", json!(self.used)),
            ("context_max", json!(self.max)),
        ] {
            if last[key].is_null() && !value.is_null() {
                last[key] = value;
            }
        }
        if let Some(percent) = self.percent {
            if last["limit_used"].is_null() {
                last["limit_used"] = json!(percent);
                last["window_minutes"] = json!(self.window);
            } else if last["limit_used"].as_f64() == Some(percent)
                && last["window_minutes"].is_null()
            {
                last["window_minutes"] = json!(self.window);
            }
        }
    }
}

pub fn record_usage(db: &Connection, chat: &str, provider: &str, v: &Value) {
    let mut status = UsageStatus::default();
    status.observe(v);
    let UsageStatus {
        used,
        max,
        percent,
        window,
    } = status;
    let auth = if v["type"] == "system" && v["subtype"] == "init" {
        v["apiKeySource"].as_str().filter(|s| {
            [
                "user",
                "project",
                "org",
                "none",
                "ANTHROPIC_API_KEY",
                "oauth",
            ]
            .contains(s)
        })
    } else {
        None
    };
    if used.is_some() || max.is_some() || percent.is_some() || auth.is_some() {
        let _=db.execute("INSERT INTO chat_status(chat,context_used,context_max,limit_used,window_minutes,auth) VALUES(?,?,?,?,?,?) ON CONFLICT(chat) DO UPDATE SET context_used=coalesce(excluded.context_used,context_used),context_max=coalesce(excluded.context_max,context_max),limit_used=coalesce(excluded.limit_used,limit_used),window_minutes=coalesce(excluded.window_minutes,window_minutes),auth=coalesce(excluded.auth,auth)",params![chat,used,max,percent,window,auth]);
    }
    let u = match (provider, v["type"].as_str()) {
        ("codex", Some("turn.completed")) | ("claude" | "cursor", Some("result")) => &v["usage"],
        ("opencode", Some("step_finish")) => &v["part"]["tokens"],
        _ => return,
    };
    let input = u["input_tokens"].as_i64().or(u["input"].as_i64());
    let output = u["output_tokens"].as_i64().or(u["output"].as_i64());
    let cost = v["total_cost_usd"].as_f64().or(v["part"]["cost"].as_f64());
    if input.is_none() && output.is_none() && cost.is_none() {
        return;
    }
    let _=db.execute("INSERT INTO turn_usage(chat,provider,input,output,cost,context_used,context_max) VALUES(?,?,?,?,?,?,?)",params![chat,provider,input,output,cost,v["context"]["used_tokens"].as_i64(),v["context"]["window_tokens"].as_i64()]);
}
fn artifact_folder(db: &Connection, key: &str) -> Result<std::path::PathBuf> {
    let root = db::root(db, key)?.canonicalize().map_err(err)?;
    let dir = root.join(".context/artifacts");
    if dir.exists() && !dir.canonicalize().map_err(err)?.starts_with(&root) {
        return Err("Artifact folder leaves the workspace".into());
    }
    Ok(dir)
}
pub fn dispatch(db: &Connection, _data: &Path, op: &str, v: &Value) -> Result<Value> {
    match op {
        "usage" => {
            let chat = v["chat"].as_str();
            let totals=db::rows(db,"SELECT count(*) AS turns,sum(input) AS input,sum(output) AS output,sum(cost) AS cost FROM turn_usage WHERE ?1 IS NULL OR chat=?1",[chat])?;
            let rows=db::rows(db,"SELECT context_used,context_max,limit_used,window_minutes,auth FROM chat_status WHERE chat=?",[chat])?;
            let mut last = rows[0].clone();
            if let Some(chat) = chat.filter(|_| {
                [
                    "context_used",
                    "context_max",
                    "limit_used",
                    "window_minutes",
                ]
                .iter()
                .any(|k| last[*k].is_null())
            }) {
                if let Some(status) = codex_usage::read(db, chat) {
                    status.fill_missing(&mut last);
                }
            }
            let providers = if chat.is_none() {
                db::rows(db,"SELECT provider,count(*) AS turns,sum(input) AS input,sum(output) AS output,sum(cost) AS cost FROM turn_usage GROUP BY provider",[])?
            } else {
                json!([])
            };
            Ok(json!({"total":totals[0],"last":last,"providers":providers}))
        }
        "sound" => {
            let name = match arg(v, "name")? {
                "chime" => "Tink",
                "glass" => "Glass",
                "pop" => "Pop",
                "ping" => "Ping",
                "none" => return Ok(Value::Null),
                _ => return Err("Unknown sound".into()),
            };
            if !cfg!(feature = "desktop-qa") {
                let mut child = Command::new("/usr/bin/afplay")
                    .arg(format!("/System/Library/Sounds/{name}.aiff"))
                    .spawn()
                    .map_err(err)?;
                std::thread::spawn(move || child.wait());
            }
            Ok(Value::Null)
        }
        "disk_settings" => {
            if !cfg!(feature = "desktop-qa") {
                Command::new("/usr/bin/open")
                    .arg("x-apple.systempreferences:com.apple.preference.security?Privacy_AllFiles")
                    .spawn()
                    .map_err(err)?;
            }
            Ok(Value::Null)
        }
        "notification_permission" => {
            extern "C" {
                fn requestAgentNotifications() -> i32;
            }
            Ok(json!(
                cfg!(feature = "desktop-qa") || unsafe { requestAgentNotifications() } != 0
            ))
        }
        "notification" => {
            extern "C" {
                fn postAgentNotification(message: *const std::ffi::c_char);
            }
            if !cfg!(feature = "desktop-qa") && db::setting(db, "notifications") == "on" {
                let msg = std::ffi::CString::new(arg(v, "message")?).map_err(err)?;
                unsafe { postAgentNotification(msg.as_ptr()) };
            }
            Ok(Value::Null)
        }
        "artifacts" | "artifact_open" => {
            let dir = artifact_folder(db, arg(v, "root")?)?;
            if !dir.exists() {
                return Ok(json!([]));
            }
            let base = dir.canonicalize().map_err(err)?;
            if op == "artifact_open" {
                let name = arg(v, "name")?;
                if name.contains('/') || name.starts_with('.') {
                    return Err("Invalid artifact".into());
                }
                let p = base
                    .join(name)
                    .join("index.html")
                    .canonicalize()
                    .map_err(err)?;
                if !p.starts_with(&base) || p.extension().and_then(|x| x.to_str()) != Some("html") {
                    return Err("Invalid artifact path".into());
                }
                if !cfg!(feature = "desktop-qa") {
                    Command::new("/usr/bin/open")
                        .args(["-a", "Safari"])
                        .arg(p)
                        .spawn()
                        .map_err(err)?;
                }
                return Ok(Value::Null);
            }
            let mut items = vec![];
            for e in fs::read_dir(&base).map_err(err)?.flatten().take(1000) {
                if e.path().join("index.html").is_file() && e.file_type().is_ok_and(|t| t.is_dir())
                {
                    items.push(e.file_name().to_string_lossy().into_owned());
                }
            }
            items.sort();
            Ok(json!(items))
        }
        "attachment_preview" => {
            use std::io::Read;
            let root = db::root(db, arg(v, "root")?)?.canonicalize().map_err(err)?;
            let path = arg(v, "path")?;
            let parts: Vec<_> = path.split('/').collect();
            if parts.len() != 4
                || parts[..2] != [".context", "attachments"]
                || uuid::Uuid::parse_str(parts[2]).is_err()
            {
                return Err("Invalid attachment path".into());
            }
            let mime = match parts[3] {
                "attachment.png" => "image/png",
                "attachment.jpg" => "image/jpeg",
                "attachment.gif" => "image/gif",
                "attachment.webp" => "image/webp",
                "attachment.txt" => "text/plain",
                _ => return Err("Unsupported attachment format".into()),
            };
            let file = root.join(path).canonicalize().map_err(err)?;
            if !file.starts_with(root.join(".context/attachments")) {
                return Err("Attachment leaves workspace".into());
            }
            let mut bytes = Vec::new();
            fs::File::open(file)
                .map_err(err)?
                .take(8 * 1024 * 1024 + 1)
                .read_to_end(&mut bytes)
                .map_err(err)?;
            if bytes.len() > 8 * 1024 * 1024 {
                return Err("Attachment exceeds 8 MiB".into());
            }
            Ok(json!({"bytes":STANDARD.encode(bytes),"mime":mime}))
        }
        "attachment" => {
            let root = db::root(db, arg(v, "root")?)?.canonicalize().map_err(err)?;
            let raw = arg(v, "bytes")?;
            if raw.len() > 12 * 1024 * 1024 {
                return Err("Attachment exceeds 8 MiB".into());
            }
            let bytes = STANDARD.decode(raw).map_err(err)?;
            if bytes.len() > 8 * 1024 * 1024 {
                return Err("Attachment exceeds 8 MiB".into());
            }
            let (ext, mime) = if bytes.starts_with(b"\x89PNG\r\n\x1a\n") {
                ("png", "image/png")
            } else if bytes.starts_with(&[255, 216, 255]) {
                ("jpg", "image/jpeg")
            } else if bytes.starts_with(b"GIF8") {
                ("gif", "image/gif")
            } else if bytes.starts_with(b"RIFF") && bytes.get(8..12) == Some(b"WEBP") {
                ("webp", "image/webp")
            } else if v["kind"] == "text" && std::str::from_utf8(&bytes).is_ok() {
                ("txt", "text/plain")
            } else {
                return Err("Unsupported attachment format".into());
            };
            let mut folder = root.clone();
            for component in [".context", "attachments"] {
                folder.push(component);
                match fs::create_dir(&folder) {
                    Ok(()) => (),
                    Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => (),
                    Err(e) => return Err(err(e)),
                }
                if fs::symlink_metadata(&folder)
                    .map_err(err)?
                    .file_type()
                    .is_symlink()
                {
                    return Err("Attachment folder cannot be a symlink".into());
                }
            }
            let id = db::id();
            let dest = folder.join(&id);
            fs::create_dir(&dest).map_err(err)?;
            fs::write(dest.join(".gitignore"), b"*\n").map_err(err)?;
            let name = format!("attachment.{ext}");
            fs::write(dest.join(&name), bytes).map_err(err)?;
            Ok(json!({"path":format!(".context/attachments/{id}/{name}"),"mime":mime}))
        }
        _ => Err("Unknown preference action".into()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn attachment_previews_preserve_bytes_and_stay_inside_the_workspace() {
        let tmp = tempfile::tempdir().unwrap();
        db::init(tmp.path()).unwrap();
        let db = db::open(tmp.path()).unwrap();
        let worktree = tmp.path().join("worktree");
        fs::create_dir(&worktree).unwrap();
        db.execute(
            "INSERT INTO repos(id,name,path) VALUES('p','p',?)",
            [worktree.to_str().unwrap()],
        )
        .unwrap();
        db.execute("INSERT INTO spaces(id,name) VALUES('s','s')", [])
            .unwrap();
        db.execute(
            "INSERT INTO roots VALUES('r','s','p',?,'b','main')",
            [worktree.to_str().unwrap()],
        )
        .unwrap();
        let image = b"\x89PNG\r\n\x1a\nfixture image bytes";
        let attached = dispatch(
            &db,
            tmp.path(),
            "attachment",
            &json!({"root":"r","bytes":STANDARD.encode(image),"kind":"image"}),
        )
        .unwrap();
        let path = attached["path"].as_str().unwrap();
        let preview = |path: &str| {
            dispatch(
                &db,
                tmp.path(),
                "attachment_preview",
                &json!({"root":"r","path":path}),
            )
        };
        let actual = preview(path).unwrap();
        assert_eq!(actual["mime"], "image/png");
        assert_eq!(
            STANDARD.decode(actual["bytes"].as_str().unwrap()).unwrap(),
            image
        );
        for invalid in [
            "../workspace.sqlite3",
            ".context/attachments/../attachment.png",
            ".context/attachments/not-an-id/attachment.png",
        ] {
            assert!(preview(invalid).is_err());
        }
        let text = "圖片說明\n第二行";
        let note = dispatch(
            &db,
            tmp.path(),
            "attachment",
            &json!({"root":"r","bytes":STANDARD.encode(text),"kind":"text"}),
        )
        .unwrap();
        let read = preview(note["path"].as_str().unwrap()).unwrap();
        assert_eq!(read["mime"], "text/plain");
        assert_eq!(
            STANDARD.decode(read["bytes"].as_str().unwrap()).unwrap(),
            text.as_bytes()
        );
        let file = worktree.join(path);
        fs::write(&file, vec![0; 8 * 1024 * 1024 + 1]).unwrap();
        assert!(preview(path).unwrap_err().contains("8 MiB"));
        fs::remove_file(&file).unwrap();
        let outside = tmp.path().join("private.png");
        fs::write(&outside, image).unwrap();
        std::os::unix::fs::symlink(outside, file).unwrap();
        assert!(preview(path).unwrap_err().contains("leaves workspace"));
    }
    #[test]
    fn usage_recovers_the_saved_codex_threads_metrics_without_recounting_tokens() {
        let tmp = tempfile::tempdir().unwrap();
        let worktree = tmp.path().join("work");
        let home = tmp.path().join("codex");
        let day = home.join("sessions/2026/12/03");
        fs::create_dir_all(&day).unwrap();
        fs::create_dir(&worktree).unwrap();
        let thread = "01234567-89ab-7def-8123-456789abcdef";
        let log = day.join(format!("rollout-2026-12-03T11-50-51-{thread}.jsonl"));
        let index = Connection::open(home.join("state_5.sqlite")).unwrap();
        index
            .execute_batch(
                "CREATE TABLE threads(id TEXT PRIMARY KEY, cwd TEXT, rollout_path TEXT);",
            )
            .unwrap();
        index
            .execute(
                "INSERT INTO threads VALUES (?,?,?)",
                params![thread, worktree.to_str(), log.to_str()],
            )
            .unwrap();
        let packet = json!({"type":"event_msg","payload":{"type":"token_count","info":{"last_token_usage":{"total_tokens":37211},"model_context_window":828400},"rate_limits":{"primary":{"used_percent":48.0,"window_minutes":10080}}}});
        fs::write(&log, format!("{packet}\n")).unwrap();
        let env = tmp.path().join("env");
        fs::write(
            &env,
            format!(
                "CODEX_HOME={}\nCODEX_SQLITE_HOME={}\n",
                home.display(),
                home.display()
            ),
        )
        .unwrap();
        db::init(tmp.path()).unwrap();
        let db = db::open(tmp.path()).unwrap();
        db.execute(
            "INSERT INTO repos(id,name,path) VALUES ('p','p',?)",
            [worktree.to_str()],
        )
        .unwrap();
        db.execute("INSERT INTO spaces(id,name) VALUES('s','s')", [])
            .unwrap();
        db.execute(
            "INSERT INTO roots VALUES('r','s','p',?,'b','main')",
            [worktree.to_str()],
        )
        .unwrap();
        db.execute(
            "INSERT INTO chats(id,root,name,provider,remote_id) VALUES('c','r','Test','codex',?)",
            [thread],
        )
        .unwrap();
        db.execute("INSERT INTO settings VALUES('env_file',?)", [env.to_str()])
            .unwrap();
        record_usage(
            &db,
            "c",
            "codex",
            &json!({"type":"turn.completed","usage":{"input_tokens":37200,"output_tokens":11}}),
        );
        let usage = || dispatch(&db, tmp.path(), "usage", &json!({"chat":"c"})).unwrap();
        let first = usage();
        assert_eq!(first["last"]["context_used"], 37211);
        assert_eq!(first["last"]["context_max"], 828400);
        assert_eq!(first["last"]["limit_used"], 48.0);
        assert_eq!(first["last"]["window_minutes"], 10080);
        assert_eq!(usage()["total"]["turns"], 1);
        assert_eq!(usage()["total"]["input"], 37200);
        index
            .execute("UPDATE threads SET cwd=?", [tmp.path().to_str()])
            .unwrap();
        assert!(usage()["last"].is_null());
        index
            .execute("UPDATE threads SET cwd=?", [worktree.to_str()])
            .unwrap();
        let outside = tmp.path().join(log.file_name().unwrap());
        fs::rename(&log, &outside).unwrap();
        std::os::unix::fs::symlink(&outside, &log).unwrap();
        assert!(usage()["last"].is_null());
    }
    #[test]
    fn telemetry_keeps_unknown_values_and_updates_real_events() {
        let tmp = tempfile::tempdir().unwrap();
        db::init(tmp.path()).unwrap();
        let db = db::open(tmp.path()).unwrap();
        db.execute_batch("INSERT INTO repos(id,name,path) VALUES('p','p','/tmp/p');INSERT INTO spaces(id,name) VALUES('s','s');INSERT INTO roots VALUES('r','s','p','/tmp/r','b','main');INSERT INTO chats(id,root,name) VALUES('c','r','Chat');").unwrap();
        let get = || dispatch(&db, tmp.path(), "usage", &json!({"chat":"c"})).unwrap();
        assert!(get()["total"]["input"].is_null());
        record_usage(
            &db,
            "c",
            "codex",
            &json!({"type":"event_msg","payload":{"type":"token_count","info":{"last_token_usage":{"total_tokens":700},"model_context_window":2000},"rate_limits":{"primary":{"used_percent":25,"window_minutes":300}}}}),
        );
        record_usage(
            &db,
            "c",
            "codex",
            &json!({"type":"turn.completed","usage":{"input_tokens":400,"output_tokens":30}}),
        );
        let u = get();
        assert_eq!(u["last"]["context_used"], 700);
        assert_eq!(u["last"]["limit_used"], 25.0);
        assert_eq!(u["total"]["output"], 30);
        assert!(u["total"]["cost"].is_null());
    }
}
