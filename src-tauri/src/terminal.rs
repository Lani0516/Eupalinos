use crate::{
    agent,
    db::{self, arg, err, Result},
};
use base64::{engine::general_purpose::STANDARD, Engine};
use portable_pty::{native_pty_system, ChildKiller, CommandBuilder, MasterPty, PtySize};
use rusqlite::Connection;
use serde_json::{json, Value};
use std::{
    collections::{HashMap, VecDeque},
    io::{Read, Write},
    sync::{Arc, Mutex},
    thread,
};
use tauri::{AppHandle, Emitter};

const CAP: usize = 256 * 1024;
#[derive(Default)]
struct Buffer {
    bytes: VecDeque<u8>,
    end: u64,
    announced: bool,
    exit: Option<u32>,
}
impl Buffer {
    fn append(&mut self, b: &[u8]) -> bool {
        self.bytes.extend(b);
        let excess = self.bytes.len().saturating_sub(CAP);
        self.bytes.drain(..excess);
        self.end += b.len() as u64;
        let wake = !self.announced;
        self.announced = true;
        wake
    }
    fn read(&mut self, offset: u64) -> Value {
        let first = self.end - self.bytes.len() as u64;
        let skip = offset.saturating_sub(first).min(self.bytes.len() as u64);
        let data = self
            .bytes
            .iter()
            .skip(skip as usize)
            .copied()
            .collect::<Vec<_>>();
        self.announced = false;
        json!({"data":STANDARD.encode(data),"end":self.end,"lost":offset<first,"exit":self.exit})
    }
}
struct Term {
    key: String,
    root: String,
    name: String,
    role: Role,
    pty: Box<dyn MasterPty + Send>,
    writer: Arc<Mutex<Box<dyn Write + Send>>>,
    killer: Box<dyn ChildKiller + Send + Sync>,
    buffer: Arc<Mutex<Buffer>>,
}
enum Role {
    Session,
    Picker(String),
    Transport,
}
impl Drop for Term {
    fn drop(&mut self) {
        if self.buffer.lock().unwrap().exit.is_none() {
            if let Some(pg) = self.pty.process_group_leader().filter(|p| *p > 1) {
                unsafe { libc::kill(-pg, libc::SIGHUP) };
            }
            let _ = self.killer.kill();
        }
    }
}
#[derive(Default)]
pub struct Terminals(Mutex<HashMap<String, Term>>);
fn size(v: &Value) -> PtySize {
    PtySize {
        cols: v["cols"].as_u64().unwrap_or(80).clamp(2, 600) as u16,
        rows: v["rows"].as_u64().unwrap_or(24).clamp(2, 300) as u16,
        pixel_width: 0,
        pixel_height: 0,
    }
}

fn remove_inherited_npm_prefix(cmd: &mut CommandBuilder) {
    // npm lifecycle scripts export their install prefix. nvm checks every casing.
    let keys: Vec<_> = cmd
        .iter_full_env_as_str()
        .filter(|(name, _)| name.eq_ignore_ascii_case("npm_config_prefix"))
        .map(|(name, _)| name.to_owned())
        .collect();
    for key in keys {
        cmd.env_remove(key);
    }
}

