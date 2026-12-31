// What the MCP tools do to a vault's files. Every path an agent names is
// relative to the vault and checked here: no `..`, no absolute paths, no
// hidden or app folders (`.trash`, `.git`, …), no symlinks on the way, and
// only `.md` files are ever written. Deletes move to the vault's .trash, like
// the app's. Errors name vault paths only, never where the vault is on disk.
use crate::vault::{self, Entry};
use quicknote_sync::agents::links;
use quicknote_sync::agents::note_file::{self, NOTE_EXTENSION};
use quicknote_sync::agents::notebook::{
    check_size, check_version, file_name, is_note_path, join, new_note_text, parent, rewrite_links, updated_note_text, FileEntry, Indexed, Listing, Moved, Note, NoteEntry, NoteRef, Notebook,
    Result, MAX_LIST, MAX_READ_BYTES,
};
use std::collections::HashSet;
use std::fs;
use std::io::{ErrorKind, Write};
use std::path::{Path, PathBuf};

pub struct VaultDir {
    pub id: String,
    pub name: String,
    pub root: PathBuf,
    // Folders of vaults that aren't shared but lie inside this one (lowercase
    // vault paths): as out of reach as if they weren't there.
    pub unshared: Vec<String>,
}

impl VaultDir {
    // `rel` is an unshared vault or inside one.
    fn is_unshared(&self, rel: &str) -> bool {
        let rel = rel.to_lowercase();
        self.unshared.iter().any(|folder| rel == *folder || rel.starts_with(&format!("{folder}/")))
    }

    // An unshared vault is inside the folder `rel`.
    fn holds_unshared(&self, rel: &str) -> bool {
        let prefix = format!("{}/", rel.to_lowercase());
        self.unshared.iter().any(|folder| folder.starts_with(&prefix))
    }
}

fn io_error(error: std::io::Error, rel: &str) -> String {
    match error.kind() {
        ErrorKind::NotFound => format!("Not found: {rel}"),
        ErrorKind::PermissionDenied => format!("Permission denied: {rel}"),
        ErrorKind::AlreadyExists => format!("Already exists: {rel}"),
        _ => format!("Couldn't access {rel}"),
    }
}

// ---- Paths ----------------------------------------------------------------------------

// How deep (the app lists 33 levels) and long a path may be: every check on
// a path walks it, some once per part.
const MAX_DEPTH: usize = 64;
const MAX_PATH_BYTES: usize = 4096;

// Names Windows can't give a file: `a.md:x` names an alternate data stream of
// `a.md`, `NUL` or `con.md` a device, and a trailing dot or space is dropped
// (`a.md.` is `a.md`).
fn windows_unsafe(part: &str) -> bool {
    let stem = part.split('.').next().unwrap_or("").trim();
    part.contains(':') || part.ends_with(['.', ' ']) || note_file::is_windows_reserved(stem)
}

// `rel` as plain `a/b/c`: no empty path, `.`/`..`, hidden or app folders.
pub fn clean_rel(rel: &str) -> Result<String> {
    if rel.len() > MAX_PATH_BYTES {
        return Err("The path is too long".to_string());
    }
    let parts: Vec<&str> = rel.split(['/', '\\']).filter(|part| !part.is_empty()).collect();
    if parts.is_empty() {
        return Err("Give a path inside the vault".to_string());
    }
    if parts.len() > MAX_DEPTH {
        return Err("The path is too deep".to_string());
    }
    for part in &parts {
        if *part == "." || *part == ".." || (cfg!(windows) && windows_unsafe(part)) {
            return Err(format!("Invalid path: {rel}"));
        }
        if vault::is_skipped(part) {
            return Err(format!("Hidden and app folders (like .trash) are off limits: {rel}"));
        }
    }
    Ok(parts.join("/"))
}

