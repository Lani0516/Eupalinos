mod action;
mod desktop;
mod launcher;
mod snapshot;

pub use desktop::{lock_run_action, DesktopCheckout};
pub use launcher::{launch, register_chat_server};

use action::Run;
use rmcp::{
    handler::server::{router::tool::ToolRouter, wrapper::Parameters},
    model::CallToolResult,
    tool, tool_handler, tool_router, ServerHandler, ServiceExt,
};
use schemars::JsonSchema;
use serde::Deserialize;
use serde_json::json;
use std::{env, ffi::OsString, fs::File, path::PathBuf, sync::Arc, time::Duration};
use tokio::sync::{Mutex, Semaphore};

type ServerResult<T> = Result<T, Box<dyn std::error::Error + Send + Sync>>;
type ToolResult = std::result::Result<CallToolResult, String>;

#[derive(Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
struct Empty {}

struct Workspace {
    path: PathBuf,
    root: File,
    action: Option<String>,
    port: Option<u16>,
    read_only: bool,
    environment: Vec<(String, String)>,
    desktop: Option<DesktopCheckout>,
    run: Arc<Mutex<Option<Run>>>,
    capture: Semaphore,
    tool_router: ToolRouter<Self>,
}

fn message(error: impl std::fmt::Display) -> String {
    error.to_string()
}

#[tool_router]
impl Workspace {
    #[tool(
        description = "Show the bound checkout, preview port, run action availability and session mode.",
        annotations(read_only_hint = true)
    )]
    async fn workspace_info(&self, _: Parameters<Empty>) -> CallToolResult {
        CallToolResult::structured(json!({
            "workspace": self.path, "previewPort": self.port, "hasRunAction": self.action.is_some(), "readOnly": self.read_only
        }))
    }

    #[tool(
        description = "Start the repository owner's configured Run action in this checkout. Repeated calls return the existing live run."
    )]
    async fn start_run(&self, _: Parameters<Empty>) -> ToolResult {
        let mut slot = self.run.lock().await;
        if let Some(run) = slot.as_mut() {
            run.refresh().await.map_err(message)?;
            if run.group().is_some() {
                return Ok(CallToolResult::structured(run.report()));
            }
        }
        let action = self
            .action
            .as_deref()
            .ok_or("Configure a repository Run action first")?;
        let lease = self
            .desktop
            .as_ref()
            .map(|checkout| lock_run_action(&checkout.open()?, &checkout.root_id))
            .transpose()
            .map_err(message)?;
        let run =
            Run::start(&self.path, action, self.port, &self.environment, lease).map_err(message)?;
        let report = run.report();
        if self.desktop.is_some() {
            run.watch_exit(&self.run);
        }
        *slot = Some(run);
        Ok(CallToolResult::structured(report))
    }

    #[tool(
        description = "Read this connection's run state, exit code, signal and latest 32 KiB of stdout/stderr.",
        annotations(read_only_hint = true)
    )]
    async fn read_run(&self, _: Parameters<Empty>) -> ToolResult {
        let mut slot = self.run.lock().await;
        let Some(run) = slot.as_mut() else {
            return Ok(CallToolResult::structured(json!({"state": "idle"})));
        };
        run.refresh().await.map_err(message)?;
        Ok(CallToolResult::structured(run.report()))
    }

    #[tool(
        description = "Stop the action started on this MCP connection, including its foreground process group. Return its final status and logs."
    )]
    async fn stop_run(&self, _: Parameters<Empty>) -> ToolResult {
        let mut slot = self.run.lock().await;
        let run = slot
            .as_mut()
            .ok_or("No action has been started on this connection")?;
        run.stop().await.map_err(message)?;
        Ok(CallToolResult::structured(run.report()))
    }

    #[tool(
        description = "Capture the frontmost visible native window belonging to this connection's running action. Returns PNG pixels and a workspace-relative file path."
    )]
    async fn capture_run_window(&self, _: Parameters<Empty>) -> ToolResult {
        let _capture = self
            .capture
            .try_acquire()
            .map_err(|_| "Another capture is running")?;
        let mut slot = self.run.lock().await;
        let run = slot
            .as_mut()
            .ok_or("Start the action before capturing its window")?;
        run.refresh().await.map_err(message)?;
        let group = run.group().ok_or("The action already exited")?;
        // Keep the group leader owned for the duration of window selection and capture.
        snapshot::window(&self.root, group.as_raw_pid())
            .await
            .map_err(message)
    }

    #[tool(
        description = "Render a path on the assigned loopback preview port in a fresh WebKit view. Returns PNG pixels and a workspace-relative file path."
    )]
    async fn capture_web_preview(
        &self,
        Parameters(options): Parameters<snapshot::Preview>,
    ) -> ToolResult {
        let _capture = self
            .capture
            .try_acquire()
            .map_err(|_| "Another capture is running")?;
        let port = self.port.ok_or("No workspace preview port is configured")?;
        snapshot::web(&self.root, port, options)
            .await
            .map_err(message)
    }
}

#[tool_handler(router = self.tool_router)]
impl ServerHandler for Workspace {}

