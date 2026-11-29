mod activity;
mod naming;
mod protocol;
use crate::db::{self, arg, err, Result};
use crate::models::Options;
use serde_json::{json, Value};
use std::{
    collections::HashMap,
    fs,
    io::{BufReader, Read, Write},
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
    if matches!(provider, "claude" | "codex") {
        if let Some(path) = std::env::home_dir()
            .map(|p| {
                p.join("Library/Application Support/com.conductor.app/bin")
                    .join(provider)
            })
            .filter(|p| valid_cli(p))
        {
            return Ok(path);
        }
    }
    Err(format!(
        "{provider} CLI was not found. Choose its executable in Settings."
    ))
}
fn cli_args(
    provider: &str,
    resume: Option<&str>,
    options: &Options,
    plan: bool,
    prompt: &str,
) -> Vec<String> {
    let Options {
        model,
        effort,
        speed,
    } = options;
    let mut a = Vec::<String>::new();
    let mut push = |s: &str| a.push(s.into());
    match provider {
        "codex" => {
            push("--sandbox");
            push(if plan { "read-only" } else { "workspace-write" });
            if !effort.is_empty() {
                push("-c");
                push(&format!("model_reasoning_effort=\"{effort}\""))
            }
            if !speed.is_empty() {
                let tier = match speed.as_str() {
                    "standard" => "default",
                    "fast" => "fast",
                    tier => tier,
                };
                push("-c");
                push(&format!("service_tier=\"{tier}\""));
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
            if !effort.is_empty() {
                push("--effort");
                push(effort);
            }
            if !speed.is_empty() {
                push("--settings");
                push(if speed == "fast" {
                    r#"{"fastMode":true}"#
                } else {
                    r#"{"fastMode":false}"#
                });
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
    let started_ms = activity::now_ms();
    let launch = (|| {
        let mut options = crate::models::for_turn(&db, &key, &provider, v)?;
        crate::models::resolve_for_launch(&db, &data, &provider, &root, &mut options)?;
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
                    &options,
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
        let mut args = cli_args(&provider, resume.as_deref(), &options, plan, &prompt);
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
            let seq = db::add_message(&tx, &key, "user", &prompt)?;
            if matches!(provider.as_str(), "codex" | "claude") {
                crate::models::remember_resolved(&tx, &key, &options)?;
            }
            tx.execute(
                "INSERT INTO agent_turns(seq,started_ms) VALUES(?,?)",
                rusqlite::params![seq, started_ms],
            )
            .map_err(err)?;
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
            tx.commit().map_err(err)?;
            Ok(seq)
        })();
        match save {
            Ok(seq) => Ok((child, seq)),
            Err(e) => {
                unsafe { libc::kill(-(child.id() as i32), libc::SIGKILL) };
                let _ = child.wait();
                Err(e)
            }
        }
    })();
    let (mut child, turn_seq) = match launch {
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
        let mut turn = activity::Turn::new(turn_seq);
        protocol::events(stdout, &provider, &db, &key, |e| {
            if let Some(session) = e.session.filter(|s| valid_session(s)) {
                let _ = db.execute(
                    "UPDATE chats SET remote_id=? WHERE id=?",
                    rusqlite::params![session, key],
                );
            }
            if !e.events.is_empty() {
                for event in e.events {
                    if let Err(error) = turn.record(&db, &key, event) {
                        eprintln!("Could not record chat activity: {error}");
                    }
                }
                notify(&app, &key);
            }
        });
        let exit = child.wait();
        let diagnostic = errors.join().unwrap_or_default();
        let cancelled = jobs
            .0
            .lock()
            .unwrap()
            .get(&key)
            .is_some_and(|job| job.cancelled);
        let success = exit.as_ref().is_ok_and(|s| s.success());
        let outcome = if cancelled {
            "stopped"
        } else if !success || turn.failed {
            "failed"
        } else {
            "done"
        };
        if !cancelled && (!success || !turn.spoke) {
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
        if let Err(error) = turn.finish(&db, outcome) {
            eprintln!("Could not record the end of the turn: {error}");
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
        let args = cli_args("codex", Some("abc"), &Options::default(), false, "ignored");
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
    fn model_options_reach_new_and_resumed_cli_sessions() {
        for resume in [None, Some("abc")] {
            for (provider, speed, effort, expected) in [
                (
                    "codex",
                    "ultrafast",
                    "ultra",
                    vec![
                        "model_reasoning_effort=\"ultra\"",
                        "service_tier=\"ultrafast\"",
                    ],
                ),
                (
                    "codex",
                    "standard",
                    "max",
                    vec!["model_reasoning_effort=\"max\"", "service_tier=\"default\""],
                ),
                (
                    "claude",
                    "fast",
                    "max",
                    vec!["--effort", "max", "--settings", r#"{"fastMode":true}"#],
                ),
                (
                    "claude",
                    "standard",
                    "high",
                    vec!["--effort", "high", "--settings", r#"{"fastMode":false}"#],
                ),
            ] {
                let options = Options {
                    model: "chosen".into(),
                    effort: effort.into(),
                    speed: speed.into(),
                };
                let args = cli_args(provider, resume, &options, false, "prompt");
                assert!(args.windows(2).any(|a| a == ["--model", "chosen"]));
                for value in expected {
                    assert!(args.iter().any(|a| a == value), "{args:?}");
                }
                assert_eq!(args.iter().any(|a| a == "abc"), resume.is_some());
            }
        }
    }
}
