// The server's data: an SQLite index (vaults, one record per file identity,
// blobs) and the blobs themselves, as files named by their SHA-256 under
// `blobs/`. Nothing a client sends is ever used as a file name except a
// validated hash.
//
// Each vault has a sequence number that every change increments; a record's
// `rev` is the sequence number of the change that wrote it, so "what changed
// since N" is a range query. A deleted file keeps a tombstone record (so
// devices that were away learn about the delete).
//
// Blobs no record points at any more (an older version of a file, a deleted
// file's content) are kept for a retention period, so a device can still
// fetch the common ancestor of two edits to merge them, then collected.
//
// Every write is also logged in `versions` (path, rev, hash; no content), so
// a device whose upload went through while the answer got lost can find out
// that the current version descends from its own.
//
// Each time the store opens, every vault begins a new epoch at its current
// sequence number. A data folder restored from a backup (or rolled back by a
// power cut) reuses numbers devices have already seen for other changes; a
// device that names the epoch its cursor belongs to is told how far its
// history and this one agree.
use rusqlite::{params, Connection, OptionalExtension, TransactionBehavior};
use serde::Serialize;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::{SystemTime, UNIX_EPOCH};

use crate::paths::valid_hash;

const SCHEMA: &str = "
CREATE TABLE IF NOT EXISTS vaults (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  created INTEGER NOT NULL,
  seq INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS files (
  vault TEXT NOT NULL,
  key TEXT NOT NULL,
  path TEXT NOT NULL,
  hash TEXT,
  size INTEGER NOT NULL,
  rev INTEGER NOT NULL,
  deleted INTEGER NOT NULL,
  device TEXT NOT NULL,
  device_name TEXT NOT NULL,
  mtime INTEGER NOT NULL,
  updated INTEGER NOT NULL,
  PRIMARY KEY (vault, key)
);
CREATE INDEX IF NOT EXISTS files_by_rev ON files (vault, rev);
CREATE INDEX IF NOT EXISTS files_by_hash ON files (hash);
CREATE TABLE IF NOT EXISTS blobs (
  hash TEXT PRIMARY KEY,
  size INTEGER NOT NULL,
  created INTEGER NOT NULL,
  released INTEGER
);
CREATE INDEX IF NOT EXISTS blobs_by_released ON blobs (released);
CREATE TABLE IF NOT EXISTS versions (
  vault TEXT NOT NULL,
  key TEXT NOT NULL,
  rev INTEGER NOT NULL,
  hash TEXT,
  device TEXT NOT NULL,
  updated INTEGER NOT NULL,
  PRIMARY KEY (vault, key, rev)
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS versions_by_updated ON versions (updated);
CREATE INDEX IF NOT EXISTS versions_by_rev ON versions (vault, rev);
CREATE TABLE IF NOT EXISTS epochs (
  n INTEGER PRIMARY KEY AUTOINCREMENT,
  vault TEXT NOT NULL,
  epoch TEXT NOT NULL,
  start INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS epochs_by_vault ON epochs (vault, epoch);
";

pub fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct Record {
    pub path: String,
    pub hash: Option<String>,
    pub size: i64,
    pub rev: i64,
    pub deleted: bool,
    pub device: String,
    #[serde(rename = "deviceName")]
    pub device_name: String,
    pub mtime: i64,
    pub updated: i64,
}

#[derive(Clone, Debug, Serialize)]
pub struct VaultInfo {
    pub id: String,
    pub name: String,
    pub seq: i64,
    pub created: i64,
}

#[derive(Debug, Serialize)]
pub struct Changes {
    // The cursor to ask from next.
    pub seq: i64,
    // More changes wait past this page.
    pub more: bool,
    // The cursor asked from isn't part of this vault's history (the server
    // lost data or was restored from a backup): these changes start from 0.
    pub reset: bool,
    // With `reset`: the last sequence number both histories share.
    pub common: i64,
    // The epoch `seq` belongs to; sent back with the next request.
    pub epoch: String,
    pub changes: Vec<Record>,
}

#[derive(Debug)]
pub enum Outcome {
    Written(Record),
    // A rename: the record at the new path, and the old path's tombstone.
    Moved(Record, Record),
    // The precondition failed: the current record (None if there is none).
    Conflict(Option<Record>),
}

pub struct Change<'a> {
    pub vault: &'a str,
    pub path: &'a str,
    pub key: &'a str,
    pub base: i64,
    pub device: &'a str,
    pub device_name: &'a str,
    pub mtime: i64,
}

// The file a write renames: deleted together with the write, or not at all.
pub struct Source<'a> {
    pub key: &'a str,
    pub base: i64,
}

// A deleted file whose content is still kept.
#[derive(Debug, Serialize)]
pub struct DeletedFile {
    pub path: String,
    pub hash: String,
    pub size: i64,
    // The tombstone's rev: the base to write the file back over.
    pub rev: i64,
    #[serde(rename = "deviceName")]
    pub device_name: String,
    pub updated: i64,
}

#[derive(Debug, Serialize)]
pub struct Version {
    pub rev: i64,
    pub hash: Option<String>,
    pub device: String,
    pub updated: i64,
}

pub struct Store {
    conn: Mutex<Connection>,
    epoch: String,
    blobs: PathBuf,
    tmp: PathBuf,
}

pub type StoreResult<T> = Result<T, String>;

fn err<E: ToString>(error: E) -> String {
    error.to_string()
}

fn row_record(row: &rusqlite::Row<'_>) -> rusqlite::Result<Record> {
    Ok(Record {
        path: row.get(0)?,
        hash: row.get(1)?,
        size: row.get(2)?,
        rev: row.get(3)?,
        deleted: row.get::<_, i64>(4)? != 0,
        device: row.get(5)?,
        device_name: row.get(6)?,
        mtime: row.get(7)?,
        updated: row.get(8)?,
    })
}

const RECORD_COLUMNS: &str = "path, hash, size, rev, deleted, device, device_name, mtime, updated";

pub fn random_hex(bytes: usize) -> String {
    let mut buf = vec![0u8; bytes];
    getrandom::fill(&mut buf).expect("the system has no random source");
    buf.iter().map(|b| format!("{b:02x}")).collect()
}

impl Store {
    pub fn open(data_dir: &Path) -> StoreResult<Store> {
        let blobs = data_dir.join("blobs");
        let tmp = data_dir.join("tmp");
        fs::create_dir_all(&blobs).map_err(err)?;
        // Uploads that never finished (the server stopped mid-request).
        let _ = fs::remove_dir_all(&tmp);
        fs::create_dir_all(&tmp).map_err(err)?;
        let conn = Connection::open(data_dir.join("index.sqlite3")).map_err(err)?;
        conn.pragma_update(None, "journal_mode", "WAL").map_err(err)?;
        // A write that was answered survives a power cut.
        conn.pragma_update(None, "synchronous", "FULL").map_err(err)?;
        conn.busy_timeout(std::time::Duration::from_secs(5)).map_err(err)?;
        conn.execute_batch(SCHEMA).map_err(err)?;
        let epoch = random_hex(8);
        conn.execute("INSERT INTO epochs (vault, epoch, start) SELECT id, ?1, seq FROM vaults", [&epoch]).map_err(err)?;
        Ok(Store { conn: Mutex::new(conn), epoch, blobs, tmp })
    }

    fn lock(&self) -> std::sync::MutexGuard<'_, Connection> {
        // A panic while holding the lock leaves SQLite consistent (every
        // change is a transaction), so a poisoned lock is still usable.
        self.conn.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    pub fn tmp_dir(&self) -> &Path {
        &self.tmp
    }

    // Where the blob with this (valid) hash lives.
    pub fn blob_path(&self, hash: &str) -> Option<PathBuf> {
        valid_hash(hash).then(|| self.blobs.join(&hash[..2]).join(hash))
    }

    pub fn list_vaults(&self) -> StoreResult<Vec<VaultInfo>> {
        let conn = self.lock();
        let mut stmt = conn.prepare("SELECT id, name, seq, created FROM vaults ORDER BY created").map_err(err)?;
        let rows = stmt
            .query_map([], |row| Ok(VaultInfo { id: row.get(0)?, name: row.get(1)?, seq: row.get(2)?, created: row.get(3)? }))
            .map_err(err)?;
        rows.collect::<Result<Vec<_>, _>>().map_err(err)
    }

    pub fn vault(&self, id: &str) -> StoreResult<Option<VaultInfo>> {
        let conn = self.lock();
        conn.query_row("SELECT id, name, seq, created FROM vaults WHERE id = ?1", [id], |row| {
            Ok(VaultInfo { id: row.get(0)?, name: row.get(1)?, seq: row.get(2)?, created: row.get(3)? })
        })
        .optional()
        .map_err(err)
    }

    pub fn create_vault(&self, name: &str) -> StoreResult<VaultInfo> {
        let vault = VaultInfo { id: random_hex(16), name: name.to_string(), seq: 0, created: now_ms() };
        let mut conn = self.lock();
        let tx = conn.transaction().map_err(err)?;
        tx.execute("INSERT INTO vaults (id, name, created, seq) VALUES (?1, ?2, ?3, 0)", params![vault.id, vault.name, vault.created])
            .map_err(err)?;
        tx.execute("INSERT INTO epochs (vault, epoch, start) VALUES (?1, ?2, 0)", params![vault.id, self.epoch]).map_err(err)?;
        tx.commit().map_err(err)?;
        Ok(vault)
    }

    // The vault under a new name (None: there's no such vault).
    pub fn rename_vault(&self, id: &str, name: &str) -> StoreResult<Option<VaultInfo>> {
        self.lock().execute("UPDATE vaults SET name = ?2 WHERE id = ?1", [id, name]).map_err(err)?;
        self.vault(id)
    }

    // Every file of a vault that isn't deleted.
    pub fn live(&self, vault: &str) -> StoreResult<Vec<Record>> {
        let conn = self.lock();
        let mut stmt = conn
            .prepare(&format!("SELECT {RECORD_COLUMNS} FROM files WHERE vault = ?1 AND deleted = 0 ORDER BY key"))
            .map_err(err)?;
        let rows = stmt.query_map([vault], row_record).map_err(err)?;
        rows.collect::<Result<Vec<_>, _>>().map_err(err)
    }

    // Files deleted lately whose content is still kept, latest first. Not the
    // old names of files that were renamed: the write just before that delete
    // was the same device's, in the same step, of another path.
    pub fn deleted(&self, vault: &str, limit: usize) -> StoreResult<Vec<DeletedFile>> {
        let conn = self.lock();
        let mut stmt = conn
            .prepare(
                "SELECT f.path, v.hash, b.size, f.rev, f.device_name, f.updated
                 FROM files f
                 JOIN versions v ON v.vault = f.vault AND v.key = f.key
                   AND v.rev = (SELECT MAX(rev) FROM versions WHERE vault = f.vault AND key = f.key AND hash IS NOT NULL)
                 JOIN blobs b ON b.hash = v.hash
                 WHERE f.vault = ?1 AND f.deleted = 1
                   AND NOT EXISTS (SELECT 1 FROM versions m WHERE m.vault = f.vault AND m.rev = f.rev - 1
                     AND m.key <> f.key AND m.hash IS NOT NULL AND m.updated = f.updated AND m.device = f.device)
                 ORDER BY f.rev DESC LIMIT ?2",
            )
            .map_err(err)?;
        let rows = stmt
            .query_map(params![vault, limit as i64], |row| {
                Ok(DeletedFile { path: row.get(0)?, hash: row.get(1)?, size: row.get(2)?, rev: row.get(3)?, device_name: row.get(4)?, updated: row.get(5)? })
            })
            .map_err(err)?;
        rows.collect::<Result<Vec<_>, _>>().map_err(err)
    }

    // How much of the history a client has seen (`since`, in `epoch`) this
    // vault shares: all of it (None), or up to some sequence number.
    fn diverged(tx: &rusqlite::Transaction<'_>, vault: &str, since: i64, seq: i64, epoch: Option<&str>) -> StoreResult<Option<i64>> {
        let Some(epoch) = epoch else {
            // A client from before epochs: only a cursor from the future shows.
            return Ok((since > seq).then_some(0));
        };
        let n: Option<i64> = tx
            .query_row("SELECT n FROM epochs WHERE vault = ?1 AND epoch = ?2", params![vault, epoch], |row| row.get(0))
            .optional()
            .map_err(err)?;
        let Some(n) = n else { return Ok(Some(0)) };
        // That epoch ended where the next one began.
        let end: Option<i64> = tx
            .query_row("SELECT start FROM epochs WHERE vault = ?1 AND n > ?2 ORDER BY n LIMIT 1", params![vault, n], |row| row.get(0))
            .optional()
            .map_err(err)?;
        let end = end.unwrap_or(seq);
        Ok((since > end).then_some(end))
    }

    pub fn changes(&self, vault: &str, since: i64, epoch: Option<&str>, limit: usize) -> StoreResult<Changes> {
        let mut conn = self.lock();
        let tx = conn.transaction().map_err(err)?;
        let seq: i64 = tx.query_row("SELECT seq FROM vaults WHERE id = ?1", [vault], |row| row.get(0)).map_err(err)?;
        let diverged = Self::diverged(&tx, vault, since, seq, epoch)?;
        let reset = diverged.is_some();
        let from = if reset { 0 } else { since.max(0) };
        let mut stmt = tx
            .prepare(&format!("SELECT {RECORD_COLUMNS} FROM files WHERE vault = ?1 AND rev > ?2 ORDER BY rev LIMIT ?3"))
            .map_err(err)?;
        let changes = stmt
            .query_map(params![vault, from, limit as i64 + 1], row_record)
            .map_err(err)?
            .collect::<Result<Vec<_>, _>>()
            .map_err(err)?;
        drop(stmt);
        tx.commit().map_err(err)?;
        let more = changes.len() > limit;
        let changes: Vec<Record> = changes.into_iter().take(limit).collect();
        let next = if more { changes.last().map(|r| r.rev).unwrap_or(from) } else { seq };
        Ok(Changes { seq: next, more, reset, common: diverged.unwrap_or(0), epoch: self.epoch.clone(), changes })
    }

    // What a path held after `since`, oldest first (the newest `limit`).
    pub fn versions(&self, vault: &str, key: &str, since: i64, limit: usize) -> StoreResult<Vec<Version>> {
        let conn = self.lock();
        let mut stmt = conn
            .prepare("SELECT rev, hash, device, updated FROM versions WHERE vault = ?1 AND key = ?2 AND rev > ?3 ORDER BY rev DESC LIMIT ?4")
            .map_err(err)?;
        let rows = stmt
            .query_map(params![vault, key, since, limit as i64], |row| {
                Ok(Version { rev: row.get(0)?, hash: row.get(1)?, device: row.get(2)?, updated: row.get(3)? })
            })
            .map_err(err)?;
        let mut versions = rows.collect::<Result<Vec<_>, _>>().map_err(err)?;
        versions.reverse();
        Ok(versions)
    }

    pub fn current(&self, vault: &str, key: &str) -> StoreResult<Option<Record>> {
        let conn = self.lock();
        conn.query_row(&format!("SELECT {RECORD_COLUMNS} FROM files WHERE vault = ?1 AND key = ?2"), params![vault, key], row_record)
            .optional()
            .map_err(err)
    }

    // A blob that is indexed and on disk: its size.
    pub fn blob_size(&self, hash: &str) -> StoreResult<Option<i64>> {
        let Some(path) = self.blob_path(hash) else { return Ok(None) };
        let conn = self.lock();
        let size: Option<i64> = conn
            .query_row("SELECT size FROM blobs WHERE hash = ?1", [hash], |row| row.get(0))
            .optional()
            .map_err(err)?;
        Ok(size.filter(|_| path.is_file()))
    }

    // Write a file's record: `staged` is its uploaded content (a temp file
    // whose SHA-256 is `hash`), or None to point at a blob already stored.
    // With `from`, the write is a rename: that file goes in the same step, so
    // no device ever sees the note at both paths, or at neither.
    pub fn put(&self, change: &Change<'_>, hash: &str, size: i64, staged: Option<&Path>, from: Option<&Source<'_>>) -> StoreResult<Outcome> {
        let blob = self.blob_path(hash).ok_or("invalid hash")?;
        let mut conn = self.lock();
        let now = now_ms();
        // The blob goes in place while the index is locked, so a collection
        // running at the same time can't remove it between here and the
        // record that will point at it.
        if let Some(staged) = staged {
            if blob.is_file() {
                let _ = fs::remove_file(staged);
            } else {
                if let Some(parent) = blob.parent() {
                    fs::create_dir_all(parent).map_err(err)?;
                }
                fs::rename(staged, &blob).map_err(err)?;
            }
        } else if !blob.is_file() {
            return Err("missing blob".to_string());
        }
        let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate).map_err(err)?;
        tx.execute(
            "INSERT INTO blobs (hash, size, created, released) VALUES (?1, ?2, ?3, ?3) ON CONFLICT(hash) DO NOTHING",
            params![hash, size, now],
        )
        .map_err(err)?;
        let current = Self::record(&tx, change.vault, change.key)?;
        let current_rev = current.as_ref().map(|r| r.rev).unwrap_or(0);
        if current_rev != change.base {
            // The uploaded blob stays released (collected after the retention).
            tx.commit().map_err(err)?;
            return Ok(Outcome::Conflict(current));
        }
        let source = match from {
            None => None,
            Some(from) => {
                let found = Self::record(&tx, change.vault, from.key)?;
                match found {
                    Some(record) if record.rev == from.base && !record.deleted => Some(record),
                    other => {
                        tx.commit().map_err(err)?;
                        return Ok(Outcome::Conflict(other));
                    }
                }
            }
        };
        if let Some(record) = &current {
            if source.is_none() && !record.deleted && record.hash.as_deref() == Some(hash) && record.path == change.path {
                tx.commit().map_err(err)?;
                return Ok(Outcome::Written(record.clone()));
            }
        }
        tx.execute("UPDATE blobs SET released = NULL WHERE hash = ?1", [hash]).map_err(err)?;
        let seq: i64 = tx
            .query_row("UPDATE vaults SET seq = seq + 1 WHERE id = ?1 RETURNING seq", [change.vault], |row| row.get(0))
            .map_err(err)?;
        let record = Record {
            path: change.path.to_string(),
            hash: Some(hash.to_string()),
            size,
            rev: seq,
            deleted: false,
            device: change.device.to_string(),
            device_name: change.device_name.to_string(),
            mtime: change.mtime,
            updated: now,
        };
        Self::upsert(&tx, change.vault, change.key, &record)?;
        if let Some(old) = current.and_then(|r| r.hash) {
            Self::release_if_unused(&tx, &old, now)?;
        }
        let outcome = match (from, source) {
            (Some(from), Some(source)) => {
                let tombstone = Self::bury(&tx, change, from.key, source, now)?;
                Outcome::Moved(record, tombstone)
            }
            _ => Outcome::Written(record),
        };
        tx.commit().map_err(err)?;
        Ok(outcome)
    }

    fn record(tx: &rusqlite::Transaction<'_>, vault: &str, key: &str) -> StoreResult<Option<Record>> {
        tx.query_row(&format!("SELECT {RECORD_COLUMNS} FROM files WHERE vault = ?1 AND key = ?2"), params![vault, key], row_record)
            .optional()
            .map_err(err)
    }

    // A tombstone in place of `current`, the live record at `key`.
    fn bury(tx: &rusqlite::Transaction<'_>, change: &Change<'_>, key: &str, current: Record, now: i64) -> StoreResult<Record> {
        let seq: i64 = tx
            .query_row("UPDATE vaults SET seq = seq + 1 WHERE id = ?1 RETURNING seq", [change.vault], |row| row.get(0))
            .map_err(err)?;
        let record = Record {
            path: current.path,
            hash: None,
            size: 0,
            rev: seq,
            deleted: true,
            device: change.device.to_string(),
            device_name: change.device_name.to_string(),
            mtime: change.mtime,
            updated: now,
        };
        Self::upsert(tx, change.vault, key, &record)?;
        if let Some(old) = current.hash {
            Self::release_if_unused(tx, &old, now)?;
        }
        Ok(record)
    }

    // Delete a file: a tombstone in place of its record.
    pub fn delete(&self, change: &Change<'_>) -> StoreResult<Outcome> {
        let mut conn = self.lock();
        let now = now_ms();
        let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate).map_err(err)?;
        let current = Self::record(&tx, change.vault, change.key)?;
        let Some(current) = current else {
            tx.commit().map_err(err)?;
            return Ok(Outcome::Conflict(None));
        };
        if current.rev != change.base {
            tx.commit().map_err(err)?;
            return Ok(Outcome::Conflict(Some(current)));
        }
        if current.deleted {
            tx.commit().map_err(err)?;
            return Ok(Outcome::Written(current));
        }
        let record = Self::bury(&tx, change, change.key, current, now)?;
        tx.commit().map_err(err)?;
        Ok(Outcome::Written(record))
    }

    fn upsert(tx: &rusqlite::Transaction<'_>, vault: &str, key: &str, record: &Record) -> StoreResult<()> {
        tx.execute(
            "INSERT INTO files (vault, key, path, hash, size, rev, deleted, device, device_name, mtime, updated)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)
             ON CONFLICT(vault, key) DO UPDATE SET path = ?3, hash = ?4, size = ?5, rev = ?6, deleted = ?7,
               device = ?8, device_name = ?9, mtime = ?10, updated = ?11",
            params![
                vault,
                key,
                record.path,
                record.hash,
                record.size,
                record.rev,
                record.deleted as i64,
                record.device,
                record.device_name,
                record.mtime,
                record.updated
            ],
        )
        .map_err(err)?;
        tx.execute(
            "INSERT OR REPLACE INTO versions (vault, key, rev, hash, device, updated) VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
            params![vault, key, record.rev, record.hash, record.device, record.updated],
        )
        .map_err(err)?;
        Ok(())
    }

    fn release_if_unused(tx: &rusqlite::Transaction<'_>, hash: &str, now: i64) -> StoreResult<()> {
        let used: Option<i64> = tx
            .query_row("SELECT 1 FROM files WHERE hash = ?1 AND deleted = 0 LIMIT 1", [hash], |row| row.get(0))
            .optional()
            .map_err(err)?;
        if used.is_none() {
            tx.execute("UPDATE blobs SET released = ?2 WHERE hash = ?1 AND released IS NULL", params![hash, now])
                .map_err(err)?;
        }
        Ok(())
    }

    // Remove blobs released before `before` (ms), and the log of versions
    // older than that. Returns how many blobs went.
    pub fn collect_garbage(&self, before: i64) -> StoreResult<usize> {
        let conn = self.lock();
        conn.execute("DELETE FROM versions WHERE updated < ?1", [before]).map_err(err)?;
        let hashes: Vec<String> = {
            let mut stmt = conn
                .prepare("SELECT hash FROM blobs WHERE released IS NOT NULL AND released < ?1")
                .map_err(err)?;
            let rows = stmt.query_map([before], |row| row.get(0)).map_err(err)?;
            rows.collect::<Result<Vec<_>, _>>().map_err(err)?
        };
        let mut removed = 0;
        for hash in hashes {
            if let Some(path) = self.blob_path(&hash) {
                match fs::remove_file(&path) {
                    Ok(()) => {}
                    Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
                    // Keep the row while its file is still there.
                    Err(_) => continue,
                }
            }
            conn.execute("DELETE FROM blobs WHERE hash = ?1", [&hash]).map_err(err)?;
            removed += 1;
        }
        Ok(removed)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn store() -> (tempfile::TempDir, Store) {
        let dir = tempfile::tempdir().unwrap();
        let store = Store::open(dir.path()).unwrap();
        (dir, store)
    }

    fn stage(store: &Store, bytes: &[u8]) -> (String, PathBuf) {
        use sha2::{Digest, Sha256};
        let hash: String = Sha256::digest(bytes).iter().map(|b| format!("{b:02x}")).collect();
        let path = store.tmp_dir().join(random_hex(8));
        fs::write(&path, bytes).unwrap();
        (hash, path)
    }

    fn change<'a>(vault: &'a str, path: &'a str, key: &'a str, base: i64) -> Change<'a> {
        Change { vault, path, key, base, device: "dev", device_name: "Laptop", mtime: 1 }
    }

    #[test]
    fn writes_follow_the_revision_precondition() {
        let (_dir, store) = store();
        let vault = store.create_vault("Notes").unwrap().id;
        let (h1, s1) = stage(&store, b"one");
        let Outcome::Written(first) = store.put(&change(&vault, "A.md", "a.md", 0), &h1, 3, Some(&s1), None).unwrap() else { panic!() };
        assert_eq!(first.rev, 1);
        // A stale base is refused with the current record.
        let (h2, s2) = stage(&store, b"two");
        let Outcome::Conflict(Some(current)) = store.put(&change(&vault, "A.md", "a.md", 0), &h2, 3, Some(&s2), None).unwrap() else { panic!() };
        assert_eq!(current, first);
        // The right base goes through, and the case-only spelling follows.
        let (h3, s3) = stage(&store, b"three");
        let Outcome::Written(second) = store.put(&change(&vault, "a.md", "a.md", 1), &h3, 5, Some(&s3), None).unwrap() else { panic!() };
        assert_eq!((second.rev, second.path.as_str()), (2, "a.md"));
        // Delete needs the current rev too, and leaves a tombstone.
        assert!(matches!(store.delete(&change(&vault, "a.md", "a.md", 1)).unwrap(), Outcome::Conflict(Some(_))));
        let Outcome::Written(tomb) = store.delete(&change(&vault, "a.md", "a.md", 2)).unwrap() else { panic!() };
        assert!(tomb.deleted && tomb.hash.is_none() && tomb.rev == 3);
        // Re-creating over a tombstone needs the tombstone's rev.
        let (h4, s4) = stage(&store, b"four");
        assert!(matches!(store.put(&change(&vault, "a.md", "a.md", 0), &h4, 4, Some(&s4), None).unwrap(), Outcome::Conflict(Some(_))));
        let (h4, s4) = stage(&store, b"four");
        assert!(matches!(store.put(&change(&vault, "a.md", "a.md", 3), &h4, 4, Some(&s4), None).unwrap(), Outcome::Written(_)));
    }

    #[test]
    fn changes_page_by_revision() {
        let (_dir, store) = store();
        let vault = store.create_vault("Notes").unwrap().id;
        for i in 0..5 {
            let name = format!("n{i}.md");
            let (hash, staged) = stage(&store, name.as_bytes());
            store.put(&change(&vault, &name, &name, 0), &hash, 3, Some(&staged), None).unwrap();
        }
        let page = store.changes(&vault, 0, None, 2).unwrap();
        assert_eq!((page.changes.len(), page.more, page.seq), (2, true, 2));
        let page = store.changes(&vault, page.seq, None, 10).unwrap();
        assert_eq!((page.changes.len(), page.more, page.seq), (3, false, 5));
        let page = store.changes(&vault, 5, None, 10).unwrap();
        assert!(page.changes.is_empty() && !page.reset);
        // A cursor from the future: start over.
        let page = store.changes(&vault, 99, None, 10).unwrap();
        assert!(page.reset && page.changes.len() == 5);
    }

    #[test]
    fn superseded_blobs_are_kept_then_collected() {
        let (_dir, store) = store();
        let vault = store.create_vault("Notes").unwrap().id;
        let (h1, s1) = stage(&store, b"old");
        store.put(&change(&vault, "a.md", "a.md", 0), &h1, 3, Some(&s1), None).unwrap();
        let (h2, s2) = stage(&store, b"new");
        store.put(&change(&vault, "a.md", "a.md", 1), &h2, 3, Some(&s2), None).unwrap();
        // The old version is still there to merge against.
        assert_eq!(store.blob_size(&h1).unwrap(), Some(3));
        assert_eq!(store.collect_garbage(now_ms() - 60_000).unwrap(), 0);
        assert_eq!(store.collect_garbage(now_ms() + 1).unwrap(), 1);
        assert_eq!(store.blob_size(&h1).unwrap(), None);
        assert!(!store.blob_path(&h1).unwrap().exists());
        // The current one is never collected.
        assert_eq!(store.blob_size(&h2).unwrap(), Some(3));
        // A blob another file still uses stays when one record lets go of it.
        let (h3, s3) = stage(&store, b"new");
        assert_eq!(h3, h2);
        store.put(&change(&vault, "b.md", "b.md", 0), &h3, 3, Some(&s3), None).unwrap();
        store.delete(&change(&vault, "a.md", "a.md", 2)).unwrap();
        assert_eq!(store.collect_garbage(now_ms() + 1).unwrap(), 0);
        assert_eq!(store.blob_size(&h2).unwrap(), Some(3));
    }

    #[test]
    fn reusing_a_stored_blob_needs_it_to_exist() {
        let (_dir, store) = store();
        let vault = store.create_vault("Notes").unwrap().id;
        let missing = "0".repeat(64);
        assert!(store.put(&change(&vault, "a.png", "a.png", 0), &missing, 3, None, None).is_err());
        let (hash, staged) = stage(&store, b"png");
        store.put(&change(&vault, "a.png", "a.png", 0), &hash, 3, Some(&staged), None).unwrap();
        assert!(matches!(store.put(&change(&vault, "b.png", "b.png", 0), &hash, 3, None, None).unwrap(), Outcome::Written(_)));
    }

    #[test]
    fn a_rename_is_one_step() {
        let (_dir, store) = store();
        let vault = store.create_vault("Notes").unwrap().id;
        let (hash, staged) = stage(&store, b"text");
        store.put(&change(&vault, "Old.md", "old.md", 0), &hash, 4, Some(&staged), None).unwrap();
        // A stale source refuses the whole rename.
        let stale = Source { key: "old.md", base: 9 };
        let Outcome::Conflict(Some(current)) = store.put(&change(&vault, "New.md", "new.md", 0), &hash, 4, None, Some(&stale)).unwrap() else { panic!() };
        assert_eq!(current.path, "Old.md");
        assert!(store.current(&vault, "new.md").unwrap().is_none());
        let source = Source { key: "old.md", base: 1 };
        let Outcome::Moved(new, old) = store.put(&change(&vault, "New.md", "new.md", 0), &hash, 4, None, Some(&source)).unwrap() else { panic!() };
        assert_eq!((new.path.as_str(), new.rev, new.deleted), ("New.md", 2, false));
        assert_eq!((old.path.as_str(), old.rev, old.deleted), ("Old.md", 3, true));
        // The content is still in use.
        assert_eq!(store.collect_garbage(now_ms() + 1).unwrap(), 0);
        assert_eq!(store.blob_size(&hash).unwrap(), Some(4));
    }

    #[test]
    fn versions_are_logged_and_pruned() {
        let (_dir, store) = store();
        let vault = store.create_vault("Notes").unwrap().id;
        let mut hashes = Vec::new();
        for (i, text) in ["one", "two", "three"].iter().enumerate() {
            let (hash, staged) = stage(&store, text.as_bytes());
            store.put(&change(&vault, "a.md", "a.md", i as i64), &hash, 3, Some(&staged), None).unwrap();
            hashes.push(Some(hash));
        }
        let all = store.versions(&vault, "a.md", 0, 10).unwrap();
        assert_eq!(all.iter().map(|v| v.hash.clone()).collect::<Vec<_>>(), hashes);
        let last = store.versions(&vault, "a.md", 1, 1).unwrap();
        assert_eq!(last.iter().map(|v| v.rev).collect::<Vec<_>>(), [3]);
        store.collect_garbage(now_ms() + 1).unwrap();
        assert!(store.versions(&vault, "a.md", 0, 10).unwrap().is_empty());
    }

    #[test]
    fn a_restored_backup_is_told_from_the_history_devices_saw() {
        let dir = tempfile::tempdir().unwrap();
        let backup = tempfile::tempdir().unwrap();
        let write = |store: &Store, vault: &str, name: &str| {
            let (hash, staged) = stage(store, name.as_bytes());
            store.put(&change(vault, name, name, 0), &hash, 3, Some(&staged), None).unwrap();
        };
        let store = Store::open(dir.path()).unwrap();
        let vault = store.create_vault("Notes").unwrap().id;
        write(&store, &vault, "a.md");
        write(&store, &vault, "b.md");
        let first = store.changes(&vault, 0, None, 10).unwrap().epoch;
        drop(store);
        fs::copy(dir.path().join("index.sqlite3"), backup.path().join("index.sqlite3")).unwrap();

        // An ordinary restart: cursors stay good, from either epoch.
        let store = Store::open(dir.path()).unwrap();
        let page = store.changes(&vault, 2, Some(&first), 10).unwrap();
        assert!(!page.reset && page.changes.is_empty());
        let second = page.epoch;
        assert_ne!(first, second);
        write(&store, &vault, "c.md");
        write(&store, &vault, "d.md");
        assert!(!store.changes(&vault, 4, Some(&second), 10).unwrap().reset);
        drop(store);

        // The backup (made at 2) moves on by itself past 4: a device that saw
        // 4 in the lost history starts over, sharing everything up to 2.
        let store = Store::open(backup.path()).unwrap();
        for name in ["x.md", "y.md", "z.md"] {
            write(&store, &vault, name);
        }
        let page = store.changes(&vault, 4, Some(&second), 10).unwrap();
        assert!(page.reset);
        assert_eq!((page.common, page.changes.len(), page.seq), (0, 5, 5));
        // Its epoch is unknown there. One the backup knows ends where it did.
        let page = store.changes(&vault, 3, Some(&first), 10).unwrap();
        assert!(page.reset);
        assert_eq!(page.common, 2);
        assert!(!store.changes(&vault, 2, Some(&first), 10).unwrap().reset);
    }
}
