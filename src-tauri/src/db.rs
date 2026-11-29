use rusqlite::{params, Connection};
use serde_json::{json, Map, Value};
use std::{
    fs,
    path::{Path, PathBuf},
    time::Duration,
};

pub type Result<T> = std::result::Result<T, String>;
pub fn err(e: impl std::fmt::Display) -> String {
    e.to_string()
}
pub fn id() -> String {
    uuid::Uuid::new_v4().to_string()
}
pub fn arg<'a>(v: &'a Value, k: &str) -> Result<&'a str> {
    v[k].as_str()
        .filter(|x| !x.trim().is_empty())
        .ok_or_else(|| format!("Missing {k}"))
}
pub fn open(dir: &Path) -> Result<Connection> {
    let db = Connection::open(dir.join("workspace.sqlite3")).map_err(err)?;
    db.busy_timeout(Duration::from_secs(5)).map_err(err)?;
    db.execute_batch("PRAGMA foreign_keys=ON;").map_err(err)?;
    Ok(db)
}
// Called under the new app lock. Snapshot SQLite (including committed WAL data)
// while preserving absolute checkout paths and Git worktree registrations.
pub fn import_legacy(dir: &Path) -> Result<()> {
    let target = dir.join("workspace.sqlite3");
    let legacy = dir.with_file_name("dev.conductorpro.desktop");
    let source = legacy.join("workspace.sqlite3");
    if target.try_exists().map_err(err)? || !source.try_exists().map_err(err)? {
        return Ok(());
    }
    let lock = fs::OpenOptions::new()
        .create(true)
        .truncate(false)
        .write(true)
        .open(legacy.join("app.lock"))
        .map_err(err)?;
    fs2::FileExt::try_lock_exclusive(&lock)
        .map_err(|e| format!("Close the previous NAC app before importing its database: {e}"))?;
    let db = Connection::open_with_flags(&source, rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY)
        .map_err(err)?;
    let snapshot = tempfile::NamedTempFile::new_in(dir).map_err(err)?;
    db.backup(rusqlite::MAIN_DB, snapshot.path(), None)
        .map_err(err)?;
    snapshot.persist_noclobber(target).map_err(err)?;
    Ok(())
}

