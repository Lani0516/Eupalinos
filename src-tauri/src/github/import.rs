use super::{gh, slug, tool, valid_name};
use crate::{
    db::{arg, err, id, Result},
    git::{git, storage},
};
use rusqlite::{params, Connection, OptionalExtension};
use serde_json::{json, Value};
use std::{
    path::Path,
    process::{Command, Stdio},
};

pub fn list(dir: &Path, v: &Value) -> Result<Value> {
    let page = v["page"].as_u64().unwrap_or(1).clamp(1, 10000);
    let gh_path =
        tool(dir, "gh").ok_or("Install GitHub CLI and sign in to browse private repositories.")?;
    let result=gh(&gh_path,&["api","--hostname","github.com",&format!("user/repos?per_page=60&page={page}&sort=pushed&affiliation=owner,collaborator,organization_member"),"--jq","map({name:.full_name,private:.private})"])?;
    let items = result.as_array().ok_or("Invalid GitHub repository list")?;
    Ok(json!({"items":items,"more":items.len()==60}))
}

fn remote(input: &str) -> Result<(String, String, Option<String>)> {
    let input = input.trim();
    let short = input
        .split_once('/')
        .filter(|(a, b)| valid_name(a) && valid_name(b));
    let github = slug(input).or_else(|| short.map(|(a, b)| format!("{a}/{b}")));
    if let Some(s) = github {
        let name = s.split('/').next_back().unwrap().to_owned();
        return Ok((format!("https://github.com/{s}.git"), name, Some(s)));
    }
    let url = tauri::Url::parse(input)
        .map_err(|_| "Enter a repository HTTPS or SSH URL, or owner/repository.")?;
    let name = url
        .path_segments()
        .and_then(|mut p| p.rfind(|s| !s.is_empty()))
        .unwrap_or("");
    let name = name.strip_suffix(".git").unwrap_or(name);
    if !matches!(url.scheme(), "https" | "ssh")
        || url.host_str().is_none()
        || url.password().is_some()
        || url.query().is_some()
        || url.fragment().is_some()
        || (url.scheme() == "https" && !url.username().is_empty())
        || !valid_name(name)
    {
        return Err("Enter a repository HTTPS or SSH URL without embedded credentials.".into());
    }
    Ok((url.to_string(), name.to_owned(), None))
}
pub fn create(
    db: &mut Connection,
    data: &Path,
    projects: &Path,
    v: &Value,
    quick: bool,
) -> Result<Value> {
    let (url, name, github) = if quick {
        let name = arg(v, "name")?.trim();
        if name.chars().count() > 100
            || name.starts_with('.')
            || name.contains(['/', '\\'])
            || name.chars().any(char::is_control)
        {
            return Err("Invalid project name".into());
        }
        (String::new(), name.to_owned(), None)
    } else {
        remote(arg(v, "url")?)?
    };
    let existing = |db: &Connection| -> Result<Option<String>> {
        db.query_row(
            "SELECT repo FROM project_imports WHERE url=?",
            [&url],
            |r| r.get(0),
        )
        .optional()
        .map_err(err)
    };
    if let Some(repo) = existing(db)? {
        return Ok(json!({"id":repo}));
    }
    storage::check_projects(db, projects)?;
    let owner = tempfile::Builder::new()
        .prefix("project-")
        .tempdir_in(storage::sources(projects)?)
        .map_err(err)?;
    let checkout = owner.path().join(&name);
    if quick {
        std::fs::create_dir(&checkout).map_err(err)?;
        git(&checkout, &["init", "-q", "-b", "main"])?;
        git(
            &checkout,
            &[
                "-c",
                "user.name=Eupalinos",
                "-c",
                "user.email=local@eupalinos.invalid",
                "-c",
                "commit.gpgsign=false",
                "-c",
                "core.hooksPath=/dev/null",
                "commit",
                "--allow-empty",
                "-qm",
                "Initial commit",
            ],
        )?;
    } else {
        let authenticated = github.as_ref().and_then(|_| tool(data, "gh")).filter(|gh| {
            let mut probe = Command::new(gh);
            probe.args(["auth", "status", "--hostname", "github.com", "--active"]);
            super::run(probe, 32768).is_ok()
        });
        let mut cmd = if let (Some(slug), Some(gh)) = (&github, authenticated) {
            let mut c = Command::new(gh);
            c.args(["repo", "clone", slug]).arg(&checkout);
            c
        } else {
            if cfg!(feature = "desktop-qa") {
                return Err("QA only clones fixture GitHub projects".into());
            }
            let mut c = Command::new("/usr/bin/git");
            c.args([
                "-c",
                "protocol.allow=never",
                "-c",
                "protocol.https.allow=always",
                "-c",
                "protocol.ssh.allow=always",
                "clone",
                "--",
                &url,
            ])
            .arg(&checkout);
            c
        };
        let result = cmd
            .env("GH_PROMPT_DISABLED", "1")
            .env("GIT_TERMINAL_PROMPT", "0")
            .env("GIT_SSH_COMMAND", "ssh -o BatchMode=yes")
            .env("PATH", crate::agent::search_path())
            .stdin(Stdio::null())
            .output()
            .map_err(err)?;
        if !result.status.success() {
            return Err(
                "Clone failed. Check the repository address and your Git credentials.".into(),
            );
        }
        crate::git::default_base(&checkout)?;
    }
    let tx = db
        .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
        .map_err(err)?;
    if let Some(repo) = existing(&tx)? {
        return Ok(json!({"id":repo}));
    }
    let repo = id();
    tx.execute(
        "INSERT INTO repos(id,name,path) VALUES(?,?,?)",
        params![repo, name, checkout.to_str()],
    )
    .map_err(err)?;
    storage::store_backing(&tx, &repo, &checkout)?;
    if !quick {
        tx.execute(
            "INSERT INTO project_imports VALUES(?,?)",
            params![url, repo],
        )
        .map_err(err)?;
    }
    tx.commit().map_err(err)?;
    let _ = owner.keep();
    Ok(json!({"id":repo}))
}