// `rel` (cleaned) inside the vault on disk; nothing on the way may be a
// symlink, and the nearest existing ancestor must really be inside.
fn locate(dir: &VaultDir, rel: &str) -> Result<PathBuf> {
    if !dir.root.is_dir() {
        return Err(format!("The folder of vault “{}” is missing", dir.name));
    }
    let target = vault::resolve(&dir.root, rel).map_err(|_| format!("Invalid path: {rel}"))?;
    let mut probe = dir.root.clone();
    for part in rel.split('/') {
        probe.push(part);
        match fs::symlink_metadata(&probe) {
            Ok(meta) if meta.file_type().is_symlink() => return Err(format!("Links out of the vault aren't followed: {rel}")),
            Ok(_) => {}
            Err(_) => break,
        }
    }
    // What the name finds on disk, which can differ from how it's written:
    // Windows' short names reach `.trash` as `TRASH~1`, and a case-blind
    // file system finds an unshared vault by any case.
    let real = real_rel(dir, &target).map_err(|_| format!("Invalid path: {rel}"))?;
    if real.split('/').any(vault::is_skipped) {
        return Err(format!("Hidden and app folders (like .trash) are off limits: {rel}"));
    }
    if dir.is_unshared(&real) || dir.is_unshared(rel) {
        return Err(format!("Not found: {rel}"));
    }
    Ok(target)
}

// The longest existing part of `target` (inside the vault), as the file
// system names it: `a/b`, or "" for the vault's root.
fn real_rel(dir: &VaultDir, target: &Path) -> std::io::Result<String> {
    let root = fs::canonicalize(&dir.root)?;
    let mut probe = target;
    while !probe.exists() {
        probe = probe.parent().ok_or(ErrorKind::NotFound)?;
    }
    let real = fs::canonicalize(probe)?;
    let inside = real.strip_prefix(&root).map_err(|_| ErrorKind::PermissionDenied)?;
    Ok(inside.components().map(|c| c.as_os_str().to_string_lossy()).collect::<Vec<_>>().join("/"))
}

// A note's path: `.md` added when missing ("Plans/Q3" → "Plans/Q3.md").
pub fn note_rel(rel: &str) -> Result<String> {
    let clean = clean_rel(rel)?;
    Ok(if links::strip_md(&clean) == clean { format!("{clean}{NOTE_EXTENSION}") } else { clean })
}

// Lowercased names in a folder (file names ignore case on Windows / macOS).
fn taken_names(dir: &Path) -> HashSet<String> {
    fs::read_dir(dir)
        .map(|entries| entries.flatten().map(|e| e.file_name().to_string_lossy().to_lowercase()).collect())
        .unwrap_or_default()
}

// A folder path for something new: existing folders keep their names, new
// ones get file-system-safe names. "" is the vault's root.
fn folder_for_new(dir: &VaultDir, folder: &str) -> Result<String> {
    if folder.split(['/', '\\']).all(str::is_empty) {
        return Ok(String::new());
    }
    let clean = clean_rel(folder)?;
    let mut out = String::new();
    for part in clean.split('/') {
        let existing = join(&out, part);
        let name = if locate(dir, &existing)?.is_dir() { part.to_string() } else { note_file::safe_path_segment(part, "Folder") };
        out = join(&out, &name);
        clean_rel(&out)?;
    }
    Ok(out)
}

// ---- Listing ---------------------------------------------------------------------------

fn scan(dir: &VaultDir, folder: &str, recursive: bool) -> Result<Vec<Entry>> {
    let base = if folder.is_empty() { dir.root.clone() } else { locate(dir, folder)? };
    if !base.is_dir() {
        return Err(format!("No such folder: {folder}"));
    }
    let mut out = Vec::new();
    if recursive {
        vault::scan_dir(&dir.root, &base, 0, &mut out);
    } else {
        for entry in fs::read_dir(&base).map_err(|e| io_error(e, folder))?.flatten() {
            let name = entry.file_name().to_string_lossy().into_owned();
            let Ok(meta) = entry.path().symlink_metadata() else { continue };
            if vault::is_skipped(&name) || !(meta.is_dir() || meta.is_file()) {
                continue;
            }
            let path = join(folder, &name);
            out.push(Entry { path, dir: meta.is_dir(), size: meta.len(), mtime: vault::mtime_of(&meta), unreadable: false });
        }
    }
    out.retain(|entry| !entry.unreadable && !dir.is_unshared(&entry.path));
    out.sort_by_key(|entry| entry.path.to_lowercase());
    Ok(out)
}

