mod agent;
mod db;
mod git;
mod github;
mod menus;
mod models;
mod preferences;
#[cfg(feature = "desktop-qa")]
mod qa;
mod remote;
mod ssh_config;
mod terminal;
mod updates;
mod watcher;
mod workspace_tools;
use db::{arg, err, Result};
use fs2::FileExt;
use serde_json::{json, Value};
use std::{fs::File, path::PathBuf, sync::Arc, time::Instant};
use tauri::{AppHandle, Emitter, Manager, State};

fn open_url(url: &str) -> Result<()> {
    #[cfg(feature = "desktop-qa")]
    let _ = url;
    #[cfg(not(feature = "desktop-qa"))]
    std::process::Command::new("/usr/bin/open")
        .arg(url)
        .spawn()
        .map_err(err)?;
    Ok(())
}

struct Runtime {
    dir: PathBuf,
    workspaces: PathBuf,
    default_projects: PathBuf,
    jobs: Arc<agent::Jobs>,
    terms: Arc<terminal::Terminals>,
    sockets: remote::Sockets,
    watcher: Arc<watcher::ActiveWatcher>,
    started: Instant,
    recovery_issue: Option<String>,
    updates: updates::Updates,
    _lock: File,
}
fn stop_for_archive(
    db: &rusqlite::Connection,
    jobs: &Arc<agent::Jobs>,
    terms: &terminal::Terminals,
    space: &str,
) -> Result<()> {
    let ids = |sql: &str| -> Result<Vec<String>> {
        let mut q = db.prepare(sql).map_err(err)?;
        let rows = q
            .query_map([space], |r| r.get(0))
            .map_err(err)?
            .collect::<rusqlite::Result<Vec<_>>>()
            .map_err(err)?;
        Ok(rows)
    };
    let roots = ids("SELECT id FROM roots WHERE space=?")?;
    let chats =
        ids("SELECT chats.id FROM chats JOIN roots ON roots.id=chats.root WHERE roots.space=?")?;
    for key in jobs.active().iter().filter(|k| chats.contains(k)) {
        jobs.cancel(key)?;
    }
    terms.close_running_roots(&roots);
    for _ in 0..100 {
        if !jobs.active().iter().any(|k| chats.contains(k)) {
            return Ok(());
        }
        std::thread::sleep(std::time::Duration::from_millis(50));
    }
    Err("The workspace agent is still stopping. Retry archive after it exits.".into())
}
#[tauri::command]
async fn dispatch(
    app: AppHandle,
    state: State<'_, Runtime>,
    op: String,
    data: Value,
) -> Result<Value> {
    let dir = state.dir.clone();
    let legacy_workspaces = state.workspaces.clone();
    let default_projects = state.default_projects.clone();
    let sockets = state.sockets.path().to_owned();
    let watcher = state.watcher.clone();
    let jobs = state.jobs.clone();
    let terms = state.terms.clone();
    if op.starts_with("update_") {
        return state.updates.dispatch(&app, &dir, &op, &data).await;
    }
    #[cfg(feature = "desktop-qa")]
    if op.starts_with("qa_") {
        return qa::dispatch(&app, &dir, &op, &data);
    }
    if op == "startup_error" {
        #[cfg(feature = "desktop-qa")]
        return qa::dispatch(
            &app,
            &dir,
            "qa_done",
            &json!({"ok":false,"startup_error":data["message"]}),
        );
        #[cfg(not(feature = "desktop-qa"))]
        return Ok(Value::Null);
    }
    if op == "ready" {
        #[cfg(feature = "desktop-qa")]
        {
            let window = app.get_webview_window("main").ok_or("Missing window")?;
            if dir.join("qa-models").is_file() {
                window
                    .eval(include_str!("../../tests/models.qa.js"))
                    .map_err(err)?;
            }
            if dir.join("qa-ui").is_file() {
                window
                    .eval(include_str!("../../tests/ui.qa.js"))
                    .map_err(err)?;
            }
            window
                .eval(include_str!("../../tests/desktop.qa.js"))
                .map_err(err)?;
        }
        if std::env::var_os("NAC_TIMING").is_some() {
            eprintln!("workspace-ready-ms={}", state.started.elapsed().as_millis());
        }
        return Ok(json!({"recoveryIssue":state.recovery_issue}));
    }
    tauri::async_runtime::spawn_blocking(move || {
        if op.starts_with("term_") && op != "term_new" {
            return terms.live(&op, &data);
        }
        let mut db = db::open(&dir)?;
        if op=="space_edit" && data["field"]=="archived" && data["value"]==true && git::close::confirmed(&db,&data)? {
            stop_for_archive(&db,&jobs,&terms,arg(&data,"space")?)?;
        }
        let _workspace_guard = git::archive::guard(&db,&dir,&op,&data)?;
        let workspaces=git::storage::projects(&db,&default_projects);
        match op.as_str() {
            "model_catalog" => Ok(json!(models::catalog(&db, &dir, arg(&data, "provider")?, data["root"].as_str())?)),
            "account_usage" => Ok(json!(models::account::read(&db, &dir, arg(&data, "chat")?)?)),
            "manage_usage" => {
                let url = match arg(&data, "provider")? {
                    "codex" => "https://chatgpt.com/settings/usage",
                    "claude" => "https://claude.ai/settings/usage",
                    _ => return Err("No subscription usage page for this provider".into()),
                };
                open_url(url)?;
                Ok(json!(url))
            }
            "project_clone" | "project_quick" => github::import::create(&mut db,&dir,&workspaces,&data,op=="project_quick"),
            "workspace_signals"=>git::close::signals(&db,&data),
            "workspace_close_preview"=>git::close::preview(&db,arg(&data,"space")?),
            "space_edit" if data["field"]=="archived" => {
                let live=terms.live("term_list",&json!({}))?;
                let roots=live.as_array().into_iter().flatten().filter(|t|t["exit"].is_null()).filter_map(|t|t["root"].as_str().map(str::to_owned)).collect::<Vec<_>>();
                let discard=data["value"]==true && git::close::confirmed(&db,&data)?;
                git::archive::set_archived(&mut db,&legacy_workspaces,arg(&data,"space")?,data["value"]==true,&jobs.active(),&roots,discard)
            }
            s if s.starts_with("github_") => github::dispatch(&db, &dir, s, &data),
            "menu_language" => {
                menus::install(&app, data["lang"] == "zh-Hant").map_err(err)?;
                Ok(Value::Null)
            }
            "zoom" => {
                let percent = data["percent"]
                    .as_u64()
                    .filter(|n| (70..=160).contains(n))
                    .ok_or("Invalid zoom")?;
                app.get_webview_window("main")
                    .ok_or("Window closed")?
                    .set_zoom(percent as f64 / 100.0)
                    .map_err(err)?;
                db::dispatch(
                    &db,
                    "setting",
                    &json!({"key":"zoom","value":percent.to_string()}),
                )
            }
            "usage"
            | "sound"
            | "notification_permission"
            | "notification"
            | "disk_settings"
            | "artifacts"
            | "artifact_open"
            | "attachment" | "attachment_preview" => preferences::dispatch(&db, &dir, &op, &data),
            "send" => agent::start(app.clone(),dir,jobs,&data,|db,root| {
                let setup:String=db.query_row("SELECT repos.setup FROM roots JOIN repos ON repos.id=roots.repo WHERE roots.id=?",[root],|r|r.get(0)).map_err(db::err)?;
                if setup.trim().is_empty(){Ok(None)}else{terms.new_terminal(&app,db,&sockets,&json!({"kind":"setup","root":root})).map(Some)}
            }),
            "stop" => {
                jobs.cancel(arg(&data, "chat")?)?;
                Ok(Value::Null)
            }
            "active" => Ok(json!(jobs.active())),
            "providers" => Ok(json!(
                agent::PROVIDERS.map(|p| json!({"id":p,"path":agent::executable(&db,p).ok()}))
            )),
            "watch" => watcher.select(&app, &db, data["root"].as_str()),
            "term_new" => terms.new_terminal(&app, &db, &sockets, &data),
            "remote_hosts" => ssh_config::hosts(&db),
            s if s.starts_with("remote_picker_") => {
                remote::picker(&mut db, &sockets, &app, &terms, s, &data)
            }
            s if s.starts_with("remote_") => remote::dispatch(&mut db, &sockets, s, &data),
            "repo_add" | "root_add" | "branches" | "status" | "list_directory" | "files" | "file" | "save_file"
            | "diff" | "commit" | "commit_files" | "commits" | "stage" | "unstage"
            | "checkpoints" | "checkpoint_diff" | "checkpoint_recover" | "reveal" => {
                git::dispatch(&mut db, &workspaces, &op, &data)
            }
            _ => db::dispatch(&db, &op, &data),
        }
    })
    .await
    .map_err(err)?
}
fn main() {
    let mut args = std::env::args_os().skip(1);
    if args.next().as_deref() == Some(std::ffi::OsStr::new("--workspace-tools")) {
        if let Err(error) = workspace_tools::run(args) {
            eprintln!("{error}");
            std::process::exit(1);
        }
        return;
    }
    let started = Instant::now();
    let app = tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .setup(move |app| {
            #[cfg(feature = "desktop-qa")]
            if !matches!(
                app.config().identifier.as_str(),
                "dev.nac.qa" | "dev.nac.qa.models"
            ) || std::env::var_os("NAC_DATA_DIR").is_none()
            {
                return Err(
                    "QA requires a separate identifier and a disposable data directory".into(),
                );
            }
            let custom_dir = std::env::var_os("NAC_DATA_DIR").map(PathBuf::from);
            let dir = custom_dir.clone().unwrap_or(app.path().app_data_dir()?);
            let default_projects = custom_dir
                .clone()
                .unwrap_or(app.path().home_dir()?.join("Eupalinos"))
                .join("projects");
            let workspaces = match &custom_dir {
                Some(path) => path.join("workspaces"),
                None => app.path().home_dir()?.join("NAC/workspaces"),
            };
            std::fs::create_dir_all(&dir)?;
            let lock = std::fs::OpenOptions::new()
                .create(true)
                .truncate(false)
                .read(true)
                .write(true)
                .open(dir.join("app.lock"))?;
            lock.try_lock_exclusive()
                .map_err(|_| "Eupalinos is already open with this data directory")?;
            if custom_dir.is_none() {
                db::import_legacy(&dir)?;
            }
            db::init(&dir)?;
            let recovery_issue = git::archive::recover(&db::open(&dir)?, &workspaces).err();
            app.manage(Runtime {
                dir,
                workspaces,
                default_projects,
                jobs: Arc::default(),
                terms: Arc::default(),
                sockets: remote::Sockets::new()?,
                watcher: Arc::default(),
                started,
                recovery_issue,
                updates: updates::Updates::default(),
                _lock: lock,
            });
            menus::install(app.handle(), false)?;
            app.on_menu_event(|app, event| {
                let _ = app.emit("menu-action", event.id().as_ref());
            });
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![dispatch])
        .build(tauri::generate_context!())
        .expect("Failed to start Eupalinos");
    app.run(|app, event| {
        if let tauri::RunEvent::Exit = event {
            let s = app.state::<Runtime>();
            s.jobs.shutdown();
            s.terms.shutdown();
            let _ = FileExt::unlock(&s._lock);
        }
    });
}
