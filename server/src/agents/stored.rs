// A vault the sync server keeps, as the MCP tools see it: files are records in
// the index, their content blobs. Every write is an ordinary sync write (with
// the revision it's based on), so devices and the web app pick it up like any
// other change, and nothing they saved meanwhile is overwritten. Folders are
// only the paths of the files in them.
use super::links;
use super::note_file::{self, NOTE_EXTENSION};
use super::notebook::{
    check_size, check_version, file_name, is_note_path, join, new_note_text, parent, rewrite_links, updated_note_text, FileEntry, Listing, Moved, Note, NoteEntry, NoteRef, Notebook,
    Result, MAX_LIST, MAX_READ_BYTES,
};
use crate::api::AppState;
use crate::paths::{path_key, validate_path};
use crate::store::{now_ms, random_hex, Change, Outcome, Record, Source};
use sha2::{Digest, Sha256};
use std::collections::{BTreeMap, HashSet};
use std::fs;
use std::io::{Read, Write};
use std::sync::Arc;

pub const DEVICE: &str = "agents";
const DEVICE_NAME: &str = "Agents";
const BUSY: &str = "It changed at the same moment. Try again.";
const BROKEN: &str = "The server couldn't read or write its data";

pub struct StoredVault {
    pub state: Arc<AppState>,
    pub id: String,
    pub name: String,
}

// The server's own errors go to its log; an agent only learns there was one.
fn internal(error: impl std::fmt::Display) -> String {
    eprintln!("[quicknote-sync] agents: {error}");
    BROKEN.to_string()
}

fn is_root(folder: &str) -> bool {
    folder.split(['/', '\\']).all(str::is_empty)
}

// `rel` as plain `a/b/c`, if the server keeps files with such a path.
fn clean_rel(rel: &str) -> Result<String> {
    let clean = rel.split(['/', '\\']).filter(|part| !part.is_empty()).collect::<Vec<_>>().join("/");
    if clean.is_empty() {
        return Err("Give a path inside the vault".to_string());
    }
    validate_path(&clean).map_err(|reason| format!("Invalid path ({reason}): {rel}"))?;
    Ok(clean)
}

// A note's path: `.md` added when missing.
fn note_rel(rel: &str) -> Result<String> {
    let clean = clean_rel(rel)?;
    if links::strip_md(&clean) != clean {
        return Ok(clean);
    }
    clean_rel(&format!("{clean}{NOTE_EXTENSION}"))
}

fn stamp(record: &Record) -> u64 {
    (if record.mtime > 0 { record.mtime } else { record.updated }).max(0) as u64
}

impl StoredVault {
    fn live(&self) -> Result<Vec<Record>> {
        self.state.store.live(&self.id).map_err(internal)
    }

    // What's at this path, a tombstone included.
    fn current(&self, path: &str) -> Result<Option<Record>> {
        self.state.store.current(&self.id, &path_key(path)).map_err(internal)
    }

