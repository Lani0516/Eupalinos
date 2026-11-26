use crate::db::{self, arg, err, Result};
use portable_pty::CommandBuilder;
use rusqlite::{params, Connection};
use serde_json::{json, Value};
use std::{
    fs,
    io::Read,
    os::unix::fs::PermissionsExt,
    path::{Path, PathBuf},
    process::{Command, Stdio},
    thread,
    time::{Duration, Instant},
};

pub struct Sockets(tempfile::TempDir);
impl Sockets {
    pub fn new() -> Result<Self> {
        let dir = tempfile::Builder::new()
            .prefix("cpro-")
            .tempdir_in("/tmp")
            .map_err(err)?;
        fs::set_permissions(dir.path(), fs::Permissions::from_mode(0o700)).map_err(err)?;
        Ok(Self(dir))
    }
    pub fn path(&self) -> &Path {
        self.0.path()
    }
}
fn host_ok(s: &str) -> bool {
    !s.is_empty()
        && s.len() < 256
        && !s.starts_with('-')
        && s.bytes()
            .all(|c| c.is_ascii_alphanumeric() || b"._-@:%[]".contains(&c))
}
fn quote(s: &str) -> String {
    format!("'{}'", s.replace('\'', "'\"'\"'"))
}
fn command(script: &str, args: &[&str]) -> String {
    let mut cmd = format!("exec /bin/sh -c {} conductor-pro", quote(script));
    for arg in args {
        cmd.push(' ');
        cmd.push_str(&quote(arg));
    }
    cmd
}
pub fn config_args(db: &Connection) -> Result<Vec<String>> {
    Ok(match crate::ssh_config::custom_file(db)? {
        Some(path) => vec!["-F".into(), path.to_string_lossy().into_owned()],
        None => Vec::new(),
    })
}
pub fn is_host(s: &str) -> bool {
    host_ok(s)
}
fn info(db: &Connection, key: &str) -> Result<(String, String)> {
    db.query_row(
        "SELECT host,path FROM remote_roots WHERE id=?",
        [key],
        |r| Ok((r.get(0)?, r.get(1)?)),
    )
    .map_err(err)
}
fn socket(dir: &Path, key: &str) -> Result<PathBuf> {
    if uuid::Uuid::parse_str(key).is_err() {
        return Err("Invalid SSH project ID".into());
    }
    Ok(dir.join(key))
}
pub fn terminal(db: &Connection, sockets: &Path, key: &str) -> Result<(CommandBuilder, String)> {
    let (host, path) = info(db, key)?;
    Ok((
        ssh(db, sockets, key, &host, Some(&path))?,
        format!("SSH · {host}"),
    ))
}
pub fn ssh(
    db: &Connection,
    sockets: &Path,
    key: &str,
    host: &str,
    path: Option<&str>,
) -> Result<CommandBuilder> {
    if !host_ok(host) {
        return Err("Enter a valid OpenSSH destination or host alias".into());
    }
    let mut c = CommandBuilder::new("/usr/bin/ssh");
    c.args(config_args(db)?);
    c.arg("-S");
    c.arg(socket(sockets, key)?);
    c.args([
        "-o",
        if path.is_some() {
            "ControlMaster=auto"
        } else {
            "ControlMaster=yes"
        },
        "-o",
        "ControlPersist=no",
        "-o",
        "ForkAfterAuthentication=no",
        "-o",
        "RemoteCommand=none",
        "-o",
        "ConnectTimeout=12",
        "-o",
        "ServerAliveInterval=15",
    ]);
    if let Some(path) = path {
        c.args(["-tt", "--", host]);
        c.arg(command(
            r#"cd "$1" || exit 72; exec "${SHELL:-/bin/sh}" -i"#,
            &[path],
        ));
    } else {
        // The local PTY still accepts OpenSSH's host-key, password and MFA prompts.
        c.args(["-N", "-T", "--", host]);
    }
    Ok(c)
}
const LIST: &str = r#"
cd "$1" || exit 72
base=$(pwd -P) || exit 72
cd "./$2" || exit 72
case "$(pwd -P)/" in "${base%/}/"*) ;; *) exit 73 ;; esac
n=0
for f in ./* ./.[!.]* ./..?*; do
    [ -e "$f" ] || [ -L "$f" ] || continue
    [ "$f" = "./.git" ] && continue
    n=$((n+1)); [ "$n" -le "$3" ] && continue
    if [ "$n" -gt $(($3+500)) ]; then printf 'more\000.\000'; break; fi
    if [ -L "$f" ]; then kind=link; elif [ -d "$f" ]; then kind=dir; elif [ -f "$f" ]; then kind=file; else continue; fi
    printf '%s\000%s\000' "$kind" "${f#./}"
done"#;
const READ: &str = r#"
cd "$1" || exit 72
base=$(pwd -P) || exit 72
cd "./$2" || exit 72
case "$(pwd -P)/" in "${base%/}/"*) ;; *) exit 73 ;; esac
[ -f "./$3" ] && [ ! -L "./$3" ] || exit 74
dd if="./$3" bs=65536 count=5 2>/dev/null"#;
const STATUS: &str = r#"cd "$1" || exit 72
git rev-parse --is-inside-work-tree >/dev/null 2>&1 || exit 75
[ -z "$(git rev-parse --show-prefix)" ] || exit 75
exec git --no-pager --literal-pathspecs status --porcelain=v1 -z --no-renames -uall"#;
const DIFF: &str = r#"cd "$1" || exit 72
exec git --no-pager --literal-pathspecs diff --no-color --no-ext-diff --no-textconv --no-renames HEAD -- "$2" "#;
const PICK_FOLDER: &str = r#"
CDPATH=
cd -P "${1:-$HOME}" && [ -r . ] && [ -x . ] || exit 76
if [ "$2" = mkdir ]; then
    mkdir "./$3" || exit 77
    cd -P "./$3" || exit 76
fi
printf '%s\000' "$PWD"
[ "$2" = check ] && exit 0
skip=$4
if [ "$5" = hidden ]; then set -- ./* ./.[!.]* ./..?*; else set -- ./*; fi
n=0
for folder do
    [ -d "$folder" ] || continue
    n=$((n+1))
    [ "$n" -le "$skip" ] && continue
    if [ "$n" -gt $((skip+200)) ]; then printf '\000'; break; fi
    printf '%s\000' "${folder#./}"
done
exit 0"#;
fn relative(s: &str) -> Result<&str> {
    if s.starts_with('/')
        || s.split('/').any(|x| x == ".." || x == ".git" || x == ".")
        || s.chars().any(char::is_control)
    {
        return Err("Invalid remote path".into());
    }
    Ok(s)
}
// The interactive terminal establishes trust. Inspector reads use that master only.
// ProxyCommand=false makes fallback to a new network connection fail closed.
fn request(
    db: &Connection,
    dir: &Path,
    key: &str,
    host: &str,
    cmd: String,
    max: usize,
) -> Result<(Vec<u8>, bool)> {
    let socket = socket(dir, key)?;
    if !socket.exists() {
        return Err("Waiting for the SSH terminal to connect".into());
    }
    let mut child = Command::new("/usr/bin/ssh")
        .args(config_args(db)?)
        .arg("-S")
        .arg(&socket)
        .args([
            "-o",
            "ControlMaster=no",
            "-o",
            "ProxyCommand=/usr/bin/false",
            "-o",
            "BatchMode=yes",
            "-o",
            "RemoteCommand=none",
            "-T",
            "--",
            host,
        ])
        .arg(cmd)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(err)?;
    let out = child.stdout.take().unwrap();
    let stderr = child.stderr.take().unwrap();
    let read = thread::spawn(move || {
        let mut bytes = Vec::new();
        out.take((max + 1) as u64)
            .read_to_end(&mut bytes)
            .map(|_| bytes)
    });
    let errors = thread::spawn(move || {
        let mut b = Vec::new();
        let _ = stderr.take(8192).read_to_end(&mut b);
        String::from_utf8_lossy(&b).trim().to_owned()
    });
    let start = Instant::now();
    let status = loop {
        if let Some(code) = child.try_wait().map_err(err)? {
            break code;
        }
        if start.elapsed() > Duration::from_secs(12) {
            let _ = child.kill();
            let _ = child.wait();
            return Err("Remote file request timed out".into());
        }
        thread::sleep(Duration::from_millis(18));
    };
    let mut bytes = read
        .join()
        .map_err(|_| "SSH response interrupted")?
        .map_err(err)?;
    let cut = bytes.len() > max;
    bytes.truncate(max);
    let diagnostic = errors.join().unwrap_or_default();
    if !status.success() && !cut {
        return Err(match status.code() {
            Some(75) => {
                "Changes are available when the selected directory is a Git repository root".into()
            }
            Some(72..=74) => "Remote path is unavailable or leaves the project".into(),
            Some(76) => "Cannot open this folder. Check its path and permissions.".into(),
            Some(77) if diagnostic.is_empty() => "Could not create the folder".into(),
            _ if !diagnostic.is_empty() => diagnostic,
            _ => format!("OpenSSH exited with {status}"),
        });
    }
    Ok((bytes, cut))
}
fn save_project(
    tx: &rusqlite::Transaction,
    key: &str,
    host: &str,
    path: &str,
    name: &str,
    edit: Option<&str>,
) -> Result<Value> {
    if !host_ok(host) {
        return Err("Enter a valid OpenSSH destination or host alias".into());
    }
    if !path.starts_with('/') || path.chars().any(char::is_control) {
        return Err("Enter an absolute path on the remote computer".into());
    }
    let space = if let Some(old) = edit {
        let space: String = tx
            .query_row("SELECT space FROM remote_roots WHERE id=?", [old], |r| {
                r.get(0)
            })
            .map_err(err)?;
        tx.execute("UPDATE spaces SET name=? WHERE id=?", params![name, space])
            .map_err(err)?;
        // A changed destination must never reuse the old master's socket.
        tx.execute(
            "UPDATE remote_roots SET id=?,host=?,path=? WHERE id=?",
            params![key, host, path, old],
        )
        .map_err(err)?;
        space
    } else {
        let space = db::id();
        tx.execute(
            "INSERT INTO spaces(id,name) VALUES(?,?)",
            params![space, name],
        )
        .map_err(err)?;
        tx.execute(
            "INSERT INTO remote_roots(id,space,host,path) VALUES(?,?,?,?)",
            params![key, space, host, path],
        )
        .map_err(err)?;
        space
    };
    Ok(json!({"space":space,"root":key}))
}

pub fn picker(
    db: &mut Connection,
    dir: &Path,
    app: &tauri::AppHandle,
    terms: &std::sync::Arc<crate::terminal::Terminals>,
    op: &str,
    v: &Value,
) -> Result<Value> {
    let key = arg(v, "root")?;
    let (host, exit) = terms.picker(key)?;
    if op == "remote_picker_status" {
        return Ok(json!({"connected":exit.is_none() && socket(dir,key)?.exists(),"exit":exit}));
    }
    let verb = match op {
        "remote_picker_list" => "list",
        "remote_picker_mkdir" => "mkdir",
        "remote_picker_use" => "check",
        _ => return Err("Unknown folder picker action".into()),
    };
    let path = v["path"].as_str().unwrap_or("");
    let home = path.is_empty() && verb == "list";
    if !(home || path.starts_with('/')) || path.chars().any(char::is_control) {
        return Err("Enter an absolute path on the remote computer".into());
    }
    let folder = if verb == "mkdir" {
        arg(v, "folder")?
    } else {
        ""
    };
    if matches!(folder, "." | "..") || folder.contains('/') || folder.chars().any(char::is_control)
    {
        return Err("Enter a single folder name".into());
    }
    let offset = v["offset"].as_u64().unwrap_or(0).min(u32::MAX as u64);
    let visibility = if v["hidden"] == true { "hidden" } else { "" };
    let (bytes, cut) = request(
        db,
        dir,
        key,
        &host,
        command(
            PICK_FOLDER,
            &[path, verb, folder, &offset.to_string(), visibility],
        ),
        256 * 1024,
    )?;
    let mut fields = bytes
        .strip_suffix(&[0])
        .filter(|_| !cut)
        .ok_or("Incomplete remote directory listing")?
        .split(|b| *b == 0);
    let current = std::str::from_utf8(fields.next().unwrap_or_default()).map_err(err)?;
    if !current.starts_with('/') || current.chars().any(char::is_control) {
        return Err("Invalid remote working directory".into());
    }
    if verb == "check" {
        let name = arg(v, "name")?.trim();
        let tx = db.transaction().map_err(err)?;
        let project = save_project(&tx, key, &host, current, name, None)?;
        // Start the shell over the authenticated picker connection before publishing
        // the workspace. A failed PTY allocation leaves the picker available.
        let shell = terms.new_terminal(app, &tx, dir, &json!({"kind":"remote","root":key}))?;
        let saved = terms.finish_picker(key, || {
            tx.commit().map_err(err)?;
            Ok(project)
        });
        if saved.is_err() {
            terms.live("term_close", &shell)?;
        }
        return saved;
    }
    let mut folders = Vec::new();
    let mut next = None;
    for field in fields {
        if field.is_empty() {
            next = Some(offset + 200);
            break;
        }
        if let Ok(name) = std::str::from_utf8(field) {
            if !name.chars().any(char::is_control) {
                folders.push(name);
            }
        }
    }
    Ok(json!({"path":current,"folders":folders,"next":next}))
}

pub fn dispatch(db: &mut Connection, dir: &Path, op: &str, v: &Value) -> Result<Value> {
    if matches!(op, "remote_add" | "remote_edit") {
        let old = if op == "remote_edit" {
            Some(arg(v, "root")?)
        } else {
            None
        };
        let tx = db.transaction().map_err(err)?;
        let project = save_project(
            &tx,
            &db::id(),
            arg(v, "host")?.trim(),
            arg(v, "path")?,
            arg(v, "name")?,
            old,
        )?;
        tx.commit().map_err(err)?;
        return Ok(project);
    }
    let key = arg(v, "root")?;
    let (host, base) = info(db, key)?;
    let rel = relative(v["path"].as_str().unwrap_or(""))?;
    match op {
        "remote_connected" => Ok(json!(socket(dir, key)?.exists())),
        "remote_list" => {
            let skip = v["offset"].as_u64().unwrap_or(0).min(1_000_000).to_string();
            let (b, cut) = request(
                db,
                dir,
                key,
                &host,
                command(LIST, &[&base, rel, &skip]),
                256 * 1024,
            )?;
            let mut entries = Vec::new();
            let mut more = cut;
            for pair in b.split(|b| *b == 0).collect::<Vec<_>>().chunks_exact(2) {
                let kind = String::from_utf8_lossy(pair[0]);
                if kind == "more" {
                    more = true;
                    break;
                }
                if let Ok(name) = std::str::from_utf8(pair[1]) {
                    entries.push(json!({"name":name,"kind":kind}))
                }
            }
            entries.sort_by_key(|v| {
                (
                    v["kind"] != "dir",
                    v["name"].as_str().unwrap_or("").to_lowercase(),
                )
            });
            Ok(json!({"items":entries,"more":more}))
        }
        "remote_file" => {
            let (parent, name) = rel.rsplit_once('/').unwrap_or(("", rel));
            let (b, cut) = request(
                db,
                dir,
                key,
                &host,
                command(READ, &[&base, parent, name]),
                256 * 1024,
            )?;
            let bin = b.contains(&0) || std::str::from_utf8(&b).is_err() && !cut;
            Ok(
                json!({"text":if bin{String::new()}else{String::from_utf8_lossy(&b).into_owned()},"binary":bin,"truncated":cut}),
            )
        }
        "remote_status" => {
            let (b, cut) = request(db, dir, key, &host, command(STATUS, &[&base]), 256 * 1024)?;
            Ok(
                json!({"items":b.split(|c|*c==0).filter(|s|s.len()>3).take(1500).map(|s|json!({"status":String::from_utf8_lossy(&s[..2]),"path":String::from_utf8_lossy(&s[3..])})).collect::<Vec<_>>(),"truncated":cut}),
            )
        }
        "remote_diff" => {
            let (b, cut) = request(
                db,
                dir,
                key,
                &host,
                command(DIFF, &[&base, rel]),
                256 * 1024,
            )?;
            Ok(json!({"text":String::from_utf8_lossy(&b),"truncated":cut}))
        }
        _ => Err("Unknown remote project action".into()),
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn picker_pages_directories_and_can_create_a_literal_child() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().to_str().unwrap();
        for n in 0..201 {
            fs::create_dir(dir.path().join(format!("folder-{n:03}"))).unwrap();
        }
        fs::write(dir.path().join("file"), "").unwrap();
        fs::create_dir(dir.path().join(".hidden")).unwrap();
        let run = |action, name, offset, hidden| {
            Command::new("/bin/sh")
                .args([
                    "-c",
                    &command(PICK_FOLDER, &[path, action, name, offset, hidden]),
                ])
                .output()
                .unwrap()
        };
        let first = run("list", "", "0", "");
        assert!(first.status.success());
        let first: Vec<_> = first
            .stdout
            .strip_suffix(&[0])
            .unwrap()
            .split(|b| *b == 0)
            .collect();
        assert_eq!(first.len(), 202); // path, 200 names, and the continuation marker
        assert_eq!(
            (first[1], first[200], first[201]),
            (&b"folder-000"[..], &b"folder-199"[..], &b""[..])
        );
        let last = run("list", "", "200", "hidden");
        assert!(last.stdout.ends_with(b"\0folder-200\0.hidden\0"));
        let name = "Lani's project";
        let made = run("mkdir", name, "0", "");
        assert!(made.status.success() && dir.path().join(name).is_dir());
        assert!(made.stdout.ends_with(b"/Lani's project\0"));
        assert_eq!(run("mkdir", name, "0", "").status.code(), Some(77));
    }

    #[test]
    fn project_path_arguments_are_literal() {
        let sample = "a folder/Lani's project";
        let cmd = command("printf %s \"$1\"", &[sample]);
        assert_eq!(
            Command::new("/bin/sh")
                .args(["-c", &cmd])
                .output()
                .unwrap()
                .stdout,
            sample.as_bytes()
        );
        assert!(relative("../outside").is_err());
        assert!(relative("src/.git/config").is_err());
    }
}
