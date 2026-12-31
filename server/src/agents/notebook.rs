// A vault as the MCP tools see it. Reading, searching and links work the same
// wherever the notes are; finding and changing files is each `Notebook`'s own
// (the desktop's folders: src-tauri/src/mcp/store.rs, the sync server's
// database: stored.rs).
use super::links::{self, LinkNote};
use super::note_file::{self, Meta, NoteFile};
use serde::Serialize;
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::collections::HashSet;

pub type Result<T> = std::result::Result<T, String>;

// Largest note an agent may write, and read.
pub const MAX_NOTE_BYTES: usize = 2 * 1024 * 1024;
pub const MAX_READ_BYTES: u64 = 8 * 1024 * 1024;
pub const MAX_LIST: usize = 5000;

pub trait Notebook: Send + Sync {
    fn id(&self) -> &str;
    fn name(&self) -> &str;

    // `folder` as a plain vault path ("" for the top level), if it's allowed.
    fn clean_folder(&self, folder: &str) -> Result<String>;
    fn list(&self, folder: &str, recursive: bool) -> Result<Listing>;
    // Every note, in no particular order.
    fn all_notes(&self) -> Vec<NoteRef>;
    fn read_note(&self, rel: &str) -> Result<Note>;
    // The note with this metadata id, by its path.
    fn find_by_id(&self, id: &str) -> Result<String>;

    // The note with a new body: same header, `updatedAt` now. `expected`: the
    // version it must still have.
    fn write_body(&self, note: &Note, body: &str, expected: Option<&str>, now_ms: u64) -> Result<Note>;
    // A new note `<folder>/<title>.md` (`title 1`, `title 2`, … when taken).
    fn create_note(&self, folder: &str, title: &str, body: &str, now_ms: u64) -> Result<Note>;
    // Rename and/or move a note. A new title that's taken is an error; a note
    // moved into a folder where its name is taken gets a number.
    fn move_note(&self, rel: &str, folder: Option<&str>, title: Option<&str>) -> Result<Moved>;
    // The folder's path, and whether it's new.
    fn create_folder(&self, rel: &str) -> Result<(String, bool)>;
    // Rename or move a folder to `to` (its whole new path).
    fn move_folder(&self, rel: &str, to: &str) -> Result<Moved>;
    // A note (`note: true`) or a folder to the trash: its path, and where it
    // can be found now.
    fn trash(&self, rel: &str, note: bool) -> Result<(String, String)>;

    // ---- The same everywhere ---------------------------------------------------------

    // Notes containing every term (in the title or text, ignoring case), with
    // the lines that match. `limit` hits at most; true when there were more.
    fn search(&self, terms: &[String], folder: &str, limit: usize, hits: &mut Vec<Hit>) -> Result<bool> {
        let folder = self.clean_folder(folder)?;
        let prefix = if folder.is_empty() { String::new() } else { format!("{}/", folder.to_lowercase()) };
        let mut notes = self.all_notes();
        notes.retain(|entry| entry.path.to_lowercase().starts_with(&prefix));
        notes.sort_by_key(|entry| std::cmp::Reverse(entry.mtime));
        for entry in notes {
            let Ok(note) = self.read_note(&entry.path) else { continue };
            let title = note.title().to_string();
            let haystack = format!("{}\n{}", title.to_lowercase(), note.file.body.to_lowercase());
            if !terms.iter().all(|term| haystack.contains(term.as_str())) {
                continue;
            }
            if hits.len() >= limit {
                return Ok(true);
            }
            let matches = note
                .file
                .body
                .lines()
                .enumerate()
                .filter_map(|(i, line)| {
                    let lower = line.to_lowercase();
                    let at = terms.iter().filter_map(|term| lower.find(term.as_str())).min()?;
                    // Lowercasing can change byte lengths (even when the total
                    // stays the same); map the offset back roughly.
                    let at = if lower.len() == line.len() { at } else { 0 };
                    Some(Snippet { line: i + 1, text: snippet(line, at) })
                })
                .take(SNIPPETS_PER_NOTE)
                .collect();
            hits.push(Hit { vault: self.id().to_string(), path: note.path, title, matches });
        }
        Ok(false)
    }

