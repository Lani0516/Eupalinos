use crate::{
    agent,
    db::{self, err, Result},
};
use conductor_pro_tools::DesktopCheckout;
use std::{
    ffi::{OsStr, OsString},
    path::{Path, PathBuf},
    process::Command,
};

pub fn configure(
    cli: &mut Command,
    provider: &str,
    data_dir: &Path,
    root: &str,
    plan: bool,
) -> Result<()> {
    let executable = std::env::current_exe().map_err(err)?;
    let database = std::path::absolute(data_dir.join("workspace.sqlite3")).map_err(err)?;
    let mode = if plan { "plan" } else { "code" };
    if provider == "cursor" {
        // Cursor reads a project/user-approved mcp.json. Its interpolated values bind that
        // static entry to this launch even if other chats use a different checkout or mode.
        cli.env("CONDUCTOR_PRO_MCP_EXECUTABLE", executable)
            .env("CONDUCTOR_PRO_MCP_DATABASE", database)
            .env("CONDUCTOR_PRO_MCP_ROOT", root)
            .env("CONDUCTOR_PRO_MCP_MODE", mode);
        return Ok(());
    }
    let args = [
        "--workspace-tools".into(),
        "--desktop-chat".into(),
        database
            .into_os_string()
            .into_string()
            .map_err(|_| "Invalid database path")?,
        root.into(),
        mode.into(),
    ];
    conductor_pro_tools::register_chat_server(cli, provider, &executable, &args).map_err(err)
}

// This branch runs before Tauri creates a window, opens the main database or takes the app
// instance lock. The same signed executable also hosts the short-lived WebKit preview process.
pub fn run(args: impl Iterator<Item = OsString>) -> Result<()> {
    let mut args = args.peekable();
    if args.peek().map(|s| s.as_os_str()) != Some(OsStr::new("--desktop-chat")) {
        return conductor_pro_tools::run(args).map_err(err);
    }
    args.next();
    let database = PathBuf::from(args.next().ok_or("Missing chat database")?);
    let root_id = args
        .next()
        .and_then(|s| s.into_string().ok())
        .ok_or("Missing checkout ID")?;
    let plan = match args.next().as_deref().and_then(OsStr::to_str) {
        Some("plan") => true,
        Some("code") => false,
        _ => return Err("Invalid workspace tool mode".into()),
    };
    if args.next().is_some() {
        return Err("Unexpected desktop tool arguments".into());
    }
    let checkout = DesktopCheckout { database, root_id };
    let db = checkout.open().map_err(err)?;
    let path = db::root(&db, &checkout.root_id)?;
    let action = db.query_row(
        "SELECT COALESCE(repos.action, '') FROM roots JOIN repos ON repos.id = roots.repo WHERE roots.id = ?1",
        [&checkout.root_id], |r| r.get(0)
    ).map_err(err)?;
    let mut environment = db::workspace_environment(&db, &checkout.root_id)?;
    environment.insert(
        0,
        (
            "PATH".into(),
            agent::search_path().to_string_lossy().into_owned(),
        ),
    );
    drop(db);
    conductor_pro_tools::serve_desktop(checkout, path, action, environment, plan).map_err(err)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::{json, Value};

    #[test]
    fn each_provider_binds_to_the_current_chat_and_preserves_operator_settings() {
        let temp = tempfile::tempdir().unwrap();
        let root = "checkout-id";
        let database = temp.path().join("workspace.sqlite3");
        let db = database.to_str().unwrap();
        for (plan, mode) in [(true, "plan"), (false, "code")] {
            let args = ["--workspace-tools", "--desktop-chat", db, root, mode];
            let mut cli = Command::new("claude");
            cli.env("PRIVATE_TEST_SETTING", "not-a-tool-argument");
            configure(&mut cli, "claude", temp.path(), root, plan).unwrap();
            let opts = cli.get_args().collect::<Vec<_>>();
            assert_eq!(opts[0], "--mcp-config");
            let config: Value = serde_json::from_str(opts[1].to_str().unwrap()).unwrap();
            assert_eq!(config["mcpServers"]["conductor_pro"]["args"], json!(args));
            assert_eq!(config["mcpServers"]["conductor_pro"]["env"], json!({}));

            let mut cli = Command::new("opencode");
            cli.env(
                "OPENCODE_CONFIG_CONTENT",
                r#"{"mcp":{"existing":{"enabled":false}}, /* user */ "autoupdate":false}"#,
            );
            configure(&mut cli, "opencode", temp.path(), root, plan).unwrap();
            let inline = cli
                .get_envs()
                .find(|(k, _)| *k == "OPENCODE_CONFIG_CONTENT")
                .unwrap()
                .1
                .unwrap();
            let config: Value = serde_json::from_str(inline.to_str().unwrap()).unwrap();
            assert_eq!(config["mcp"]["existing"]["enabled"], false);
            assert_eq!(config["autoupdate"], false);
            assert_eq!(
                &config["mcp"]["conductor_pro"]["command"]
                    .as_array()
                    .unwrap()[1..],
                json!(args).as_array().unwrap()
            );

            let mut cli = Command::new("cursor");
            configure(&mut cli, "cursor", temp.path(), root, plan).unwrap();
            let env: std::collections::HashMap<_, _> = cli
                .get_envs()
                .map(|(k, v)| (k.to_str().unwrap(), v.unwrap()))
                .collect();
            assert_eq!(env["CONDUCTOR_PRO_MCP_DATABASE"], database.as_os_str());
            assert_eq!(env["CONDUCTOR_PRO_MCP_ROOT"], root);
            assert_eq!(env["CONDUCTOR_PRO_MCP_MODE"], mode);
        }
    }
}
