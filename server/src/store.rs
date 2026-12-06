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
    // The cursor asked from is ahead of the vault (the server lost data or
    // was restored from a backup): the client starts over from 0.
    pub reset: bool,
    pub changes: Vec<Record>,
}

#[derive(Debug)]
pub enum Outcome {
    Written(Record),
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

pub struct Store {
    conn: Mutex<Connection>,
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
    getrandom::getrandom(&mut buf).expect("the system has no random source");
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
        conn.pragma_update(None, "synchronous", "NORMAL").map_err(err)?;
        conn.busy_timeout(std::time::Duration::from_secs(5)).map_err(err)?;
        conn.execute_batch(SCHEMA).map_err(err)?;
        Ok(Store { conn: Mutex::new(conn), blobs, tmp })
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
        self.lock()
            .execute("INSERT INTO vaults (id, name, created, seq) VALUES (?1, ?2, ?3, 0)", params![vault.id, vault.name, vault.created])
            .map_err(err)?;
        Ok(vault)
    }

    pub fn changes(&self, vault: &str, since: i64, limit: usize) -> StoreResult<Changes> {
        let mut conn = self.lock();
        let tx = conn.transaction().map_err(err)?;
        let seq: i64 = tx.query_row("SELECT seq FROM vaults WHERE id = ?1", [vault], |row| row.get(0)).map_err(err)?;
        let reset = since > seq;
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
        Ok(Changes { seq: next, more, reset, changes })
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
    pub fn put(&self, change: &Change<'_>, hash: &str, size: i64, staged: Option<&Path>) -> StoreResult<Outcome> {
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
        let current = tx
            .query_row(&format!("SELECT {RECORD_COLUMNS} FROM files WHERE vault = ?1 AND key = ?2"), params![change.vault, change.key], row_record)
            .optional()
            .map_err(err)?;
        let current_rev = current.as_ref().map(|r| r.rev).unwrap_or(0);
        if current_rev != change.base {
            // The uploaded blob stays released (collected after the retention).
            tx.commit().map_err(err)?;
            return Ok(Outcome::Conflict(current));
        }
        if let Some(record) = &current {
            if !record.deleted && record.hash.as_deref() == Some(hash) && record.path == change.path {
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
        Self::upsert(&tx, change, &record)?;
        if let Some(old) = current.and_then(|r| r.hash) {
            Self::release_if_unused(&tx, &old, now)?;
        }
        tx.commit().map_err(err)?;
        Ok(Outcome::Written(record))
    }

    // Delete a file: a tombstone in place of its record.
    pub fn delete(&self, change: &Change<'_>) -> StoreResult<Outcome> {
        let mut conn = self.lock();
        let now = now_ms();
        let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate).map_err(err)?;
        let current = tx
            .query_row(&format!("SELECT {RECORD_COLUMNS} FROM files WHERE vault = ?1 AND key = ?2"), params![change.vault, change.key], row_record)
            .optional()
            .map_err(err)?;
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
        let seq: i64 = tx
            .query_row("UPDATE vaults SET seq = seq + 1 WHERE id = ?1 RETURNING seq", [change.vault], |row| row.get(0))
            .map_err(err)?;
        let record = Record {
            path: current.path.clone(),
            hash: None,
            size: 0,
            rev: seq,
            deleted: true,
            device: change.device.to_string(),
            device_name: change.device_name.to_string(),
            mtime: change.mtime,
            updated: now,
        };
        Self::upsert(&tx, change, &record)?;
        if let Some(old) = current.hash {
            Self::release_if_unused(&tx, &old, now)?;
        }
        tx.commit().map_err(err)?;
        Ok(Outcome::Written(record))
    }

    fn upsert(tx: &rusqlite::Transaction<'_>, change: &Change<'_>, record: &Record) -> StoreResult<()> {
        tx.execute(
            "INSERT INTO files (vault, key, path, hash, size, rev, deleted, device, device_name, mtime, updated)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)
             ON CONFLICT(vault, key) DO UPDATE SET path = ?3, hash = ?4, size = ?5, rev = ?6, deleted = ?7,
               device = ?8, device_name = ?9, mtime = ?10, updated = ?11",
            params![
                change.vault,
                change.key,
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

    // Remove blobs released before `before` (ms). Returns how many went.
    pub fn collect_garbage(&self, before: i64) -> StoreResult<usize> {
        let conn = self.lock();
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
        let Outcome::Written(first) = store.put(&change(&vault, "A.md", "a.md", 0), &h1, 3, Some(&s1)).unwrap() else { panic!() };
        assert_eq!(first.rev, 1);
        // A stale base is refused with the current record.
        let (h2, s2) = stage(&store, b"two");
        let Outcome::Conflict(Some(current)) = store.put(&change(&vault, "A.md", "a.md", 0), &h2, 3, Some(&s2)).unwrap() else { panic!() };
        assert_eq!(current, first);
        // The right base goes through, and the case-only spelling follows.
        let (h3, s3) = stage(&store, b"three");
        let Outcome::Written(second) = store.put(&change(&vault, "a.md", "a.md", 1), &h3, 5, Some(&s3)).unwrap() else { panic!() };
        assert_eq!((second.rev, second.path.as_str()), (2, "a.md"));
        // Delete needs the current rev too, and leaves a tombstone.
        assert!(matches!(store.delete(&change(&vault, "a.md", "a.md", 1)).unwrap(), Outcome::Conflict(Some(_))));
        let Outcome::Written(tomb) = store.delete(&change(&vault, "a.md", "a.md", 2)).unwrap() else { panic!() };
        assert!(tomb.deleted && tomb.hash.is_none() && tomb.rev == 3);
        // Re-creating over a tombstone needs the tombstone's rev.
        let (h4, s4) = stage(&store, b"four");
        assert!(matches!(store.put(&change(&vault, "a.md", "a.md", 0), &h4, 4, Some(&s4)).unwrap(), Outcome::Conflict(Some(_))));
        let (h4, s4) = stage(&store, b"four");
        assert!(matches!(store.put(&change(&vault, "a.md", "a.md", 3), &h4, 4, Some(&s4)).unwrap(), Outcome::Written(_)));
    }

    #[test]
    fn changes_page_by_revision() {
        let (_dir, store) = store();
        let vault = store.create_vault("Notes").unwrap().id;
        for i in 0..5 {
            let name = format!("n{i}.md");
            let (hash, staged) = stage(&store, name.as_bytes());
            store.put(&change(&vault, &name, &name, 0), &hash, 3, Some(&staged)).unwrap();
        }
        let page = store.changes(&vault, 0, 2).unwrap();
        assert_eq!((page.changes.len(), page.more, page.seq), (2, true, 2));
        let page = store.changes(&vault, page.seq, 10).unwrap();
        assert_eq!((page.changes.len(), page.more, page.seq), (3, false, 5));
        let page = store.changes(&vault, 5, 10).unwrap();
        assert!(page.changes.is_empty() && !page.reset);
        // A cursor from the future: start over.
        let page = store.changes(&vault, 99, 10).unwrap();
        assert!(page.reset && page.changes.len() == 5);
    }

    #[test]
    fn superseded_blobs_are_kept_then_collected() {
        let (_dir, store) = store();
        let vault = store.create_vault("Notes").unwrap().id;
        let (h1, s1) = stage(&store, b"old");
        store.put(&change(&vault, "a.md", "a.md", 0), &h1, 3, Some(&s1)).unwrap();
        let (h2, s2) = stage(&store, b"new");
        store.put(&change(&vault, "a.md", "a.md", 1), &h2, 3, Some(&s2)).unwrap();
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
        store.put(&change(&vault, "b.md", "b.md", 0), &h3, 3, Some(&s3)).unwrap();
        store.delete(&change(&vault, "a.md", "a.md", 2)).unwrap();
        assert_eq!(store.collect_garbage(now_ms() + 1).unwrap(), 0);
        assert_eq!(store.blob_size(&h2).unwrap(), Some(3));
    }

    #[test]
    fn reusing_a_stored_blob_needs_it_to_exist() {
        let (_dir, store) = store();
        let vault = store.create_vault("Notes").unwrap().id;
        let missing = "0".repeat(64);
        assert!(store.put(&change(&vault, "a.png", "a.png", 0), &missing, 3, None).is_err());
        let (hash, staged) = stage(&store, b"png");
        store.put(&change(&vault, "a.png", "a.png", 0), &hash, 3, Some(&staged)).unwrap();
        assert!(matches!(store.put(&change(&vault, "b.png", "b.png", 0), &hash, 3, None).unwrap(), Outcome::Written(_)));
    }
}
