// Compiled only into the isolated native test application.
use crate::db::{err, Result};
use serde_json::{json, Value};
use std::path::Path;
use tauri::{AppHandle, Manager};
pub fn dispatch(app: &AppHandle, dir: &Path, op: &str, data: &Value) -> Result<Value> {
    match op {
        "qa_step" => {
            std::fs::write(
                dir.join("current-step"),
                data["step"].as_str().unwrap_or(""),
            )
            .map_err(err)?;
            Ok(Value::Null)
        }
        "qa_release_activity" => {
            std::fs::write(dir.join("release-activity"), "").map_err(err)?;
            Ok(Value::Null)
        }
        "qa_sample_image" => {
            use base64::{engine::general_purpose::STANDARD, Engine};
            Ok(json!(STANDARD.encode(
                std::fs::read(dir.join("first-run.png")).map_err(err)?
            )))
        }
        "qa_setup_receipt" => {
            let script = std::fs::read_to_string(dir.join("GitHub Setup.command")).map_err(err)?;
            Ok(json!(if script.ends_with("install gh\n") {
                "install"
            } else if script.ends_with("auth login --hostname github.com --web --skip-ssh-key\n") {
                "login"
            } else {
                "unexpected"
            }))
        }
        "qa_mouse_event" => {
            let x = data["x"].as_f64().ok_or("Missing x")?;
            let y = data["y"].as_f64().ok_or("Missing y")?;
            let phase = match data["phase"].as_str() {
                Some("down") => 0,
                Some("drag") => 1,
                Some("up") => 2,
                _ => return Err("Invalid mouse phase".into()),
            };
            let (tx, rx) = std::sync::mpsc::channel();
            extern "C" {
                fn qa_mouse_event(phase: i32, x: f64, y: f64) -> i32;
            }
            app.run_on_main_thread(move || {
                let _ = tx.send(unsafe { qa_mouse_event(phase, x, y) });
            })
            .map_err(err)?;
            Ok(json!(rx
                .recv_timeout(std::time::Duration::from_secs(2))
                .map_err(err)?))
        }
        "qa_zoom_value" => {
            let (tx, rx) = std::sync::mpsc::channel();
            extern "C" {
                fn qa_page_zoom() -> f64;
            }
            app.run_on_main_thread(move || {
                let _ = tx.send(unsafe { qa_page_zoom() });
            })
            .map_err(err)?;
            Ok(json!(rx
                .recv_timeout(std::time::Duration::from_secs(2))
                .map_err(err)?))
        }
        "qa_traffic_lights" => {
            let (tx, rx) = std::sync::mpsc::channel();
            extern "C" {
                fn qa_traffic_lights(frames: *mut f64) -> bool;
            }
            app.run_on_main_thread(move || {
                let mut frames = [[0.0; 3]; 3];
                let found = unsafe { qa_traffic_lights(frames.as_mut_ptr().cast()) };
                let _ = tx.send(found.then_some(frames));
            })
            .map_err(err)?;
            let frames = rx
                .recv_timeout(std::time::Duration::from_secs(2))
                .map_err(err)?
                .ok_or("No native window buttons")?;
            Ok(json!(frames))
        }
        "qa_zoom_key" => {
            let key = arg_key(data)?;
            let (tx, rx) = std::sync::mpsc::channel();
            extern "C" {
                fn qa_zoom_accelerator(key: i32) -> bool;
            }
            app.run_on_main_thread(move || {
                let _ = tx.send(unsafe { qa_zoom_accelerator(key) });
            })
            .map_err(err)?;
            Ok(json!(rx
                .recv_timeout(std::time::Duration::from_secs(2))
                .map_err(err)?))
        }
        "qa_gh_state" => {
            let bin = dir.join("fixture-bin/gh");
            match data["state"].as_str() {
                Some("missing") => {
                    let _ = std::fs::remove_file(bin);
                }
                Some("installed" | "connected") => {
                    std::fs::copy(dir.join("fixture-gh"), bin).map_err(err)?;
                    if data["state"] == "connected" {
                        std::fs::write(dir.join("gh-connected"), "").map_err(err)?;
                    } else {
                        let _ = std::fs::remove_file(dir.join("gh-connected"));
                    }
                }
                _ => return Err("Unknown fixture mode".into()),
            }
            Ok(Value::Null)
        }
        "qa_model_catalog_version" => {
            let value = if data["expanded"]
                .as_bool()
                .ok_or("Missing catalog fixture version")?
            {
                "expanded"
            } else {
                "base"
            };
            std::fs::write(dir.join("expanded-model-catalog"), value).map_err(err)?;
            Ok(Value::Null)
        }
        "qa_capture" => {
            let name = data["name"].as_str().ok_or("Missing name")?;
            if ![
                "local-workspace",
                "remote-project",
                "project-hosts",
                "project-folders",
                "settings-general",
                "first-run",
                "composer",
                "workspace-tools-chat",
                "agent-activity",
                "workspace-create",
                "branch-picker",
                "repo-picker",
                "sidebar-project-menu",
                "sidebar-workspace-menu",
                "sidebar-workspace-heading",
                "model-picker",
                "ultra-composer",
                "model-presets",
                "workspace-paste",
                "home-welcome",
                "home-overview",
                "workspace-search",
                "workspace-search-light",
                "inline-composer",
                "model-drag",
                "ui-light",
                "ui-narrow",
                "attachment-preview",
                "choice-slate",
                "choice-light",
                "choice-dark",
                "workspace-close",
                "settings-appearance",
                "settings-shortcuts",
                "settings-agents",
                "settings-usage",
                "empty-chat",
                "update-available",
            ]
            .contains(&name)
            {
                return Err("Unknown QA screenshot".into());
            }
            let file = std::ffi::CString::new(
                dir.join(format!("{name}.png"))
                    .to_str()
                    .ok_or("Invalid QA directory")?,
            )
            .map_err(err)?;
            extern "C" {
                fn capture_workspace(path: *const std::ffi::c_char);
            }
            app.run_on_main_thread(move || unsafe { capture_workspace(file.as_ptr()) })
                .map_err(err)?;
            Ok(Value::Null)
        }
        "qa_context" => Ok(
            json!({"dir":dir,"again":dir.join("first-pass").exists(),"remote_restart":dir.join("second-pass").exists(),
                "update_scenario":std::fs::read_to_string(dir.join("qa-update-scenario")).ok(),
                "version":app.package_info().version.to_string()}),
        ),
        "qa_done" => {
            std::fs::write(
                dir.join("result.json"),
                serde_json::to_vec_pretty(data).map_err(err)?,
            )
            .map_err(err)?;
            let marker = dir.join("qa-quit");
            let handle = app.clone();
            std::thread::spawn(move || {
                for _ in 0..400 {
                    if marker.exists() {
                        handle.exit(0);
                        return;
                    }
                    std::thread::sleep(std::time::Duration::from_millis(25));
                }
            });
            Ok(Value::Null)
        }
        "qa_frame" => {
            let win = app.get_webview_window("main").ok_or("No QA window")?;
            let size = win.inner_size().map_err(err)?;
            Ok(json!([size.width, size.height]))
        }
        "qa_focus" => {
            let win = app.get_webview_window("main").ok_or("No QA window")?;
            win.set_focus().map_err(err)?;
            Ok(Value::Null)
        }
        _ => Err("Unknown fixture operation".into()),
    }
}

fn arg_key(data: &Value) -> Result<i32> {
    match data["key"].as_str() {
        Some("-") => Ok(0),
        Some("=") => Ok(1),
        Some("0") => Ok(2),
        _ => Err("Invalid zoom key".into()),
    }
}
