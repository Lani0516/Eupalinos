use super::{gh, run, slug, tool};
use crate::{
    db::{self, arg, err, Result},
    git::{close, git, git_cmd},
};
use rusqlite::Connection;
use serde_json::{json, Value};
use std::{collections::BTreeSet, fs, io::Write, path::Path, process::Command};

pub(super) fn preview(db: &Connection, data: &Path, root: &str) -> Result<Value> {
    let mut info = close::root_preview(db, root, true)?;
    let dir = db::root(db, root)?;
    let fetch = git(&dir, &["remote", "get-url", "origin"])?;
    let push = git(&dir, &["remote", "get-url", "--push", "--all", "origin"])?;
    let repo =
        slug(fetch.trim()).ok_or("Configure a github.com origin to create a pull request.")?;
    if push.lines().count() != 1 || slug(push.trim()).as_deref() != Some(&repo) {
        return Err("The push destination must be the reviewed GitHub origin.".into());
    }
    let exe = tool(data, "gh")
        .ok_or("GitHub CLI is not installed. Open Settings → Account to connect it.")?;
    let project = format!("github.com/{repo}");
    let remote = gh(
        &exe,
        &["repo", "view", &project, "--json", "defaultBranchRef"],
    )?;
    let default = remote["defaultBranchRef"]["name"]
        .as_str()
        .ok_or("GitHub did not return a base branch.")?;
    let source = info["base"].as_str().unwrap_or("");
    let candidate = source
        .strip_prefix("refs/remotes/origin/")
        .or_else(|| source.strip_prefix("origin/"))
        .or_else(|| source.strip_prefix("refs/heads/"))
        .unwrap_or(source);
    let base = if !source.starts_with("refs/tags/")
        && git(
            &dir,
            &[
                "show-ref",
                "--verify",
                "--quiet",
                &format!("refs/remotes/origin/{candidate}"),
            ],
        )
        .is_ok()
    {
        candidate
    } else {
        default
    };
    let branch = info["branch"].as_str().unwrap_or("");
    if branch.is_empty() {
        return Err("Finish naming the workspace branch before creating a pull request.".into());
    }
    if branch == base {
        return Err("The PR head and base are the same branch.".into());
    }
    let title: String = db
        .query_row(
            "SELECT name FROM spaces WHERE id=(SELECT space FROM roots WHERE id=?)",
            [root],
            |r| r.get(0),
        )
        .map_err(err)?;
    info["target"] = json!(base);
    info["slug"] = json!(repo);
    info["title"] = json!(title);
    Ok(info)
}
fn pathspec(path: &Path, paths: impl Iterator<Item = String>) -> Result<()> {
    let mut f = fs::File::create(path).map_err(err)?;
    for p in paths {
        f.write_all(p.as_bytes())
            .and_then(|_| f.write_all(&[0]))
            .map_err(err)?;
    }
    Ok(())
}
// A path-limited commit leaves unrelated staged changes in the index. Prepare
// on a private copy and install it under Git's index lock only after success.
fn commit_files(
    dir: &Path,
    selected: &BTreeSet<String>,
    files: &[Value],
    title: &str,
) -> Result<()> {
    if selected.is_empty() {
        return Ok(());
    }
    let index = std::path::PathBuf::from(
        git(
            dir,
            &["rev-parse", "--path-format=absolute", "--git-path", "index"],
        )?
        .trim_end(),
    );
    let admin = index.parent().ok_or("Git index directory is missing")?;
    if [
        "MERGE_HEAD",
        "CHERRY_PICK_HEAD",
        "REVERT_HEAD",
        "rebase-apply",
        "rebase-merge",
        "sequencer",
    ]
    .iter()
    .any(|n| admin.join(n).exists())
    {
        return Err("Finish the current Git operation before committing a pull request.".into());
    }
    let scratch = tempfile::tempdir_in(admin).map_err(err)?;
    let alt = scratch.path().join("index");
    let spec = scratch.path().join("paths");
    pathspec(&spec, selected.iter().cloned())?;
    let lock = index.with_file_name("index.lock");
    let mut output = fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&lock)
        .map_err(|e| format!("Git index is busy: {e}"))?;
    let result = (|| {
        fs::copy(&index, &alt).map_err(err)?;
        let apply = |args: &[&str]| -> Result<()> {
            let out = git_cmd(dir)
                .env("GIT_INDEX_FILE", &alt)
                .args(args)
                .output()
                .map_err(err)?;
            if out.status.success() {
                Ok(())
            } else {
                Err(String::from_utf8_lossy(&out.stderr).trim().to_owned())
            }
        };
        let new: Vec<_> = files
            .iter()
            .filter(|f| f["status"] == "??")
            .filter_map(|f| f["path"].as_str())
            .filter(|p| selected.contains(*p))
            .map(str::to_owned)
            .collect();
        if !new.is_empty() {
            let new_spec = scratch.path().join("new");
            pathspec(&new_spec, new.into_iter())?;
            apply(&[
                "add",
                "--intent-to-add",
                &format!("--pathspec-from-file={}", new_spec.display()),
                "--pathspec-file-nul",
            ])?;
        }
        apply(&[
            "commit",
            "--only",
            "-m",
            title,
            &format!("--pathspec-from-file={}", spec.display()),
            "--pathspec-file-nul",
        ])?;
        std::io::copy(&mut fs::File::open(&alt).map_err(err)?, &mut output).map_err(err)?;
        output.sync_all().map_err(err)?;
        fs::rename(&lock, &index).map_err(err)
    })();
    if result.is_err() {
        let _ = fs::remove_file(lock);
    }
    result
}
fn push(dir: &Path, data: &Path, head: &str, branch: &str) -> Result<()> {
    let mut cmd = git_cmd(dir);
    #[cfg(feature = "desktop-qa")]
    {
        let bare = data.join("origin.git").canonicalize().map_err(err)?;
        cmd.args([
            "-c",
            "protocol.allow=never",
            "-c",
            "protocol.file.allow=always",
            "-c",
            &format!(
                "url.{}.insteadOf=https://github.com/other-owner/fixture.git",
                bare.display()
            ),
        ]);
    }
    #[cfg(not(feature = "desktop-qa"))]
    let _ = data;
    let out = cmd
        .args([
            "push",
            "--porcelain",
            "origin",
            &format!("{head}:refs/heads/{branch}"),
        ])
        .output()
        .map_err(err)?;
    if !out.status.success() {
        return Err(format!(
            "Push failed. Your local commit is available in the workspace. {}",
            String::from_utf8_lossy(&out.stderr).trim()
        ));
    }
    Ok(())
}
fn existing(exe: &Path, repo: &str, base: &str, branch: &str) -> Result<Option<u64>> {
    let pulls = gh(
        exe,
        &[
            "pr",
            "list",
            "--repo",
            repo,
            "--state",
            "open",
            "--base",
            base,
            "--head",
            branch,
            "--json",
            "number,isCrossRepository",
        ],
    )?;
    Ok(pulls
        .as_array()
        .ok_or("Unexpected GitHub response")?
        .iter()
        .find(|p| p["isCrossRepository"] == false)
        .and_then(|p| p["number"].as_u64()))
}
pub(super) fn create(db: &Connection, data: &Path, v: &Value) -> Result<Value> {
    let key = arg(v, "root")?;
    let info = preview(db, data, key)?;
    for k in ["token", "slug", "branch", "target"] {
        if info[k] != v[k] {
            return Err(
                "The PR contents or destination changed. Reopen the review before publishing."
                    .into(),
            );
        }
    }
    let title = arg(v, "title")?.trim();
    let body = v["body"].as_str().unwrap_or("");
    if title.chars().count() > 200 || title.chars().any(char::is_control) || body.len() > 64 * 1024
    {
        return Err("Invalid PR title or description.".into());
    }
    let files = info["files"].as_array().unwrap();
    let mut selected = BTreeSet::new();
    for val in v["paths"].as_array().ok_or("Missing reviewed files")? {
        let path = val.as_str().ok_or("Invalid path")?;
        if !files.iter().any(|f| f["path"] == path) {
            return Err("A selected file changed. Review the current files.".into());
        }
        selected.insert(path.to_owned());
    }
    let dir = db::root(db, key)?;
    let exe = tool(data, "gh").ok_or("GitHub CLI is unavailable")?;
    let slug = arg(&info, "slug")?;
    let repo = format!("github.com/{slug}");
    let branch = arg(&info, "branch")?;
    let base = arg(&info, "target")?;
    let open = existing(&exe, &repo, base, branch)?;
    if close::root_preview(db, key, true)?["token"] != info["token"] {
        return Err("The checkout changed during PR review. Review the files again.".into());
    }
    if open.is_none() && selected.is_empty() {
        let tracking = format!("refs/remotes/origin/{base}");
        if git(&dir, &["show-ref", "--verify", "--quiet", &tracking]).is_ok()
            && git(
                &dir,
                &["diff", "--quiet", &format!("{tracking}...HEAD"), "--"],
            )
            .is_ok()
        {
            return Err(
                "Select a changed file to commit. This branch has no committed changes for the PR."
                    .into(),
            );
        }
    }
    commit_files(&dir, &selected, files, title)?;
    let head = if selected.is_empty() {
        arg(&info, "head")?.to_owned()
    } else {
        git(
            &dir,
            &["rev-parse", "--verify", &format!("refs/heads/{branch}")],
        )?
    };
    push(&dir, data, head.trim(), branch)?;
    let number = if let Some(n) = open {
        n
    } else {
        let mut description = tempfile::NamedTempFile::new().map_err(err)?;
        description.write_all(body.as_bytes()).map_err(err)?;
        let mut cmd = Command::new(&exe);
        cmd.current_dir(&dir).args([
            "pr",
            "create",
            "--repo",
            &repo,
            "--base",
            base,
            "--head",
            branch,
            "--title",
            title,
            "--body-file",
            description
                .path()
                .to_str()
                .ok_or("Invalid description path")?,
        ]);
        let expected = format!("https://github.com/{slug}/pull/");
        let result = run(cmd, 32768);
        let returned = result
            .ok()
            .and_then(|b| String::from_utf8(b).ok())
            .and_then(|s| {
                s.lines().find_map(|line| {
                    line.trim()
                        .strip_prefix(&expected)
                        .and_then(|n| n.parse::<u64>().ok())
                })
            });
        match returned {Some(n)=>n,None=>existing(&exe,&repo,base,branch)?.ok_or("Branch pushed. GitHub did not confirm a pull request. Check open PRs before retrying.")?}
    };
    Ok(json!({"number":number,"url":format!("https://github.com/{slug}/pull/{number}")}))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn pr_commit_includes_reviewed_new_files_and_preserves_other_staged_changes() {
        let repo = tempfile::tempdir().unwrap();
        let dir = repo.path();
        git(dir, &["init", "-b", "main"]).unwrap();
        for (key, value) in [
            ("user.name", "Fixture"),
            ("user.email", "fixture@localhost"),
            ("commit.gpgsign", "false"),
            ("core.hooksPath", "/dev/null"),
        ] {
            git(dir, &["config", key, value]).unwrap();
        }
        fs::write(dir.join("existing"), "initial").unwrap();
        git(dir, &["add", "existing"]).unwrap();
        git(dir, &["commit", "-m", "Initial"]).unwrap();
        fs::write(dir.join("existing"), "staged").unwrap();
        git(dir, &["add", "existing"]).unwrap();
        let file = "new [local] note";
        fs::write(dir.join(file), "reviewed").unwrap();
        let files = vec![
            json!({"status":"??","path":file}),
            json!({"status":"M.","path":"existing"}),
        ];
        commit_files(
            dir,
            &BTreeSet::from([file.to_owned()]),
            &files,
            "Add reviewed note",
        )
        .unwrap();
        assert_eq!(
            git(dir, &["show", &format!("HEAD:{file}")]).unwrap(),
            "reviewed"
        );
        assert_eq!(git(dir, &["show", "HEAD:existing"]).unwrap(), "initial");
        assert_eq!(git(dir, &["show", ":existing"]).unwrap(), "staged");
        assert_eq!(
            git(dir, &["diff", "--cached", "--name-only"])
                .unwrap()
                .trim(),
            "existing"
        );
    }
}
