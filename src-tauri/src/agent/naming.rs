use super::{
    cli_args, error_tail, parse, protocol_lines, valid_session, write_prompt, Jobs, ModelOptions,
};
use crate::db::{err, Result};
use serde_json::Value;
use std::{collections::HashSet, process::Command, thread};

pub(super) fn run(
    mut cmd: Command,
    jobs: &Jobs,
    chat: &str,
    provider: &str,
    options: ModelOptions,
    instruction: &str,
    db: &rusqlite::Connection,
) -> Result<(Value, String)> {
    cmd.args(cli_args(provider, None, options, true, instruction));
    let mut child = jobs.spawn(chat, &mut cmd)?;
    write_prompt(&mut child, provider, instruction);
    let stderr = child.stderr.take().unwrap();
    let errors = thread::spawn(move || error_tail(stderr));
    let mut session = None;
    let mut answer = String::new();
    let mut failure = None;
    let mut seen = HashSet::new();
    protocol_lines(child.stdout.take().unwrap(), |v| {
        crate::preferences::record_usage(db, chat, provider, &v);
        let e = parse(provider, &v, &mut seen);
        if let Some(id) = e.session.filter(|s| valid_session(s)) {
            session = Some(id);
        }
        for (role, text) in e.messages {
            if role == "assistant" && answer.len() + text.len() <= 16384 {
                answer.push_str(&text);
            }
            if role == "error" {
                failure = Some(text);
            }
        }
        if answer.is_empty() && v["type"] == "result" && v["is_error"] != true {
            if let Some(text) = v["result"].as_str().filter(|s| s.len() <= 16384) {
                answer.push_str(text);
            }
        }
    });
    let status = child.wait().map_err(err)?;
    let diagnostic = errors.join().unwrap_or_default();
    {
        let mut jobs = jobs.0.lock().unwrap();
        let job = jobs.get_mut(chat).ok_or("Chat is closed")?;
        job.pid = None;
        if job.cancelled {
            return Err("Cancelled".into());
        }
    }
    if let Some(msg) = failure {
        return Err(msg);
    }
    if !status.success() {
        return Err(if diagnostic.is_empty() {
            format!("Workspace naming failed ({status})")
        } else {
            diagnostic
        });
    }
    let answer = answer.trim();
    let body = answer
        .strip_prefix("```json")
        .or_else(|| answer.strip_prefix("```"))
        .and_then(|s| s.strip_suffix("```"))
        .unwrap_or(answer);
    let names = serde_json::from_str(body.trim())
        .map_err(|_| "The agent did not return workspace names. Retry the message.".to_string())?;
    Ok((
        names,
        session.ok_or("The agent did not return a session ID for this workspace.")?,
    ))
}
