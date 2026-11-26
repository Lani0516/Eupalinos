use crate::db::{self, err, Result};
use notify::{RecommendedWatcher, RecursiveMode, Watcher};
use serde_json::Value;
use std::{path::Path, sync::Mutex, time::Duration};
use tauri::{AppHandle, Emitter};

#[derive(Default)]
pub struct ActiveWatcher(Mutex<Option<(String, RecommendedWatcher)>>);
impl ActiveWatcher {
    pub fn select(
        &self,
        app: &AppHandle,
        db: &rusqlite::Connection,
        key: Option<&str>,
    ) -> Result<Value> {
        let mut active = self.0.lock().unwrap();
        let Some(key) = key else {
            active.take();
            return Ok(Value::Null);
        };
        if active.as_ref().is_some_and(|(id, _)| id == key) {
            return Ok(Value::Null);
        }
        let root = db::root(db, key)?;
        let observed = root.clone();
        let app = app.clone();
        let id = key.to_string();
        let mut listener = RecommendedWatcher::new(
            move |event: notify::Result<notify::Event>| {
                if let Ok(e) = event {
                    if e.paths
                        .iter()
                        .any(|p| p.strip_prefix(&observed).is_ok_and(relevant))
                    {
                        let _ = app.emit("workspace-files-changed", &id);
                    }
                }
            },
            notify::Config::default().with_poll_interval(Duration::from_millis(350)),
        )
        .map_err(err)?;
        listener
            .watch(&root, RecursiveMode::Recursive)
            .map_err(err)?;
        *active = Some((key.into(), listener));
        Ok(Value::Null)
    }
}
fn relevant(path: &Path) -> bool {
    !path.components().any(|c| {
        matches!(
            c.as_os_str().to_str(),
            Some(".git" | ".context" | "node_modules" | "target")
        )
    })
}