    fn change<'a>(&'a self, path: &'a str, key: &'a str, base: i64) -> Change<'a> {
        Change { vault: &self.id, path, key, base, device: DEVICE, device_name: DEVICE_NAME, mtime: now_ms() }
    }

    fn done(&self, outcome: Outcome) -> Result<bool> {
        let rev = match outcome {
            Outcome::Written(record) => record.rev,
            Outcome::Moved(_, tombstone) => tombstone.rev,
            Outcome::Conflict(_) => return Ok(false),
        };
        self.state.notify(&self.id, rev);
        Ok(true)
    }

    // Write `text` at `path`, over revision `base` (0: nothing there). False
    // when something else was written there first.
    fn put(&self, path: &str, text: &str, base: i64) -> Result<bool> {
        let hash: String = Sha256::digest(text.as_bytes()).iter().map(|b| format!("{b:02x}")).collect();
        let staged = self.state.store.tmp_dir().join(random_hex(16));
        let written = fs::File::create(&staged).and_then(|mut file| file.write_all(text.as_bytes()).and_then(|_| file.sync_all()));
        let key = path_key(path);
        let outcome = written
            .map_err(internal)
            .and_then(|_| self.state.store.put(&self.change(path, &key, base), &hash, text.len() as i64, Some(&staged), None).map_err(internal));
        let _ = fs::remove_file(&staged);
        self.done(outcome?)
    }

    // The file of `record` at the path `to`, instead of its own.
    fn rename(&self, record: &Record, to: &str) -> Result<bool> {
        let (from_key, to_key) = (path_key(&record.path), path_key(to));
        let hash = record.hash.as_deref().ok_or(BROKEN)?;
        let outcome = if from_key == to_key {
            // Only its spelling changes.
            self.state.store.put(&self.change(to, &to_key, record.rev), hash, record.size, None, None)
        } else {
            let base = match self.current(to)? {
                Some(there) if !there.deleted => return Ok(false),
                Some(tombstone) => tombstone.rev,
                None => 0,
            };
            let source = Source { key: &from_key, base: record.rev };
            self.state.store.put(&self.change(to, &to_key, base), hash, record.size, None, Some(&source))
        };
        self.done(outcome.map_err(internal)?)
    }

    fn read_record(&self, record: &Record) -> Result<Note> {
        let path = record.path.clone();
        if record.size as u64 > MAX_READ_BYTES {
            return Err(format!("Too large to read: {path}"));
        }
        let file = record.hash.as_deref().and_then(|hash| self.state.store.blob_path(hash)).ok_or(BROKEN)?;
        let bytes = fs::read(file).map_err(internal)?;
        let raw = String::from_utf8_lossy(&bytes).into_owned();
        Ok(Note { file: note_file::parse(&raw), raw, size: record.size as u64, mtime: stamp(record), path })
    }

    fn note_record(&self, rel: &str) -> Result<Record> {
        let path = note_rel(rel)?;
        self.current(&path)?.filter(|record| !record.deleted).ok_or_else(|| format!("Not found: {path}"))
    }

    // A folder path for something new: a folder that's there keeps its
    // spelling, a new one gets a name every system can hold.
    fn folder_for_new(&self, folder: &str, files: &[Record]) -> Result<String> {
        if is_root(folder) {
            return Ok(String::new());
        }
        let mut out = String::new();
        for part in folder.split(['/', '\\']).filter(|part| !part.is_empty()) {
            if part.starts_with('.') {
                return Err(format!("Hidden folders are off limits: {folder}"));
            }
            let key = format!("{}/", path_key(&join(&out, part)));
            let existing = files.iter().find(|file| path_key(&file.path).starts_with(&key)).and_then(|file| file.path.split('/').nth(depth(&out)));
            let name = existing.map(str::to_string).unwrap_or_else(|| note_file::safe_path_segment(part, "Folder"));
            out = clean_rel(&join(&out, &name))?;
        }
        Ok(out)
    }

    // Links to the notes that moved, rewritten to follow them.
    fn relink(&self, index: &[super::notebook::Indexed], moves: &dyn Fn(&str) -> Option<String>) -> Vec<String> {
        rewrite_links(index, moves, &|path, rewrite| {
            // Someone else may save the note at the same moment: again, then,
            // with what they wrote.
            for _ in 0..3 {
                let Ok(Some(record)) = self.current(path) else { return false };
                if record.deleted {
                    return false;
                }
                let Ok(note) = self.read_record(&record) else { return false };
                let Some(text) = rewrite(&note.raw) else { return false };
                match self.put(&record.path, &text, record.rev) {
                    Ok(true) => return true,
                    Ok(false) => continue,
                    Err(_) => return false,
                }
            }
            false
        })
    }
}

// How many folders deep a path is ("" is 0, "a/b" is 2).
fn depth(path: &str) -> usize {
    if path.is_empty() { 0 } else { path.split('/').count() }
}

impl Notebook for StoredVault {
    fn id(&self) -> &str {
        &self.id
    }

    fn name(&self) -> &str {
        &self.name
    }

    fn clean_folder(&self, folder: &str) -> Result<String> {
        if is_root(folder) { Ok(String::new()) } else { clean_rel(folder) }
    }