pub fn list(dir: &VaultDir, folder: &str, recursive: bool) -> Result<Listing> {
    let folder = if folder.split(['/', '\\']).all(str::is_empty) { String::new() } else { clean_rel(folder)? };
    let entries = scan(dir, &folder, recursive)?;
    let truncated = entries.len() > MAX_LIST;
    let mut listing = Listing { folder, folders: Vec::new(), notes: Vec::new(), files: Vec::new(), truncated };
    for entry in entries.into_iter().take(MAX_LIST) {
        if entry.dir {
            listing.folders.push(entry.path);
        } else if is_note_path(&entry.path) {
            let title = links::strip_md(file_name(&entry.path)).to_string();
            listing.notes.push(NoteEntry { title, size: entry.size, modified: note_file::iso_time(entry.mtime), path: entry.path });
        } else {
            listing.files.push(FileEntry { path: entry.path, size: entry.size });
        }
    }
    Ok(listing)
}

// Every note of the vault: (path, size, mtime).
pub fn all_notes(dir: &VaultDir) -> Vec<Entry> {
    let mut out = Vec::new();
    if dir.root.is_dir() {
        vault::scan_dir(&dir.root, &dir.root, 0, &mut out);
    }
    out.retain(|entry| !entry.dir && !entry.unreadable && is_note_path(&entry.path) && !dir.is_unshared(&entry.path));
    out
}

// ---- Reading ---------------------------------------------------------------------------

pub fn read_note(dir: &VaultDir, rel: &str) -> Result<Note> {
    let path = note_rel(rel)?;
    let file = locate(dir, &path)?;
    let meta = fs::metadata(&file).map_err(|e| io_error(e, &path))?;
    if !meta.is_file() {
        return Err(format!("Not a note: {path}"));
    }
    if meta.len() > MAX_READ_BYTES {
        return Err(format!("Too large to read: {path}"));
    }
    let bytes = fs::read(&file).map_err(|e| io_error(e, &path))?;
    let raw = String::from_utf8_lossy(&bytes).into_owned();
    Ok(Note { file: note_file::parse(&raw), raw, size: meta.len(), mtime: vault::mtime_of(&meta), path })
}

// The note with this metadata id, by its path.
pub fn find_by_id(dir: &VaultDir, id: &str) -> Result<String> {
    for entry in all_notes(dir) {
        let Ok(file) = locate(dir, &entry.path) else { continue };
        let Some(head) = read_head(&file) else { continue };
        if note_file::parse(&head).meta.id_str() == Some(id) {
            return Ok(entry.path);
        }
    }
    Err(format!("No note with id {id}"))
}

// The first line of a file (where the header is), without reading it all.
fn read_head(file: &Path) -> Option<String> {
    use std::io::Read;
    let mut buf = vec![0u8; 4096];
    let mut handle = fs::File::open(file).ok()?;
    let n = handle.read(&mut buf).ok()?;
    buf.truncate(n);
    let text = String::from_utf8_lossy(&buf).into_owned();
    Some(text.split_inclusive('\n').next().unwrap_or("").to_string())
}

// ---- Writing ---------------------------------------------------------------------------

// The note with a new body: same header, `updatedAt` now (a note without a
// header gets one, with a new id).
pub fn write_body(dir: &VaultDir, note: &Note, body: &str, expected: Option<&str>, now_ms: u64) -> Result<Note> {
    check_version(note, expected)?;
    check_size(body)?;
    let text = updated_note_text(note, body, now_ms);
    let file = locate(dir, &note.path)?;
    vault::write_atomic(&file, text.as_bytes()).map_err(|_| format!("Couldn't write {}", note.path))?;
    read_note(dir, &note.path)
}

// A new note `<folder>/<title>.md` (`title 1`, `title 2`, … when taken).
pub fn create_note(dir: &VaultDir, folder: &str, title: &str, body: &str, now_ms: u64) -> Result<Note> {
    check_size(body)?;
    let folder = folder_for_new(dir, folder)?;
    let base = note_file::safe_path_segment(title, "Untitled");
    let folder_path = if folder.is_empty() { dir.root.clone() } else { locate(dir, &folder)? };
    fs::create_dir_all(&folder_path).map_err(|e| io_error(e, &folder))?;
    let text = new_note_text(body, now_ms);
    let taken = taken_names(&folder_path);
    for n in 0..10_000 {
        let name = if n == 0 { base.clone() } else { note_file::safe_path_segment(&format!("{base} {n}"), "Untitled") };
        let name = format!("{name}{NOTE_EXTENSION}");
        if taken.contains(&name.to_lowercase()) {
            continue;
        }
        let path = join(&folder, &name);
        let file = locate(dir, &path)?;
        // create_new: never replaces a file that appeared meanwhile.
        match fs::OpenOptions::new().write(true).create_new(true).open(&file) {
            Ok(mut handle) => {
                handle.write_all(text.as_bytes()).map_err(|e| io_error(e, &path))?;
                return read_note(dir, &path);
            }
            Err(error) if error.kind() == ErrorKind::AlreadyExists => continue,
            Err(error) => return Err(io_error(error, &path)),
        }
    }
    Err("Couldn't find a free name for the note".to_string())
}

