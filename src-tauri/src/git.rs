pub(crate) mod archive;
mod branch_rules;
pub(crate) mod close;
mod naming;
pub(crate) mod storage;
pub(crate) use naming::{finish_names, naming_request};

use crate::db::{arg, err, id, root, rows, Result};
use rusqlite::{params, Connection};
use serde_json::{json, Value};
use std::{
    collections::HashSet,
    fs,
    io::{Read, Write},
    path::{Component, Path, PathBuf},
    process::{Command, Stdio},
};

const PREVIEW: u64 = 256 * 1024;
pub(crate) fn git_cmd(dir: &Path) -> Command {
    let mut c = Command::new("/usr/bin/git");
    c.current_dir(dir)
        .args(["--no-pager", "--literal-pathspecs"])
        .env("GIT_TERMINAL_PROMPT", "0");
    c
}
fn output(mut c: Command) -> Result<String> {
    let out = c.output().map_err(err)?;
    if !out.status.success() {
        return Err(String::from_utf8_lossy(&out.stderr).trim().to_string());
    }
    Ok(String::from_utf8_lossy(&out.stdout).into_owned())
}
pub(crate) fn git(dir: &Path, args: &[&str]) -> Result<String> {
    let mut c = git_cmd(dir);
    c.args(args);
    output(c)
}
// Stop the producer when a diff or file list exceeds its display budget.
fn preview(dir: &Path, args: &[&str], cap: usize) -> Result<(Vec<u8>, bool)> {
    let mut c = git_cmd(dir);
    let mut child = c
        .args(args)
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .map_err(err)?;
    let mut bytes = Vec::new();
    let read = child
        .stdout
        .take()
        .unwrap()
        .take(cap as u64 + 1)
        .read_to_end(&mut bytes);
    let cut = bytes.len() > cap;
    if cut || read.is_err() {
        let _ = child.kill();
    }
    let status = child.wait().map_err(err)?;
    read.map_err(err)?;
    if !cut && !status.success() {
        return Err(format!("Git exited with {status}"));
    }
    bytes.truncate(cap);
    Ok((bytes, cut))
}
fn relative(s: &str) -> Result<&str> {
    if s.is_empty()
        || Path::new(s)
            .components()
            .any(|c| !matches!(c, Component::Normal(_)))
    {
        return Err("Choose a file inside this workspace".into());
    }
    Ok(s)
}
fn safe_file(dir: &Path, name: &str) -> Result<PathBuf> {
    let path = dir.join(relative(name)?).canonicalize().map_err(err)?;
    if !path.starts_with(dir.canonicalize().map_err(err)?) || !path.is_file() {
        return Err("File is outside the workspace or is not a regular file".into());
    }
    Ok(path)
}
fn list_directory(root: &Path, subpath: &str, offset: usize) -> Result<Value> {
    const PAGE_SIZE: usize = 500;
    let base = root.canonicalize().map_err(err)?;
    let mut dir = base.clone();
    if !subpath.is_empty() {
        dir = base.join(relative(subpath)?).canonicalize().map_err(err)?;
    }
    let inside = dir
        .strip_prefix(&base)
        .map_err(|_| "Directory is outside the workspace")?;
    if inside
        .components()
        .any(|c| c.as_os_str().eq_ignore_ascii_case(".git"))
    {
        return Err("Git metadata is outside the file browser".into());
    }
    let mut entries = Vec::new();
    for entry in fs::read_dir(dir).map_err(err)? {
        let entry = entry.map_err(err)?;
        let Ok(name) = entry.file_name().into_string() else {
            continue;
        };
        if name.eq_ignore_ascii_case(".git") {
            continue;
        }
        let ty = entry.file_type().map_err(err)?;
        let kind = if ty.is_dir() {
            "dir"
        } else if ty.is_file() {
            "file"
        } else if ty.is_symlink() {
            "link"
        } else {
            continue;
        };
        entries.push((kind, name));
    }
    entries.sort_by_cached_key(|(kind, name)| (*kind != "dir", name.to_lowercase(), name.clone()));
    let more = entries.len().saturating_sub(offset) > PAGE_SIZE;
    let items: Vec<_> = entries
        .into_iter()
        .skip(offset)
        .take(PAGE_SIZE)
        .map(|(kind, name)| json!({"kind":kind,"name":name}))
        .collect();
    Ok(json!({"items":items,"more":more}))
}
fn read_file(dir: &Path, name: &str) -> Result<Value> {
    let f = fs::File::open(safe_file(dir, name)?).map_err(err)?;
    let mut b = Vec::new();
    f.take(PREVIEW + 1).read_to_end(&mut b).map_err(err)?;
    let cut = b.len() as u64 > PREVIEW;
    b.truncate(PREVIEW as usize);
    if b.contains(&0) || (!cut && std::str::from_utf8(&b).is_err()) {
        return Ok(json!({"binary":true,"text":"","truncated":cut}));
    }
    Ok(json!({"text":String::from_utf8_lossy(&b),"truncated":cut,"binary":false}))
}
pub(crate) fn default_base(dir: &Path) -> Result<String> {
    let remote = git(
        dir,
        &[
            "symbolic-ref",
            "--quiet",
            "--short",
            "refs/remotes/origin/HEAD",
        ],
    )
    .unwrap_or_default();
    if !remote.trim().is_empty() {
        return Ok(remote.trim().into());
    }
    let branch = git(dir, &["symbolic-ref", "--quiet", "--short", "HEAD"]).unwrap_or_default();
    let candidate = if branch.trim().is_empty() {
        "HEAD"
    } else {
        branch.trim()
    };
    git(
        dir,
        &["rev-parse", "--verify", &format!("{candidate}^{{commit}}")],
    )
    .map_err(|_| "This repository needs an initial commit".to_string())?;
    Ok(candidate.into())
}
fn validate_branch(dir: &Path, branch: &str) -> Result<()> {
    if branch.starts_with(['-', '@']) || branch.len() > 250 || branch.contains('\0') {
        return Err("Invalid branch name".into());
    }
    git(dir, &["check-ref-format", "--branch", branch]).map(|_| ())
}

