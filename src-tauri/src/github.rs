//! GitHub integration. Publishing is restricted to the explicitly reviewed PR workflow.
pub(crate) mod import;
mod pr;
use crate::db::{self, arg, err, Result};
use rusqlite::{params, Connection};
use serde_json::{json, Value};
use std::{
    collections::BTreeMap,
    fs,
    io::Read,
    os::unix::fs::PermissionsExt,
    path::{Path, PathBuf},
    process::{Command, Stdio},
    thread,
    time::{Duration, Instant},
};

fn tool(dir: &Path, name: &str) -> Option<PathBuf> {
    #[cfg(feature = "desktop-qa")]
    let dirs = vec![dir.join("fixture-bin")];
    #[cfg(not(feature = "desktop-qa"))]
    let dirs = {
        let _ = dir;
        std::env::split_paths(&crate::agent::search_path()).collect::<Vec<_>>()
    };
    dirs.into_iter().map(|d| d.join(name)).find(|p| {
        p.is_absolute()
            && p.metadata()
                .is_ok_and(|m| m.is_file() && m.permissions().mode() & 0o111 != 0)
    })
}
fn run(mut c: Command, limit: usize) -> Result<Vec<u8>> {
    c.stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .env("GH_PROMPT_DISABLED", "1")
        .env("GH_NO_UPDATE_NOTIFIER", "1")
        .env("GH_PAGER", "cat");
    let mut child = c.spawn().map_err(err)?;
    let pipe = child.stdout.take().unwrap();
    let reader = thread::spawn(move || {
        let mut v = Vec::new();
        pipe.take(limit as u64 + 1).read_to_end(&mut v).map(|_| v)
    });
    let start = Instant::now();
    let status = loop {
        if let Some(s) = child.try_wait().map_err(err)? {
            break s;
        }
        if start.elapsed() > Duration::from_secs(8) {
            let _ = child.kill();
            let _ = child.wait();
            return Err("GitHub request timed out".into());
        }
        thread::sleep(Duration::from_millis(25));
    };
    let b = reader
        .join()
        .map_err(|_| "GitHub response interrupted")?
        .map_err(err)?;
    if !status.success() || b.len() > limit {
        return Err("GitHub CLI could not complete the request".into());
    }
    Ok(b)
}
fn gh(path: &Path, args: &[&str]) -> Result<Value> {
    let mut c = Command::new(path);
    c.args(args);
    serde_json::from_slice(&run(c, 512 * 1024)?).map_err(err)
}
fn valid_name(s: &str) -> bool {
    !s.is_empty()
        && s.len() <= 100
        && !s.starts_with('-')
        && s != "."
        && s != ".."
        && s.bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"._-".contains(&b))
}
fn slug(remote: &str) -> Option<String> {
    let s = remote.trim();
    let tail = [
        "https://github.com/",
        "git@github.com:",
        "ssh://git@github.com/",
        "git://github.com/",
    ]
    .iter()
    .find_map(|p| s.strip_prefix(p))?;
    let (owner, name) = tail.trim_end_matches('/').split_once('/')?;
    let name = name.strip_suffix(".git").unwrap_or(name);
    (valid_name(owner) && valid_name(name)).then(|| format!("{owner}/{name}"))
}
fn origin(path: &str) -> Option<String> {
    let mut c = Command::new("/usr/bin/git");
    c.args(["-C", path, "remote", "get-url", "origin"]);
    slug(std::str::from_utf8(&run(c, 4096).ok()?).ok()?)
}
fn avatar(url: &Value) -> Option<&str> {
    url.as_str()
        .filter(|s| s.starts_with("https://avatars.githubusercontent.com/") && s.len() < 512)
}
fn user(path: &Path, endpoint: &str) -> Result<Value> {
    let v = gh(
        path,
        &[
            "api",
            "--hostname",
            "github.com",
            endpoint,
            "--jq",
            "{login,name,avatar_url}",
        ],
    )?;
    let login = v["login"]
        .as_str()
        .filter(|s| valid_name(s))
        .ok_or("GitHub returned no account")?;
    Ok(json!({"login":login,"name":v["name"],"avatar":avatar(&v["avatar_url"])}))
}
fn cached_owner(db: &Connection, path: &Path, owner: &str) -> Value {
    let sql = "SELECT avatar FROM github_owners WHERE login=? COLLATE NOCASE";
    let fresh: Option<String> = db
        .query_row(
            &format!("{sql} AND checked>unixepoch()-86400"),
            [owner],
            |r| r.get(0),
        )
        .ok();
    if let Some(url) = fresh {
        return json!(url);
    }
    if let Ok(u) = user(path, &format!("users/{owner}")) {
        if let Some(url) = u["avatar"].as_str() {
            let _ = db.execute(
                "INSERT OR REPLACE INTO github_owners VALUES(?,?,unixepoch())",
                params![owner, url],
            );
            return json!(url);
        }
    }
    db.query_row(sql, [owner], |r| r.get::<_, String>(0))
        .map(|s| json!(s))
        .unwrap_or(Value::Null)
}
fn repositories(db: &Connection) -> Result<BTreeMap<String, String>> {
    let mut out = BTreeMap::new();
    for r in db::rows(db, "SELECT id,path FROM repos", [])?
        .as_array()
        .unwrap()
    {
        if let Some(s) = origin(r["path"].as_str().unwrap_or("")) {
            out.insert(r["id"].as_str().unwrap().into(), s);
        }
    }
    Ok(out)
}
fn status(db: &Connection, dir: &Path) -> Result<Value> {
    let exe = tool(dir, "gh");
    let brew = tool(dir, "brew");
    let machine = std::env::var("USER")
        .ok()
        .filter(|s| !s.is_empty())
        .map(|s| format!("{s}’s Mac"))
        .unwrap_or_else(|| "My Mac".into());
    let mut value = json!({"status":"missing","brew":brew.is_some(),"gh":exe,"profile":null,"repos":{},"machine":machine});
    let Some(path) = exe else { return Ok(value) };
    let profile = match user(&path, "user") {
        Ok(p) => p,
        Err(_) => {
            let mut c = Command::new(&path);
            c.args(["auth", "status", "--hostname", "github.com", "--active"]);
            value["status"] = json!(if run(c, 32768).is_ok() {
                "offline"
            } else {
                "unavailable"
            });
            return Ok(value);
        }
    };
    value["status"] = json!("connected");
    value["profile"] = profile.clone();
    let mut avatars = BTreeMap::new();
    for (repo, slug) in repositories(db)? {
        let owner = slug.split('/').next().unwrap();
        let img = if owner.eq_ignore_ascii_case(profile["login"].as_str().unwrap_or("")) {
            profile["avatar"].clone()
        } else {
            avatars
                .entry(owner.to_ascii_lowercase())
                .or_insert_with(|| cached_owner(db, &path, owner))
                .clone()
        };
        value["repos"][repo] = json!({"slug":slug,"owner":owner,"avatar":img});
    }
    Ok(value)
}
fn open_url(url: &str) -> Result<()> {
    #[cfg(feature = "desktop-qa")]
    {
        let _ = url;
        Ok(())
    }
    #[cfg(not(feature = "desktop-qa"))]
    {
        Command::new("/usr/bin/open")
            .arg(url)
            .spawn()
            .map_err(err)?;
        Ok(())
    }
}
pub fn dispatch(db: &Connection, dir: &Path, op: &str, v: &Value) -> Result<Value> {
    match op {
        "github_pr_preview" => pr::preview(db, dir, arg(v, "root")?),
        "github_create_pr" => pr::create(db, dir, v),
        "github_repositories" => import::list(dir, v),
        "github_status" => status(db, dir),
        "github_avatar" => {
            use base64::{engine::general_purpose::STANDARD, Engine};
            let url = arg(v, "url")?.split('?').next().unwrap_or("");
            let id = url
                .strip_prefix("https://avatars.githubusercontent.com/u/")
                .filter(|id| {
                    !id.is_empty() && id.len() < 22 && id.bytes().all(|b| b.is_ascii_digit())
                })
                .ok_or("Unsupported avatar URL")?;
            let cache = dir.join("avatars");
            fs::create_dir_all(&cache).map_err(err)?;
            let file = cache.join(format!("{id}.img"));
            let fresh = file
                .metadata()
                .ok()
                .and_then(|m| m.modified().ok())
                .and_then(|m| m.elapsed().ok())
                .is_some_and(|t| t < Duration::from_secs(604800));
            let mime = |b: &[u8]| {
                if b.starts_with(b"\x89PNG\r\n\x1a\n") {
                    Some("image/png")
                } else if b.starts_with(&[255, 216, 255]) {
                    Some("image/jpeg")
                } else if b.starts_with(b"GIF8") {
                    Some("image/gif")
                } else if b.starts_with(b"RIFF") && b.get(8..12) == Some(b"WEBP") {
                    Some("image/webp")
                } else {
                    None
                }
            };
            if !fresh {
                #[cfg(feature = "desktop-qa")]
                let downloaded: Result<Vec<u8>> = Ok(if id == "101" {
                    include_bytes!("../../tests/assets/user.png").to_vec()
                } else {
                    include_bytes!("../../tests/assets/owner.png").to_vec()
                });
                #[cfg(not(feature = "desktop-qa"))]
                let downloaded = {
                    let mut c = Command::new("/usr/bin/curl");
                    c.args([
                        "-q",
                        "--fail",
                        "--silent",
                        "--proto",
                        "=https",
                        "--max-time",
                        "5",
                        "--max-filesize",
                        "524288",
                        &format!("{url}?s=64"),
                    ]);
                    run(c, 524288)
                };
                if let Ok(b) = downloaded {
                    if mime(&b).is_some() {
                        use std::io::Write;
                        let mut t = tempfile::NamedTempFile::new_in(&cache).map_err(err)?;
                        t.write_all(&b).map_err(err)?;
                        t.persist(&file).map_err(err)?;
                    }
                }
            }
            let b = fs::read(file).map_err(err)?;
            let kind = mime(&b).ok_or("Unsupported avatar")?;
            Ok(json!(format!("data:{kind};base64,{}", STANDARD.encode(b))))
        }
        "github_setup" => {
            let kind = arg(v, "kind")?;
            let (bin, args) = match kind {
                "install" => (
                    tool(dir, "brew").ok_or("Homebrew is not installed")?,
                    "install gh",
                ),
                "login" => (
                    tool(dir, "gh").ok_or("GitHub CLI is not installed")?,
                    "auth login --hostname github.com --web --skip-ssh-key",
                ),
                "download" => {
                    open_url("https://cli.github.com/")?;
                    return Ok(Value::Null);
                }
                _ => return Err("Unknown setup action".into()),
            };
            let script = dir.join("GitHub Setup.command");
            let quoted = bin.to_string_lossy().replace('\'', "'\"'\"'");
            let contents = format!("#!/bin/sh\nexec '{quoted}' {args}\n");
            let mut tmp = tempfile::NamedTempFile::new_in(dir).map_err(err)?;
            std::io::Write::write_all(&mut tmp, contents.as_bytes()).map_err(err)?;
            fs::set_permissions(tmp.path(), fs::Permissions::from_mode(0o700)).map_err(err)?;
            tmp.persist(&script).map_err(err)?;
            #[cfg(not(feature = "desktop-qa"))]
            Command::new("/usr/bin/open")
                .args(["-a", "Terminal"])
                .arg(&script)
                .spawn()
                .map_err(err)?;
            Ok(Value::Null)
        }
        "github_items" | "github_open" => {
            let repo = arg(v, "repo")?;
            let path: String = db
                .query_row("SELECT path FROM repos WHERE id=?", [repo], |r| r.get(0))
                .map_err(err)?;
            let slug = origin(&path).ok_or("Configure a github.com origin for this repository")?;
            let kind = arg(v, "kind")?;
            if !["issue", "pr"].contains(&kind) {
                return Err("Unknown GitHub item".into());
            }
            if op == "github_open" {
                let section = if kind == "issue" { "issues" } else { "pull" };
                let url = if let Some(n) = v["number"].as_u64() {
                    format!("https://github.com/{slug}/{section}/{n}")
                } else {
                    format!(
                        "https://github.com/{slug}/{}",
                        if kind == "issue" { "issues" } else { "pulls" }
                    )
                };
                open_url(&url)?;
                return Ok(Value::Null);
            }
            let exe = tool(dir, "gh").ok_or("GitHub CLI is not installed")?;
            gh(
                &exe,
                &[
                    kind,
                    "list",
                    "--repo",
                    &format!("github.com/{slug}"),
                    "--state",
                    "open",
                    "--limit",
                    "30",
                    "--json",
                    "number,title,updatedAt",
                ],
            )
        }
        _ => Err("Unknown GitHub operation".into()),
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn owners_come_from_github_remotes() {
        assert_eq!(
            slug("git@github.com:Other-org/Thing.git").as_deref(),
            Some("Other-org/Thing")
        );
        assert_eq!(
            slug("https://github.com/me/project").as_deref(),
            Some("me/project")
        );
        for bad in [
            "https://github.com.example/x/y",
            "https://example.com/me/tool",
            "https://github.com/../path",
            "file:///a/b",
            "https://github.com/me/a/b",
        ] {
            assert!(slug(bad).is_none())
        }
    }
}