// ---- Moving, with links ----------------------------------------------------------------

// Rewrite links to the notes that moved. Returns the paths it changed.
fn relink(dir: &VaultDir, index: &[Indexed], moves: &dyn Fn(&str) -> Option<String>) -> Vec<String> {
    rewrite_links(index, moves, &|path, rewrite| {
        let Ok(file) = locate(dir, path) else { return false };
        let Ok(bytes) = fs::read(&file) else { return false };
        rewrite(&String::from_utf8_lossy(&bytes)).is_some_and(|text| vault::write_atomic(&file, text.as_bytes()).is_ok())
    })
}

fn same_key(a: &str, b: &str) -> bool {
    a.to_lowercase() == b.to_lowercase()
}

// Rename and/or move a note. A new title that's taken is an error; a note
// moved into a folder where its name is taken gets a number.
pub fn move_note(dir: &VaultDir, rel: &str, folder: Option<&str>, title: Option<&str>) -> Result<Moved> {
    let note = read_note(dir, rel)?;
    let from = note.path.clone();
    let folder = match folder {
        Some(folder) => folder_for_new(dir, folder)?,
        None => parent(&from).to_string(),
    };
    let base = match title {
        Some(title) if !title.trim().is_empty() => note_file::safe_path_segment(title, "Untitled"),
        Some(_) => return Err("The new title is empty".to_string()),
        None => note.title().to_string(),
    };
    let wanted = join(&folder, &format!("{base}{NOTE_EXTENSION}"));
    if wanted == from {
        return Ok(Moved { from, to: wanted, relinked: Vec::new() });
    }
    let folder_path = if folder.is_empty() { dir.root.clone() } else { locate(dir, &folder)? };
    let mut taken = taken_names(&folder_path);
    if parent(&from) == folder {
        taken.remove(&file_name(&from).to_lowercase());
    }
    let to = if !taken.contains(&file_name(&wanted).to_lowercase()) {
        wanted
    } else if title.is_some() {
        return Err(format!("“{base}” already exists in {}", if folder.is_empty() { "the vault's root" } else { &folder }));
    } else {
        (1..10_000)
            .map(|n| join(&folder, &format!("{}{NOTE_EXTENSION}", note_file::safe_path_segment(&format!("{base} {n}"), "Untitled"))))
            .find(|path| !taken.contains(&file_name(path).to_lowercase()))
            .ok_or("Couldn't find a free name")?
    };
    let index = dir.link_index();
    vault::move_within(&dir.root, &from, &to).map_err(|e| format!("Couldn't move {from}: {e}"))?;
    let exact = index.iter().any(|item| item.note.path == from);
    let relinked = relink(dir, &index, &|path| (if exact { path == from } else { same_key(path, &from) }).then(|| to.clone()));
    Ok(Moved { from, to, relinked })
}

pub fn create_folder(dir: &VaultDir, rel: &str) -> Result<(String, bool)> {
    let folder = folder_for_new(dir, rel)?;
    if folder.is_empty() {
        return Err("Give the folder's path".to_string());
    }
    let path = locate(dir, &folder)?;
    if path.is_dir() {
        return Ok((folder, false));
    }
    if path.exists() {
        return Err(format!("A file has that name: {folder}"));
    }
    fs::create_dir_all(&path).map_err(|e| io_error(e, &folder))?;
    Ok((folder, true))
}

// The folder `rel` (at `path`) can be moved or trashed: no unshared vault
// would go with it.
fn movable_folder(dir: &VaultDir, rel: &str, path: &Path) -> Result<()> {
    let real = real_rel(dir, path).unwrap_or_default();
    if dir.holds_unshared(rel) || dir.holds_unshared(&real) {
        return Err(format!("{rel} holds things that aren't shared, so it can't be moved"));
    }
    Ok(())
}

