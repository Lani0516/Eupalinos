use crate::db::{arg, err, id, root, rows, Result};
use rusqlite::{params, Connection};
use serde_json::{json, Value};
use std::{
    fs,
    io::{Read, Write},
    path::{Component, Path, PathBuf},
    process::{Command, Stdio},
};

const PREVIEW: u64 = 256 * 1024;
fn git_cmd(dir: &Path) -> Command {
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
fn git(dir: &Path, args: &[&str]) -> Result<String> {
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
fn default_base(dir: &Path) -> Result<String> {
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
fn add_root(db: &mut Connection, workspaces: &Path, v: &Value) -> Result<Value> {
    let repo = arg(v, "repo")?;
    let (dir, repo_name): (String, String) = db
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
    let base_oid = git(
        repo_dir,
        &[
            "rev-parse",
            "--verify",
            "--end-of-options",
            &format!("{base}^{{commit}}"),
        ],
    )?;
    let branch = arg(v, "branch")?;
    if branch.starts_with('-') || branch.starts_with('@') {
        return Err("Invalid branch name".into());
    }
    git(repo_dir, &["check-ref-format", "--branch", branch])?;
    let new_space = v["space"].as_str().is_none();
    let space = v["space"].as_str().map(str::to_owned).unwrap_or_else(id);
    let key = id();
    let tx = db
        .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
        .map_err(err)?;
    if new_space {
        tx.execute(
            "INSERT INTO spaces(id,name) VALUES(?,?)",
            params![
                space,
                v["name"]
                    .as_str()
                    .filter(|s| !s.trim().is_empty())
                    .unwrap_or(branch)
            ],
        )
        .map_err(err)?;
    }
    let folder = workspaces.join(&space);
    let path = folder.join(format!("{}-{}", repo_name, &key[..6]));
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
    fs::create_dir_all(&folder).map_err(err)?;
    git(
        repo_dir,
        &["worktree", "add", "-b", branch, target, base_oid.trim()],
    )?;
    if let Err(e) = tx.commit() {
        // A worktree already exists. Never force-remove user changes during recovery.
        return Err(format!(
            "Worktree created at {target} on {branch}; saving its metadata failed: {e}"
        ));
    }
    Ok(json!({"space":space,"root":key,"chat":chat}))
}
fn base(db: &Connection, key: &str, dir: &Path) -> Result<String> {
    let name: String = db
        .query_row("SELECT base FROM roots WHERE id=?", [key], |r| r.get(0))
        .map_err(err)?;
    let out = git(dir, &["merge-base", "HEAD", &name])?;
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
        let refs = git(
            path,
            &[
                "for-each-ref",
                "--format=%(refname:short)",
                "refs/heads",
                "refs/remotes",
            ],
        )?;
        return Ok(json!({"base":default_base(path)?,"branches":refs.lines().collect::<Vec<_>>()}));
    }
    let key = arg(v, "root")?;
    let dir = root(db, key)?;
    match op {
        "status" => status(db, key, &dir),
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

    fn repository(path: &Path) {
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
        assert!(dir.starts_with(workspaces.join(w["space"].as_str().unwrap())));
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
    }
}