impl Workspace {
    fn from_args(args: impl Iterator<Item = OsString>) -> ServerResult<Self> {
        let mut path = env::var_os("CONDUCTOR_WORKSPACE_PATH").map(PathBuf::from);
        let mut action = env::var("CONDUCTOR_PRO_RUN_ACTION").ok();
        let mut desktop = None;
        let mut port = env::var("CONDUCTOR_PORT").ok();
        let mut read_only = env::var_os("CONDUCTOR_PRO_TOOLS_READ_ONLY").is_some_and(|v| v == "1");
        let mut args = args;
        while let Some(flag) = args.next() {
            match flag.to_str() {
                Some("--desktop-context") => {
                    let database =
                        PathBuf::from(args.next().ok_or("Missing desktop database path")?);
                    let space = args
                        .next()
                        .ok_or("Missing workspace ID")?
                        .into_string()
                        .map_err(|_| "Workspace ID must be UTF-8")?;
                    desktop = Some((database, space));
                }
                Some("--workspace") => {
                    path = Some(PathBuf::from(args.next().ok_or("Missing workspace path")?))
                }
                Some("--run-action") => {
                    action = Some(
                        args.next()
                            .ok_or("Missing Run action")?
                            .into_string()
                            .map_err(|_| "Run action must be UTF-8")?,
                    )
                }
                Some("--port") => {
                    port = Some(
                        args.next()
                            .ok_or("Missing preview port")?
                            .into_string()
                            .map_err(|_| "Invalid preview port")?,
                    )
                }
                Some("--read-only") => read_only = true,
                _ => {
                    return Err(format!(
                        "Unknown workspace tool option: {}",
                        flag.to_string_lossy()
                    )
                    .into())
                }
            }
        }
        let path = path.ok_or("Set --workspace or CONDUCTOR_WORKSPACE_PATH")?;
        if let Some((database, space)) = desktop {
            action = Some(launcher::run_action(&database, &space, &path)?);
        }
        let port = port
            .map(|value| value.parse::<std::num::NonZeroU16>())
            .transpose()?
            .map(|p| p.get());
        Self::new(path, action, port, read_only)
    }

    fn new(
        path: PathBuf,
        action: Option<String>,
        port: Option<u16>,
        read_only: bool,
    ) -> ServerResult<Self> {
        let path = path.canonicalize()?;
        if !path.is_dir() {
            return Err("Workspace is not a directory".into());
        }
        let root = File::open(&path)?;
        let action = action.filter(|s| !s.trim().is_empty());
        let mut router = Self::tool_router();
        if read_only || action.is_none() {
            for tool in ["start_run", "stop_run", "capture_run_window"] {
                router.remove_route(tool);
            }
        }
        if read_only || port.is_none() || !cfg!(target_os = "macos") {
            router.remove_route("capture_web_preview");
        }
        if !cfg!(target_os = "macos") {
            router.remove_route("capture_run_window");
        }
        Ok(Self {
            path,
            root,
            action,
            port,
            read_only,
            environment: Vec::new(),
            desktop: None,
            run: Arc::default(),
            capture: Semaphore::new(1),
            tool_router: router,
        })
    }
}

/// Run an MCP server, or the isolated AppKit helper when re-executed with --preview-worker.
pub fn run(args: impl Iterator<Item = OsString>) -> ServerResult<()> {
    let mut args = args.peekable();
    if args.peek().is_some_and(|a| a == "--preview-worker") {
        args.next();
        return snapshot::worker(&args.collect::<Vec<_>>());
    }
    if args.peek().is_some_and(|a| a == "--help") {
        println!("conductor-pro-tools --workspace PATH [--port PORT] [--run-action COMMAND] [--read-only]\nSpeaks MCP on stdin/stdout. Configure a foreground Run action to enable test execution.");
        return Ok(());
    }
    serve(Workspace::from_args(args)?)
}

/// Serve one local desktop chat. The caller resolves this checkout's trusted settings;
/// action arguments and environment-file values never have to appear in MCP registration.
pub fn serve_desktop(
    checkout: DesktopCheckout,
    path: PathBuf,
    action: String,
    environment: Vec<(String, String)>,
    read_only: bool,
) -> ServerResult<()> {
    let port = environment
        .iter()
        .find(|(key, _)| key == "CONDUCTOR_PORT")
        .map(|(_, v)| v.parse::<std::num::NonZeroU16>())
        .transpose()?
        .map(|p| p.get());
    let mut workspace = Workspace::new(path, Some(action), port, read_only)?;
    workspace.environment = environment;
    workspace.desktop = Some(checkout);
    serve(workspace)
}

fn serve(workspace: Workspace) -> ServerResult<()> {
    let runs = Arc::clone(&workspace.run);
    let runtime = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()?;
    let result = runtime.block_on(async {
        use tokio::signal::unix::{signal, SignalKind};
        let mut terminate = signal(SignalKind::terminate())?;
        let mut interrupt = signal(SignalKind::interrupt())?;
        let connection = async {
            let service = workspace.serve(rmcp::transport::stdio()).await?;
            service.waiting().await?;
            Ok(())
        };
        let result = tokio::select! {
            result = connection => result,
            _ = terminate.recv() => Ok(()),
            _ = interrupt.recv() => Ok(()),
        };
        runs.lock().await.take();
        result
    });
    // Tokio's stdio reader may still be blocked when a CLI sends SIGTERM before closing stdin.
    runtime.shutdown_timeout(Duration::from_millis(250));
    result
}
