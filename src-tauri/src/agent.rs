mod naming;
use crate::db::{self, arg, err, Result};
use serde_json::{json, Value};
use std::{
    collections::{HashMap, HashSet},
    fs,
    io::{BufRead, BufReader, Read, Write},
    os::unix::{fs::PermissionsExt, process::CommandExt},
    path::{Path, PathBuf},
    process::{Child, Command, Stdio},
    sync::{Arc, Mutex},
    thread,
    time::Duration,
};
use tauri::{AppHandle, Emitter};

pub const PROVIDERS: [&str; 4] = ["codex", "claude", "opencode", "cursor"];
pub fn validate_provider(s: &str) -> Result<()> {
    if PROVIDERS.contains(&s) {
        Ok(())
    } else {
        Err("Unknown agent".into())
    }
}
pub fn search_path() -> std::ffi::OsString {
    let home = std::env::var_os("HOME")
        .map(PathBuf::from)
        .unwrap_or_default();
    let mut paths: Vec<_> = std::env::split_paths(&std::env::var_os("PATH").unwrap_or_default())
        .filter(|p| p.is_absolute())
        .collect();
    paths.extend(
        [".local/bin", ".bun/bin", ".cargo/bin"]
            .iter()
            .map(|p| home.join(p)),
    );
    paths.extend(
        [
            "/opt/homebrew/bin",
            "/usr/local/bin",
            "/usr/bin",
            "/bin",
            "/usr/sbin",
            "/sbin",
        ]
        .iter()
        .map(PathBuf::from),
    );
    if let Ok(items) = fs::read_dir(home.join(".nvm/versions/node")) {
        let mut versions: Vec<_> = items.flatten().map(|e| e.path().join("bin")).collect();
        versions.sort();
        paths.extend(versions.into_iter().rev());
    }
    std::env::join_paths(paths).unwrap_or_default()
}
pub fn executable(db: &rusqlite::Connection, provider: &str) -> Result<PathBuf> {
    validate_provider(provider)?;
    let custom = db::setting(db, provider);
    #[cfg(feature = "desktop-qa")]
    {
        let permitted =
            PathBuf::from(std::env::var_os("NAC_DATA_DIR").ok_or("QA data directory missing")?)
                .join("fixture-agent");
        if provider != "codex" || Path::new(&custom) != permitted {
            return Err("QA can only run its deterministic agent fixture".into());
        }
    }
    if !custom.is_empty() {
        let p = PathBuf::from(custom);
        // Migrate the optional launcher from earlier versions, including installations
        // where that standalone bundle has since been removed.
        #[cfg(not(feature = "desktop-qa"))]
        if is_workspace_launcher(&p, provider) {
            return default_executable(provider);
        }
        return if valid_cli(&p) {
            Ok(p)
        } else {
            Err(format!(
                "The configured {provider} executable is unavailable"
            ))
        };
    }
    default_executable(provider)
}
fn valid_cli(p: &Path) -> bool {
    p.is_absolute()
        && p.metadata()
            .is_ok_and(|m| m.is_file() && m.permissions().mode() & 0o111 != 0)
}
fn is_workspace_launcher(path: &Path, provider: &str) -> bool {
    if !["codex", "claude", "opencode"].contains(&provider) {
        return false;
    }
    let name = format!("nac-{provider}");
    let legacy = format!("conductor-pro-{provider}");
    let matches = |p: &Path| {
        p.file_name()
            .and_then(|s| s.to_str())
            .is_some_and(|s| s == name || s == legacy)
    };
    matches(path) || path.canonicalize().is_ok_and(|p| matches(&p))
}
fn default_executable(provider: &str) -> Result<PathBuf> {
    let names = if provider == "cursor" {
        vec!["agent", "cursor-agent"]
    } else {
        vec![provider]
    };
    for name in names {
        for dir in std::env::split_paths(&search_path()) {
            let path = dir.join(name);
            if valid_cli(&path) && !is_workspace_launcher(&path, provider) {
                return Ok(path);
            }
        }
    }
    Err(format!(
        "{provider} CLI was not found. Choose its executable in Settings."
    ))
}
#[derive(Clone, Copy, Default)]
struct ModelOptions<'a> {
    model: &'a str,
    effort: &'a str,
    fast: bool,
}
fn cli_args(
    provider: &str,
    resume: Option<&str>,
    options: ModelOptions,
    plan: bool,
    prompt: &str,
) -> Vec<String> {
    let ModelOptions {
        model,
        effort,
        fast,
    } = options;
    let mut a = Vec::<String>::new();
    let mut push = |s: &str| a.push(s.into());
    match provider {
        "codex" => {
            push("--sandbox");
            push(if plan { "read-only" } else { "workspace-write" });
            if fast {
                push("-c");
                push(r#"service_tier="priority""#);
            }
            if crate::models::valid_effort(effort) {
                push("-c");
                push(&format!("model_reasoning_effort=\"{effort}\""))
            }
            push("exec");
            if resume.is_some() {
                push("resume")
            }
            push("--json");
            if !model.is_empty() {
                push("--model");
                push(model)
            }
            if let Some(s) = resume {
                push(s)
            }
            push("-");
        }
        "claude" => {
            for s in [
                "-p",
                "--output-format",
                "stream-json",
                "--verbose",
                "--permission-mode",
                if plan { "plan" } else { "default" },
            ] {
                push(s)
            }
            if !model.is_empty() {
                push("--model");
                push(model)
            }
            if let Some(s) = resume {
                push("--resume");
                push(s)
            }
        }
        "opencode" => {
            for s in ["run", "--format", "json"] {
                push(s)
            }
            if !model.is_empty() {
                push("--model");
                push(model)
            }
            if plan {
                push("--agent");
                push("plan")
            }
            if let Some(s) = resume {
                push("--session");
                push(s)
            }
            push("--");
            push(prompt);
        }
        "cursor" => {
            for s in ["-p", "--output-format", "stream-json"] {
                push(s)
            }
            if plan {
                push("--mode");
                push("plan")
            }
            if !model.is_empty() {
                push("--model");
                push(model)
            }
            if let Some(s) = resume {
                push("--resume");
                push(s)
            }
            push("--");
            push(prompt);
        }
        _ => (),
    }
    a
}
#[derive(Default)]
struct Job {
    pid: Option<i32>,
    cancelled: bool,
}
#[derive(Default)]
pub struct Jobs(Mutex<HashMap<String, Job>>);
impl Jobs {
    pub fn active(&self) -> Vec<String> {
        self.0.lock().unwrap().keys().cloned().collect()
    }
    fn spawn(&self, key: &str, cmd: &mut Command) -> Result<Child> {
        let mut jobs = self.0.lock().unwrap();
        let job = jobs.get_mut(key).ok_or("Chat is closed")?;
        if job.cancelled {
            return Err("Cancelled".into());
        }
        let child = cmd.spawn().map_err(err)?;
        job.pid = Some(child.id() as i32);
        Ok(child)
    }
    pub fn cancel(self: &Arc<Self>, key: &str) -> Result<()> {
        let pid = {
            let mut map = self.0.lock().unwrap();
            let Some(job) = map.get_mut(key) else {
                return Ok(());
            };
            job.cancelled = true;
            let Some(pid) = job.pid else { return Ok(()) };
            unsafe { libc::kill(-pid, libc::SIGTERM) };
            pid
        };
        let jobs = self.clone();
        let key = key.to_owned();
        thread::spawn(move || {
            thread::sleep(Duration::from_secs(2));
            if jobs.0.lock().unwrap().get(&key).and_then(|j| j.pid) == Some(pid) {
                unsafe { libc::kill(-pid, libc::SIGKILL) };
            }
        });
        Ok(())
    }
    pub fn shutdown(&self) {
        // Let connected MCP servers reap their actions before forcing a hung CLI to exit.
        let active: Vec<_> = self
            .0
            .lock()
            .unwrap()
            .iter_mut()
            .filter_map(|(key, job)| {
                job.cancelled = true;
                job.pid.map(|p| (key.clone(), p))
            })
            .collect();
        for (_, pid) in &active {
            unsafe {
                libc::kill(-*pid, libc::SIGTERM);
            }
        }
        for _ in 0..20 {
            if active
                .iter()
                .all(|(key, pid)| self.0.lock().unwrap().get(key).and_then(|j| j.pid) != Some(*pid))
            {
                return;
            }
            thread::sleep(Duration::from_millis(50));
        }
        let jobs = self.0.lock().unwrap();
        for (key, pid) in active {
            if jobs.get(&key).and_then(|j| j.pid) == Some(pid) {
                unsafe {
                    libc::kill(-pid, libc::SIGKILL);
                }
            }
        }
    }
}
#[derive(Default, Debug)]
struct Parsed {
    session: Option<String>,
    messages: Vec<(String, String)>,
}
fn parse(provider: &str, v: &Value, started_tools: &mut HashSet<String>) -> Parsed {
    let mut out = Parsed::default();
    let ty = v["type"].as_str().unwrap_or("");
    out.session = ["thread_id", "session_id", "sessionID"]
        .iter()
        .find_map(|key| v[*key].as_str())
        .map(str::to_owned);
    let mut add = |role: &str, s: Option<&str>| {
        if let Some(s) = s.filter(|s| !s.trim().is_empty()) {
            out.messages.push((role.into(), s.into()))
        }
    };
    match (provider, ty) {
        ("codex", "item.started" | "item.completed") if v["item"]["type"] == "mcp_tool_call" => {
            let item = &v["item"];
            let id = item["id"].as_str();
            // Log on start: a completion can carry several MiB of PNG data. Older peers
            // emitting completion only still produce one activity entry.
            let show = if ty == "item.started" {
                id.is_some_and(|id| started_tools.insert(id.to_owned()))
            } else {
                !id.is_some_and(|id| started_tools.remove(id))
            };
            if show {
                let server = item["server"].as_str().unwrap_or("MCP");
                let tool = item["tool"].as_str().unwrap_or("tool");
                add("tool", Some(&format!("{server}.{tool}")));
            }
        }
        ("codex", "item.completed") => {
            let i = &v["item"];
            match i["type"].as_str().unwrap_or("") {
                "agent_message" => add("assistant", i["text"].as_str()),
                "reasoning" => (),
                "command_execution" => add("tool", i["command"].as_str()),
                t => add("tool", Some(t)),
            }
        }
        (_, "error") | ("codex", "turn.failed") => add(
            "error",
            v["message"]
                .as_str()
                .or(v["error"]["message"].as_str())
                .or(v["error"].as_str()),
        ),
        ("claude" | "cursor", "assistant") => {
            if let Some(items) = v["message"]["content"].as_array() {
                for i in items {
                    match i["type"].as_str() {
                        Some("text") => add("assistant", i["text"].as_str()),
                        Some("tool_use") => add("tool", i["name"].as_str()),
                        _ => (),
                    }
                }
            }
        }
        ("cursor", "tool_call") if v["subtype"] == "completed" => add(
            "tool",
            v["tool_call"]
                .as_object()
                .and_then(|o| o.keys().next().map(String::as_str)),
        ),
        ("opencode", "text") => add("assistant", v["part"]["text"].as_str()),
        ("opencode", "tool_use") => add("tool", v["part"]["tool"].as_str()),
        (_, "result") if v["is_error"] == true => add("error", v["result"].as_str()),
        _ => (),
    }
    out
}
fn notify(app: &AppHandle, chat: &str) {
    let _ = app.emit("chat-changed", chat);
}
fn cli_command(exe: &Path, dir: &Path, db: &rusqlite::Connection, root: &str) -> Result<Command> {
    let mut c = Command::new(exe);
    c.envs(db::workspace_environment(db, root)?)
        .current_dir(dir)
        .process_group(0)
        .env("PATH", search_path())
        .env_remove("CLAUDECODE")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    Ok(c)
}
fn write_prompt(child: &mut Child, provider: &str, prompt: &str) {
    let input = child.stdin.take();
    if matches!(provider, "codex" | "claude") {
        let prompt = prompt.to_owned();
        thread::spawn(move || {
            if let Some(mut input) = input {
                let _ = input.write_all(prompt.as_bytes());
            }
        });
    }
}
fn error_tail(stderr: impl Read) -> String {
    let mut r = BufReader::new(stderr);
    let mut tail = Vec::new();
    let mut b = [0; 2048];
    while let Ok(n) = r.read(&mut b) {
        if n == 0 {
            break;
        }
        tail.extend_from_slice(&b[..n]);
        if tail.len() > 8192 {
            tail.drain(..tail.len() - 8192);
        }
    }
    String::from_utf8_lossy(&tail).trim().to_owned()
}
fn protocol_lines(stdout: impl Read, mut consume: impl FnMut(Value)) {
    let mut r = BufReader::new(stdout);
    let mut b = Vec::new();
    let mut oversized = false;
    while let Ok(n) = (&mut r).take(1024 * 1024).read_until(b'\n', &mut b) {
        if n == 0 {
            break;
        }
        if n == 1024 * 1024 && b.last() != Some(&b'\n') {
            oversized = true;
        } else if oversized {
            oversized = false;
        } else if let Ok(v) = serde_json::from_slice(&b) {
            consume(v);
        }
        b.clear();
    }
}
fn valid_session(s: &str) -> bool {
    !s.is_empty() && s.len() < 256 && !s.starts_with('-') && !s.chars().any(char::is_control)
}
pub fn start(
    app: AppHandle,
    data: PathBuf,
    jobs: Arc<Jobs>,
    v: &Value,
    after_naming: impl FnOnce(&rusqlite::Connection, &str) -> Result<Option<Value>>,
) -> Result<Value> {
    let key = arg(v, "chat")?.to_owned();
    let prompt = arg(v, "prompt")?.to_owned();
    if prompt.len() > 96 * 1024 {
        return Err("The prompt exceeds 96 KiB".into());
    }
    let mut db = db::open(&data)?;
    let (root, provider, mut resume) = db::chat(&db, &key)?;
    let dir = db::root(&db, &root)?;
    let exe = executable(&db, &provider)?;
    {
        let mut m = jobs.0.lock().unwrap();
        if m.contains_key(&key) {
            return Err("This chat is already running".into());
        }
        m.insert(key.clone(), Job::default());
    }
    let launch = (|| {
        let options = ModelOptions {
            model: v["model"].as_str().unwrap_or(""),
            effort: v["effort"].as_str().unwrap_or(""),
            fast: v["fast"].as_bool().unwrap_or(false),
        };
        if let Some(request) = crate::git::naming_request(&db, &root, &key, &prompt)? {
            notify(&app, &key);
            if let Some(saved) = &request.saved_session {
                crate::git::finish_names(&mut db, &root, &key, &request, None)?;
                resume = Some(saved.clone());
            } else {
                let (names, session) = naming::run(
                    cli_command(&exe, &dir, &db, &root)?,
                    &jobs,
                    &key,
                    &provider,
                    options,
                    &request.instruction,
                    &db,
                )?;
                crate::git::finish_names(&mut db, &root, &key, &request, Some((&names, &session)))?;
                resume = Some(session);
            }
            let setup = after_naming(&db, &root);
            let _ = app.emit(
                "workspace-named",
                json!({"root":root,"setup":setup.as_ref().ok().and_then(|v|v.as_ref())}),
            );
            setup?;
        }
        crate::git::checkpoint(&db, &root, &key, &dir)?;
        let plan = v["plan"].as_bool().unwrap_or(false);
        let mut args = cli_args(&provider, resume.as_deref(), options, plan, &prompt);
        if provider == "codex" {
            let images = v["images"].as_array();
            if images.is_some_and(|imgs| imgs.len() > 8) {
                return Err("Too many images".into());
            }
            for image in images.into_iter().flatten() {
                let p = image.as_str().ok_or("Invalid image")?;
                let components: Vec<_> = p.split('/').collect();
                if components.len() != 4
                    || components[..2] != [".context", "attachments"]
                    || uuid::Uuid::parse_str(components[2]).is_err()
                    || ![
                        "attachment.png",
                        "attachment.jpg",
                        "attachment.webp",
                        "attachment.gif",
                    ]
                    .contains(&components[3])
                {
                    return Err("Invalid workspace image".into());
                }
                let path = dir.join(p).canonicalize().map_err(err)?;
                if !path.starts_with(
                    dir.canonicalize()
                        .map_err(err)?
                        .join(".context/attachments"),
                ) {
                    return Err("Image leaves workspace".into());
                }
                let pos = args
                    .iter()
                    .position(|a| a == "--json")
                    .ok_or("Missing CLI output mode")?
                    + 1;
                args.splice(
                    pos..pos,
                    ["--image".into(), path.to_string_lossy().into_owned()],
                );
            }
        }
        let mut c = cli_command(&exe, &dir, &db, &root)?;
        crate::workspace_tools::configure(&mut c, &provider, &data, &root, plan)?;
        c.args(args);
        let mut child = jobs.spawn(&key, &mut c)?;
        let save = (|| {
            let tx = db.unchecked_transaction().map_err(err)?;
            db::add_message(&tx, &key, "user", &prompt)?;
            tx.execute(
                "UPDATE chats SET name=? WHERE id=? AND name='New chat'",
                rusqlite::params![
                    prompt
                        .lines()
                        .next()
                        .unwrap_or("")
                        .chars()
                        .take(42)
                        .collect::<String>(),
                    key
                ],
            )
            .map_err(err)?;
            tx.commit().map_err(err)
        })();
        if let Err(e) = save {
            unsafe { libc::kill(-(child.id() as i32), libc::SIGKILL) };
            let _ = child.wait();
            return Err(e);
        }
        Ok(child)
    })();
    let mut child = match launch {
        Ok(c) => c,
        Err(e) => {
            jobs.0.lock().unwrap().remove(&key);
            notify(&app, &key);
            return Err(e);
        }
    };
    write_prompt(&mut child, &provider, &prompt);
    let stdout = child.stdout.take().unwrap();
    let stderr = child.stderr.take().unwrap();
    notify(&app, &key);
    thread::spawn(move || {
        let errors = thread::spawn(move || error_tail(stderr));
        let mut spoke = false;
        let mut started_tools = HashSet::new();
        protocol_lines(stdout, |v| {
            crate::preferences::record_usage(&db, &key, &provider, &v);
            let e = parse(&provider, &v, &mut started_tools);
            if let Some(session) = e.session.filter(|s| valid_session(s)) {
                let _ = db.execute(
                    "UPDATE chats SET remote_id=? WHERE id=?",
                    rusqlite::params![session, key],
                );
            }
            let mut messages = e.messages;
            if !spoke && v["type"] == "result" && v["is_error"] != true {
                if let Some(text) = v["result"].as_str() {
                    messages.push(("assistant".into(), text.into()))
                }
            }
            if !messages.is_empty() {
                for (role, text) in messages {
                    if role == "assistant" || role == "error" {
                        spoke = true
                    }
                    let _ = db::add_message(&db, &key, &role, &text);
                }
                notify(&app, &key)
            }
        });
        let exit = child.wait();
        let diagnostic = errors.join().unwrap_or_default();
        if !exit.as_ref().is_ok_and(|s| s.success()) || !spoke {
            let msg = if diagnostic.is_empty() {
                format!(
                    "CLI finished ({}) without a further reply.",
                    exit.map(|s| s.to_string())
                        .unwrap_or_else(|e| e.to_string())
                )
            } else {
                diagnostic
            };
            let _ = db::add_message(&db, &key, "system", &msg);
        }
        jobs.0.lock().unwrap().remove(&key);
        let _ = app.emit("turn-finished", &key);
        notify(&app, &key);
    });
    Ok(json!(true))
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn resume_exact_session() {
        let args = cli_args(
            "codex",
            Some("abc"),
            ModelOptions::default(),
            false,
            "ignored",
        );
        assert_eq!(
            args,
            [
                "--sandbox",
                "workspace-write",
                "exec",
                "resume",
                "--json",
                "abc",
                "-"
            ]
        );
    }
    #[test]
    fn protocol_events() {
        let mut started = HashSet::new();
        assert_eq!(
            parse(
                "codex",
                &json!({"type":"thread.started","thread_id":"test"}),
                &mut started
            )
            .session
            .as_deref(),
            Some("test")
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
            assert_eq!(
                parse(p, &v, &mut started).messages,
                vec![("assistant".into(), "ok".into())]
            );
        }
    }

    #[test]
    fn mcp_activity_names_the_tool_once_without_storing_image_payloads() {
        let mut started = HashSet::new();
        let item = json!({"id":"one","type":"mcp_tool_call","server":"nac","tool":"capture_web_preview",
            "result":{"content":[{"type":"image","data":"unused pixels"}]}});
        let events = ["item.started", "item.completed", "item.completed"];
        let messages: Vec<_> = events
            .iter()
            .map(|ty| parse("codex", &json!({"type":ty,"item":item}), &mut started).messages)
            .collect();
        assert_eq!(
            messages[0],
            vec![("tool".into(), "nac.capture_web_preview".into())]
        );
        assert!(messages[1].is_empty());
        assert_eq!(messages[2], messages[0]); // A completed-only peer.
    }
}
