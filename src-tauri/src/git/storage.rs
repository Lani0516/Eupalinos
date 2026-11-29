use super::{git, git_cmd, output};
use crate::db::{err, setting, Result};
use rusqlite::{params, Connection, OptionalExtension};
use std::{
    fs,
    path::{Path, PathBuf},
};

pub fn projects(db: &Connection, default: &Path) -> PathBuf {
    let chosen = setting(db, "storage_root");
    if chosen.is_empty() {
        default.to_owned()
    } else {
        Path::new(&chosen).join("projects")
    }
}

pub fn slug(name: &str) -> String {
    let mut slug = String::new();
    for ch in name.chars() {
        if ch.is_alphanumeric() || ch == '_' || ch == '-' {
            slug.push(ch);
        } else if !slug.ends_with('-') {
            slug.push('-');
        }
        if slug.len() >= 90 {
            break;
        }
    }
    let s = slug.trim_matches('-');
    if s.is_empty() {
        "project".into()
    } else {
        s.into()
    }
}
pub fn folder(projects: &Path, name: &str, key: &str) -> PathBuf {
    projects.join(format!("{}-{}", slug(name), key.get(..8).unwrap_or(key)))
}
pub fn directory(path: &Path) -> Result<()> {
    match fs::symlink_metadata(path) {
        Ok(m) if m.is_dir() => Ok(()),
        Ok(_) => Err(format!("Expected a directory at {}", path.display())),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => fs::create_dir(path).map_err(err),
        Err(e) => Err(err(e)),
    }
}
pub fn backing(db: &Connection, repo: &str) -> Result<Option<PathBuf>> {
    db.query_row(
        "SELECT path FROM project_backings WHERE repo=?",
        [repo],
        |r| r.get::<_, String>(0),
    )
    .optional()
    .map(|r| r.map(PathBuf::from))
    .map_err(err)
}
pub fn store_backing(db: &Connection, repo: &str, path: &Path) -> Result<()> {
    db.execute(
        "INSERT INTO project_backings(repo,path) VALUES(?,?)",
        params![repo, path.to_str().ok_or("Invalid path")?],
    )
    .map_err(err)?;
    Ok(())
}
pub fn prepare(db: &Connection, repo: &str, source: &Path, folder: &Path) -> Result<PathBuf> {
    let existing = backing(db, repo)?;
    let managed = existing
        .clone()
        .unwrap_or_else(|| folder.join(".repository"));
    if existing.is_none() && managed.exists() {
        if git(
            &managed,
            &["config", "--local", "--get", "eupalinos.project"],
        )
        .ok()
        .as_deref()
        .map(str::trim_end)
            != Some(repo)
        {
            return Err("The project storage folder is already in use".into());
        }
        store_backing(db, repo, &managed)?;
    } else if existing.is_none() {
        let staging = tempfile::tempdir_in(folder).map_err(err)?;
        let checkout = staging.path().join("checkout");
        let mut cmd = git_cmd(folder);
        cmd.args([
            "-c",
            "core.hooksPath=/dev/null",
            "clone",
            "--no-local",
            "--",
        ])
        .arg(source)
        .arg(&checkout);
        output(cmd)?;
        git(&checkout, &["remote", "remove", "origin"])?;
        if let Ok(url) = git(source, &["remote", "get-url", "origin"]) {
            git(&checkout, &["remote", "add", "origin", url.trim_end()])?;
            if let Ok(urls) = git(source, &["config", "--get-all", "remote.origin.pushurl"]) {
                for url in urls.lines() {
                    git(
                        &checkout,
                        &["config", "--add", "remote.origin.pushurl", url],
                    )?;
                }
            }
        }
        for k in ["user.name", "user.email"] {
            if let Ok(v) = git(source, &["config", "--local", "--get", k]) {
                git(&checkout, &["config", k, v.trim_end()])?;
            }
        }
        git(&checkout, &["config", "eupalinos.project", repo])?;
        fs::rename(checkout, &managed).map_err(err)?;
        store_backing(db, repo, &managed)?;
    }
    if managed != source {
        git(
            &managed,
            &[
                "fetch",
                "--prune",
                "--no-tags",
                "--no-write-fetch-head",
                "--no-recurse-submodules",
                "--",
                source.to_str().ok_or("Invalid source path")?,
                "+refs/heads/*:refs/remotes/eupalinos-source/*",
                "+refs/remotes/*:refs/eupalinos/remotes/*",
                "+refs/remotes/origin/*:refs/remotes/eupalinos-origin/*",
                "+refs/tags/*:refs/eupalinos/tags/*",
            ],
        )?;
    }
    Ok(managed)
}
pub fn workspace_name(branch: &str, key: &str) -> String {
    if branch.is_empty() {
        format!(".workspace-{key}")
    } else {
        format!("{}-{}", slug(branch), &key[..8])
    }
}
pub fn branch_link(path: &Path, branch: &str, key: &str) -> Result<()> {
    let Some(name) = path.file_name().and_then(|n| n.to_str()) else {
        return Ok(());
    };
    if branch.is_empty() || name != format!(".workspace-{key}") {
        return Ok(());
    }
    let link = path.with_file_name(workspace_name(branch, key));
    if fs::read_link(&link).is_ok_and(|v| v == Path::new(name)) {
        return Ok(());
    }
    std::os::unix::fs::symlink(name, link).map_err(err)
}
pub fn remove_branch_link(path: &Path, branch: &str, key: &str) -> Result<()> {
    if branch.is_empty()
        || path.file_name().and_then(|s| s.to_str()) != Some(format!(".workspace-{key}").as_str())
    {
        return Ok(());
    }
    let link = path.with_file_name(workspace_name(branch, key));
    if fs::read_link(&link).ok().as_deref() == path.file_name().map(Path::new) {
        fs::remove_file(link).map_err(err)?;
    }
    Ok(())
}
pub fn check_projects(db: &Connection, projects: &Path) -> Result<()> {
    let chosen = setting(db, "storage_root");
    if !chosen.is_empty() && !Path::new(&chosen).is_dir() {
        return Err("The workspace folder is unavailable. Choose a folder in Settings.".into());
    }
    let ancestor = projects
        .ancestors()
        .find(|p| p.exists())
        .ok_or("Invalid workspace folder")?;
    let resolved = ancestor
        .canonicalize()
        .map_err(err)?
        .join(projects.strip_prefix(ancestor).map_err(err)?);
    for row in crate::db::rows(db, "SELECT path FROM repos", [])?
        .as_array()
        .into_iter()
        .flatten()
    {
        if row["path"]
            .as_str()
            .and_then(|s| Path::new(s).canonicalize().ok())
            .is_some_and(|source| resolved.starts_with(source))
        {
            return Err("Choose a workspace folder outside the source repository".into());
        }
    }
    if fs::symlink_metadata(projects).is_ok_and(|m| !m.is_dir()) {
        return Err("The projects path must be a directory".into());
    }
    Ok(())
}
pub fn sources(projects: &Path) -> Result<PathBuf> {
    fs::create_dir_all(projects).map_err(err)?;
    let sources = projects.join(".sources");
    directory(&sources)?;
    Ok(sources)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{db, git};
    use serde_json::json;

    #[test]
    fn workspaces_on_different_storage_roots_leave_the_source_untouched() {
        let tmp = tempfile::tempdir().unwrap();
        let source = tmp.path().join("source");
        git::tests::repository(&source);
        fs::write(source.join("unsaved.txt"), "source only").unwrap();
        let refs = git(&source, &["show-ref"]).unwrap();
        let trees = git(&source, &["worktree", "list", "--porcelain"]).unwrap();
        let data = tmp.path().join("db");
        db::init(&data).unwrap();
        let mut db = db::open(&data).unwrap();
        let first_store = tmp.path().join("first/projects");
        let second_store = tmp.path().join("second/projects");
        let repo =
            git::dispatch(&mut db, &first_store, "repo_add", &json!({"path":source})).unwrap();
        let create = |db: &mut Connection, store: &Path, branch: &str| {
            git::dispatch(
                db,
                store,
                "root_add",
                &json!({"repo":repo["id"],"branch":branch,"name":branch}),
            )
        };
        assert!(create(&mut db, &source.join("projects"), "bad/location").is_err());
        assert!(!source.join("projects").exists());
        let one = create(&mut db, &first_store, "feat/one").unwrap();
        let two = create(&mut db, &second_store, "feat/two").unwrap();
        let first = db::root(&db, one["root"].as_str().unwrap()).unwrap();
        let second = db::root(&db, two["root"].as_str().unwrap()).unwrap();
        assert!(first.starts_with(first_store) && second.starts_with(second_store));
        fs::write(first.join("hello.txt"), "only here").unwrap();
        assert_eq!(
            fs::read_to_string(second.join("hello.txt")).unwrap(),
            "before\n"
        );
        assert_eq!(
            fs::read_to_string(source.join("hello.txt")).unwrap(),
            "before\n"
        );
        assert!(!second.join("unsaved.txt").exists());
        let legacy = tmp.path().join("NAC/workspaces");
        for archive in [true, false] {
            git::archive::set_archived(
                &mut db,
                &legacy,
                two["space"].as_str().unwrap(),
                archive,
                &[],
                &[],
                false,
            )
            .unwrap();
            assert_eq!(second.is_dir(), !archive);
        }
        assert_eq!(git(&source, &["show-ref"]).unwrap(), refs);
        assert_eq!(
            git(&source, &["worktree", "list", "--porcelain"]).unwrap(),
            trees
        );
    }
}