    fn list(&self, folder: &str, recursive: bool) -> Result<Listing> {
        let folder = self.clean_folder(folder)?;
        let prefix = if folder.is_empty() { String::new() } else { format!("{}/", path_key(&folder)) };
        let level = depth(&folder);
        // By key, so two spellings of a folder are one.
        let mut folders = BTreeMap::new();
        let mut files = Vec::new();
        for record in self.live()? {
            if !path_key(&record.path).starts_with(&prefix) {
                continue;
            }
            let parts: Vec<&str> = record.path.split('/').collect();
            let deepest = if recursive { parts.len() - 1 } else { (level + 1).min(parts.len() - 1) };
            for end in level + 1..=deepest {
                let path = parts[..end].join("/");
                folders.entry(path_key(&path)).or_insert(path);
            }
            if recursive || parts.len() == level + 1 {
                files.push(record);
            }
        }
        if !folder.is_empty() && folders.is_empty() && files.is_empty() {
            return Err(format!("No such folder: {folder}"));
        }
        files.sort_by_key(|record| record.path.to_lowercase());
        let truncated = folders.len() + files.len() > MAX_LIST;
        let folders: Vec<String> = folders.into_values().take(MAX_LIST).collect();
        let room = MAX_LIST - folders.len();
        let mut listing = Listing { folder, folders, notes: Vec::new(), files: Vec::new(), truncated };
        for record in files.into_iter().take(room) {
            let size = record.size as u64;
            if is_note_path(&record.path) {
                let title = links::strip_md(file_name(&record.path)).to_string();
                listing.notes.push(NoteEntry { title, size, modified: note_file::iso_time(stamp(&record)), path: record.path });
            } else {
                listing.files.push(FileEntry { path: record.path, size });
            }
        }
        Ok(listing)
    }

    fn all_notes(&self) -> Vec<NoteRef> {
        let live = self.live().unwrap_or_default();
        live.into_iter()
            .filter(|record| is_note_path(&record.path))
            .map(|record| NoteRef { size: record.size as u64, mtime: stamp(&record), path: record.path })
            .collect()
    }

    fn read_note(&self, rel: &str) -> Result<Note> {
        self.read_record(&self.note_record(rel)?)
    }

    fn find_by_id(&self, id: &str) -> Result<String> {
        for record in self.live()?.into_iter().filter(|record| is_note_path(&record.path)) {
            // The header is on the first line; the rest isn't read.
            let Some(file) = record.hash.as_deref().and_then(|hash| self.state.store.blob_path(hash)) else { continue };
            let mut head = Vec::new();
            if fs::File::open(file).and_then(|file| file.take(4096).read_to_end(&mut head)).is_err() {
                continue;
            }
            let head = String::from_utf8_lossy(&head);
            if note_file::parse(head.split_inclusive('\n').next().unwrap_or("")).meta.id_str() == Some(id) {
                return Ok(record.path);
            }
        }
        Err(format!("No note with id {id}"))
    }

    fn write_body(&self, note: &Note, body: &str, expected: Option<&str>, now_ms: u64) -> Result<Note> {
        check_version(note, expected)?;
        check_size(body)?;
        // The text was made from the note as it was read: that's what must
        // still be there.
        let record = self.note_record(&note.path)?;
        check_version(&self.read_record(&record)?, Some(&note.version()))?;
        if !self.put(&record.path, &updated_note_text(note, body, now_ms), record.rev)? {
            return Err(format!("{} changed since you read it. Read it again before changing it.", note.path));
        }
        self.read_note(&note.path)
    }

    fn create_note(&self, folder: &str, title: &str, body: &str, now_ms: u64) -> Result<Note> {
        check_size(body)?;
        let folder = self.folder_for_new(folder, &self.live()?)?;
        let base = note_file::safe_path_segment(title, "Untitled");
        let text = new_note_text(body, now_ms);
        for n in 0..10_000 {
            let name = if n == 0 { base.clone() } else { note_file::safe_path_segment(&format!("{base} {n}"), "Untitled") };
            let path = clean_rel(&join(&folder, &format!("{name}{NOTE_EXTENSION}")))?;
            let base_rev = match self.current(&path)? {
                Some(record) if !record.deleted => continue,
                Some(tombstone) => tombstone.rev,
                None => 0,
            };
            if self.put(&path, &text, base_rev)? {
                return self.read_note(&path);
            }
        }
        Err("Couldn't find a free name for the note".to_string())
    }