    fn note_links(&self, rel: &str) -> Result<NoteLinks> {
        let path = self.read_note(rel)?.path;
        let index = self.link_index();
        let notes: Vec<LinkNote> = index.iter().map(|i| i.note.clone()).collect();
        let resolver = links::Resolver::new(&notes);
        let me = notes.iter().position(|n| n.path == path).ok_or_else(|| format!("Not found: {path}"))?;
        let mut outgoing = Vec::new();
        let mut seen = HashSet::new();
        for link in links::extract_links(&index[me].body) {
            if !link.target.is_empty() && seen.insert(link.target.to_lowercase()) {
                let found = resolver.resolve(&link.target).map(|i| notes[i].path.clone());
                outgoing.push(OutLink { target: link.target, path: found });
            }
        }
        let backlinks = index
            .iter()
            .enumerate()
            .filter(|(i, item)| *i != me && links::extract_links(&item.body).iter().any(|l| resolver.resolve(&l.target) == Some(me)))
            .map(|(_, item)| item.note.path.clone())
            .collect();
        Ok(NoteLinks { path, outgoing, backlinks })
    }

    // Every note with its body, ordered like the app's note list (most recently
    // updated first), which decides who wins a shared title.
    fn link_index(&self) -> Vec<Indexed> {
        let mut notes: Vec<(i64, Indexed)> = self
            .all_notes()
            .into_iter()
            .filter_map(|entry| {
                let read = self.read_note(&entry.path).ok()?;
                let version = read.version();
                let stamp = [&read.file.meta.updated_at, &read.file.meta.created_at]
                    .into_iter()
                    .find_map(|value| Meta::time_str(value).and_then(note_file::parse_iso_time))
                    .unwrap_or(entry.mtime as i64);
                let note = LinkNote::from_path(&entry.path);
                Some((stamp, Indexed { note, header: read.file.header, body: read.file.body, version }))
            })
            .collect();
        notes.sort_by_key(|(stamp, _)| std::cmp::Reverse(*stamp));
        notes.into_iter().map(|(_, indexed)| indexed).collect()
    }
}

// ---- What goes in and out ----------------------------------------------------------

pub struct NoteRef {
    pub path: String,
    pub size: u64,
    pub mtime: u64,
}

pub struct Indexed {
    pub note: LinkNote,
    pub header: String,
    pub body: String,
    pub version: String,
}

#[derive(Serialize)]
pub struct NoteEntry {
    pub path: String,
    pub title: String,
    pub size: u64,
    pub modified: String,
}

#[derive(Serialize)]
pub struct FileEntry {
    pub path: String,
    pub size: u64,
}

#[derive(Serialize)]
pub struct Listing {
    pub folder: String,
    pub folders: Vec<String>,
    pub notes: Vec<NoteEntry>,
    pub files: Vec<FileEntry>,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub truncated: bool,
}

pub struct Note {
    pub path: String,
    pub raw: String,
    pub file: NoteFile,
    pub size: u64,
    pub mtime: u64,
}

impl Note {
    pub fn title(&self) -> &str {
        links::strip_md(file_name(&self.path))
    }

    // Changes whenever the file's text does: pass it back to a write to be
    // sure nothing changed in between.
    pub fn version(&self) -> String {
        version_of(&self.raw)
    }

    // What an agent sees about a note besides its text.
    pub fn summary(&self, vault: &str) -> Value {
        serde_json::json!({
            "vault": vault,
            "path": self.path,
            "title": self.title(),
            "folder": parent(&self.path),
            "id": self.file.meta.id_str(),
            "createdAt": Meta::time_str(&self.file.meta.created_at),
            "updatedAt": Meta::time_str(&self.file.meta.updated_at),
            "pinned": self.file.meta.pinned,
            "size": self.size,
            "modified": note_file::iso_time(self.mtime),
            "version": self.version(),
        })
    }
}

pub fn version_of(raw: &str) -> String {
    Sha256::digest(raw.as_bytes()).iter().take(8).map(|b| format!("{b:02x}")).collect()
}

#[derive(Serialize)]
pub struct Moved {
    pub from: String,
    pub to: String,
    // Notes whose links were rewritten to follow.
    pub relinked: Vec<String>,
}

#[derive(Serialize)]
pub struct Hit {
    pub vault: String,
    pub path: String,
    pub title: String,
    pub matches: Vec<Snippet>,
}

#[derive(Serialize)]
pub struct Snippet {
    pub line: usize,
    pub text: String,
}

const SNIPPET_CHARS: usize = 160;
const SNIPPETS_PER_NOTE: usize = 3;

// A line shortened around its first match.
fn snippet(line: &str, at: usize) -> String {
    let chars: Vec<char> = line.trim_end().chars().collect();
    if chars.len() <= SNIPPET_CHARS {
        return chars.into_iter().collect();
    }
    // `at` is only roughly where the match is (see search): it may not fall
    // between two characters.
    let at = line.get(..at.min(line.len())).map_or(0, |before| before.chars().count());
    let start = at.saturating_sub(SNIPPET_CHARS / 3).min(chars.len() - SNIPPET_CHARS);
    let mut out: String = chars[start..start + SNIPPET_CHARS].iter().collect();
    if start > 0 {
        out.insert(0, '…');
    }
    if start + SNIPPET_CHARS < chars.len() {
        out.push('…');
    }
    out
}

