use crate::db::{self, err, Result};
use rusqlite::{params, OptionalExtension};
use serde_json::{json, Value};
use std::{
    ffi::CString,
    os::unix::ffi::OsStrExt,
    path::Path,
    sync::atomic::{AtomicBool, Ordering},
    time::Duration,
};
use tauri::{async_runtime::Mutex, AppHandle, Manager};
use tauri_plugin_updater::{Update, UpdaterExt};

#[derive(Default)]
pub struct Updates {
    offered: Mutex<Option<Update>>,
    launched: AtomicBool,
}

const RELAUNCH: &str = "update-relaunch";

fn restart(app: &AppHandle, dir: &Path) {
    // Tauri reopens a macOS bundle in the background. Preserve the foreground
    // launch that the user initiated, including across the process boundary.
    let _ = std::fs::File::create_new(dir.join(RELAUNCH));
    app.request_restart();
}

fn restore_focus(app: &AppHandle, dir: &Path) {
    if std::fs::remove_file(dir.join(RELAUNCH)).is_ok() {
        #[cfg(target_os = "macos")]
        let _ = app.show();
        if let Some(window) = app.get_webview_window("main") {
            let _ = window.show();
            let _ = window.set_focus();
        }
    }
}

// A dev binary has no replaceable bundle. Finder also lets users run the app
// directly from a read-only DMG or a translocated directory.
fn installed(app: &AppHandle) -> bool {
    let Ok(exe) = tauri::process::current_binary(&app.env()) else {
        return false;
    };
    let Some(bundle) = exe.ancestors().nth(3) else {
        return false;
    };
    if !exe.parent().is_some_and(|p| p.ends_with("Contents/MacOS"))
        || bundle.extension().is_none_or(|ext| ext != "app")
    {
        return false;
    }
    let Ok(path) = CString::new(bundle.as_os_str().as_bytes()) else {
        return false;
    };
    let mut stats = std::mem::MaybeUninit::uninit();
    // statfs initializes the output on success.
    unsafe {
        libc::statfs(path.as_ptr(), stats.as_mut_ptr()) == 0
            && stats.assume_init().f_flags & libc::MNT_RDONLY as u32 == 0
    }
}

fn stage(dir: &Path, update: &Update, bytes: &[u8]) -> Result<bool> {
    // The preference can change during a download. The conditional write and
    // the preference writer's deletion are serialized by SQLite.
    let count = db::open(dir)?
        .execute(
            "INSERT OR REPLACE INTO pending_update(id,manifest,package)
         SELECT 1,?1,?2 WHERE EXISTS
         (SELECT 1 FROM settings WHERE key='update_mode' AND value='auto')",
            params![update.raw_json.to_string(), bytes],
        )
        .map_err(err)?;
    Ok(count == 1)
}