fn available_branch(dir: &Path, requested: &str) -> Result<String> {
    let refs = git(
        dir,
        &[
            "for-each-ref",
            "--format=%(refname)",
            "refs/heads",
            "refs/remotes",
        ],
    )?;
    let occupied: HashSet<_> = refs
        .lines()
        .filter_map(|r| {
            r.strip_prefix("refs/heads/").or_else(|| {
                r.strip_prefix("refs/remotes/")?
                    .split_once('/')
                    .map(|(_, name)| name)
            })
        })
        .collect();
    let mut candidate = requested.to_owned();
    let mut suffix = 2;
    while occupied.contains(candidate.as_str()) || {
        let child_prefix = format!("{candidate}/");
        occupied.iter().any(|name| name.starts_with(&child_prefix))
    } {
        candidate = format!("{requested}-{suffix}");
        suffix += 1;
    }
    Ok(candidate)
}

fn add_root(db: &mut Connection, workspaces: &Path, v: &Value) -> Result<Value> {
    let repo = arg(v, "repo")?;
    let tx = db
        .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
        .map_err(err)?;
    let (dir, repo_name): (String, String) = tx
        .query_row("SELECT path,name FROM repos WHERE id=?", [repo], |r| {
            Ok((r.get(0)?, r.get(1)?))
        })
        .map_err(err)?;
    let repo_dir = Path::new(&dir);
    let base = v["base"]
        .as_str()
        .filter(|s| !s.is_empty())
        .map(str::to_owned)
        .map(Ok)
        .unwrap_or_else(|| default_base(repo_dir))?;
    let new_space = v["space"].as_str().is_none();
    let agent_names = new_space && v["agentNaming"] == true;
    let requested = v["branch"].as_str().unwrap_or("").trim();
    let title = v["name"].as_str().unwrap_or("").trim();
    let need_branch = agent_names && requested.is_empty();
    let need_title = agent_names && title.is_empty();
    if !need_branch {
        validate_branch(repo_dir, requested)?;
    }
    let space = v["space"].as_str().map(str::to_owned).unwrap_or_else(id);
    let key = id();
    let folder = storage::folder(workspaces, &repo_name, repo);
    // Reject a destination inside the source before creating any directories there.
    let source = repo_dir.canonicalize().map_err(err)?;
    storage::check_projects(&tx, workspaces)?;
    fs::create_dir_all(workspaces).map_err(err)?;
    storage::directory(&folder)?;
    let managed = storage::prepare(&tx, repo, &source, &folder)?;
    tx.commit().map_err(err)?;
    let tx = db
        .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
        .map_err(err)?;
    let revision = format!("{base}^{{commit}}");
    let resolve = |dir: &Path| {
        git(
            dir,
            &["rev-parse", "--verify", "--end-of-options", &revision],
        )
    };
    let base_oid = resolve(&source).or_else(|_| resolve(&managed))?;
    if git(&managed, &["cat-file", "-e", base_oid.trim()]).is_err() {
        git(
            &managed,
            &[
                "fetch",
                "--no-tags",
                "--no-write-fetch-head",
                "--",
                dir.as_str(),
                base_oid.trim(),
            ],
        )?;
    }
    let branch = if !need_branch && v["autoBranch"] == true {
        available_branch(&managed, requested)?
    } else {
        if !need_branch
            && git(
                &source,
                &[
                    "show-ref",
                    "--verify",
                    "--quiet",
                    &format!("refs/heads/{requested}"),
                ],
            )
            .is_ok()
        {
            return Err(format!("a branch named '{requested}' already exists"));
        }
        requested.to_owned()
    };
    if new_space {
        tx.execute(
            "INSERT INTO spaces(id,name) VALUES(?,?)",
            params![
                space,
                v["name"]
                    .as_str()
                    .filter(|s| !s.trim().is_empty())
                    .unwrap_or(if need_title { "New workspace" } else { &branch })
            ],
        )
        .map_err(err)?;
    }
    // Stable IDs keep each checkout in place when titles and branches change.
    let path = folder.join(storage::workspace_name(&branch, &key));
    let target = path.to_str().ok_or("Invalid workspace path")?;
    tx.execute(
        "INSERT INTO roots VALUES(?,?,?,?,?,?)",
        params![key, space, repo, target, branch, base],
    )
    .map_err(err)?;
    let chat = id();
    let provider = v["provider"].as_str().unwrap_or("codex");
    crate::agent::validate_provider(provider)?;
    tx.execute(
        "INSERT INTO chats(id,root,name,provider) VALUES(?,?,?,?)",
        params![chat, key, "New chat", provider],
    )
    .map_err(err)?;
    crate::models::save(&tx, &chat, provider, &v["options"])?;
    tx.execute(
        "INSERT INTO root_storage VALUES(?,?)",
        params![
            key,
            workspaces.to_str().ok_or("Invalid projects directory")?
        ],
    )
    .map_err(err)?;
    if need_branch || need_title {
        tx.execute(
            "INSERT INTO workspace_naming(root,chat,need_title,need_branch) VALUES(?,?,?,?)",
            params![key, chat, need_title, need_branch],
        )
        .map_err(err)?;
    }
    if need_branch {
        git(
            &managed,
            &["worktree", "add", "--detach", target, base_oid.trim()],
        )?;
    } else {
        git(
            &managed,
            &["worktree", "add", "-b", &branch, target, base_oid.trim()],
        )?;
    }
    git(
        &managed,
        &[
            "update-ref",
            &format!("refs/eupalinos/bases/{key}"),
            base_oid.trim(),
        ],
    )?;
    tx.execute("INSERT INTO project_recents VALUES(?,unixepoch()) ON CONFLICT(repo) DO UPDATE SET opened=excluded.opened",[repo]).map_err(err)?;
    if let Err(e) = tx.commit() {
        // A worktree already exists. Never force-remove user changes during recovery.
        return Err(format!(
            "Worktree created at {target} on {branch}; saving its metadata failed: {e}"
        ));
    }
    Ok(json!({"space":space,"root":key,"chat":chat,"naming":need_branch || need_title}))
}
fn base(db: &Connection, key: &str, dir: &Path) -> Result<String> {
    let name: String = db
        .query_row("SELECT base FROM roots WHERE id=?", [key], |r| r.get(0))
        .map_err(err)?;
    let anchor = format!("refs/eupalinos/bases/{key}");
    let out = git(dir, &["merge-base", "HEAD", &anchor])
        .or_else(|_| git(dir, &["merge-base", "HEAD", &name]))?;
    Ok(out.trim().into())
}
fn status(db: &Connection, key: &str, dir: &Path) -> Result<Value> {
    let ancestor = base(db, key, dir)?;
    let (files, cut1) = preview(
        dir,
        &[
            "diff",
            "--no-renames",
            "--name-status",
            "-z",
            &ancestor,
            "--",
        ],
        512 * 1024,
    )?;
    let mut items = std::collections::BTreeMap::new();
    let mut parts = files.split(|x| *x == 0);
    while let (Some(s), Some(p)) = (parts.next(), parts.next()) {
        if !p.is_empty() {
            items.insert(
                String::from_utf8_lossy(p).into_owned(),
                String::from_utf8_lossy(s).into_owned(),
            );
        }
    }
    let (wt, cut2) = preview(
        dir,
        &["status", "--porcelain=v1", "--no-renames", "-z", "-uall"],
        512 * 1024,
    )?;
    for entry in wt.split(|x| *x == 0).filter(|p| p.len() > 3) {
        items.insert(
            String::from_utf8_lossy(&entry[3..]).into_owned(),
            String::from_utf8_lossy(&entry[..2]).into_owned(),
        );
    }
    let count = items.len();
    Ok(
        json!({"items":items.into_iter().take(2000).map(|(path,status)|json!({ "path":path,"status":status })).collect::<Vec<_>>(),"truncated":cut1||cut2||count>2000,"branch":git(dir,&["branch","--show-current"])?.trim(),"head":git(dir,&["rev-parse","--short","HEAD"])?.trim()}),
    )
}
pub fn checkpoint(db: &Connection, key: &str, chat: &str, dir: &Path) -> Result<String> {
    let tmp = tempfile::tempdir().map_err(err)?;
    let index = tmp.path().join("index");
    let current_index = git(
        dir,
        &["rev-parse", "--path-format=absolute", "--git-path", "index"],
    )?;
    let current_index = Path::new(current_index.trim_end());
    if current_index.is_file() {
        fs::copy(current_index, &index).map_err(err)?;
    }
    let snap = |a: &[&str]| {
        let mut c = git_cmd(dir);
        c.env("GIT_INDEX_FILE", &index).args(a);
        output(c)
    };
    if !index.exists() {
        snap(&["read-tree", "HEAD"])?;
    }
    snap(&["add", "-A", "--", "."])?;
    let tree = snap(&["write-tree"])?;
    let head = git(dir, &["rev-parse", "HEAD"])?;
    let cp = id();
    let refname = format!("refs/nac/checkpoints/{cp}");
    git(dir, &["update-ref", &refname, tree.trim()])?;
    db.execute(
        "INSERT INTO checkpoints(id,root,chat,tree,head) VALUES(?,?,?,?,?)",
        params![cp, key, chat, tree.trim(), head.trim()],
    )
    .map_err(err)?;
    Ok(cp)
}
pub fn dispatch(db: &mut Connection, workspaces: &Path, op: &str, v: &Value) -> Result<Value> {
    if op == "repo_add" {
        let input = Path::new(arg(v, "path")?).canonicalize().map_err(err)?;
        let path = git(&input, &["rev-parse", "--show-toplevel"])?;
        let p = Path::new(path.trim_end_matches('\n'));
        let base = default_base(p)?;
        let name = p
            .file_name()
            .and_then(|n| n.to_str())
            .ok_or("Invalid repository name")?;
        db.execute(
            "INSERT OR IGNORE INTO repos(id,name,path) VALUES(?,?,?)",
            params![id(), name, p.to_str()],
        )
        .map_err(err)?;
        let repo: String = db
            .query_row("SELECT id FROM repos WHERE path=?", [p.to_str()], |r| {
                r.get(0)
            })
            .map_err(err)?;
        return Ok(json!({"id":repo,"base":base}));
    }
    if op == "root_add" {
        return add_root(db, workspaces, v);
    }
    if op == "branches" {
        let p: String = db
            .query_row(
                "SELECT path FROM repos WHERE id=?",
                [arg(v, "repo")?],
                |r| r.get(0),
            )
            .map_err(err)?;
        let path = Path::new(&p);
        let format = "--format=%(refname)%09%(refname:short)%09%(symref)%09%(objectname)";
        let refs = git(
            path,
            &[
                "for-each-ref",
                format,
                "refs/heads",
                "refs/remotes",
                "refs/tags",
            ],
        )?;
        let mut refs = refs;
        if let Some(managed) = storage::backing(db, arg(v, "repo")?)? {
            if managed != path {
                let more = git(&managed, &["for-each-ref", format, "refs/heads"])?;
                refs.push_str(&more);
            }
        }
        let mut seen = HashSet::new();
        let mut branches = Vec::new();
        let mut entries = Vec::new();
        for line in refs.lines() {
            let Some((full, rest)) = line.split_once('\t') else {
                continue;
            };
            let Some((short, rest)) = rest.split_once('\t') else {
                continue;
            };
            let Some((symbolic, oid)) = rest.split_once('\t') else {
                continue;
            };
            if !seen.insert(full) {
                continue;
            }
            let tag = full.starts_with("refs/tags/");
            if !tag {
                branches.push(short);
            }
            if !symbolic.is_empty() {
                continue;
            }
            let label = full.splitn(3, '/').nth(2).unwrap_or(short);
            let (remote, label) = full
                .strip_prefix("refs/remotes/")
                .and_then(|name| name.split_once('/'))
                .map_or((None, label), |(remote, name)| (Some(remote), name));
            let value = if tag || remote.is_some() || short != label {
                full
            } else {
                short
            };
            entries.push(json!({
                "label":label,"value":value,"short":short,"tag":tag,
                "refname":full,"remote":remote,"oid":oid,
            }));
        }
        return Ok(
            json!({"base":default_base(path)?,"branches":branches,"refs":entries,"rules":branch_rules::read(path)}),
        );
    }
    let key = arg(v, "root")?;
    let dir = root(db, key)?;
    match op {
        "status" => status(db, key, &dir),
        "list_directory" => list_directory(
            &dir,
            v["path"].as_str().unwrap_or(""),
            v["offset"].as_u64().unwrap_or(0) as usize,
        ),
        "files" => {
            let (b, cut) = preview(
                &dir,
                &["ls-files", "-co", "--exclude-standard", "-z"],
                1024 * 1024,
            )?;
            let q = v["query"].as_str().unwrap_or("").to_lowercase();
            let mut matches = b
                .split(|c| *c == 0)
                .filter(|p| !p.is_empty())
                .map(String::from_utf8_lossy)
                .filter(|p| p.to_lowercase().contains(&q));
            let files: Vec<_> = matches.by_ref().take(500).collect();
            let more = matches.next().is_some();
            Ok(json!({"items":files,"truncated":cut||more}))
        }
        "save_file" => {
            let name = relative(arg(v, "path")?)?;
            if name.split('/').any(|p| p == ".git") {
                return Err("Git metadata is read-only".into());
            }
            let new = v["text"].as_str().ok_or("Missing file contents")?;
            let old = v["original"].as_str().ok_or("Missing original text")?;
            if new.len() > PREVIEW as usize {
                return Err("Edit limit is 256 KiB".into());
            }
            let path = safe_file(&dir, name)?;
            let mut file = tempfile::NamedTempFile::new_in(path.parent().ok_or("Invalid file")?)
                .map_err(err)?;
            file.as_file()
                .set_permissions(path.metadata().map_err(err)?.permissions())
                .map_err(err)?;
            file.write_all(new.as_bytes()).map_err(err)?;
            let current = read_file(&dir, name)?;
            if current["binary"] == true || current["truncated"] == true || current["text"] != old {
                return Err(
                    "File changed on disk. Copy your edits and reopen the file to compare.".into(),
                );
            }
            file.persist(path).map_err(err)?;
            Ok(Value::Null)
        }
        "file" => read_file(&dir, arg(v, "path")?),
        "diff" => {
            let p = relative(arg(v, "path")?)?;
            let scope = v["scope"].as_str().unwrap_or("branch");
            let mut args = vec![
                "diff",
                "--no-color",
                "--no-ext-diff",
                "--no-textconv",
                "--no-renames",
            ];
            let rev;
            match scope {
                "working" => (),
                "staged" => args.push("--cached"),
                "commit" => {
                    let sha = arg(v, "commit")?;
                    if !sha.bytes().all(|b| b.is_ascii_hexdigit()) || sha.len() != 40 {
                        return Err("Invalid commit".into());
                    }
                    args = vec!["show", "--format=", "--no-ext-diff", "--no-textconv", sha];
                }
                "branch" => {
                    rev = base(db, key, &dir)?;
                    args.push(&rev)
                }
                _ => return Err("Invalid diff scope".into()),
            }
            args.extend(["--", p]);
            let (bytes, cut) = preview(&dir, &args, PREVIEW as usize)?;
            if bytes.is_empty()
                && ["working", "branch"].contains(&scope)
                && git(&dir, &["ls-files", "--error-unmatch", "--", p]).is_err()
                && dir.join(p).is_file()
            {
                let f = read_file(&dir, p)?;
                let content = if f["binary"] == true {
                    "Binary file".into()
                } else {
                    format!(
                        "+++ {p}\n@@ -0,0 +1 @@\n{}",
                        f["text"]
                            .as_str()
                            .unwrap_or("")
                            .lines()
                            .map(|l| format!("+{l}"))
                            .collect::<Vec<_>>()
                            .join("\n")
                    )
                };
                return Ok(json!({"text":content,"truncated":f["truncated"]}));
            }
            Ok(json!({"text":String::from_utf8_lossy(&bytes),"truncated":cut}))
        }
        "stage" | "unstage" => {
            let p = relative(arg(v, "path")?)?;
            if op == "stage" {
                git(&dir, &["add", "--", p])?;
            } else {
                git(&dir, &["restore", "--staged", "--", p])?;
            }
            Ok(Value::Null)
        }
        "commit" => {
            let msg = arg(v, "message")?;
            git(&dir, &["commit", "-m", msg])?;
            Ok(Value::Null)
        }
        "commit_files" => {
            let sha = arg(v, "commit")?;
            if sha.len() != 40 || !sha.bytes().all(|b| b.is_ascii_hexdigit()) {
                return Err("Invalid commit".into());
            }
            let (b, _) = preview(
                &dir,
                &[
                    "diff-tree",
                    "--root",
                    "-r",
                    "-m",
                    "--no-commit-id",
                    "--name-only",
                    "-z",
                    sha,
                ],
                512 * 1024,
            )?;
            Ok(json!(b
                .split(|c| *c == 0)
                .filter(|p| !p.is_empty())
                .map(String::from_utf8_lossy)
                .collect::<Vec<_>>()))
        }
        "commits" => Ok(json!(git(
            &dir,
            &["log", "-40", "--format=%H%x09%s", "HEAD"]
        )?
        .lines()
        .collect::<Vec<_>>())),
        "checkpoints" => rows(
            db,
            "SELECT * FROM checkpoints WHERE root=? ORDER BY rowid DESC LIMIT 60",
            [key],
        ),
        "checkpoint_diff" | "checkpoint_recover" => {
            let (tree, head): (String, String) = db
                .query_row(
                    "SELECT tree,head FROM checkpoints WHERE id=? AND root=?",
                    params![arg(v, "id")?, key],
                    |r| Ok((r.get(0)?, r.get(1)?)),
                )
                .map_err(err)?;
            if op == "checkpoint_diff" {
                let (b, cut) = preview(
                    &dir,
                    &["diff", "--no-ext-diff", "--no-textconv", &tree, "--"],
                    PREVIEW as usize,
                )?;
                Ok(json!({"text":String::from_utf8_lossy(&b),"truncated":cut}))
            } else {
                // Recover a copy so parallel chats and the current index are not overwritten.
                let target = workspaces.join("recovered").join(id());
                fs::create_dir_all(target.parent().unwrap()).map_err(err)?;
                let dest = target.to_str().ok_or("Invalid recovery path")?;
                git(&dir, &["worktree", "add", "--detach", dest, &head])?;
                git(
                    &target,
                    &[
                        "restore",
                        "--source",
                        &tree,
                        "--staged",
                        "--worktree",
                        "--",
                        ".",
                    ],
                )?;
                Ok(json!(dest))
            }
        }
        "reveal" => {
            let p = if let Some(s) = v["path"].as_str() {
                safe_file(&dir, s)?
            } else {
                dir
            };
            Command::new("/usr/bin/open")
                .arg("-R")
                .arg(p)
                .spawn()
                .map_err(err)?;
            Ok(Value::Null)
        }
        _ => Err("Unknown Git action".into()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db;
    use std::os::unix::fs::symlink;

    pub(super) fn repository(path: &Path) {
        fs::create_dir_all(path).unwrap();
        git(path, &["init", "-b", "main"]).unwrap();
        fs::write(path.join("hello.txt"), "before\n").unwrap();
        git(path, &["add", "hello.txt"]).unwrap();
        git(
            path,
            &[
                "-c",
                "user.name=Fixture",
                "-c",
                "user.email=test@localhost",
                "-c",
                "commit.gpgsign=false",
                "-c",
                "core.hooksPath=/dev/null",
                "commit",
                "-m",
                "Initial",
            ],
        )
        .unwrap();
    }
    #[test]
    fn list_directory_browses_one_level_of_the_checkout_at_a_time() {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path().join("checkout");
        fs::create_dir_all(root.join(".context")).unwrap();
        fs::create_dir_all(root.join(".git")).unwrap();
        fs::create_dir_all(root.join("src/nested")).unwrap();
        fs::write(root.join("readme.md"), "").unwrap();
        symlink(tmp.path(), root.join("linked")).unwrap();
        assert_eq!(
            list_directory(&root, "", 0).unwrap(),
            json!({
                "items": [{"kind":"dir","name":".context"}, {"kind":"dir","name":"src"},
                          {"kind":"link","name":"linked"}, {"kind":"file","name":"readme.md"}],
                "more":false
            })
        );
        assert_eq!(
            list_directory(&root, "src", 0).unwrap()["items"][0]["name"],
            "nested"
        );
        assert!(list_directory(&root, "..", 0).is_err());
        assert!(list_directory(&root, "linked", 0).is_err());
        assert!(list_directory(&root, ".git", 0).is_err());
        for i in 0..501 {
            fs::write(root.join(".context").join(format!("{i:03}")), "").unwrap();
        }
        let first = list_directory(&root, ".context", 0).unwrap();
        assert_eq!(first["items"].as_array().unwrap().len(), 500);
        assert_eq!(first["more"], true);
        assert_eq!(
            list_directory(&root, ".context", 500).unwrap(),
            json!({"items":[{"kind":"file","name":"500"}],"more":false})
        );
    }
    #[test]
    fn names_are_picked_once_in_the_checkout_and_manual_overrides_survive() {
        let tmp = tempfile::tempdir().unwrap();
        let repo = tmp.path().join("project");
        repository(&repo);
        let data = tmp.path().join("data");
        db::init(&data).unwrap();
        let mut db = db::open(&data).unwrap();
        let spaces = tmp.path().join("workspaces");
        let registered = dispatch(&mut db, &spaces, "repo_add", &json!({"path":repo})).unwrap();
        let new = |db: &mut Connection, title: &str, branch: &str| {
            dispatch(
                db,
                &spaces,
                "root_add",
                &json!({"repo":registered["id"],"agentNaming":true,"name":title,"branch":branch}),
            )
            .unwrap()
        };
        let w = new(&mut db, "My title", "");
        let (key, chat) = (w["root"].as_str().unwrap(), w["chat"].as_str().unwrap());
        let dir = root(&db, key).unwrap();
        assert_eq!(git(&dir, &["branch", "--show-current"]).unwrap().trim(), "");
        let req = naming_request(&db, key, chat, "Fix the sidebar")
            .unwrap()
            .unwrap();
        assert!(req.instruction.contains("chore/"));
        db::dispatch(
            &db,
            "setting",
            &json!({"key":"branch_prefix","value":"personal/"}),
        )
        .unwrap();
        assert!(naming_request(&db, key, chat, "Task")
            .unwrap()
            .unwrap()
            .instruction
            .contains("\"branch_prefixes\":[\"personal/\"]"));
        fs::write(
            repo.join("CONTRIBUTING.md"),
            "## Branch naming\nKeep the ticket number before the task description.\n",
        )
        .unwrap();
        let guided = naming_request(&db, key, chat, "Task").unwrap().unwrap();
        assert!(
            guided.instruction.contains("Keep the ticket number")
                && guided.instruction.contains("\"branch_prefixes\":[]")
        );
        let bounded = naming_request(&db, key, chat, &"字".repeat(30000))
            .unwrap()
            .unwrap();
        assert!(bounded.instruction.len() < 9000);
        assert!(!bounded.has_proposal);
        assert!(finish_names(
            &mut db,
            key,
            chat,
            &req,
            Some(&json!({"title":"x","branch":"../escape"}))
        )
        .is_err());
        db.execute(
            "INSERT INTO repo_prefs VALUES(?,'prefix','team/')",
            [registered["id"].as_str().unwrap()],
        )
        .unwrap();
        let req = naming_request(&db, key, chat, "Fix the sidebar")
            .unwrap()
            .unwrap();
        assert!(finish_names(
            &mut db,
            key,
            chat,
            &req,
            Some(&json!({"title":"Model title","branch":"fix/sidebar"}))
        )
        .is_err());
        finish_names(
            &mut db,
            key,
            chat,
            &req,
            Some(&json!({"title":"Model title","branch":"team/sidebar"})),
        )
        .unwrap();
        assert_eq!(
            git(&dir, &["branch", "--show-current"]).unwrap().trim(),
            "team/sidebar"
        );
        assert_eq!(db::chat(&db, chat).unwrap().2.as_deref(), None);
        assert!(naming_request(&db, key, chat, "Later").unwrap().is_none());
        assert_eq!(
            db.query_row(
                "SELECT name FROM spaces WHERE id=?",
                [w["space"].as_str().unwrap()],
                |r| r.get::<_, String>(0)
            )
            .unwrap(),
            "My title"
        );
        let manual = new(&mut db, "", "custom/branch");
        let (root_id, chat) = (
            manual["root"].as_str().unwrap(),
            manual["chat"].as_str().unwrap(),
        );
        let req = naming_request(&db, root_id, chat, "A task")
            .unwrap()
            .unwrap();
        finish_names(
            &mut db,
            root_id,
            chat,
            &req,
            Some(&json!({"title":"Agent title","branch":"ignored"})),
        )
        .unwrap();
        assert_eq!(
            git(&root(&db, root_id).unwrap(), &["branch", "--show-current"])
                .unwrap()
                .trim(),
            "custom/branch"
        );
        assert_eq!(
            db.query_row("SELECT name FROM chats WHERE id=?", [chat], |r| r
                .get::<_, String>(0))
                .unwrap(),
            "Agent title"
        );
        let local = new(&mut db, "", "");
        let (root_id, chat) = (
            local["root"].as_str().unwrap(),
            local["chat"].as_str().unwrap(),
        );
        let req = naming_request(&db, root_id, chat, "Fix naming")
            .unwrap()
            .unwrap();
        // Recover a proposal saved by an older app without resuming its helper session.
        db.execute("UPDATE workspace_naming SET proposal=?,session='legacy-helper' WHERE root=?", params![
            json!({"title":"Recovered title","branch":"team/recovered","stem":"team/recovered"}).to_string(), root_id,
        ]).unwrap();
        assert!(
            naming_request(&db, root_id, chat, "ignored")
                .unwrap()
                .unwrap()
                .has_proposal
        );
        finish_names(&mut db, root_id, chat, &req, None).unwrap();
        assert_eq!(db::chat(&db, chat).unwrap().2, None);
        assert_eq!(
            git(&root(&db, root_id).unwrap(), &["branch", "--show-current"])
                .unwrap()
                .trim(),
            "team/recovered"
        );
        let local = new(&mut db, "", "");
        let (root_id, chat) = (
            local["root"].as_str().unwrap(),
            local["chat"].as_str().unwrap(),
        );
        let req = naming_request(&db, root_id, chat, "Fix naming")
            .unwrap()
            .unwrap();
        finish_names(&mut db, root_id, chat, &req, Some(&req.fallback)).unwrap();
        assert_eq!(
            git(&root(&db, root_id).unwrap(), &["branch", "--show-current"])
                .unwrap()
                .trim(),
            "team/fix-naming"
        );
    }
    #[test]
    fn archive_removes_only_managed_worktrees_and_restores_local_chat_files() {
        let tmp = tempfile::tempdir().unwrap();
        let repo = tmp.path().join("repo");
        repository(&repo);
        let data = tmp.path().join("data");
        db::init(&data).unwrap();
        let mut db = db::open(&data).unwrap();
        let spaces = tmp.path().join("NAC/workspaces");
        let project = dispatch(&mut db, &spaces, "repo_add", &json!({"path":repo})).unwrap();
        let w = dispatch(
            &mut db,
            &spaces,
            "root_add",
            &json!({"repo":project["id"],"name":"Demo","branch":"feat/demo"}),
        )
        .unwrap();
        let (key, space, chat) = (
            w["root"].as_str().unwrap(),
            w["space"].as_str().unwrap(),
            w["chat"].as_str().unwrap(),
        );
        let path = root(&db, key).unwrap();
        let save =
            |db: &mut Connection| archive::set_archived(db, &spaces, space, true, &[], &[], false);
        let second = tmp.path().join("second");
        repository(&second);
        let second_repo = dispatch(&mut db, &spaces, "repo_add", &json!({"path":second})).unwrap();
        let second_root = dispatch(
            &mut db,
            &spaces,
            "root_add",
            &json!({"repo":second_repo["id"],"space":space,"branch":"feat/demo"}),
        )
        .unwrap();
        let second_dir = root(&db, second_root["root"].as_str().unwrap()).unwrap();
        fs::write(second_dir.join("private.txt"), "keep").unwrap();
        assert!(save(&mut db).is_err());
        assert!(path.is_dir() && second_dir.join("private.txt").is_file());
        fs::remove_file(second_dir.join("private.txt")).unwrap();
        assert!(
            archive::set_archived(&mut db, &spaces, space, true, &[chat.into()], &[], false)
                .is_err()
        );
        assert!(
            archive::set_archived(&mut db, &spaces, space, true, &[], &[key.into()], false)
                .is_err()
        );
        fs::write(repo.join(".git/info/exclude"), ".env\n.context/\n").unwrap();
        fs::write(path.join(".env"), "private value").unwrap();
        assert!(save(&mut db).is_err());
        assert!(path.join(".env").is_file());
        let reviewed = close::preview(&db, space).unwrap();
        fs::write(path.join("unpublished.txt"), "uncommitted").unwrap();
        assert!(close::confirmed(
            &db,
            &json!({"space":space,"confirmation":reviewed["token"]})
        )
        .is_err());
        fs::write(path.join("hello.txt"), "discarded edit").unwrap();
        fs::create_dir_all(path.join(".context/attachments")).unwrap();
        fs::write(path.join(".context/attachments/note"), "retain").unwrap();
        db::add_message(&db, chat, "user", "keep this transcript").unwrap();
        let reviewed = close::preview(&db, space).unwrap();
        let discard = close::confirmed(
            &db,
            &json!({"space":space,"confirmation":reviewed["token"]}),
        )
        .unwrap();
        archive::set_archived(&mut db, &spaces, space, true, &[], &[], discard).unwrap();
        assert!(!path.exists());
        assert!(!second_dir.exists());
        assert!(repo.join("hello.txt").is_file());
        assert!(git(&repo, &["show-ref", "--verify", "refs/heads/feat/demo"]).is_err());
        let managed = storage::backing(&db, project["id"].as_str().unwrap())
            .unwrap()
            .unwrap();
        assert!(git(&managed, &["show-ref", "--verify", "refs/heads/feat/demo"]).is_ok());
        assert!(!git(&repo, &["worktree", "list", "--porcelain"])
            .unwrap()
            .contains(path.to_str().unwrap()));
        save(&mut db).unwrap();
        archive::set_archived(&mut db, &spaces, space, false, &[], &[], false).unwrap();
        assert!(second_dir.join("hello.txt").is_file());
        assert!(!path.join(".env").exists() && !path.join("unpublished.txt").exists());
        assert_eq!(
            fs::read_to_string(path.join("hello.txt")).unwrap(),
            "before\n"
        );
        assert_eq!(
            fs::read_to_string(path.join(".context/attachments/note")).unwrap(),
            "retain"
        );
        assert_eq!(
            git(&path, &["branch", "--show-current"]).unwrap().trim(),
            "feat/demo"
        );
        assert_eq!(
            db::dispatch(&db, "history", &json!({"chat":chat})).unwrap()[0]["body"],
            "keep this transcript"
        );
    }
    #[test]
    fn worktrees_edits_checkpoints_and_multi_repo_are_consistent() {
        let tmp = tempfile::tempdir().unwrap();
        let data = tmp.path().join("data");
        db::init(&data).unwrap();
        let mut db = db::open(&data).unwrap();
        let workspaces = tmp.path().join("NAC/workspaces");
        let repo = tmp.path().join("A repo");
        repository(&repo);
        let registered = dispatch(&mut db, &workspaces, "repo_add", &json!({"path":repo})).unwrap();
        let w = dispatch(
            &mut db,
            &workspaces,
            "root_add",
            &json!({"repo":registered["id"],"name":"Sample","branch":"test/sample"}),
        )
        .unwrap();
        let key = w["root"].as_str().unwrap();
        let dir = root(&db, key).unwrap();
        assert_eq!(
            dir,
            storage::folder(&workspaces, "A repo", registered["id"].as_str().unwrap())
                .join(storage::workspace_name("test/sample", key))
        );
        let refs = dispatch(
            &mut db,
            &workspaces,
            "branches",
            &json!({"repo":registered["id"]}),
        )
        .unwrap();
        let head = git(&dir, &["rev-parse", "HEAD"]).unwrap();
        assert!(refs["refs"].as_array().unwrap().iter().any(|r| {
            r["value"] == "test/sample"
                && r["refname"] == "refs/heads/test/sample"
                && r["oid"] == head.trim()
        }));
        let chat = w["chat"].as_str().unwrap();
        fs::write(dir.join("hello.txt"), "staged\n").unwrap();
        git(&dir, &["add", "hello.txt"]).unwrap();
        fs::write(dir.join("hello.txt"), "working\n").unwrap();
        fs::write(dir.join("new 'file.txt"), "snapshot\n").unwrap();
        let index_before = git(&dir, &["diff", "--cached"]).unwrap();
        let cp = checkpoint(&db, key, chat, &dir).unwrap();
        assert_eq!(git(&dir, &["diff", "--cached"]).unwrap(), index_before);
        let result = dispatch(
            &mut db,
            &workspaces,
            "save_file",
            &json!({"root":key,"path":"hello.txt","original":"stale","text":"other"}),
        );
        assert!(result.is_err());
        assert_eq!(
            fs::read_to_string(dir.join("hello.txt")).unwrap(),
            "working\n"
        );
        dispatch(
            &mut db,
            &workspaces,
            "save_file",
            &json!({"root":key,"path":"hello.txt","original":"working\n","text":"edited\n"}),
        )
        .unwrap();
        assert_eq!(
            fs::read_to_string(repo.join("hello.txt")).unwrap(),
            "before\n"
        );
        let copy = dispatch(
            &mut db,
            &workspaces,
            "checkpoint_recover",
            &json!({"root":key,"id":cp}),
        )
        .unwrap();
        let recovered = Path::new(copy.as_str().unwrap());
        assert!(recovered.starts_with(workspaces.join("recovered")));
        assert_eq!(
            fs::read_to_string(recovered.join("hello.txt")).unwrap(),
            "working\n"
        );
        assert_eq!(
            fs::read_to_string(recovered.join("new 'file.txt")).unwrap(),
            "snapshot\n"
        );
        symlink(repo.join("hello.txt"), dir.join("outside")).unwrap();
        assert!(read_file(&dir, "outside").is_err());
        assert!(read_file(&dir, "../hello.txt").is_err());
        let repo2 = tmp.path().join("second");
        repository(&repo2);
        let second = dispatch(&mut db, &workspaces, "repo_add", &json!({"path":repo2})).unwrap();
        dispatch(
            &mut db,
            &workspaces,
            "root_add",
            &json!({"repo":second["id"],"space":w["space"],"branch":"test/sample"}),
        )
        .unwrap();
        let state = db::dispatch(&db, "state", &json!({})).unwrap();
        assert_eq!(state["spaces"].as_array().unwrap().len(), 1);
        assert_eq!(state["roots"].as_array().unwrap().len(), 2);
        let failed = dispatch(
            &mut db,
            &workspaces,
            "root_add",
            &json!({"repo":registered["id"],"name":"Duplicate branch","branch":"test/sample"}),
        );
        assert!(failed.is_err());
        assert_eq!(
            db::dispatch(&db, "state", &json!({})).unwrap()["spaces"]
                .as_array()
                .unwrap()
                .len(),
            1
        );
        // A second automatic creation may arrive with the same preview. A
        // remote-tracking branch also reserves its name for other work.
        git(
            &repo,
            &["update-ref", "refs/remotes/origin/test/sample-2", "HEAD"],
        )
        .unwrap();
        let auto = dispatch(
            &mut db,
            &workspaces,
            "root_add",
            &json!({
                "repo":registered["id"], "name":"Sample", "branch":"test/sample", "autoBranch":true,
            }),
        )
        .unwrap();
        assert_eq!(
            root(&db, auto["root"].as_str().unwrap()).unwrap().parent(),
            dir.parent()
        );
        assert_eq!(
            git(
                &root(&db, auto["root"].as_str().unwrap()).unwrap(),
                &["branch", "--show-current"]
            )
            .unwrap()
            .trim(),
            "test/sample-3"
        );
    }
}
