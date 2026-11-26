use crate::ServerResult;
use rusqlite::{Connection, ErrorCode, OpenFlags};
use rustix::fs::{flock, FlockOperation};
use std::{
    fs::{self, File},
    os::unix::fs::OpenOptionsExt,
    path::{Path, PathBuf},
    time::Duration,
};

pub struct DesktopCheckout {
    pub database: PathBuf,
    pub root_id: String,
}

impl DesktopCheckout {
    pub fn open(&self) -> ServerResult<Connection> {
        open_query_only(&self.database)
    }
}

pub(crate) fn open_query_only(database: &Path) -> ServerResult<Connection> {
    let open = |flags| -> rusqlite::Result<Connection> {
        let db = Connection::open_with_flags(database, flags)?;
        db.busy_timeout(Duration::from_secs(2))?;
        db.pragma_update(None, "query_only", true)?;
        // SQLite can open a WAL database successfully and fail only on its first read.
        db.query_row("PRAGMA schema_version", [], |_| Ok(()))?;
        Ok(db)
    };
    match open(OpenFlags::SQLITE_OPEN_READ_ONLY) {
        Err(e)
            if matches!(
                e.sqlite_error_code(),
                Some(ErrorCode::CannotOpen | ErrorCode::ReadOnly)
            ) =>
        {
            // After the last writer closes, system SQLite may need to create WAL/SHM
            // coordination files. Never create the database or allow SQL writes.
            Ok(open(OpenFlags::SQLITE_OPEN_READ_WRITE)?)
        }
        result => Ok(result?),
    }
}

/// PTYs and chat tools use the same per-repository lock. Shared holders allow concurrent
/// actions; switching to single mode also accounts for actions that are already running.
pub fn lock_run_action(db: &Connection, root_id: &str) -> ServerResult<File> {
    let (row, single): (i64, bool) = db.query_row(
        "SELECT repos.rowid, COALESCE(repo_prefs.value = 'single', 0)
         FROM roots JOIN repos ON repos.id = roots.repo
         LEFT JOIN repo_prefs ON repo_prefs.repo = repos.id AND repo_prefs.key = 'run_mode'
         WHERE roots.id = ?1",
        [root_id],
        |row| Ok((row.get(0)?, row.get(1)?)),
    )?;
    let directory = db
        .path()
        .and_then(|p| Path::new(p).parent())
        .ok_or("Missing workspace database directory")?
        .join("run-locks");
    fs::create_dir_all(&directory)?;
    let file = File::options()
        .read(true)
        .write(true)
        .create(true)
        .truncate(false)
        .mode(0o600)
        .open(directory.join(format!("{row}.lock")))?;
    let operation = if single {
        FlockOperation::NonBlockingLockExclusive
    } else {
        FlockOperation::NonBlockingLockShared
    };
    match flock(&file, operation) {
        Ok(()) => Ok(file),
        Err(rustix::io::Errno::WOULDBLOCK) => {
            Err("A run action for this repository is already active".into())
        }
        Err(error) => Err(error.into()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::action::Run;
    use std::sync::Arc;
    use tokio::sync::Mutex;

    #[test]
    fn closed_wal_database_can_be_queried_but_not_modified() {
        let tmp = tempfile::tempdir().unwrap();
        let database = tmp.path().join("workspace.sqlite3");
        assert!(open_query_only(&database).is_err());
        assert!(!database.exists());
        {
            let db = Connection::open(&database).unwrap();
            db.execute_batch(
                "PRAGMA journal_mode=WAL; CREATE TABLE marker(val); INSERT INTO marker VALUES(7);",
            )
            .unwrap();
        }
        let reader = open_query_only(&database).unwrap();
        assert_eq!(
            reader
                .query_row("SELECT val FROM marker", [], |r| r.get::<_, i64>(0))
                .unwrap(),
            7
        );
        let error = reader.execute("UPDATE marker SET val=9", []).unwrap_err();
        assert_eq!(error.sqlite_error_code(), Some(ErrorCode::ReadOnly));
    }

    #[tokio::test]
    async fn repository_lock_tracks_running_actions_and_releases_without_a_client_poll() {
        let tmp = tempfile::tempdir().unwrap();
        let db = Connection::open(tmp.path().join("workspace.sqlite3")).unwrap();
        db.execute_batch("CREATE TABLE repos(id TEXT); CREATE TABLE roots(id TEXT, repo TEXT);
          CREATE TABLE repo_prefs(repo TEXT, key TEXT, value TEXT);
          INSERT INTO repos VALUES ('a'),('b'); INSERT INTO roots VALUES ('one','a'),('two','a'),('other','b');").unwrap();
        let first = lock_run_action(&db, "one").unwrap();
        let second = lock_run_action(&db, "two").unwrap();
        db.execute(
            "INSERT INTO repo_prefs VALUES ('a','run_mode','single')",
            [],
        )
        .unwrap();
        assert!(lock_run_action(&db, "two").is_err());
        drop((first, second));
        let lease = lock_run_action(&db, "one").unwrap();
        assert!(lock_run_action(&db, "two").is_err());
        assert!(lock_run_action(&db, "other").is_ok());

        let runs = Arc::new(Mutex::new(None));
        let mut slot = runs.lock().await;
        let run = Run::start(tmp.path(), "exit 7", None, &[], Some(lease)).unwrap();
        run.watch_exit(&runs);
        *slot = Some(run);
        drop(slot);
        tokio::time::timeout(Duration::from_secs(8), async {
            while lock_run_action(&db, "two").is_err() {
                tokio::time::sleep(Duration::from_millis(20)).await;
            }
        })
        .await
        .expect("finished action must release its lease while its client is idle");
        assert_eq!(runs.lock().await.as_ref().unwrap().report()["exitCode"], 7);
    }
}