impl Terminals {
    pub fn picker(&self, key: &str) -> Result<(String, Option<u32>)> {
        let terms = self.0.lock().unwrap();
        let term = terms.get(key).ok_or("SSH connection closed")?;
        match &term.role {
            Role::Picker(host) => Ok((host.clone(), term.buffer.lock().unwrap().exit)),
            _ => Err("SSH folder picker is closed".into()),
        }
    }
    pub fn finish_picker(&self, key: &str, save: impl FnOnce() -> Result<Value>) -> Result<Value> {
        let mut terms = self.0.lock().unwrap();
        let term = terms.get_mut(key).ok_or("SSH connection closed")?;
        if !matches!(term.role, Role::Picker(_)) || term.buffer.lock().unwrap().exit.is_some() {
            return Err("SSH folder picker is closed".into());
        }
        let result = save()?;
        term.role = Role::Transport;
        Self::release_transport(&mut terms, key);
        Ok(result)
    }
    // The picker master outlives authentication so the project shell can reuse it.
    // Its last shell closing (including a typed 'exit') releases the connection.
    fn release_transport(terms: &mut HashMap<String, Term>, root: &str) {
        if terms
            .get(root)
            .is_some_and(|t| matches!(t.role, Role::Transport))
            && !terms.values().any(|t| {
                t.root == root
                    && matches!(t.role, Role::Session)
                    && t.buffer.lock().unwrap().exit.is_none()
            })
        {
            terms.remove(root);
        }
    }
    pub fn shutdown(&self) {
        self.0.lock().unwrap().clear()
    }
    pub fn close_running_roots(&self, roots: &[String]) {
        self.0
            .lock()
            .unwrap()
            .retain(|_, t| !roots.contains(&t.root) || t.buffer.lock().unwrap().exit.is_some());
    }
    pub fn new_terminal(
        self: &Arc<Self>,
        app: &AppHandle,
        db: &Connection,
        sockets: &std::path::Path,
        v: &Value,
    ) -> Result<Value> {
        let kind = arg(v, "kind")?;
        let picker = kind == "project-picker";
        let root_id = if picker {
            db::id()
        } else {
            arg(v, "root")?.to_owned()
        };
        let root = root_id.as_str();
        let shell = std::env::var("SHELL")
            .ok()
            .filter(|s| std::path::Path::new(s).is_absolute())
            .unwrap_or_else(|| "/bin/zsh".into());
        let (mut cmd, name) = match kind {
            "remote" => crate::remote::terminal(db, sockets, root)?,
            "project-picker" => {
                let host = arg(v, "host")?;
                (
                    crate::remote::ssh(db, sockets, root, host, None)?,
                    format!("SSH · {host}"),
                )
            }
            "shell" => {
                let mut c = CommandBuilder::new(&shell);
                c.arg("-l");
                (c, "Terminal".into())
            }
            "ssh" => {
                let host = arg(v, "host")?;
                if !crate::remote::is_host(host) {
                    return Err("Enter an OpenSSH host alias or user@host".into());
                }
                let mut c = CommandBuilder::new("/usr/bin/ssh");
                c.args(crate::remote::config_args(db)?);
                c.args(["-t", "--", host]);
                (c, format!("SSH · {host}"))
            }
            "action" | "setup" | "archive" => {
                let sql = if kind == "action" {
                    "SELECT action FROM repos JOIN roots ON repos.id=roots.repo WHERE roots.id=?"
                } else if kind == "archive" {
                    "SELECT coalesce((SELECT value FROM repo_prefs WHERE repo=roots.repo AND key='archive_script'),'') FROM roots WHERE id=?"
                } else {
                    "SELECT setup FROM repos JOIN roots ON repos.id=roots.repo WHERE roots.id=?"
                };
                let script: String = db.query_row(sql, [root], |r| r.get(0)).map_err(err)?;
                if script.trim().is_empty() {
                    return Err("Configure the repository command in Settings first".into());
                }
                let mut c = CommandBuilder::new("/bin/zsh");
                c.args(["-lc", &script]);
                (
                    c,
                    match kind {
                        "action" => "Run",
                        "archive" => "Archive",
                        _ => "Setup",
                    }
                    .into(),
                )
            }
            "agent" => {
                let p = arg(v, "provider")?;
                (
                    CommandBuilder::new(agent::executable(db, p)?),
                    format!("{} CLI", p),
                )
            }
            _ => return Err("Unknown terminal mode".into()),
        };
        if kind != "remote" && !picker {
            let path = db::root(db, root)?;
            cmd.cwd(&path);
            cmd.env("PATH", agent::search_path());
            cmd.env("TERM", "xterm-256color");
            cmd.env("COLORTERM", "truecolor");
            cmd.env_remove("CLAUDECODE");
            if matches!(kind, "shell" | "action" | "setup" | "archive") {
                remove_inherited_npm_prefix(&mut cmd);
            }
            for (k, v) in db::workspace_environment(db, root)? {
                cmd.env(k, v);
            }
        }
        cmd.env("TERM", "xterm-256color");
        let mut terms = self.0.lock().unwrap();
        if kind == "shell" && v["reuse"] == true {
            if let Some(t) = terms.values().find(|t| {
                t.root == root && t.name == name && t.buffer.lock().unwrap().exit.is_none()
            }) {
                return Ok(json!({"id":t.key,"root":root,"name":name}));
            }
        }
        let lease = if kind == "action" {
            Some(nac_tools::lock_run_action(db, root).map_err(err)?)
        } else {
            None
        };
        if terms.len() + usize::from(picker) >= 32 {
            return Err("Close an unused terminal before opening another".into());
        }
        let pair = native_pty_system().openpty(size(v)).map_err(err)?;
        let mut reader = pair.master.try_clone_reader().map_err(err)?;
        let writer = pair.master.take_writer().map_err(err)?;
        let mut child = pair.slave.spawn_command(cmd).map_err(err)?;
        drop(pair.slave);
        let key = if picker { root.to_owned() } else { db::id() };
        let buffer = Arc::new(Mutex::new(Buffer::default()));
        terms.insert(
            key.clone(),
            Term {
                key: key.clone(),
                root: root.into(),
                name: name.clone(),
                role: if picker {
                    Role::Picker(arg(v, "host")?.into())
                } else {
                    Role::Session
                },
                pty: pair.master,
                writer: Arc::new(Mutex::new(writer)),
                killer: child.clone_killer(),
                buffer: buffer.clone(),
            },
        );
        drop(terms);
        let token = key.clone();
        let handle = app.clone();
        let manager = Arc::downgrade(self);
        let session_root = (kind == "remote").then(|| root.to_owned());
        thread::spawn(move || {
            let mut b = [0u8; 16384];
            while let Ok(n) = reader.read(&mut b) {
                if n == 0 {
                    break;
                }
                if buffer.lock().unwrap().append(&b[..n]) {
                    let _ = handle.emit("term-ready", &token);
                }
            }
            let exit = child.wait().map(|s| s.exit_code()).unwrap_or(1);
            drop(lease);
            buffer.lock().unwrap().exit = Some(exit);
            if let (Some(root), Some(manager)) = (session_root, manager.upgrade()) {
                Self::release_transport(&mut manager.0.lock().unwrap(), &root);
            }
            let _ = handle.emit("term-ready", token);
        });
        Ok(json!({"id":key,"root":root,"name":name}))
    }
    pub fn live(&self, op: &str, v: &Value) -> Result<Value> {
        if op == "term_list" {
            return Ok(json!(self.0.lock().unwrap().values().filter(|t| matches!(t.role, Role::Session)).map(|t|json!({"id":t.key,"root":t.root,"name":t.name,"exit":t.buffer.lock().unwrap().exit})).collect::<Vec<_>>()));
        }
        let key = arg(v, "id")?;
        let mut terms = self.0.lock().unwrap();
        if op == "term_cancel_picker" {
            if terms
                .get(key)
                .is_some_and(|t| matches!(t.role, Role::Picker(_)))
            {
                terms.remove(key);
            }
            return Ok(Value::Null);
        }
        if op == "term_close" {
            if let Some(term) = terms.remove(key) {
                Self::release_transport(&mut terms, &term.root);
            }
            return Ok(Value::Null);
        }
        let term = terms.get_mut(key).ok_or("Terminal is closed")?;
        match op {
            "term_read" => Ok(term
                .buffer
                .lock()
                .unwrap()
                .read(v["offset"].as_u64().unwrap_or(0))),
            "term_input" => {
                let b = v["text"].as_str().ok_or("Missing terminal input")?;
                if b.len() > 1024 * 1024 {
                    return Err("Paste is too large".into());
                }
                let writer = term.writer.clone();
                drop(terms);
                writer
                    .lock()
                    .unwrap()
                    .write_all(b.as_bytes())
                    .map_err(err)?;
                Ok(Value::Null)
            }
            "term_resize" => {
                term.pty.resize(size(v)).map_err(err)?;
                Ok(Value::Null)
            }
            _ => Err("Unknown terminal action".into()),
        }
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn login_shell_drops_the_launchers_prefix_and_keeps_other_npm_settings() {
        let mut cmd = CommandBuilder::new("/bin/zsh");
        for key in [
            "npm_config_prefix",
            "NPM_CONFIG_PREFIX",
            "npm_CONFIG_PREFIX",
        ] {
            cmd.env(key, "/opt/homebrew");
        }
        cmd.env("npm_config_cache", "/tmp/npm-cache");
        remove_inherited_npm_prefix(&mut cmd);
        assert!(!cmd
            .iter_full_env_as_str()
            .any(|(key, _)| key.eq_ignore_ascii_case("npm_config_prefix")));
        assert_eq!(
            cmd.get_env("npm_config_cache"),
            Some(std::ffi::OsStr::new("/tmp/npm-cache"))
        );
    }

    #[test]
    fn ring_is_bounded_and_reports_loss() {
        let mut b = Buffer::default();
        assert!(b.append(&vec![1; CAP]));
        assert!(!b.append(b"x"));
        let v = b.read(CAP as u64);
        assert_eq!(v["data"], STANDARD.encode("x"));
        assert_eq!(v["lost"], false);
        assert_eq!(b.read(0)["lost"], true);
    }
    #[test]
    fn ssh_passes_one_destination() {
        assert!(crate::remote::is_host("dev@build-1"));
        assert!(!crate::remote::is_host("-oProxyCommand=id"));
        assert!(!crate::remote::is_host("a b"));
        assert!(!crate::remote::is_host("a;id"));
    }
}