    fn move_note(&self, rel: &str, folder: Option<&str>, title: Option<&str>) -> Result<Moved> {
        let record = self.note_record(rel)?;
        let from = record.path.clone();
        let files = self.live()?;
        let folder = match folder {
            Some(folder) => self.folder_for_new(folder, &files)?,
            None => parent(&from).to_string(),
        };
        let base = match title {
            Some(title) if !title.trim().is_empty() => note_file::safe_path_segment(title, "Untitled"),
            Some(_) => return Err("The new title is empty".to_string()),
            None => links::strip_md(file_name(&from)).to_string(),
        };
        let wanted = clean_rel(&join(&folder, &format!("{base}{NOTE_EXTENSION}")))?;
        if wanted == from {
            return Ok(Moved { from, to: wanted, relinked: Vec::new() });
        }
        let taken: HashSet<String> = files.iter().filter(|file| file.path != from).map(|file| path_key(&file.path)).collect();
        let to = if !taken.contains(&path_key(&wanted)) {
            wanted
        } else if title.is_some() {
            return Err(format!("“{base}” already exists in {}", if folder.is_empty() { "the vault's root" } else { &folder }));
        } else {
            (1..10_000)
                .map(|n| join(&folder, &format!("{}{NOTE_EXTENSION}", note_file::safe_path_segment(&format!("{base} {n}"), "Untitled"))))
                .find(|path| !taken.contains(&path_key(path)))
                .ok_or("Couldn't find a free name")
                .and_then(|path| clean_rel(&path).map_err(|_| "The new path is too long"))?
        };
        let index = self.link_index();
        if !self.rename(&record, &to)? {
            return Err(format!("Couldn't move {from}. {BUSY}"));
        }
        let relinked = self.relink(&index, &|path| (path == from).then(|| to.clone()));
        Ok(Moved { from, to, relinked })
    }

    fn create_folder(&self, _rel: &str) -> Result<(String, bool)> {
        Err("A folder comes with its first note: create the note in it".to_string())
    }

    fn move_folder(&self, rel: &str, to: &str) -> Result<Moved> {
        let asked = clean_rel(rel)?;
        let prefix = format!("{}/", path_key(&asked));
        let files = self.live()?;
        let inside: Vec<&Record> = files.iter().filter(|file| path_key(&file.path).starts_with(&prefix)).collect();
        let Some(first) = inside.first() else { return Err(format!("No such folder: {asked}")) };
        let level = depth(&asked);
        let from = first.path.split('/').take(level).collect::<Vec<_>>().join("/");
        let others: Vec<Record> = files.iter().filter(|file| !path_key(&file.path).starts_with(&prefix)).cloned().collect();
        // The new parent as it's spelled, the new name as it's asked for.
        let to = clean_rel(to)?;
        let to = join(&self.folder_for_new(parent(&to), &files)?, &note_file::safe_path_segment(file_name(&to), "Folder"));
        let to_key = format!("{}/", path_key(&to));
        if to_key != prefix && to_key.starts_with(&prefix) {
            return Err("A folder can't go inside itself".to_string());
        }
        if to == from {
            return Ok(Moved { from, to, relinked: Vec::new() });
        }
        if others.iter().any(|file| format!("{}/", path_key(&file.path)).starts_with(&to_key)) {
            return Err(format!("Something with that name already exists: {to}"));
        }
        let new_path = |path: &str| join(&to, &path.split('/').skip(level).collect::<Vec<_>>().join("/"));
        for file in &inside {
            clean_rel(&new_path(&file.path))?;
        }
        let index = self.link_index();
        // Each file moves whole; the folder, file by file.
        let mut left = 0;
        let mut moved = HashSet::new();
        for file in &inside {
            if self.rename(file, &new_path(&file.path))? {
                moved.insert(file.path.clone());
            } else {
                left += 1;
            }
        }
        let relinked = self.relink(&index, &|path| moved.contains(path).then(|| new_path(path)));
        if left > 0 {
            return Err(format!("{left} of {} files in {from} changed at the same moment and stayed there; the others are in {to}. Try again.", inside.len()));
        }
        Ok(Moved { from, to, relinked })
    }

    fn trash(&self, rel: &str, note: bool) -> Result<(String, String)> {
        let (path, records) = if note {
            let record = self.note_record(rel)?;
            (record.path.clone(), vec![record])
        } else {
            let folder = clean_rel(rel)?;
            let prefix = format!("{}/", path_key(&folder));
            let inside: Vec<Record> = self.live()?.into_iter().filter(|file| path_key(&file.path).starts_with(&prefix)).collect();
            if inside.is_empty() {
                return Err(format!("No such folder: {folder}"));
            }
            (folder, inside)
        };
        for record in &records {
            let key = path_key(&record.path);
            let outcome = self.state.store.delete(&self.change(&record.path, &key, record.rev)).map_err(internal)?;
            if !self.done(outcome)? {
                return Err(format!("Couldn't delete {}. {BUSY}", record.path));
            }
        }
        Ok((path, format!("“Recently deleted” in Quicknote's web app, for {} days", self.state.retention_days)))
    }
}
