use super::UsageStatus;
use crate::db;
use rusqlite::{Connection, OpenFlags};
use serde_json::Value;
use std::{
    fs::{self, File},
    io::{self, BufRead, BufReader, Read, Seek, SeekFrom},
    os::unix::fs::MetadataExt,
    path::{Path, PathBuf},
    sync::Mutex,
    time::{Duration, SystemTime},
};

// `codex exec --json` can emit just the turn totals on stdout. The token_count
// events with the context window and quota are in that thread's local rollout.
pub(super) fn read(db: &Connection, chat: &str) -> Option<UsageStatus> {
    let (root, provider, thread) = db::chat(db, chat).ok()?;
    if provider != "codex" {
        return None;
    }
    let thread = uuid::Uuid::parse_str(thread.as_deref()?).ok()?.to_string();
    let cwd = db::root(db, &root).ok()?;
    let env = db::workspace_environment(db, &root).ok()?;
    let setting = |key: &str| {
        env.iter()
            .rev()
            .find(|(k, _)| k == key)
            .map(|(_, v)| PathBuf::from(v))
            .or_else(|| std::env::var_os(key).map(PathBuf::from))
            .filter(|p| !p.as_os_str().is_empty())
            .map(|p| cwd.join(p))
    };
    let home = setting("CODEX_HOME").or_else(|| setting("HOME").map(|p| p.join(".codex")))?;
    let sqlite = setting("CODEX_SQLITE_HOME").unwrap_or_else(|| home.clone());
    let path = indexed_rollout(&sqlite, &home, &cwd, &thread)?;
    snapshot(&path).ok()
}

fn indexed_rollout(sqlite: &Path, home: &Path, cwd: &Path, thread: &str) -> Option<PathBuf> {
    // Codex versions the index filename. Look up this UUID in the newest index.
    let (_, index) = fs::read_dir(sqlite)
        .ok()?
        .flatten()
        .filter_map(|entry| {
            let name = entry.file_name();
            let version = name
                .to_str()?
                .strip_prefix("state_")?
                .strip_suffix(".sqlite")?
                .parse::<u32>()
                .ok()?;
            Some((version, entry.path()))
        })
        .max_by_key(|(v, _)| *v)?;
    let db = Connection::open_with_flags(index, OpenFlags::SQLITE_OPEN_READ_ONLY).ok()?;
    db.busy_timeout(Duration::from_millis(50)).ok()?;
    let (file, directory): (String, String) = db
        .query_row(
            "SELECT rollout_path, cwd FROM threads WHERE id=?1",
            [thread],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .ok()?;
    let directory = Path::new(&directory);
    if directory != cwd && directory.canonicalize().ok()? != cwd.canonicalize().ok()? {
        return None;
    }
    let path = fs::canonicalize(file).ok()?;
    let name = path.file_name()?.to_str()?;
    let home = home.canonicalize().ok()?;
    (name.starts_with("rollout-")
        && name.ends_with(&format!("-{thread}.jsonl"))
        && (path.starts_with(home.join("sessions"))
            || path.starts_with(home.join("archived_sessions"))))
    .then_some(path)
}

struct Cursor {
    path: PathBuf,
    inode: u64,
    modified: SystemTime,
    len: u64,
    complete: u64,
    status: UsageStatus,
}

// Only keep the last conversation. Chat activity can refresh the composer several
// times a second; an append needs only the bytes after the last complete record.
static CURSOR: Mutex<Option<Cursor>> = Mutex::new(None);
const TAIL: u64 = 64 * 1024;

fn snapshot(path: &Path) -> io::Result<UsageStatus> {
    let mut file = File::open(path)?;
    let meta = file.metadata()?;
    if !meta.is_file() {
        return Err(io::ErrorKind::InvalidInput.into());
    }
    let len = meta.len();
    let modified = meta.modified()?;
    let mut cache = CURSOR.lock().unwrap_or_else(|e| e.into_inner());
    let previous = cache
        .as_ref()
        .filter(|c| c.path == path && c.inode == meta.ino());
    if let Some(c) = previous.filter(|c| c.len == len && c.modified == modified) {
        return Ok(c.status);
    }
    let (start, mut status, from_tail) = match previous.filter(|c| c.len < len) {
        Some(c) => (c.complete, c.status, false),
        None => (len.saturating_sub(TAIL), UsageStatus::default(), len > TAIL),
    };
    let mut complete = scan(&mut file, start, len, from_tail, &mut status)?;
    if from_tail && (status.used.is_none() || status.max.is_none() || status.percent.is_none()) {
        status = UsageStatus::default();
        complete = scan(&mut file, 0, len, false, &mut status)?;
    }
    *cache = Some(Cursor {
        path: path.into(),
        inode: meta.ino(),
        modified,
        len,
        complete,
        status,
    });
    Ok(status)
}

fn scan(
    file: &mut File,
    start: u64,
    end: u64,
    skip_first: bool,
    status: &mut UsageStatus,
) -> io::Result<u64> {
    file.seek(SeekFrom::Start(start))?;
    let mut reader = BufReader::new(file.take(end - start));
    let mut pos = start;
    if skip_first {
        pos += reader.skip_until(b'\n')? as u64;
    }
    let mut complete = pos;
    let mut line = Vec::new();
    let mut oversized = false;
    loop {
        line.clear();
        let n = reader.by_ref().take(TAIL).read_until(b'\n', &mut line)?;
        if n == 0 {
            return Ok(complete);
        }
        pos += n as u64;
        // Tool outputs and attachments can be much larger than telemetry records.
        if !line.ends_with(b"\n") {
            oversized = true;
            continue;
        }
        complete = pos;
        if std::mem::take(&mut oversized) {
            continue;
        }
        let Ok(raw) = std::str::from_utf8(&line) else {
            continue;
        };
        if !raw.contains("\"token_count\"") {
            continue;
        }
        let Ok(v) = serde_json::from_str::<Value>(raw) else {
            continue;
        };
        if v["type"] == "event_msg" && v["payload"]["type"] == "token_count" {
            status.observe(&v);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;

    #[test]
    fn a_long_tool_result_and_a_partial_append_do_not_hide_the_latest_counters() {
        let mut file = tempfile::NamedTempFile::new().unwrap();
        writeln!(file,r#"{{"type":"event_msg","payload":{{"type":"token_count","info":{{"last_token_usage":{{"total_tokens":1400}},"model_context_window":32768}},"rate_limits":{{"primary":{{"used_percent":12,"window_minutes":300}}}}}}}}"#).unwrap();
        writeln!(file, "{}", "x".repeat(160 * 1024)).unwrap();
        assert_eq!(snapshot(file.path()).unwrap().used, Some(1400));
        let quota = r#"{"type":"event_msg","payload":{"type":"token_count","info":null,"rate_limits":{"primary":{"used_percent":50,"window_minutes":10080}}}}"#;
        write!(file, "{quota}").unwrap();
        assert_eq!(snapshot(file.path()).unwrap().percent, Some(12.0));
        writeln!(file).unwrap();
        let latest = snapshot(file.path()).unwrap();
        assert_eq!(
            (latest.used, latest.percent, latest.window),
            (Some(1400), Some(50.0), Some(10080))
        );
    }
}