// Rename or move a folder to `to` (its whole new path).
pub fn move_folder(dir: &VaultDir, rel: &str, to: &str) -> Result<Moved> {
    let from = clean_rel(rel)?;
    let source = locate(dir, &from)?;
    if !source.is_dir() {
        return Err(format!("No such folder: {from}"));
    }
    movable_folder(dir, &from, &source)?;
    let to = folder_for_new(dir, to)?;
    if to.is_empty() {
        return Err("Give the folder's new path".to_string());
    }
    let prefix = format!("{}/", from.to_lowercase());
    if to.to_lowercase().starts_with(&prefix) {
        return Err("A folder can't go inside itself".to_string());
    }
    if to == from {
        return Ok(Moved { from, to, relinked: Vec::new() });
    }
    if !same_key(&from, &to) && locate(dir, &to)?.exists() {
        return Err(format!("Something with that name already exists: {to}"));
    }
    let index = dir.link_index();
    vault::move_within(&dir.root, &from, &to).map_err(|e| format!("Couldn't move {from}: {e}"))?;
    let exact = format!("{from}/");
    let any_exact = index.iter().any(|item| item.note.path.starts_with(&exact));
    let relinked = relink(dir, &index, &|path| {
        let inside = if any_exact { path.starts_with(&exact) } else { path.to_lowercase().starts_with(&prefix) };
        inside.then(|| path.get(from.len()..).map(|rest| format!("{to}{rest}"))).flatten()
    });
    Ok(Moved { from, to, relinked })
}

// A note (`note: true`) or a folder to the vault's .trash. Returns where.
pub fn trash(dir: &VaultDir, rel: &str, note: bool) -> Result<(String, String)> {
    let path = if note { note_rel(rel)? } else { clean_rel(rel)? };
    let target = locate(dir, &path)?;
    let meta = fs::metadata(&target).map_err(|e| io_error(e, &path))?;
    if note && !meta.is_file() {
        return Err(format!("Not a note: {path}"));
    }
    if !note && !meta.is_dir() {
        return Err(format!("Not a folder: {path}"));
    }
    if !note {
        movable_folder(dir, &path, &target)?;
    }
    let trashed = vault::trash_within(&dir.root, &path).map_err(|_| format!("Couldn't move {path} to the trash"))?;
    Ok((path, trashed))
}

// ---- As the tools use it ---------------------------------------------------------------

