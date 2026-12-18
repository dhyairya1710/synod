use crate::{Error, Result, Summary, model::Record};
use rusqlite::{Connection, ErrorCode, OptionalExtension, params};
use std::{
    env, fs,
    path::{Path, PathBuf},
    time::Duration,
};
use uuid::Uuid;

const MAX_BYTES: usize = 16 * 1024 * 1024;
const MAX_THREADS: i64 = 512;

pub(crate) fn data_dir() -> Option<PathBuf> {
    profile_root().map(|base| base.join("chat-v1"))
}

/// Launching from the user's home (the PowerShell default) does not
/// authorize that directory as a project. Keep rejecting project-local
/// data overrides when launched from other directories.
pub fn profile_root() -> Option<PathBuf> {
    #[cfg(windows)]
    let base = env::var_os("LOCALAPPDATA").map(PathBuf::from);
    #[cfg(target_os = "macos")]
    let base = env::home_dir().map(|home| home.join("Library/Application Support"));
    #[cfg(all(unix, not(target_os = "macos")))]
    let base = env::var_os("XDG_DATA_HOME")
        .map(PathBuf::from)
        .filter(|p| p.is_absolute())
        .or_else(|| env::home_dir().map(|home| home.join(".local/share")));
    let dir = base?.join("synod");
    let cwd = env::current_dir().ok()?;
    let from_home = env::home_dir().is_some_and(|home| home == cwd);
    (dir.is_absolute()
        && (from_home || !dir.starts_with(cwd))
        && !dir
            .components()
            .any(|c| c == std::path::Component::ParentDir))
    .then_some(dir)
}

impl From<rusqlite::Error> for Error {
    fn from(err: rusqlite::Error) -> Self {
        match err.sqlite_error_code() {
            Some(ErrorCode::DatabaseBusy | ErrorCode::DatabaseLocked) => Self::StoreBusy,
            _ => Self::Storage,
        }
    }
}

// Only the profile owner can interpret an abandoned streaming record as stopped.
// SQLite retains the exclusive file lock until this connection is dropped.
pub(crate) struct Store(Connection);
impl Store {
    pub fn open(dir: &Path) -> Result<Self> {
        let mut builder = fs::DirBuilder::new();
        #[cfg(unix)]
        {
            use std::os::unix::fs::DirBuilderExt;
            builder.mode(0o700);
        }
        builder
            .recursive(true)
            .create(dir)
            .map_err(|_| Error::Storage)?;
        let db = Connection::open(dir.join("conversations.sqlite3"))?;
        db.busy_timeout(Duration::ZERO)?;
        db.execute_batch(
            "PRAGMA trusted_schema=OFF;
             PRAGMA locking_mode=EXCLUSIVE;
             PRAGMA synchronous=FULL;
             BEGIN EXCLUSIVE;",
        )?;
        let version: i64 = db.query_row("PRAGMA user_version", [], |row| row.get(0))?;
        match version {
            0 => db.execute_batch(
                "CREATE TABLE conversations(id TEXT PRIMARY KEY, data BLOB NOT NULL);
                 PRAGMA user_version=1;",
            )?,
            1 => (),
            _ => return Err(Error::Storage),
        }
        db.execute_batch("COMMIT")?;
        Ok(Self(db))
    }
    pub fn list(&self) -> Result<Vec<Summary>> {
        let mut stmt = self.0.prepare("SELECT id FROM conversations LIMIT ?1")?;
        let ids = stmt.query_map([MAX_THREADS], |row| row.get::<_, String>(0))?;
        let mut items = Vec::new();
        for item in ids {
            let Ok(id) = Uuid::parse_str(&item?) else {
                continue;
            };
            match self.read(id) {
                Ok(r) => items.push(r.summary),
                Err(Error::CorruptRecord) => continue,
                Err(e) => return Err(e),
            }
        }
        items.sort_by_key(|s| std::cmp::Reverse((s.updated_at, s.id)));
        Ok(items)
    }
    pub fn read(&self, id: Uuid) -> Result<Record> {
        let data: Option<Vec<u8>> = self
            .0
            .query_row(
                "SELECT CASE WHEN typeof(data)='blob' AND length(data)<=?1 THEN data END
                 FROM conversations WHERE id=?2",
                params![MAX_BYTES as i64, id.to_string()],
                |row| row.get(0),
            )
            .optional()?
            .ok_or(Error::NotFound)?;
        let record: Record = serde_json::from_slice(&data.ok_or(Error::CorruptRecord)?)
            .map_err(|_| Error::CorruptRecord)?;
        if !record.check(id) {
            return Err(Error::CorruptRecord);
        }
        Ok(record)
    }
    pub fn write(&self, record: &Record, new: bool) -> Result<()> {
        let data = serde_json::to_vec(record).map_err(|_| Error::Storage)?;
        if data.len() > MAX_BYTES {
            return Err(Error::ConversationFull);
        }
        let sql = if new {
            if self
                .0
                .query_row("SELECT COUNT(*) FROM conversations", [], |r| {
                    r.get::<_, i64>(0)
                })?
                >= MAX_THREADS
            {
                return Err(Error::ConversationFull);
            }
            "INSERT INTO conversations(id,data) VALUES (?1,?2)"
        } else {
            "UPDATE conversations SET data=?2 WHERE id=?1"
        };
        if self
            .0
            .execute(sql, params![record.summary.id.to_string(), data])?
            != 1
        {
            return Err(Error::NotFound);
        }
        Ok(())
    }
    pub fn remove(&self, id: Uuid) -> Result<()> {
        if self
            .0
            .execute("DELETE FROM conversations WHERE id=?1", [id.to_string()])?
            == 0
        {
            return Err(Error::NotFound);
        }
        Ok(())
    }
}
