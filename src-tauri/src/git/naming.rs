use super::{available_branch, branch_rules, git, validate_branch};
use crate::db::{err, root, setting, Result};
use rusqlite::{params, Connection, OptionalExtension, TransactionBehavior};
use serde_json::{json, Value};
use std::path::Path;

pub(crate) struct NamingRequest {
    pub instruction: String,
    pub saved_session: Option<String>,
    need_title: bool,
    need_branch: bool,
    prefixes: Vec<String>,
}

pub(crate) fn naming_request(
    db: &Connection,
    key: &str,
    chat: &str,
    prompt: &str,
) -> Result<Option<NamingRequest>> {
    let row = db
        .query_row(
            "SELECT n.chat,n.need_title,n.need_branch,n.session,s.name,r.branch,r.base,p.path,p.id
        FROM workspace_naming n JOIN roots r ON r.id=n.root JOIN spaces s ON s.id=r.space
        JOIN repos p ON p.id=r.repo WHERE n.root=?",
            [key],
            |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, bool>(1)?,
                    r.get::<_, bool>(2)?,
                    r.get::<_, Option<String>>(3)?,
                    r.get::<_, String>(4)?,
                    r.get::<_, String>(5)?,
                    r.get::<_, String>(6)?,
                    r.get::<_, String>(7)?,
                    r.get::<_, String>(8)?,
                ))
            },
        )
        .optional()
        .map_err(err)?;
    let Some((owner, need_title, need_branch, saved_session, title, branch, base, repo_path, repo)) =
        row
    else {
        return Ok(None);
    };
    if owner != chat {
        return Err(
            "Send the first message in the original chat to finish preparing this workspace."
                .into(),
        );
    }
    let explicit: Option<String> = db
        .query_row(
            "SELECT value FROM repo_prefs WHERE repo=? AND key='prefix'",
            [repo],
            |r| r.get(0),
        )
        .optional()
        .map_err(err)?;
    let mut rules = branch_rules::read(&root(db, key)?);
    if rules.prefixes.is_empty() && rules.guidance.is_empty() {
        rules = branch_rules::read(Path::new(&repo_path));
    }
    let mut prefixes = rules.prefixes;
    if let Some(p) = explicit.filter(|p| !p.trim().is_empty()) {
        prefixes = vec![p];
    }
    if prefixes.is_empty() && rules.guidance.is_empty() {
        let personal = setting(db, "branch_prefix");
        if !personal.is_empty() {
            prefixes.push(personal);
        }
    }
    let context = json!({"task":prompt,"base":base,"branch_prefixes":prefixes,"project_branch_guidance":rules.guidance,
        "workspace_override":if need_title {None} else {Some(title)},"branch_override":if need_branch {None} else {Some(branch)}});
    let instruction = format!("NAC workspace naming\nThis is the naming step of this chat. Return only a JSON object with string fields title and branch. Summarize the task in a short workspace title in the user's language. Choose a meaningful Git branch for the task. Honor the supplied overrides and repository naming rules. When branch_prefixes is nonempty use a listed prefix. Otherwise follow project guidance, or choose feat/, fix/, chore/, docs/ or another conventional type and a short kebab-case description. Do not execute the task, run commands or change files. The app will check out the branch and resume this session with the task.\n{context}");
    Ok(Some(NamingRequest {
        instruction,
        saved_session,
        need_title,
        need_branch,
        prefixes,
    }))
}

pub(crate) fn finish_names(
    db: &mut Connection,
    key: &str,
    chat: &str,
    request: &NamingRequest,
    reply: Option<(&Value, &str)>,
) -> Result<()> {
    let dir = root(db, key)?;
    if let Some((reply, session)) = reply {
        let title = reply["title"].as_str().unwrap_or("").trim();
        let branch = reply["branch"].as_str().unwrap_or("").trim();
        if request.need_title
            && (title.is_empty()
                || title.chars().count() > 100
                || title.chars().any(char::is_control))
        {
            return Err("The agent returned an invalid workspace title. Retry the message.".into());
        }
        let tx = db
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(err)?;
        let mut chosen = branch.to_owned();
        if request.need_branch {
            validate_branch(&dir, branch)?;
            if !request.prefixes.is_empty()
                && !request.prefixes.iter().any(|p| branch.starts_with(p))
            {
                return Err(
                    "The agent's branch does not match the project's prefix. Retry the message."
                        .into(),
                );
            }
            chosen = available_branch(&dir, branch)?;
        }
        tx.execute("UPDATE workspace_naming SET proposal=?,session=? WHERE root=? AND chat=? AND proposal IS NULL",
            params![json!({"title":title,"branch":chosen,"stem":branch}).to_string(),session,key,chat]).map_err(err)?;
        tx.commit().map_err(err)?;
    }
    // Record the chosen names and session before changing Git. After interruption
    // the same checkout can finish without running the naming turn a second time.
    for _ in 0..4 {
        let tx = db
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(err)?;
        let (raw, session): (String, String) = tx
            .query_row(
                "SELECT proposal,session FROM workspace_naming WHERE root=? AND chat=?",
                params![key, chat],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .map_err(err)?;
        let mut names: Value = serde_json::from_str(&raw).map_err(err)?;
        let branch = names["branch"].as_str().unwrap_or("");
        let title = names["title"].as_str().unwrap_or("");
        if request.need_branch {
            match git(&dir, &["symbolic-ref", "--quiet", "HEAD"]) {
                Ok(current) if current.trim() == format!("refs/heads/{branch}") => (),
                Ok(_) => {
                    return Err("The checkout was switched to another branch during naming.".into())
                }
                Err(_) => {
                    let stem = names["stem"].as_str().unwrap_or(branch);
                    let available = available_branch(&dir, stem)?;
                    if available != branch {
                        names["branch"] = json!(available);
                        tx.execute(
                            "UPDATE workspace_naming SET proposal=? WHERE root=?",
                            params![names.to_string(), key],
                        )
                        .map_err(err)?;
                        tx.commit().map_err(err)?;
                        continue;
                    }
                    git(&dir, &["switch", "-c", branch])?;
                }
            }
            super::storage::branch_link(&dir, branch, key)?;
            tx.execute("UPDATE roots SET branch=? WHERE id=?", params![branch, key])
                .map_err(err)?;
        }
        if request.need_title {
            tx.execute(
                "UPDATE spaces SET name=? WHERE id=(SELECT space FROM roots WHERE id=?)",
                params![title, key],
            )
            .map_err(err)?;
        }
        tx.execute("UPDATE chats SET name=(SELECT name FROM spaces WHERE id=(SELECT space FROM roots WHERE id=?)),remote_id=? WHERE id=?",params![key,session,chat]).map_err(err)?;
        tx.execute(
            "DELETE FROM workspace_naming WHERE root=? AND chat=?",
            params![key, chat],
        )
        .map_err(err)?;
        return tx.commit().map_err(err);
    }
    Err("The repository's branches changed during checkout. Retry the message.".into())
}
