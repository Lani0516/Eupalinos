mod agent;
mod db;
mod git;
mod github;
mod menus;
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

struct Runtime {
    dir: PathBuf,
    workspaces: PathBuf,
    jobs: Arc<agent::Jobs>,
    terms: Arc<terminal::Terminals>,
    sockets: remote::Sockets,
    watcher: Arc<watcher::ActiveWatcher>,
    started: Instant,
    updates: updates::Updates,
    _lock: File,
}
#[tauri::command]
async fn dispatch(
    app: AppHandle,
    state: State<'_, Runtime>,
    op: String,
    data: Value,
) -> Result<Value> {
    let dir = state.dir.clone();
    let workspaces = state.workspaces.clone();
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
        app.get_webview_window("main")
            .ok_or("Missing window")?
            .eval(include_str!("../../tests/desktop.qa.js"))
            .map_err(err)?;
        if std::env::var_os("NAC_TIMING").is_some() {
            eprintln!("workspace-ready-ms={}", state.started.elapsed().as_millis());
        }
        return Ok(Value::Null);
    }
    tauri::async_runtime::spawn_blocking(move || {
        if op.starts_with("term_") && op != "term_new" {
            return terms.live(&op, &data);
        }
        let mut db = db::open(&dir)?;
        match op.as_str() {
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
            | "attachment" => preferences::dispatch(&db, &dir, &op, &data),
            "send" => agent::start(app, dir, jobs, &data),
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
            "repo_add" | "root_add" | "branches" | "status" | "files" | "file" | "save_file"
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
            if app.config().identifier != "dev.nac.qa" || std::env::var_os("NAC_DATA_DIR").is_none()
            {
                return Err(
                    "QA requires a separate identifier and a disposable data directory".into(),
                );
            }
            let custom_dir = std::env::var_os("NAC_DATA_DIR").map(PathBuf::from);
            let dir = custom_dir.clone().unwrap_or(app.path().app_data_dir()?);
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
                .map_err(|_| "NAC is already open with this data directory")?;
            if custom_dir.is_none() {
                db::import_legacy(&dir)?;
            }
            db::init(&dir)?;
            updates::restore_focus(app.handle(), &dir);
            app.manage(Runtime {
                dir,
                workspaces,
                jobs: Arc::default(),
                terms: Arc::default(),
                sockets: remote::Sockets::new()?,
                watcher: Arc::default(),
                started,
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
        .expect("Failed to start NAC");
    app.run(|app, event| {
        if let tauri::RunEvent::Exit = event {
            let s = app.state::<Runtime>();
            s.jobs.shutdown();
            s.terms.shutdown();
            let _ = FileExt::unlock(&s._lock);
        }
    });
}
