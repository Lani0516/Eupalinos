use crate::ServerResult;
use serde_json::{json, Value};
use std::{
    collections::BTreeMap,
    env,
    ffi::OsString,
    os::unix::{fs::PermissionsExt, process::CommandExt},
    path::{Path, PathBuf},
    process::{Command, ExitCode},
};

// The desktop's Settings → Agents accepts an executable. These launchers add a per-process
// MCP configuration, then exec the original CLI so stdin, signals and session resume still work.
pub fn launch(provider: &str) -> ExitCode {
    match start(provider) {
        Ok(()) => ExitCode::SUCCESS,
        Err(error) => {
            eprintln!("Conductor Pro tools: {error}");
            ExitCode::FAILURE
        }
    }
}

fn start(provider: &str) -> ServerResult<()> {
    let args: Vec<OsString> = env::args_os().skip(1).collect();
    let launcher = env::current_exe()?;
    let cli = env::split_paths(&env::var_os("PATH").unwrap_or_default())
        .filter(|dir| dir.is_absolute())
        .map(|dir| dir.join(provider))
        .find(|path| {
            path.metadata()
                .is_ok_and(|m| m.is_file() && m.permissions().mode() & 0o111 != 0)
                && path.canonicalize().is_ok_and(|p| p != launcher)
        })
        .ok_or_else(|| format!("Cannot find the {provider} CLI on PATH"))?;
    let mut cmd = Command::new(cli);
    let chat = chat_mode(provider, &args);
    if let (Some(read_only), Some(workspace), Some(id)) = (
        chat,
        env::var_os("CONDUCTOR_WORKSPACE_PATH"),
        env::var_os("CONDUCTOR_WORKSPACE_ID"),
    ) {
        let server = launcher.with_file_name("conductor-pro-tools");
        if !server.is_file() {
            return Err(
                "Keep conductor-pro-tools in the same directory as the agent launcher".into(),
            );
        }
        let data_dir = match env::var_os("CONDUCTOR_PRO_DATA_DIR") {
            Some(dir) => PathBuf::from(dir),
            None => PathBuf::from(env::var_os("HOME").ok_or("No application data directory")?)
                .join("Library/Application Support/dev.conductorpro.desktop"),
        };
        let mut server_args = vec![
            OsString::from("--workspace"),
            workspace,
            OsString::from("--desktop-context"),
            data_dir.join("workspace.sqlite3").into_os_string(),
            id,
        ];
        if let Some(port) = env::var_os("CONDUCTOR_PORT") {
            server_args.extend(["--port".into(), port]);
        }
        if read_only {
            server_args.push("--read-only".into());
        }
        let strings = server_args
            .into_iter()
            .map(|arg| arg.into_string())
            .collect::<Result<Vec<_>, _>>()
            .map_err(|_| "MCP configuration requires UTF-8 paths")?;
        register(
            &mut cmd,
            provider,
            server.to_str().ok_or("Invalid server path")?,
            &strings,
            &launcher_environment(),
        )?;
    }
    Err(cmd.args(args).exec().into())
}

/// Match the desktop's structured chat invocation, stopping before OpenCode's literal prompt.
/// Other commands (including the interactive terminal) retain the CLI's own configuration.
fn chat_mode(provider: &str, args: &[OsString]) -> Option<bool> {
    let flags: Vec<_> = args
        .iter()
        .take_while(|s| *s != "--")
        .filter_map(|s| s.to_str())
        .collect();
    let option = |key: &str| {
        flags.iter().enumerate().rev().find_map(|(i, value)| {
            if *value == key {
                flags.get(i + 1).copied()
            } else {
                value.strip_prefix(key)?.strip_prefix('=')
            }
        })
    };
    match provider {
        "codex" if flags.contains(&"exec") => Some(option("--sandbox") != Some("workspace-write")),
        "claude" if flags.contains(&"-p") => Some(option("--permission-mode") == Some("plan")),
        "opencode" if flags.first() == Some(&"run") => Some(option("--agent") == Some("plan")),
        _ => None,
    }
}