pub fn init(dir: &Path) -> Result<()> {
    fs::create_dir_all(dir).map_err(err)?;
    let db = open(dir)?;
    db.execute_batch("
    PRAGMA journal_mode=WAL;
    CREATE TABLE IF NOT EXISTS repos(id TEXT PRIMARY KEY,name TEXT NOT NULL,path TEXT NOT NULL UNIQUE,setup TEXT DEFAULT '',action TEXT DEFAULT '');
    CREATE TABLE IF NOT EXISTS spaces(id TEXT PRIMARY KEY,name TEXT NOT NULL,pinned INTEGER DEFAULT 0,archived INTEGER DEFAULT 0,section TEXT DEFAULT '',created INTEGER DEFAULT(unixepoch()));
    CREATE TABLE IF NOT EXISTS roots(id TEXT PRIMARY KEY,space TEXT REFERENCES spaces(id),repo TEXT REFERENCES repos(id),path TEXT NOT NULL UNIQUE,branch TEXT NOT NULL,base TEXT NOT NULL,UNIQUE(space,repo));
    CREATE TABLE IF NOT EXISTS remote_roots(id TEXT PRIMARY KEY,space TEXT UNIQUE REFERENCES spaces(id),host TEXT NOT NULL,path TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS chats(id TEXT PRIMARY KEY,root TEXT REFERENCES roots(id),name TEXT NOT NULL,provider TEXT DEFAULT 'codex',remote_id TEXT,created INTEGER DEFAULT(unixepoch()));
    CREATE TABLE IF NOT EXISTS chat_model(chat TEXT PRIMARY KEY REFERENCES chats(id) ON DELETE CASCADE, model TEXT, effort TEXT, fast INTEGER NOT NULL DEFAULT 0, speed TEXT);
    CREATE TABLE IF NOT EXISTS project_imports(url TEXT PRIMARY KEY,repo TEXT REFERENCES repos(id));
    CREATE TABLE IF NOT EXISTS project_recents(repo TEXT PRIMARY KEY REFERENCES repos(id),opened INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS project_backings(repo TEXT PRIMARY KEY REFERENCES repos(id),path TEXT NOT NULL UNIQUE);
    CREATE TABLE IF NOT EXISTS root_storage(root TEXT PRIMARY KEY REFERENCES roots(id),projects TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS workspace_naming(root TEXT PRIMARY KEY REFERENCES roots(id),chat TEXT NOT NULL REFERENCES chats(id),need_title INTEGER NOT NULL,need_branch INTEGER NOT NULL,proposal TEXT,session TEXT);
    CREATE TABLE IF NOT EXISTS archived_checkouts(root TEXT PRIMARY KEY REFERENCES roots(id),record TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS messages(seq INTEGER PRIMARY KEY,chat TEXT REFERENCES chats(id),role TEXT NOT NULL,body TEXT NOT NULL,created INTEGER DEFAULT(unixepoch()));
    CREATE INDEX IF NOT EXISTS msg_chat ON messages(chat,seq);
    CREATE INDEX IF NOT EXISTS msg_user ON messages(chat,seq) WHERE role='user';
    CREATE TABLE IF NOT EXISTS agent_turns(seq INTEGER PRIMARY KEY REFERENCES messages(seq),started_ms INTEGER NOT NULL,ended_ms INTEGER,outcome TEXT,reply_seq INTEGER REFERENCES messages(seq));
    CREATE TABLE IF NOT EXISTS tool_activity(seq INTEGER PRIMARY KEY REFERENCES messages(seq),label TEXT NOT NULL,kind TEXT NOT NULL,detail TEXT NOT NULL,line_count INTEGER,state TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS notes(id TEXT PRIMARY KEY,root TEXT REFERENCES roots(id),kind TEXT NOT NULL,path TEXT DEFAULT '',line INTEGER DEFAULT 0,body TEXT NOT NULL,done INTEGER DEFAULT 0);
    CREATE TABLE IF NOT EXISTS settings(key TEXT PRIMARY KEY,value TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS pending_update(id INTEGER PRIMARY KEY CHECK(id=1),manifest TEXT NOT NULL,package BLOB NOT NULL);
    CREATE TABLE IF NOT EXISTS github_owners(login TEXT PRIMARY KEY COLLATE NOCASE,avatar TEXT NOT NULL,checked INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS repo_prefs(repo TEXT REFERENCES repos(id),key TEXT,value TEXT NOT NULL,PRIMARY KEY(repo,key));
    CREATE TABLE IF NOT EXISTS turn_usage(id INTEGER PRIMARY KEY,chat TEXT REFERENCES chats(id),provider TEXT,input INTEGER,output INTEGER,cost REAL,context_used INTEGER,context_max INTEGER,created INTEGER DEFAULT(unixepoch()));
    CREATE TABLE IF NOT EXISTS chat_status(chat TEXT PRIMARY KEY REFERENCES chats(id),context_used INTEGER,context_max INTEGER,limit_used REAL,window_minutes INTEGER,auth TEXT);
    CREATE INDEX IF NOT EXISTS usage_chat ON turn_usage(chat,id);
    CREATE TABLE IF NOT EXISTS checkpoints(id TEXT PRIMARY KEY,root TEXT REFERENCES roots(id),chat TEXT REFERENCES chats(id),tree TEXT NOT NULL,head TEXT NOT NULL,created INTEGER DEFAULT(unixepoch()));
    ").map_err(err)?;
    let has_speed: bool = db
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM pragma_table_info('chat_model') WHERE name='speed')",
            [],
            |r| r.get(0),
        )
        .map_err(err)?;
    if !has_speed {
        db.execute("ALTER TABLE chat_model ADD COLUMN speed TEXT", [])
            .map_err(err)?;
    }
    Ok(())
}
pub fn rows<P: rusqlite::Params>(db: &Connection, sql: &str, p: P) -> Result<Value> {
    use rusqlite::types::ValueRef;
    let mut st = db.prepare(sql).map_err(err)?;
    let names: Vec<String> = st.column_names().iter().map(|s| s.to_string()).collect();
    let values = st
        .query_map(p, |row| {
            let mut m = Map::new();
            for (i, name) in names.iter().enumerate() {
                let val = match row.get_ref(i)? {
                    ValueRef::Integer(n) => json!(n),
                    ValueRef::Real(n) => json!(n),
                    ValueRef::Text(s) => json!(String::from_utf8_lossy(s)),
                    _ => Value::Null,
                };
                m.insert(name.clone(), val);
            }
            Ok(Value::Object(m))
        })
        .map_err(err)?
        .collect::<rusqlite::Result<Vec<_>>>()
        .map_err(err)?;
    Ok(Value::Array(values))
}
pub fn root(db: &Connection, key: &str) -> Result<PathBuf> {
    let path: String = db
        .query_row("SELECT path FROM roots WHERE id=?1", [key], |r| r.get(0))
        .map_err(err)?;
    let p = PathBuf::from(path);
    if !p.is_dir() {
        return Err("Workspace directory is missing".into());
    }
    Ok(p)
}
pub fn workspace_environment(db: &Connection, key: &str) -> Result<Vec<(String, String)>> {
    let (id,name,path,repo,base,order):(String,String,String,String,String,u32)=db.query_row(
        "SELECT spaces.id,spaces.name,roots.path,coalesce((SELECT b.path FROM project_backings b JOIN root_storage rs ON rs.root=roots.id WHERE b.repo=repos.id),repos.path),roots.base,spaces.rowid FROM roots JOIN repos ON repos.id=roots.repo JOIN spaces ON spaces.id=roots.space WHERE roots.id=?",
        [key],|r|Ok((r.get(0)?,r.get(1)?,r.get(2)?,r.get(3)?,r.get(4)?,r.get(5)?))).map_err(err)?;
    let mut entries = vec![
        ("CONDUCTOR_WORKSPACE_ID".into(), id),
        ("CONDUCTOR_WORKSPACE_NAME".into(), name),
        ("CONDUCTOR_WORKSPACE_PATH".into(), path),
        ("CONDUCTOR_ROOT_PATH".into(), repo),
        ("CONDUCTOR_DEFAULT_BRANCH".into(), base),
        ("CONDUCTOR_IS_LOCAL".into(), "1".into()),
    ];
    if order <= 5553 {
        entries.push((
            "CONDUCTOR_PORT".into(),
            (10000 + 10 * (order - 1)).to_string(),
        ));
    }
    let specific:Option<String>=db.query_row("SELECT value FROM repo_prefs WHERE key='env_file' AND repo=(SELECT repo FROM roots WHERE id=?)",[key],|r|r.get(0)).ok();
    let env = specific
        .filter(|v| !v.is_empty())
        .unwrap_or_else(|| setting(db, "env_file"));
    if !env.is_empty() {
        if !Path::new(&env).is_absolute() {
            return Err("Choose an absolute environment file path".into());
        }
        let meta = fs::metadata(&env).map_err(err)?;
        if !meta.is_file() || meta.len() > 65536 {
            return Err("Environment file must be a regular file under 64 KiB".into());
        }
        for line in fs::read_to_string(env).map_err(err)?.lines() {
            let l = line.trim();
            if l.is_empty() || l.starts_with('#') {
                continue;
            }
            let (k, v) = l
                .strip_prefix("export ")
                .unwrap_or(l)
                .split_once('=')
                .ok_or("Expected NAME=value in environment file")?;
            let k = k.trim();
            if k.is_empty()
                || k.as_bytes()[0].is_ascii_digit()
                || !k.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_')
                || k.starts_with("NAC_")
                || k.starts_with("CONDUCTOR_")
            {
                return Err("Invalid environment variable name".into());
            }
            let v = v.trim();
            let v = v
                .strip_prefix('"')
                .and_then(|v| v.strip_suffix('"'))
                .or_else(|| v.strip_prefix('\'').and_then(|v| v.strip_suffix('\'')))
                .unwrap_or(v);
            entries.push((k.into(), v.into()));
        }
    }
    Ok(entries)
}
pub fn chat(db: &Connection, key: &str) -> Result<(String, String, Option<String>)> {
    db.query_row(
        "SELECT root,provider,remote_id FROM chats WHERE id=?1",
        [key],
        |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
    )
    .map_err(err)
}
pub fn add_message(db: &Connection, chat: &str, role: &str, body: &str) -> Result<i64> {
    db.execute(
        "INSERT INTO messages(chat,role,body) VALUES(?,?,?)",
        params![chat, role, body],
    )
    .map_err(err)?;
    Ok(db.last_insert_rowid())
}
// Page at user-message boundaries so a long running turn keeps its timer, counts and reply.
fn transcript(db: &Connection, v: &Value) -> Result<Value> {
    let chat = arg(v, "chat")?;
    let before = v["before"].as_i64().unwrap_or(i64::MAX);
    let tx = db.unchecked_transaction().map_err(err)?;
    let edge: Option<i64> = tx.query_row(
        "SELECT MIN(seq) FROM (SELECT seq FROM messages WHERE chat=? AND seq<? ORDER BY seq DESC LIMIT 80)",
        params![chat, before], |r| r.get(0),
    ).map_err(err)?;
    let Some(edge) = edge else {
        return Ok(json!({"entries":[],"older":false}));
    };
    let edge = edge.min(v["from"].as_i64().unwrap_or(edge));
    let first: i64 = tx
        .query_row(
            "SELECT COALESCE(MAX(seq),?2) FROM messages WHERE chat=?1 AND role='user' AND seq<=?2",
            params![chat, edge],
            |r| r.get(0),
        )
        .map_err(err)?;
    let older: bool = tx
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM messages WHERE chat=? AND seq<?)",
            params![chat, first],
            |r| r.get(0),
        )
        .map_err(err)?;
    let entries = rows(&tx, "SELECT m.seq,m.role,COALESCE(t.label,m.body) AS body,r.started_ms,r.ended_ms,r.outcome,r.reply_seq,
        t.kind,t.detail,t.line_count,t.state FROM messages m LEFT JOIN agent_turns r USING(seq)
        LEFT JOIN tool_activity t USING(seq) WHERE m.chat=? AND m.seq>=? AND m.seq<? ORDER BY m.seq",
        params![chat, first, before])?;
    Ok(json!({"entries":entries,"older":older}))
}
pub fn setting(db: &Connection, key: &str) -> String {
    db.query_row("SELECT value FROM settings WHERE key=?", [key], |r| {
        r.get(0)
    })
    .unwrap_or_default()
}
pub fn dispatch(db: &Connection, op: &str, v: &Value) -> Result<Value> {
    match op {
        "state" => Ok(json!({
            "repos":rows(db,"SELECT p.*,COALESCE(h.opened,0) AS opened FROM repos p LEFT JOIN project_recents h ON h.repo=p.id ORDER BY name",[])?,
            "spaces":rows(db,"SELECT * FROM spaces ORDER BY pinned DESC,created DESC,rowid DESC",[])?,
            "roots":rows(db,"SELECT id,space,repo,path,branch,base,'local' AS kind,NULL AS host,EXISTS(SELECT 1 FROM workspace_naming WHERE root=roots.id) AS naming FROM roots UNION ALL SELECT id,space,NULL,path,'','','ssh',host,0 FROM remote_roots",[])?,
            "chats":rows(db,"SELECT c.id,c.root,c.name,c.provider,m.model,m.effort,m.fast,coalesce(m.speed,case when m.fast=1 then 'fast' end) AS speed FROM chats c LEFT JOIN chat_model m ON m.chat=c.id ORDER BY c.rowid",[])?,
            "repoPrefs":rows(db,"SELECT * FROM repo_prefs",[])?,
            "settings":rows(db,"SELECT * FROM settings",[])?
        })),
        "history" => {
            let before = v["before"].as_i64().unwrap_or(i64::MAX);
            rows(db,"SELECT * FROM (SELECT * FROM messages WHERE chat=? AND seq<? ORDER BY seq DESC LIMIT 80) ORDER BY seq",params![arg(v,"chat")?,before])
        }
        "transcript" => transcript(db, v),
        "new_chat" => {
            let key = id();
            let provider = v["provider"].as_str().unwrap_or("codex");
            crate::agent::validate_provider(provider)?;
            let tx = db.unchecked_transaction().map_err(err)?;
            tx.execute(
                "INSERT INTO chats(id,root,name,provider) VALUES(?,?,?,?)",
                params![key, arg(v, "root")?, "New chat", provider],
            )
            .map_err(err)?;
            crate::models::save(&tx, &key, provider, &v["options"])?;
            tx.commit().map_err(err)?;
            Ok(json!(key))
        }
        "chat_model" => {
            let key = arg(v, "chat")?;
            let (_, provider, _) = chat(db, key)?;
            crate::models::save(db, key, &provider, &v["options"])?;
            Ok(Value::Null)
        }
        "rename_chat" => {
            db.execute(
                "UPDATE chats SET name=? WHERE id=?",
                params![arg(v, "name")?, arg(v, "chat")?],
            )
            .map_err(err)?;
            Ok(Value::Null)
        }
        "space_edit" => {
            let field = arg(v, "field")?;
            if !["name", "pinned", "archived", "section"].contains(&field) {
                return Err("Unknown workspace setting".into());
            }
            let value = match field {
                "pinned" | "archived" => {
                    if v["value"].as_bool() == Some(true) {
                        "1"
                    } else {
                        "0"
                    }
                }
                "name" => arg(v, "value")?,
                _ => v["value"].as_str().unwrap_or(""),
            };
            db.execute(
                &format!("UPDATE spaces SET {field}=? WHERE id=?"),
                params![value, arg(v, "space")?],
            )
            .map_err(err)?;
            Ok(Value::Null)
        }
        "repo_pref" => {
            let k = arg(v, "key")?;
            if ![
                "base",
                "prefix",
                "env_file",
                "icon",
                "archive_script",
                "run_mode",
                "sidebar_hidden",
            ]
            .contains(&k)
            {
                return Err("Unknown repository preference".into());
            }
            db.execute(
                "INSERT OR REPLACE INTO repo_prefs VALUES(?,?,?)",
                params![arg(v, "repo")?, k, v["value"].as_str().unwrap_or("")],
            )
            .map_err(err)?;
            Ok(Value::Null)
        }
        "repo_remove" => {
            let repo = arg(v, "repo")?;
            let tx =
                rusqlite::Transaction::new_unchecked(db, rusqlite::TransactionBehavior::Immediate)
                    .map_err(err)?;
            let in_use: bool = tx
                .query_row(
                    "SELECT EXISTS(SELECT 1 FROM roots WHERE repo=?)",
                    [repo],
                    |r| r.get(0),
                )
                .map_err(err)?;
            if in_use {
                return Err("This project has workspaces. Hide it to keep them accessible.".into());
            }
            for sql in [
                "DELETE FROM project_imports WHERE repo=?",
                "DELETE FROM project_recents WHERE repo=?",
                "DELETE FROM project_backings WHERE repo=?",
                "DELETE FROM repo_prefs WHERE repo=?",
                "DELETE FROM repos WHERE id=?",
            ] {
                tx.execute(sql, [repo]).map_err(err)?;
            }
            tx.commit().map_err(err)?;
            Ok(Value::Null)
        }
        "repo_settings" => {
            db.execute(
                "UPDATE repos SET setup=?,action=? WHERE id=?",
                params![
                    v["setup"].as_str().unwrap_or(""),
                    v["action"].as_str().unwrap_or(""),
                    arg(v, "repo")?
                ],
            )
            .map_err(err)?;
            Ok(Value::Null)
        }
        "setting" => {
            let k = arg(v, "key")?;
            if ![
                "theme",
                "language",
                "zoom",
                "onboarding",
                "send_key",
                "followup",
                "notifications",
                "update_mode",
                "sound",
                "manual_order",
                "space_order",
                "storage_root",
                "long_paste",
                "strip_praise",
                "motion",
                "usage_strip",
                "rainbow",
                "default_base",
                "branch_prefix",
                "env_file",
                "artifacts",
                "tools_open",
                "model_presets",
                "model_codex",
                "model_claude",
                "model_cursor",
                "model_opencode",
                "codex",
                "claude",
                "cursor",
                "opencode",
                "model",
                "ssh",
                "ssh_config",
                "location",
                "provider",
                "effort",
            ]
            .contains(&k)
            {
                return Err("Unknown setting".into());
            }
            let value = v["value"].as_str().unwrap_or("");
            if k == "storage_root"
                && !value.is_empty()
                && (!Path::new(value).is_absolute() || !Path::new(value).is_dir())
            {
                return Err("Choose an existing workspace folder".into());
            }
            let tx = db.unchecked_transaction().map_err(err)?;
            if k == "model_presets" {
                crate::models::validate_presets(value)?;
            }
            if k == "update_mode" {
                if !["notify", "auto", "manual"].contains(&value) {
                    return Err("Unknown update mode".into());
                }
                if value != "auto" {
                    tx.execute("DELETE FROM pending_update", []).map_err(err)?;
                }
            }
            tx.execute("INSERT INTO settings VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",params![k,value]).map_err(err)?;
            tx.commit().map_err(err)?;
            Ok(Value::Null)
        }
        "notes" => rows(
            db,
            "SELECT * FROM notes WHERE root=? ORDER BY done,rowid",
            [arg(v, "root")?],
        ),
        "note_add" => {
            let kind = arg(v, "kind")?;
            if !["todo", "comment"].contains(&kind) {
                return Err("Invalid note type".into());
            }
            db.execute(
                "INSERT INTO notes VALUES(?,?,?,?,?,?,0)",
                params![
                    id(),
                    arg(v, "root")?,
                    kind,
                    v["path"].as_str().unwrap_or(""),
                    v["line"].as_i64().unwrap_or(0),
                    arg(v, "body")?
                ],
            )
            .map_err(err)?;
            Ok(Value::Null)
        }
        "note_toggle" => {
            db.execute("UPDATE notes SET done=1-done WHERE id=?", [arg(v, "id")?])
                .map_err(err)?;
            Ok(Value::Null)
        }
        _ => Err("Unknown action".into()),
    }
}

#[cfg(test)]
mod migration_tests {
    use super::*;

    #[test]
    fn imports_committed_wal_once_and_preserves_old_checkout_paths() {
        let temp = tempfile::tempdir().unwrap();
        let old = temp.path().join("dev.conductorpro.desktop");
        let new = temp.path().join("dev.nac.desktop");
        init(&old).unwrap();
        fs::create_dir(&new).unwrap();
        let db = open(&old).unwrap();
        let checkout = old.join("worktrees/space/repo");
        fs::create_dir_all(&checkout).unwrap();
        db.execute(
            "INSERT INTO roots(id,path,branch,base) VALUES('old',?1,'feature','main')",
            [checkout.to_str().unwrap()],
        )
        .unwrap();
        db.execute("INSERT INTO settings VALUES('lang','zh')", [])
            .unwrap();
        import_legacy(&new).unwrap();
        let migrated = open(&new).unwrap();
        assert_eq!(root(&migrated, "old").unwrap(), checkout);
        assert_eq!(setting(&migrated, "lang"), "zh");
        migrated
            .execute("UPDATE settings SET value='en'", [])
            .unwrap();
        import_legacy(&new).unwrap();
        assert_eq!(setting(&migrated, "lang"), "en");
        assert_eq!(setting(&db, "lang"), "zh");
    }
}