#[derive(Serialize)]
pub struct OutLink {
    pub target: String,
    // The note it finds, or null for a link to a missing note.
    pub path: Option<String>,
}

#[derive(Serialize)]
pub struct NoteLinks {
    pub path: String,
    pub outgoing: Vec<OutLink>,
    pub backlinks: Vec<String>,
}

// ---- Writing ----------------------------------------------------------------------

pub fn check_size(body: &str) -> Result<()> {
    if body.len() > MAX_NOTE_BYTES {
        return Err(format!("A note can be at most {} MiB", MAX_NOTE_BYTES / 1024 / 1024));
    }
    Ok(())
}

pub fn normalize(text: &str) -> String {
    text.replace("\r\n", "\n").replace('\r', "\n")
}

pub fn check_version(note: &Note, expected: Option<&str>) -> Result<()> {
    match expected {
        Some(version) if version != note.version() => Err(format!(
            "{} changed since you read it (version is now {}). Read it again before changing it.",
            note.path,
            note.version()
        )),
        _ => Ok(()),
    }
}

// The text of a new note, header and all.
pub fn new_note_text(body: &str, now_ms: u64) -> String {
    let stamp = note_file::iso_time(now_ms);
    let meta = Meta {
        id: Some(Value::String(note_file::new_note_id(now_ms))),
        created_at: Some(Value::String(stamp.clone())),
        updated_at: Some(Value::String(stamp)),
        pinned: false,
    };
    note_file::encode(&meta, body)
}

// `note` with a new body: same header, `updatedAt` now (a note without a
// header gets one, with a new id).
pub fn updated_note_text(note: &Note, body: &str, now_ms: u64) -> String {
    let mut meta = note.file.meta.clone();
    if meta.id_str().is_none() {
        meta.id = Some(Value::String(note_file::new_note_id(now_ms)));
    }
    if Meta::time_str(&meta.created_at).is_none() {
        meta.created_at = Some(Value::String(note_file::iso_time(now_ms)));
    }
    meta.updated_at = Some(Value::String(note_file::iso_time(now_ms)));
    note_file::encode(&meta, body)
}

// Rewrite the links to notes that moved: `moves` gives a moved note's new path
// from its old one, `index` is every note before the move. `write` replaces a
// note's text with what the function it's given makes of the text there now
// (None: leave it), and says whether it did: the note may have been saved
// since it was indexed, and that edit must survive. Returns the paths changed.
pub fn rewrite_links(index: &[Indexed], moves: &dyn Fn(&str) -> Option<String>, write: &dyn Fn(&str, &dyn Fn(&str) -> Option<String>) -> bool) -> Vec<String> {
    let before: Vec<LinkNote> = index.iter().map(|i| i.note.clone()).collect();
    let mut moved = HashSet::new();
    let after: Vec<LinkNote> = before
        .iter()
        .enumerate()
        .map(|(i, note)| match moves(&note.path) {
            Some(path) => {
                moved.insert(i);
                LinkNote::from_path(&path)
            }
            None => note.clone(),
        })
        .collect();
    let bodies: Vec<String> = index.iter().map(|i| i.body.clone()).collect();
    let mut changed = Vec::new();
    for (i, body) in links::rewrite_after_move(&before, &after, &moved, &bodies) {
        let path = &after[i].path;
        let rewrite = |raw: &str| {
            if version_of(raw) == index[i].version {
                return Some(format!("{}{}", index[i].header, body));
            }
            let fresh = note_file::parse(raw);
            let (_, body) = links::rewrite_after_move(&before, &after, &moved, std::slice::from_ref(&fresh.body)).pop()?;
            Some(format!("{}{}", fresh.header, body))
        };
        if write(path, &rewrite) {
            changed.push(path.clone());
        }
    }
    changed
}

// ---- Paths --------------------------------------------------------------------------

pub fn is_note_path(rel: &str) -> bool {
    links::strip_md(rel) != rel && !parent(rel).to_lowercase().ends_with(".assets")
}

pub fn parent(rel: &str) -> &str {
    rel.rsplit_once('/').map(|(p, _)| p).unwrap_or("")
}

pub fn file_name(rel: &str) -> &str {
    rel.rsplit_once('/').map(|(_, n)| n).unwrap_or(rel)
}

pub fn join(folder: &str, name: &str) -> String {
    if folder.is_empty() { name.to_string() } else { format!("{folder}/{name}") }
}