impl Notebook for VaultDir {
    fn id(&self) -> &str {
        &self.id
    }
    fn name(&self) -> &str {
        &self.name
    }
    fn clean_folder(&self, folder: &str) -> Result<String> {
        if folder.split(['/', '\\']).all(str::is_empty) { Ok(String::new()) } else { clean_rel(folder) }
    }
    fn list(&self, folder: &str, recursive: bool) -> Result<Listing> {
        list(self, folder, recursive)
    }
    fn all_notes(&self) -> Vec<NoteRef> {
        all_notes(self).into_iter().map(|entry| NoteRef { path: entry.path, size: entry.size, mtime: entry.mtime }).collect()
    }
    fn read_note(&self, rel: &str) -> Result<Note> {
        read_note(self, rel)
    }
    fn find_by_id(&self, id: &str) -> Result<String> {
        find_by_id(self, id)
    }
    fn write_body(&self, note: &Note, body: &str, expected: Option<&str>, now_ms: u64) -> Result<Note> {
        write_body(self, note, body, expected, now_ms)
    }
    fn create_note(&self, folder: &str, title: &str, body: &str, now_ms: u64) -> Result<Note> {
        create_note(self, folder, title, body, now_ms)
    }
    fn move_note(&self, rel: &str, folder: Option<&str>, title: Option<&str>) -> Result<Moved> {
        move_note(self, rel, folder, title)
    }
    fn create_folder(&self, rel: &str) -> Result<(String, bool)> {
        create_folder(self, rel)
    }
    fn move_folder(&self, rel: &str, to: &str) -> Result<Moved> {
        move_folder(self, rel, to)
    }
    fn trash(&self, rel: &str, note: bool) -> Result<(String, String)> {
        trash(self, rel, note)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use quicknote_sync::agents::note_file::Meta;

    fn temp_vault(name: &str) -> VaultDir {
        let root = std::env::temp_dir().join(format!("qn-mcp-store-{name}-{}", vault::now_millis()));
        fs::create_dir_all(&root).unwrap();
        VaultDir { id: "v1".into(), name: "Test".into(), root, unshared: Vec::new() }
    }

    #[test]
    fn paths_stay_inside_the_vault() {
        for bad in ["", "/", "..", "../x.md", "a/../../b", "a/./b", ".trash/x.md", "a/.git/config", "node_modules/x", "x.md.qn-tmp"] {
            assert!(clean_rel(bad).is_err(), "{bad}");
        }
        assert_eq!(clean_rel("/a//b\\c.md").unwrap(), "a/b/c.md");
        assert_eq!(note_rel("Plans/Q3").unwrap(), "Plans/Q3.md");
        assert_eq!(note_rel("Plans/Q3.MD").unwrap(), "Plans/Q3.MD");
        #[cfg(windows)]
        assert!(clean_rel("C:/x").is_err() || locate(&temp_vault("drive"), "C:/x").is_err());
        // Endless paths would make every check on them slow.
        assert!(clean_rel(&"a/".repeat(MAX_DEPTH + 1)).is_err());
        assert!(clean_rel(&"a".repeat(MAX_PATH_BYTES + 1)).is_err());
        assert!(clean_rel(&"a/".repeat(MAX_DEPTH)).is_ok());
    }

    #[test]
    fn windows_only_names() {
        for bad in ["x.md:secret", "x.md::$DATA", "C:", "NUL", "nul.md", "Com1.md", "con .md", "note.md.", "note.md "] {
            assert!(windows_unsafe(bad), "{bad}");
        }
        for fine in ["Plan.md", "console.md", "com0.md", "a.b.md", "Q3 notes"] {
            assert!(!windows_unsafe(fine), "{fine}");
        }
        #[cfg(windows)]
        assert!(clean_rel("a/x.md:stream").is_err());
    }

    #[test]
    fn search_survives_case_folding_that_shifts_bytes() {
        // "K" (Kelvin, 3 bytes) lowercases to "k" (1), "İ" (2) to "i̇" (3):
        // the line and its lowercase are just as long, yet the match's offset
        // falls inside a character of the line.
        let dir = temp_vault("fold");
        let line = format!("\u{212A}\u{130}\u{130}{}", "a".repeat(200));
        create_note(&dir, "", "Fold", &line, 1).unwrap();
        let mut hits = Vec::new();
        dir.search(&["\u{130}".to_lowercase()], "", 10, &mut hits).unwrap();
        assert_eq!(hits.len(), 1);
        assert_eq!(hits[0].matches[0].line, 1);
        fs::remove_dir_all(&dir.root).unwrap();
    }

    #[test]
    fn unshared_vaults_inside_stay_out_of_reach() {
        let mut dir = temp_vault("nested");
        create_note(&dir, "Work", "Plan", "shared", 1).unwrap();
        create_note(&dir, "Work/Private", "Secret", "unshared [[Plan]]", 2).unwrap();
        create_note(&dir, "", "Index", "[[Plan]]", 3).unwrap();
        dir.unshared = vec!["work/private".into()];
        for path in ["Work/Private/Secret", "work/PRIVATE/Secret.md"] {
            assert!(read_note(&dir, path).is_err(), "{path}");
        }
        assert!(create_note(&dir, "Work/Private", "New", "", 4).is_err());
        assert!(create_folder(&dir, "Work/Private/Inner").is_err());
        assert!(trash(&dir, "Work/Private", false).is_err());
        assert!(trash(&dir, "Work", false).is_err());
        assert!(move_folder(&dir, "Work", "Old").is_err());
        assert!(move_folder(&dir, "Work/Private", "Mine").is_err());
        let listing = list(&dir, "", true).unwrap();
        assert!(listing.folders.iter().chain(listing.notes.iter().map(|n| &n.path)).all(|p| !p.contains("Private")), "{:?}", listing.folders);
        assert!(list(&dir, "Work/Private", false).is_err());
        let mut hits = Vec::new();
        dir.search(&["unshared".into()], "", 10, &mut hits).unwrap();
        assert!(hits.is_empty());
        let secret_id = note_file::parse(&fs::read_to_string(dir.root.join("Work/Private/Secret.md")).unwrap()).meta.id_str().unwrap().to_string();
        assert!(find_by_id(&dir, &secret_id).is_err());
        // Renames don't touch its notes' links either.
        let moved = move_note(&dir, "Work/Plan", None, Some("Roadmap")).unwrap();
        assert_eq!(moved.relinked, vec!["Index.md".to_string()]);
        assert!(fs::read_to_string(dir.root.join("Work/Private/Secret.md")).unwrap().ends_with("unshared [[Plan]]"));
        // Everything else works as before.
        assert!(read_note(&dir, "Work/Roadmap").is_ok());
        fs::remove_dir_all(&dir.root).unwrap();
    }

    #[test]
    fn moves_keep_what_the_app_saved_meanwhile() {
        let dir = temp_vault("race");
        create_note(&dir, "", "Plan", "", 1).unwrap();
        create_note(&dir, "", "Index", "See [[Plan]].", 2).unwrap();
        let index = dir.link_index();
        // The app saves Index after it was read, before the links are rewritten.
        let file = dir.root.join("Index.md");
        let saved = fs::read_to_string(&file).unwrap().replace("See [[Plan]].", "See [[Plan]]. Typed just now.");
        fs::write(&file, &saved).unwrap();
        vault::move_within(&dir.root, "Plan.md", "Roadmap.md").unwrap();
        let changed = relink(&dir, &index, &|path| (path == "Plan.md").then(|| "Roadmap.md".to_string()));
        assert_eq!(changed, vec!["Index.md".to_string()]);
        assert_eq!(read_note(&dir, "Index").unwrap().file.body, "See [[Roadmap]]. Typed just now.");
        fs::remove_dir_all(&dir.root).unwrap();
    }

    #[cfg(unix)]
    #[test]
    fn a_rename_in_another_case_never_replaces_a_note() {
        let dir = temp_vault("case");
        fs::write(dir.root.join("a.md"), "small a").unwrap();
        fs::write(dir.root.join("A.md"), "big A").unwrap();
        if fs::read(dir.root.join("a.md")).unwrap() != fs::read(dir.root.join("A.md")).unwrap() {
            assert!(move_note(&dir, "a.md", None, Some("A")).is_err());
            assert_eq!(fs::read_to_string(dir.root.join("A.md")).unwrap(), "big A");
        }
        fs::remove_dir_all(&dir.root).unwrap();
    }

    #[cfg(unix)]
    #[test]
    fn symlinks_are_not_followed() {
        let dir = temp_vault("links");
        let outside = dir.root.with_extension("outside");
        fs::create_dir_all(&outside).unwrap();
        fs::write(outside.join("secret.md"), "secret").unwrap();
        std::os::unix::fs::symlink(&outside, dir.root.join("out")).unwrap();
        std::os::unix::fs::symlink(outside.join("secret.md"), dir.root.join("inner.md")).unwrap();
        std::os::unix::fs::symlink(outside.join("new.md"), dir.root.join("dangling.md")).unwrap();
        assert!(read_note(&dir, "out/secret.md").is_err());
        assert!(read_note(&dir, "inner.md").is_err());
        let note = Note { path: "dangling.md".into(), raw: String::new(), file: note_file::parse(""), size: 0, mtime: 0 };
        assert!(write_body(&dir, &note, "x", None, 0).is_err());
        assert!(!outside.join("new.md").exists());
        assert!(create_note(&dir, "out", "x", "", 0).is_err());
        assert!(list(&dir, "out", false).is_err());
        // Listings skip links.
        let listing = list(&dir, "", true).unwrap();
        assert!(listing.notes.is_empty() && listing.folders.is_empty());
        fs::remove_dir_all(&dir.root).unwrap();
        fs::remove_dir_all(&outside).unwrap();
    }

    #[test]
    fn create_write_move_trash() {
        let dir = temp_vault("ops");
        let a = create_note(&dir, "Projects", "Plan: Q3?", "Body", 1_704_067_200_000).unwrap();
        assert_eq!(a.path, "Projects/Plan Q3.md");
        assert!(a.raw.starts_with("<!-- quicknote: {\"id\":\"n-"));
        assert!(a.raw.ends_with("\"createdAt\":\"2024-01-01T00:00:00.000Z\",\"updatedAt\":\"2024-01-01T00:00:00.000Z\"} -->\nBody"));
        let b = create_note(&dir, "Projects", "plan q3", "", 0).unwrap();
        assert_eq!(b.path, "Projects/plan q3 1.md");

        // A stale version is refused; the current one works and bumps updatedAt.
        assert!(write_body(&dir, &a, "New", Some("0000"), 1).is_err());
        let updated = write_body(&dir, &a, "New", Some(&a.version()), 1_704_153_600_000).unwrap();
        assert_eq!(updated.file.body, "New");
        assert_eq!(updated.file.meta.id, a.file.meta.id);
        assert_eq!(updated.file.meta.created_at, a.file.meta.created_at);
        assert_eq!(Meta::time_str(&updated.file.meta.updated_at), Some("2024-01-02T00:00:00.000Z"));

        // Moving relinks; a taken new title is refused.
        let index = create_note(&dir, "", "Index", "See [[Plan Q3]] and [[Projects/Plan Q3#Goals|goals]].", 2).unwrap();
        let moved = move_note(&dir, "Projects/Plan Q3", Some("Archive/2024"), Some("Roadmap")).unwrap();
        assert_eq!(moved.to, "Archive/2024/Roadmap.md");
        assert_eq!(moved.relinked, vec!["Index.md".to_string()]);
        assert_eq!(read_note(&dir, &index.path).unwrap().file.body, "See [[Roadmap]] and [[Roadmap#Goals|goals]].");
        assert_eq!(read_note(&dir, &index.path).unwrap().file.header, index.file.header);
        assert!(move_note(&dir, "Archive/2024/Roadmap.md", None, Some("Index")).is_ok());
        assert!(move_note(&dir, "Archive/2024/Index.md", Some(""), Some("index")).is_err());

        // Folders move with their notes' links.
        let moved = move_folder(&dir, "Archive", "Old/Archive").unwrap();
        assert_eq!(moved.to, "Old/Archive");
        assert!(read_note(&dir, "Old/Archive/2024/Index.md").is_ok());
        assert!(move_folder(&dir, "Old", "Old/Inner").is_err());

        // Deletes go to .trash, which then can't be reached.
        let (path, trashed) = trash(&dir, "Index", true).unwrap();
        assert_eq!(path, "Index.md");
        assert!(trashed.starts_with(".trash/"));
        assert!(dir.root.join(&trashed).is_file());
        assert!(read_note(&dir, &trashed).is_err());
        assert!(trash(&dir, "Old", true).is_err());
        assert!(trash(&dir, "Old", false).is_ok());
        assert!(list(&dir, "", true).unwrap().notes.iter().all(|n| !n.path.starts_with("Old")));
        fs::remove_dir_all(&dir.root).unwrap();
    }

    #[test]
    fn search_and_links() {
        let dir = temp_vault("search");
        create_note(&dir, "", "Alpha", "Mentions BETA here\nand [[Gamma]]", 3).unwrap();
        create_note(&dir, "x", "Gamma", "beta again, [[Alpha]] [[Nowhere]]", 2).unwrap();
        create_note(&dir, "", "Other", "nothing", 1).unwrap();
        let mut hits = Vec::new();
        assert!(!dir.search(&["beta".into()], "", 10, &mut hits).unwrap());
        assert_eq!(hits.len(), 2);
        let mut hits = Vec::new();
        dir.search(&["beta".into(), "gamma".into()], "", 10, &mut hits).unwrap();
        assert_eq!(hits.len(), 2); // Gamma matches by its title
        let mut hits = Vec::new();
        dir.search(&["beta".into()], "x", 10, &mut hits).unwrap();
        assert_eq!(hits.iter().map(|h| h.path.as_str()).collect::<Vec<_>>(), vec!["x/Gamma.md"]);
        assert_eq!(hits[0].matches[0].line, 1);

        let found = dir.note_links("x/Gamma").unwrap();
        assert_eq!(found.backlinks, vec!["Alpha.md".to_string()]);
        assert_eq!(found.outgoing.len(), 2);
        assert_eq!(found.outgoing[0].path.as_deref(), Some("Alpha.md"));
        assert_eq!(found.outgoing[1].path, None);
        let id = read_note(&dir, "Alpha").unwrap().file.meta.id_str().unwrap().to_string();
        assert_eq!(find_by_id(&dir, &id).unwrap(), "Alpha.md");
        fs::remove_dir_all(&dir.root).unwrap();
    }
}