fn launcher_environment() -> BTreeMap<&'static str, String> {
    [
        "CONDUCTOR_WORKSPACE_ID",
        "CONDUCTOR_WORKSPACE_NAME",
        "CONDUCTOR_WORKSPACE_PATH",
        "CONDUCTOR_ROOT_PATH",
        "CONDUCTOR_DEFAULT_BRANCH",
        "CONDUCTOR_IS_LOCAL",
        "CONDUCTOR_PORT",
    ]
    .into_iter()
    .filter_map(|key| env::var(key).ok().map(|value| (key, value)))
    .collect()
}

/// Attach a stdio server to this CLI invocation. The embedded server reads its checkout's
/// environment from the desktop database; other workspaces' environment values stay private.
pub fn register_chat_server(
    cmd: &mut Command,
    provider: &str,
    server: &Path,
    args: &[String],
) -> ServerResult<()> {
    register(
        cmd,
        provider,
        server.to_str().ok_or("Invalid MCP executable path")?,
        args,
        &BTreeMap::new(),
    )
}

fn register(
    cmd: &mut Command,
    provider: &str,
    server: &str,
    args: &[String],
    context: &BTreeMap<&str, String>,
) -> ServerResult<()> {
    match provider {
        "codex" => {
            // Each quoted JSON string is also a TOML basic string. Pass the whole override
            // as a single argv value so spaces and quotes in worktree names survive.
            let entry = format!(
                "mcp_servers.conductor_pro={{command={},args={},env_vars={}}}",
                serde_json::to_string(server)?,
                serde_json::to_string(args)?,
                serde_json::to_string(&context.keys().collect::<Vec<_>>())?
            )
            .replace('\u{7f}', "\\u007f");
            cmd.arg("-c").arg(entry);
        }
        "claude" => {
            let config = json!({"mcpServers":{"conductor_pro":{"type":"stdio","command":server,"args":args,"env":context}}});
            cmd.arg("--mcp-config").arg(config.to_string());
        }
        "opencode" => {
            // OpenCode accepts JSONC. Keep existing inline settings and other MCP servers.
            let inline = cmd
                .get_envs()
                .find(|(key, _)| *key == "OPENCODE_CONFIG_CONTENT")
                .map(|(_, value)| value.map(|s| s.to_owned()))
                .unwrap_or_else(|| env::var_os("OPENCODE_CONFIG_CONTENT"));
            let mut config = match inline
                .as_deref()
                .map(|s| {
                    s.to_str()
                        .ok_or("OpenCode inline configuration must be UTF-8")
                })
                .transpose()?
            {
                Some(existing) if !existing.trim().is_empty() => {
                    jsonc_parser::parse_to_serde_value::<Option<Value>>(
                        existing,
                        &Default::default(),
                    )?
                    .unwrap_or_else(|| json!({}))
                }
                _ => json!({}),
            };
            let obj = config
                .as_object_mut()
                .ok_or("OpenCode inline configuration must be an object")?;
            let servers = obj
                .entry("mcp")
                .or_insert_with(|| json!({}))
                .as_object_mut()
                .ok_or("OpenCode mcp configuration must be an object")?;
            let command: Vec<_> = std::iter::once(server)
                .chain(args.iter().map(String::as_str))
                .collect();
            servers.insert(
                "conductor_pro".into(),
                json!({"type":"local","command":command,"enabled":true,"environment":context}),
            );
            cmd.env("OPENCODE_CONFIG_CONTENT", config.to_string());
        }
        _ => return Err(format!("Unsupported agent launcher: {provider}").into()),
    }
    Ok(())
}

pub(crate) fn run_action(database: &Path, space: &str, checkout: &Path) -> ServerResult<String> {
    let db = crate::desktop::open_query_only(database)
        .map_err(|e| format!("Cannot open the desktop workspace database: {e}"))?;
    let action = db
        .query_row(
            "SELECT COALESCE(repos.action, '') FROM roots JOIN repos ON repos.id = roots.repo
         WHERE roots.space = ?1 AND roots.path = ?2",
            rusqlite::params![space, checkout.to_str().ok_or("Invalid workspace path")?],
            |row| row.get(0),
        )
        .map_err(|e| format!("Cannot resolve this desktop checkout's Run action: {e}"))?;
    Ok(action)
}
