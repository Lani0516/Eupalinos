use super::{git, git_cmd};
use crate::db::{arg, err, Result};
use rusqlite::Connection;
use serde_json::{json, Map, Value};
use std::{
    collections::hash_map::DefaultHasher,
    fs,
    hash::{Hash, Hasher},
    path::Path,
};

pub(crate) fn app_files(path: &str) -> bool {
    path == ".context" || path.starts_with(".context/")
}
fn zero_list(dir: &Path, args: &[&str]) -> Result<Vec<String>> {
    let out = git_cmd(dir)
        .env("GIT_OPTIONAL_LOCKS", "0")
        .args(args)
        .output()
        .map_err(err)?;
    if !out.status.success() {
        return Err(String::from_utf8_lossy(&out.stderr).into_owned());
    }
    let s = std::str::from_utf8(&out.stdout)
        .map_err(|_| "The checkout contains a filename the app cannot display.".to_owned())?;
    Ok(s.split('\0')
        .filter(|s| !s.is_empty())
        .map(str::to_owned)
        .collect())
}
pub(crate) fn root_preview(db: &Connection, key: &str, detail: bool) -> Result<Value> {
    let (path, name, base): (String, String, String) = db
        .query_row(
            "SELECT r.path,p.name,r.base FROM roots r JOIN repos p ON p.id=r.repo WHERE r.id=?",
            [key],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )
        .map_err(err)?;
    let dir = Path::new(&path);
    let raw = zero_list(
        dir,
        &[
            "status",
            "--porcelain=v2",
            "--branch",
            "--no-renames",
            if detail {
                "--untracked-files=all"
            } else {
                "--untracked-files=normal"
            },
            "-z",
        ],
    )?;
    let (mut branch, mut head, mut upstream, mut ahead) =
        (String::new(), String::new(), String::new(), 0u64);
    let mut files = Vec::new();
    for item in &raw {
        if let Some(b) = item.strip_prefix("# branch.head ") {
            if b != "(detached)" {
                branch = b.into();
            }
            continue;
        }
        if let Some(oid) = item.strip_prefix("# branch.oid ") {
            head = oid.into();
            continue;
        }
        if let Some(up) = item.strip_prefix("# branch.upstream ") {
            upstream = up.into();
            continue;
        }
        if let Some(ab) = item.strip_prefix("# branch.ab +") {
            ahead = ab
                .split_whitespace()
                .next()
                .and_then(|s| s.parse().ok())
                .unwrap_or(0);
            continue;
        }
        let parsed = if let Some(path) = item.strip_prefix("? ") {
            Some(("??", path))
        } else if item.starts_with("1 ") {
            let mut parts = item.splitn(9, ' ');
            Some((parts.nth(1).unwrap_or(""), parts.nth(6).unwrap_or("")))
        } else if item.starts_with("u ") {
            let mut parts = item.splitn(11, ' ');
            Some((parts.nth(1).unwrap_or("UU"), parts.nth(8).unwrap_or("")))
        } else {
            None
        };
        if let Some((status, path)) = parsed {
            if !path.is_empty() && !app_files(path) {
                files.push(json!({"status":status,"path":path}));
            }
        }
    }
    if !upstream.is_empty()
        && !git(
            dir,
            &[
                "rev-parse",
                "--symbolic-full-name",
                "--verify",
                "@{upstream}",
            ],
        )
        .is_ok_and(|r| r.starts_with("refs/remotes/"))
    {
        upstream.clear();
        ahead = 0;
    }
    if upstream.is_empty() && !branch.is_empty() {
        let tracking = format!("refs/remotes/origin/{branch}");
        if git(dir, &["show-ref", "--verify", "--quiet", &tracking]).is_ok() {
            upstream = format!("origin/{branch}");
            ahead = git(dir, &["rev-list", "--count", &format!("{tracking}..HEAD")])?
                .trim()
                .parse()
                .map_err(err)?;
        }
    }
    let unpublished = upstream.is_empty() && !branch.is_empty();
    let mut result = json!({"id":key,"name":name,"base":base,"branch":branch,"head":head,"upstream":upstream,"ahead":ahead,"unpublished":unpublished,"changed":files.len(),"local":unpublished||ahead>0||!files.is_empty()});
    if detail {
        let ignored = zero_list(
            dir,
            &[
                "ls-files",
                "--others",
                "--ignored",
                "--exclude-standard",
                "--directory",
                "--no-empty-directory",
                "-z",
            ],
        )?;
        let ignored: Vec<_> = ignored
            .into_iter()
            .filter(|s| !app_files(s.trim_end_matches('/')))
            .collect();
        let mut proof = DefaultHasher::new();
        key.hash(&mut proof);
        raw.hash(&mut proof);
        ignored.hash(&mut proof);
        for f in &files {
            let p = dir.join(f["path"].as_str().unwrap());
            if let Ok(m) = fs::symlink_metadata(&p) {
                m.len().hash(&mut proof);
                m.modified().ok().hash(&mut proof);
            }
        }
        result["token"] = json!(format!("{:016x}", proof.finish()));
        result["files"] = json!(files);
        result["ignored"] = json!(ignored.len());
    }
    Ok(result)
}
pub(crate) fn preview(db: &Connection, space: &str) -> Result<Value> {
    let mut q = db
        .prepare("SELECT id FROM roots WHERE space=? ORDER BY id")
        .map_err(err)?;
    let mut roots = Vec::new();
    let mut stamp = DefaultHasher::new();
    space.hash(&mut stamp);
    for key in q
        .query_map([space], |r| r.get::<_, String>(0))
        .map_err(err)?
    {
        let v = root_preview(db, &key.map_err(err)?, true)?;
        v["token"].as_str().hash(&mut stamp);
        roots.push(v);
    }
    Ok(json!({"roots":roots,"token":format!("{:016x}",stamp.finish())}))
}
pub(crate) fn signals(db: &Connection, v: &Value) -> Result<Value> {
    let ids = v["spaces"].as_array().ok_or("Missing workspace list")?;
    let mut result = Map::new();
    let mut q=db.prepare("SELECT r.id FROM roots r JOIN spaces s ON s.id=r.space WHERE r.space=? AND s.archived=0").map_err(err)?;
    for space in ids.iter().filter_map(Value::as_str) {
        let mut local = false;
        let mut unknown = false;
        for root in q
            .query_map([space], |r| r.get::<_, String>(0))
            .map_err(err)?
        {
            match root_preview(db, &root.map_err(err)?, false) {
                Ok(v) => local |= v["local"] == true,
                Err(_) => unknown = true,
            }
            if local {
                break;
            }
        }
        result.insert(
            space.into(),
            if unknown && !local {
                Value::Null
            } else {
                json!(local)
            },
        );
    }
    Ok(Value::Object(result))
}
pub(crate) fn confirmed(db: &Connection, v: &Value) -> Result<bool> {
    let Some(token) = v["confirmation"].as_str() else {
        return Ok(false);
    };
    if preview(db, arg(v, "space")?)?["token"] != token {
        return Err(
            "The checkout changed. Reopen the close dialog to review its current state.".into(),
        );
    }
    Ok(true)
}
