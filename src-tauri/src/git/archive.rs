use super::{git, git_cmd, relative, validate_branch};
use crate::db::{arg, err, Result};
use fs2::FileExt;
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::{
    fs,
    io::ErrorKind,
    path::{Path, PathBuf},
};

// Coordinate UI writes, agent launches and PTY launches with archive/restore.
// The desktop also checks processes that outlive their launch call.
pub(crate) fn guard(
    db: &Connection,
    data_dir: &Path,
    op: &str,
    v: &Value,
) -> Result<Option<fs::File>> {
    let archive_edit = op == "space_edit" && v["field"] == "archived";
    let exclusive = archive_edit || op == "github_create_pr";
    let space: Option<String> = if archive_edit || (op == "root_add" && v["space"].is_string()) {
        db.query_row(
            "SELECT id FROM spaces WHERE id=?",
            [arg(v, "space")?],
            |r| r.get(0),
        )
        .optional()
        .map_err(err)?
    } else if op == "send" {
        db.query_row(
            "SELECT space FROM roots JOIN chats ON chats.root=roots.id WHERE chats.id=?",
            [arg(v, "chat")?],
            |r| r.get(0),
        )
        .optional()
        .map_err(err)?
    } else if matches!(
        op,
        "term_new"
            | "new_chat"
            | "save_file"
            | "stage"
            | "unstage"
            | "commit"
            | "attachment"
            | "checkpoint_recover"
            | "github_create_pr"
    ) && v["root"].is_string()
    {
        db.query_row(
            "SELECT space FROM roots WHERE id=?",
            [arg(v, "root")?],
            |r| r.get(0),
        )
        .optional()
        .map_err(err)?
    } else {
        None
    };
    let Some(space) = space else { return Ok(None) };
    component(&space)?;
    let folder = data_dir.join("workspace-locks");
    fs::create_dir_all(&folder).map_err(err)?;
    let file = fs::OpenOptions::new()
        .read(true)
        .write(true)
        .create(true)
        .truncate(false)
        .open(folder.join(&space))
        .map_err(err)?;
    let locked = if exclusive {
        FileExt::try_lock_exclusive(&file)
    } else {
        FileExt::try_lock_shared(&file)
    };
    locked
        .map_err(|_| "A workspace operation is in progress. Retry when it finishes.".to_string())?;
    if !archive_edit
        && db
            .query_row("SELECT archived FROM spaces WHERE id=?", [space], |r| {
                r.get::<_, bool>(0)
            })
            .map_err(err)?
    {
        return Err("Restore this workspace before using its checkout.".into());
    }
    Ok(Some(file))
}
fn component(name: &str) -> Result<()> {
    if relative(name).is_err() || Path::new(name).components().count() != 1 {
        return Err("Invalid workspace identifier".into());
    }
    Ok(())
}
#[derive(Clone)]
struct Checkout {
    id: String,
    repo: PathBuf,
    path: PathBuf,
    vault: PathBuf,
}
#[derive(Serialize, Deserialize)]
struct Record {
    head: String,
    branch: String,
    assets: Vec<String>,
    #[serde(default)]
    discard: bool,
}