fn apply_staged(app: &AppHandle, dir: &Path) -> Result<bool> {
    let db = db::open(dir)?;
    let cached: Option<(String, Vec<u8>)> = db
        .query_row(
            "SELECT manifest,package FROM pending_update WHERE id=1
             AND EXISTS (SELECT 1 FROM settings WHERE key='update_mode' AND value='auto')",
            [],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .optional()
        .map_err(err)?;
    let Some((manifest, bytes)) = cached else {
        return Ok(false);
    };
    let install = || -> Result<bool> {
        let metadata = serde_json::from_str(&manifest).map_err(err)?;
        let Some(update) = app
            .updater()
            .map_err(err)?
            .restore_update(metadata)
            .map_err(err)?
        else {
            return Ok(false);
        };
        // install re-verifies the signed bytes and the bound version offline.
        update.install(bytes).map_err(err)?;
        Ok(true)
    };
    let result = install();
    // A corrupt or stale download must not trap the user on the launch screen.
    db.execute("DELETE FROM pending_update WHERE id=1", [])
        .map_err(err)?;
    result
}

impl Updates {
    pub async fn dispatch(
        &self,
        app: &AppHandle,
        dir: &Path,
        op: &str,
        data: &Value,
    ) -> Result<Value> {
        let enabled = installed(app)
            && app
                .config()
                .plugins
                .0
                .get("updater")
                .and_then(|c| c["endpoints"].as_array())
                .is_some_and(|urls| !urls.is_empty());
        let mut offered = self.offered.lock().await;
        if op == "update_startup" {
            // LaunchServices can apply its background-launch flag after native
            // setup. Restore focus once the frontend is alive, before it waits
            // for animation frames that an occluded WKWebView may suspend.
            restore_focus(app, dir);
            let result = if enabled && !self.launched.swap(true, Ordering::SeqCst) {
                let (app, dir) = (app.clone(), dir.to_owned());
                tauri::async_runtime::spawn_blocking(move || apply_staged(&app, &dir))
                    .await
                    .map_err(err)?
            } else {
                Ok(false)
            };
            let restarting = matches!(result, Ok(true));
            if restarting {
                restart(app, dir);
            }
            return Ok(
                json!({"enabled":enabled,"version":app.package_info().version.to_string(),"restarting":restarting,"error":result.err()}),
            );
        }
        if !enabled {
            return Err("Install Eupalinos in Applications to update.".into());
        }
        match op {
            "update_release_notes" => {
                let update = offered
                    .as_ref()
                    .filter(|u| data["version"].as_str() == Some(&u.version))
                    .ok_or("Check for updates again.")?;
                let url = format!(
                    "https://github.com/Lani0516/Eupalinos/releases/tag/v{}",
                    update.version
                );
                #[cfg(not(feature = "desktop-qa"))]
                std::process::Command::new("/usr/bin/open")
                    .arg(&url)
                    .spawn()
                    .map_err(err)?;
                Ok(json!(url))
            }
            "update_check" => {
                let updater = app
                    .updater_builder()
                    .timeout(Duration::from_secs(20))
                    .build()
                    .map_err(err)?;
                *offered = updater.check().await.map_err(err)?;
                Ok(json!(offered.as_ref().map(|update| &update.version)))
            }
            "update_prepare" | "update_install" => {
                let update = offered
                    .as_ref()
                    .filter(|u| data["version"].as_str() == Some(&u.version))
                    .ok_or("Check for updates again.")?;
                let mut update = update.clone();
                update.timeout = Some(Duration::from_secs(300));
                let bytes = update.download(|_, _| {}, || {}).await.map_err(err)?;
                let cache_dir = dir.to_owned();
                let immediate = op == "update_install";
                let ready = tauri::async_runtime::spawn_blocking(move || {
                    if immediate {
                        update.install(bytes).map_err(err)?;
                        Ok(true)
                    } else {
                        stage(&cache_dir, &update, &bytes)
                    }
                })
                .await
                .map_err(err)??;
                if immediate {
                    restart(app, dir);
                }
                Ok(json!(ready))
            }
            "update_restart" => {
                let (handle, cache_dir) = (app.clone(), dir.to_owned());
                let applied =
                    tauri::async_runtime::spawn_blocking(move || apply_staged(&handle, &cache_dir))
                        .await
                        .map_err(err)??;
                if !applied {
                    return Err("Check for updates again.".into());
                }
                restart(app, dir);
                Ok(Value::Null)
            }
            _ => Err("Unknown update operation".into()),
        }
    }
}

#[cfg(test)]
mod release_tests {
    use super::*;
    use base64::{engine::general_purpose::STANDARD, Engine};
    use minisign_verify::{PublicKey, Signature};

    #[test]
    #[ignore = "packaging check; requires NAC_VERIFY_RELEASE pointing to signed release assets"]
    fn signed_release_matches_the_pinned_key_and_announced_version() {
        let dir = std::path::PathBuf::from(
            std::env::var_os("NAC_VERIFY_RELEASE").expect("release directory"),
        );
        let config: Value = serde_json::from_str(include_str!("../tauri.conf.json")).unwrap();
        let manifest: Value =
            serde_json::from_slice(&std::fs::read(dir.join("latest.json")).unwrap()).unwrap();
        let signature = std::fs::read_to_string(dir.join("NAC.app.tar.gz.sig")).unwrap();
        let decode = |s: &str| String::from_utf8(STANDARD.decode(s.trim()).unwrap()).unwrap();
        let key = PublicKey::decode(&decode(
            config["plugins"]["updater"]["pubkey"].as_str().unwrap(),
        ))
        .unwrap();
        let sig = Signature::decode(&decode(&signature)).unwrap();
        let bytes = std::fs::read(dir.join("NAC.app.tar.gz")).unwrap();
        key.verify(&bytes, &sig, true)
            .expect("release signature must match the app's pinned public key");
        let versions: Vec<_> = sig
            .trusted_comment()
            .split('\t')
            .filter_map(|s| s.strip_prefix("version:"))
            .collect();
        assert_eq!(versions, [manifest["version"].as_str().unwrap()]);
        for platform in ["darwin-aarch64", "darwin-x86_64"] {
            assert_eq!(
                manifest["platforms"][platform]["signature"],
                signature.trim()
            );
        }
    }
}