fn exists(path: &Path) -> Result<bool> {
    match fs::symlink_metadata(path) {
        Ok(_) => Ok(true),
        Err(e) if e.kind() == ErrorKind::NotFound => Ok(false),
        Err(e) => Err(err(e)),
    }
}
fn verify_dir(path: &Path) -> Result<()> {
    if !fs::symlink_metadata(path)
        .map_err(err)?
        .file_type()
        .is_dir()
    {
        return Err(format!("Expected a directory: {}", path.display()));
    }
    Ok(())
}
fn safe_join(root: &Path, rel: &str, make: bool) -> Result<PathBuf> {
    relative(rel)?;
    let mut parent = root.to_owned();
    for part in Path::new(rel).parent().unwrap().components() {
        parent.push(part);
        if make && !exists(&parent)? {
            fs::create_dir(&parent).map_err(err)?;
        }
        if exists(&parent)? {
            verify_dir(&parent)?;
        }
    }
    Ok(root.join(rel))
}
fn verify_checkout(c: &Checkout) -> Result<()> {
    verify_dir(&c.path)?;
    if !c.path.join(".git").is_file() {
        return Err("Only a registered linked worktree can be archived.".into());
    }
    let common = |p: &Path| -> Result<PathBuf> {
        Path::new(
            git(
                p,
                &["rev-parse", "--path-format=absolute", "--git-common-dir"],
            )?
            .trim_end(),
        )
        .canonicalize()
        .map_err(err)
    };
    let top = git(&c.path, &["rev-parse", "--show-toplevel"])?;
    if Path::new(top.trim_end()).canonicalize().map_err(err)?
        != c.path.canonicalize().map_err(err)?
        || common(&c.path)? != common(&c.repo)?
        || c.path.canonicalize().map_err(err)? == c.repo.canonicalize().map_err(err)?
    {
        return Err("The registered checkout no longer matches this repository.".into());
    }
    Ok(())
}
fn local_assets(dir: &Path, discard: bool) -> Result<Vec<String>> {
    if !discard
        && !git(
            dir,
            &[
                "status",
                "--porcelain=v1",
                "--untracked-files=no",
                "--ignore-submodules=none",
            ],
        )?
        .is_empty()
    {
        return Err(format!(
            "This checkout has uncommitted changes: {}",
            dir.display()
        ));
    }
    // --others without exclude rules includes ignored files such as a local .env.
    // Git normally permits removing these from an otherwise clean worktree.
    let out = git_cmd(dir)
        .args([
            "ls-files",
            "--others",
            "--directory",
            "--no-empty-directory",
            "-z",
        ])
        .output()
        .map_err(err)?;
    if !out.status.success() {
        return Err(String::from_utf8_lossy(&out.stderr).into_owned());
    }
    let names = std::str::from_utf8(&out.stdout)
        .map_err(|_| "A local filename cannot be archived safely.".to_string())?;
    let mut assets = Vec::new();
    for name in names
        .split('\0')
        .filter(|s| !s.is_empty())
        .map(|s| s.trim_end_matches('/'))
    {
        if name != ".context" && !name.starts_with(".context/") {
            if discard {
                continue;
            }
            return Err(format!("This checkout contains a local file: {name}"));
        }
        relative(name)?;
        assets.push(name.into());
    }
    if discard {
        let modified = git(
            dir,
            &[
                "diff",
                "HEAD",
                "--no-renames",
                "--name-only",
                "-z",
                "--",
                ".context/attachments",
            ],
        )?;
        for name in modified.split('\0').filter(|p| !p.is_empty()) {
            relative(name)?;
            if exists(&dir.join(name))?
                && !assets
                    .iter()
                    .any(|a: &String| name == a || name.starts_with(&format!("{a}/")))
            {
                assets.push(name.into());
            }
        }
    }
    Ok(assets)
}
fn move_assets(from: &Path, to: &Path, assets: &[String], overlay: bool) -> Result<()> {
    if assets.is_empty() {
        return Ok(());
    }
    fs::create_dir_all(to).map_err(err)?;
    verify_dir(to)?;
    verify_dir(from)?;
    for name in assets {
        let src = safe_join(from, name, false)?;
        let dest = safe_join(to, name, true)?;
        match (exists(&src)?, exists(&dest)?) {
            (true, false) => fs::rename(&src, &dest).map_err(err)?,
            (false, true) => (),
            (true, true)
                if overlay
                    && name.starts_with(".context/attachments/")
                    && !fs::symlink_metadata(&src).map_err(err)?.is_dir()
                    && git(to, &["diff", "--quiet", "HEAD", "--", name]).is_ok() =>
            {
                fs::rename(&src, &dest).map_err(err)?
            }
            _ => return Err(format!("Cannot reconcile the saved workspace file {name}.")),
        }
    }
    Ok(())
}
fn record_for(c: &Checkout, discard: bool) -> Result<Record> {
    verify_checkout(c)?;
    let admin = git(&c.path, &["rev-parse", "--absolute-git-dir"])?;
    if [
        "index.lock",
        "MERGE_HEAD",
        "CHERRY_PICK_HEAD",
        "REVERT_HEAD",
        "BISECT_LOG",
        "sequencer",
        "rebase-merge",
        "rebase-apply",
    ]
    .iter()
    .any(|name| Path::new(admin.trim_end()).join(name).exists())
    {
        return Err("Finish the Git operation in this checkout before archiving it.".into());
    }
    let assets = local_assets(&c.path, discard)?;
    let branch = git(&c.path, &["symbolic-ref", "--quiet", "HEAD"])
        .unwrap_or_default()
        .trim()
        .strip_prefix("refs/heads/")
        .unwrap_or("")
        .to_owned();
    let head = git(&c.path, &["rev-parse", "--verify", "HEAD^{commit}"])?
        .trim()
        .to_owned();
    Ok(Record {
        head,
        branch,
        assets,
        discard,
    })
}
impl Checkout {
    fn for_root(
        db: &Connection,
        id: String,
        repo: String,
        path: String,
        legacy: &Path,
    ) -> Result<Self> {
        let store=db.query_row("SELECT b.path,s.projects FROM root_storage s JOIN roots r ON r.id=s.root JOIN project_backings b ON b.repo=r.repo WHERE r.id=?",[&id],|r|Ok((r.get::<_,String>(0)?,r.get::<_,String>(1)?))).optional().map_err(err)?;
        match store {
            Some((backing, projects)) => Self::registered(id, backing, path, Path::new(&projects)),
            None => Self::registered(id, repo, path, legacy),
        }
    }
    fn registered(id: String, repo: String, path: String, workspaces: &Path) -> Result<Self> {
        component(&id)?;
        let path = PathBuf::from(path);
        let parent = path
            .parent()
            .ok_or("Invalid workspace path")?
            .canonicalize()
            .map_err(err)?;
        if !parent.starts_with(workspaces.canonicalize().map_err(err)?)
            || !path.starts_with(workspaces)
        {
            return Err("Checkout is outside the managed workspace directory.".into());
        }
        let vault = workspaces
            .parent()
            .ok_or("Invalid workspace directory")?
            .join("archives")
            .join(&id);
        Ok(Self {
            id,
            repo: PathBuf::from(repo),
            path,
            vault,
        })
    }
    fn staged(&self) -> Self {
        Self {
            path: self.vault.with_file_name(format!(".closing-{}", self.id)),
            ..self.clone()
        }
    }
}
fn move_worktree(c: &Checkout, from: &Path, to: &Path) -> Result<()> {
    git(
        &c.repo,
        &[
            "worktree",
            "move",
            "--",
            from.to_str().ok_or("Invalid checkout path")?,
            to.to_str().ok_or("Invalid checkout path")?,
        ],
    )
    .map(|_| ())
}
fn stage_checkout(c: &Checkout, saved: &Record) -> Result<()> {
    let staged = c.staged();
    fs::create_dir_all(c.vault.parent().unwrap()).map_err(err)?;
    if !exists(&staged.path)? {
        let now = record_for(c, saved.discard)?;
        if now.head != saved.head
            || now.branch != saved.branch
            || now.assets.iter().any(|p| !saved.assets.contains(p))
        {
            return Err("The checkout changed while it was being archived.".into());
        }
        move_worktree(c, &c.path, &staged.path)?;
    }
    verify_checkout(&staged)?;
    move_assets(&staged.path, &c.vault, &saved.assets, false)
}
fn undo_stage(c: &Checkout, saved: &Record) -> Result<()> {
    let staged = c.staged();
    if exists(&staged.path)? {
        verify_checkout(&staged)?;
        if exists(&c.vault)? {
            move_assets(&c.vault, &staged.path, &saved.assets, false)?;
        }
        move_worktree(c, &staged.path, &c.path)?;
    }
    Ok(())
}
fn purge_stage(c: &Checkout, saved: &Record) -> Result<()> {
    if !c.path.exists() {
        super::storage::remove_branch_link(&c.path, &saved.branch, &c.id)?;
    }
    let staged = c.staged();
    if !exists(&staged.path)? {
        return Ok(());
    }
    verify_checkout(&staged)?;
    let head = git(&staged.path, &["rev-parse", "--verify", "HEAD"])?;
    let branch = git(&staged.path, &["symbolic-ref", "--quiet", "HEAD"]).unwrap_or_default();
    if head.trim() != saved.head
        || branch.trim().strip_prefix("refs/heads/").unwrap_or("") != saved.branch
    {
        return Err("The staged checkout has changed.".into());
    }
    if !saved.discard && !local_assets(&staged.path, false)?.is_empty() {
        return Err("New files appeared in the staged checkout.".into());
    }
    let mut args = vec!["worktree", "remove"];
    if saved.discard {
        args.push("--force");
    }
    args.extend(["--", staged.path.to_str().ok_or("Invalid staged path")?]);
    git(&c.repo, &args).map(|_| ())
}
fn restore_checkout(c: &Checkout, saved: &Record) -> Result<()> {
    if !exists(&c.path)? {
        let dest = c.path.to_str().ok_or("Invalid checkout path")?;
        let anchor = format!("refs/nac/archives/{}", c.id);
        if git(&c.repo, &["rev-parse", "--verify", &anchor])?.trim() != saved.head {
            return Err("Archived commit is unavailable.".into());
        }
        if saved.branch.is_empty() {
            git(&c.repo, &["worktree", "add", "--detach", dest, &anchor])?;
        } else {
            validate_branch(&c.repo, &saved.branch)?;
            let full = format!("refs/heads/{}", saved.branch);
            if git(&c.repo, &["show-ref", "--verify", "--quiet", &full]).is_ok() {
                git(&c.repo, &["worktree", "add", dest, &saved.branch])?;
            } else {
                git(
                    &c.repo,
                    &["worktree", "add", "-b", &saved.branch, dest, &anchor],
                )?;
            }
        }
    }
    verify_checkout(c)?;
    let actual = git(&c.path, &["symbolic-ref", "--quiet", "HEAD"]).unwrap_or_default();
    if actual.trim().strip_prefix("refs/heads/").unwrap_or("") != saved.branch
        || (saved.branch.is_empty()
            && git(&c.path, &["rev-parse", "--verify", "HEAD"])?.trim() != saved.head)
    {
        return Err("The workspace path now contains a different checkout.".into());
    }
    if !saved.assets.is_empty() {
        if exists(&c.vault)? {
            move_assets(&c.vault, &c.path, &saved.assets, true)?;
        } else if saved.assets.iter().any(|a| !c.path.join(a).exists()) {
            return Err("Archived workspace files are missing.".into());
        }
    }
    super::storage::branch_link(&c.path, &saved.branch, &c.id)
}
// The SQLite archive flag is the commit point. A crash before it must return
// the original dirty checkout; after it, only the recorded staging path is purged.
pub(crate) fn recover(db: &Connection, workspaces: &Path) -> Result<()> {
    let mut q=db.prepare("SELECT r.id,p.path,r.path,s.archived,a.record FROM archived_checkouts a JOIN roots r ON r.id=a.root JOIN repos p ON p.id=r.repo JOIN spaces s ON s.id=r.space").map_err(err)?;
    let records = q
        .query_map([], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, String>(2)?,
                r.get::<_, bool>(3)?,
                r.get::<_, String>(4)?,
            ))
        })
        .map_err(err)?
        .collect::<rusqlite::Result<Vec<_>>>()
        .map_err(err)?;
    drop(q);
    for (id, repo, path, archived, raw) in records {
        let saved: Record = serde_json::from_str(&raw).map_err(err)?;
        let c = Checkout::for_root(db, id, repo, path, workspaces)?;
        if archived {
            purge_stage(&c, &saved)?;
        } else {
            undo_stage(&c, &saved)?;
            if !exists(&c.path)? {
                return Err(format!("Cannot recover workspace at {}.", c.path.display()));
            }
            db.execute("DELETE FROM archived_checkouts WHERE root=?", [&c.id])
                .map_err(err)?;
            let _ = git(
                &c.repo,
                &[
                    "update-ref",
                    "-d",
                    &format!("refs/nac/archives/{}", c.id),
                    &saved.head,
                ],
            );
        }
    }
    Ok(())
}
pub(crate) fn set_archived(
    db: &mut Connection,
    workspaces: &Path,
    space: &str,
    archive: bool,
    active_chats: &[String],
    live_roots: &[String],
    discard: bool,
) -> Result<Value> {
    let state: bool = db
        .query_row("SELECT archived FROM spaces WHERE id=?", [space], |r| {
            r.get(0)
        })
        .map_err(err)?;
    if !state && !archive {
        return Ok(Value::Null);
    }
    let mut q=db.prepare("SELECT r.id,p.path,r.path,a.record FROM roots r JOIN repos p ON p.id=r.repo LEFT JOIN archived_checkouts a ON a.root=r.id WHERE r.space=? ORDER BY r.id").map_err(err)?;
    let rows = q
        .query_map([space], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, String>(2)?,
                r.get::<_, Option<String>>(3)?,
            ))
        })
        .map_err(err)?
        .collect::<rusqlite::Result<Vec<_>>>()
        .map_err(err)?;
    drop(q);
    let mut checkouts = Vec::new();
    for (id, repo, path, record) in rows {
        component(&id)?;
        if archive
            && (live_roots.contains(&id)
                || active_chats.iter().any(|chat| {
                    db.query_row(
                        "SELECT EXISTS(SELECT 1 FROM chats WHERE id=? AND root=?)",
                        params![chat, id],
                        |r| r.get::<_, bool>(0),
                    )
                    .unwrap_or(true)
                }))
        {
            return Err("Stop the active chat or terminal before archiving this workspace.".into());
        }
        if state && archive && record.is_none() {
            continue;
        }
        if !archive && record.is_none() && Path::new(&path).is_dir() {
            continue;
        } // A flag-only archive from an older build.
        let c = Checkout::for_root(db, id, repo, path, workspaces)?;
        let saved = match record {
            Some(raw) => serde_json::from_str(&raw).map_err(err)?,
            None if archive => record_for(&c, discard)?,
            None => return Err("No restore record exists for this missing checkout.".into()),
        };
        checkouts.push((c, saved));
    }
    if state && archive {
        for (c, saved) in &checkouts {
            purge_stage(c, saved)?;
        }
        return Ok(Value::Null);
    }
    if archive {
        let tx = db.transaction().map_err(err)?;
        for (c, saved) in &checkouts {
            git(
                &c.repo,
                &[
                    "update-ref",
                    &format!("refs/nac/archives/{}", c.id),
                    &saved.head,
                ],
            )?;
            tx.execute(
                "INSERT OR IGNORE INTO archived_checkouts VALUES(?,?)",
                params![c.id, serde_json::to_string(saved).map_err(err)?],
            )
            .map_err(err)?;
        }
        tx.commit().map_err(err)?;
        for (c, saved) in &checkouts {
            if let Err(e) = stage_checkout(c, saved) {
                for (previous, record) in checkouts.iter().rev() {
                    undo_stage(previous, record).map_err(|r| {
                        format!("{e}. Restoring the checkout also needs attention: {r}")
                    })?;
                }
                db.execute("DELETE FROM archived_checkouts WHERE root IN (SELECT id FROM roots WHERE space=?)",[space]).map_err(err)?;
                return Err(e);
            }
        }
    } else {
        for (c, saved) in &checkouts {
            purge_stage(c, saved)?;
            restore_checkout(c, saved)?;
        }
    }
    let tx = db.transaction().map_err(err)?;
    tx.execute(
        "UPDATE spaces SET archived=? WHERE id=?",
        params![archive, space],
    )
    .map_err(err)?;
    for (c, saved) in &checkouts {
        tx.execute(
            "UPDATE roots SET branch=? WHERE id=?",
            params![saved.branch, c.id],
        )
        .map_err(err)?;
        if !archive {
            tx.execute("DELETE FROM archived_checkouts WHERE root=?", [&c.id])
                .map_err(err)?;
        }
    }
    tx.commit().map_err(err)?;
    if archive {
        for (c, saved) in &checkouts {
            purge_stage(c, saved).map_err(|e| {
                format!("Workspace archived; checkout cleanup needs attention: {e}")
            })?;
        }
    } else {
        for (c, saved) in &checkouts {
            let _ = git(
                &c.repo,
                &[
                    "update-ref",
                    "-d",
                    &format!("refs/nac/archives/{}", c.id),
                    &saved.head,
                ],
            );
            let _ = fs::remove_dir(&c.vault); // Only removes an empty archive directory.
        }
    }
    Ok(Value::Null)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{db, git};
    use serde_json::json;
    #[test]
    fn restart_before_archive_commit_returns_the_dirty_worktree_and_attachments() {
        let tmp = tempfile::tempdir().unwrap();
        let repo = tmp.path().join("repo");
        git::tests::repository(&repo);
        let data = tmp.path().join("data");
        db::init(&data).unwrap();
        let mut db = db::open(&data).unwrap();
        let spaces = tmp.path().join("NAC/workspaces");
        let p = git::dispatch(&mut db, &spaces, "repo_add", &json!({"path":repo})).unwrap();
        let w = git::dispatch(
            &mut db,
            &spaces,
            "root_add",
            &json!({"repo":p["id"],"name":"Recovery","branch":"feat/recover"}),
        )
        .unwrap();
        let key = w["root"].as_str().unwrap();
        let c = Checkout::for_root(
            &db,
            key.into(),
            repo.to_str().unwrap().into(),
            db::root(&db, key).unwrap().to_str().unwrap().into(),
            &spaces,
        )
        .unwrap();
        fs::write(c.path.join("local.txt"), "unpublished").unwrap();
        fs::create_dir_all(c.path.join(".context/attachments")).unwrap();
        fs::write(c.path.join(".context/attachments/file"), "attachment").unwrap();
        let saved = record_for(&c, true).unwrap();
        db.execute(
            "INSERT INTO archived_checkouts VALUES(?,?)",
            params![key, serde_json::to_string(&saved).unwrap()],
        )
        .unwrap();
        stage_checkout(&c, &saved).unwrap();
        assert!(!c.path.exists());
        recover(&db, &spaces).unwrap();
        assert_eq!(
            fs::read_to_string(c.path.join("local.txt")).unwrap(),
            "unpublished"
        );
        assert_eq!(
            fs::read_to_string(c.path.join(".context/attachments/file")).unwrap(),
            "attachment"
        );
        assert!(!c.staged().path.exists());
    }
}
