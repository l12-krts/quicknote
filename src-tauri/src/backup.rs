// Backups (Settings → Backups): the notes of each vault as a .zip in a folder
// the user picked, once a day and whenever asked. Plain archives that any tool
// opens, one folder of them per vault:
//
//   <backup folder>/<vault name>/2026-12-31 14-05-12 (daily).zip
//
// Like vaults, the folder is only ever one the user chose in a dialog. An
// archive is written beside its place, read back, and only then given its
// name. One that would be the same as the newest isn't made. Daily ones go
// after KEEP_DAYS, but never the newest archive, and never after a backup that
// couldn't read everything. The user's own ("manual") stay.
use crate::vault::{self, VaultState};
use chrono::{DateTime, Datelike, Local, NaiveDateTime, TimeZone, Timelike};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::BTreeMap;
use std::fs;
use std::io::{Read, Seek, Write};
use std::path::{Path, PathBuf};
use std::sync::{Mutex, MutexGuard};
use std::time::Duration;
use tauri::{AppHandle, Emitter, Manager, State};
use tauri_plugin_dialog::DialogExt;
use tauri_plugin_opener::OpenerExt;
use zip::write::SimpleFileOptions;

const CONFIG_FILE: &str = "backups.json";
const TMP_SUFFIX: &str = ".qn-tmp";
const STAMP: &str = "%Y-%m-%d %H-%M-%S";
const COMMENT: &str = "quicknote-backup 1";
pub const KEEP_DAYS: i64 = 30;
// Not while the app is starting; then a look now and then whether a new day
// has come (the computer may sleep through any longer wait).
const FIRST_LOOK: Duration = Duration::from_secs(20);
const LOOK_EVERY: Duration = Duration::from_secs(10 * 60);

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Kind {
    Daily,
    Manual,
    // Made just before a note was put back from another backup.
    Restore,
}

impl Kind {
    fn label(self) -> &'static str {
        match self {
            Kind::Daily => "daily",
            Kind::Manual => "manual",
            Kind::Restore => "before restore",
        }
    }

    fn from_label(label: &str) -> Option<Kind> {
        [Kind::Daily, Kind::Manual, Kind::Restore].into_iter().find(|kind| kind.label() == label)
    }
}

// What's remembered per vault.
#[derive(Clone, Default, Serialize, Deserialize)]
#[serde(default)]
struct VaultBackups {
    // Its folder's name in the backup folder: stays when the vault is renamed.
    dir: String,
    // When its notes were last known to be backed up (ms).
    checked: Option<i64>,
    error: Option<String>,
}

#[derive(Clone, Default, Serialize, Deserialize)]
#[serde(default)]
struct Config {
    folder: Option<PathBuf>,
    auto: bool,
    // The user has been told once that backups can be set up.
    asked: bool,
    vaults: BTreeMap<String, VaultBackups>,
}

#[derive(Clone, Serialize)]
pub struct VaultStatus {
    checked: Option<i64>,
    error: Option<String>,
}

#[derive(Clone, Serialize)]
pub struct Info {
    folder: Option<String>,
    // The folder is there (a drive may not be connected).
    exists: bool,
    auto: bool,
    asked: bool,
    vaults: BTreeMap<String, VaultStatus>,
}

#[derive(Debug, Serialize)]
pub struct Backup {
    file: String,
    at: i64,
    kind: Kind,
    size: u64,
    // None: the archive can't be read.
    notes: Option<usize>,
}

#[derive(Debug, Serialize)]
pub struct Made {
    file: String,
    // False: the newest backup already holds the same.
    created: bool,
    notes: usize,
    // Notes and folders that couldn't be read.
    unread: Vec<String>,
}

#[derive(Debug, Serialize)]
pub struct SavedNote {
    path: String,
    text: String,
}

fn err<E: ToString>(error: E) -> String {
    error.to_string()
}

// One backup, or change of the config, at a time.
static LOCK: Mutex<()> = Mutex::new(());
fn lock() -> MutexGuard<'static, ()> {
    LOCK.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
}

// ---- Archives ----------------------------------------------------------------------

fn file_name(at: DateTime<Local>, kind: Kind) -> String {
    format!("{} ({}).zip", at.format(STAMP), kind.label())
}

// The time and kind in an archive's name. Anything else in the folder isn't
// ours to list, read or delete.
fn parse_name(name: &str) -> Option<(i64, Kind)> {
    let (stamp, rest) = name.split_once(" (")?;
    let kind = Kind::from_label(rest.strip_suffix(").zip")?)?;
    let at = Local.from_local_datetime(&NaiveDateTime::parse_from_str(stamp, STAMP).ok()?).earliest()?;
    // Exactly as we write it.
    (file_name(at, kind) == name).then(|| (at.timestamp_millis(), kind))
}

struct Notes {
    files: Vec<(String, Vec<u8>, i64)>, // path, content, time changed (ms)
    unread: Vec<String>,
}

fn read_notes(root: &Path) -> Result<Notes, String> {
    fs::read_dir(root).map_err(|error| format!("The vault folder can't be read: {error}"))?;
    let mut entries = Vec::new();
    vault::scan_dir(root, root, 0, &mut entries);
    entries.sort_by(|a, b| a.path.cmp(&b.path));
    let mut notes = Notes { files: Vec::new(), unread: Vec::new() };
    for entry in entries {
        if entry.unreadable {
            notes.unread.push(entry.path);
        } else if !entry.dir && entry.path.to_lowercase().ends_with(".md") {
            match vault::join_relative(root, &entry.path).and_then(|file| fs::read(file).map_err(err)) {
                Ok(bytes) => notes.files.push((entry.path, bytes, entry.mtime as i64)),
                Err(_) => notes.unread.push(entry.path),
            }
        }
    }
    Ok(notes)
}

fn digest(notes: &Notes) -> String {
    let mut hasher = Sha256::new();
    for (path, bytes, _) in &notes.files {
        for part in [path.as_bytes(), bytes] {
            hasher.update((part.len() as u64).to_le_bytes());
            hasher.update(part);
        }
    }
    hasher.finalize().iter().map(|b| format!("{b:02x}")).collect()
}

fn zip_time(ms: i64) -> zip::DateTime {
    Local
        .timestamp_millis_opt(ms)
        .earliest()
        .and_then(|t| zip::DateTime::from_date_and_time(t.year() as u16, t.month() as u8, t.day() as u8, t.hour() as u8, t.minute() as u8, t.second() as u8).ok())
        .unwrap_or_default()
}

fn write_archive(out: &mut (impl Write + Seek), notes: &Notes, digest: &str) -> zip::result::ZipResult<()> {
    let mut zip = zip::ZipWriter::new(out);
    for (path, bytes, mtime) in &notes.files {
        let options = SimpleFileOptions::default()
            .compression_method(zip::CompressionMethod::Deflated)
            .compression_level(Some(9))
            .last_modified_time(zip_time(*mtime));
        zip.start_file(path.as_str(), options)?;
        zip.write_all(bytes)?;
    }
    zip.set_comment(format!("{COMMENT} {digest}"))?;
    zip.finish()?;
    Ok(())
}

fn open_archive(file: &Path) -> Result<zip::ZipArchive<std::io::BufReader<fs::File>>, String> {
    let reader = std::io::BufReader::new(fs::File::open(file).map_err(err)?);
    zip::ZipArchive::new(reader).map_err(|error| format!("The backup can't be read: {error}"))
}

fn read_archive(file: &Path) -> Result<Vec<(String, Vec<u8>)>, String> {
    let mut archive = open_archive(file)?;
    let mut out = Vec::new();
    for index in 0..archive.len() {
        let mut entry = archive.by_index(index).map_err(err)?;
        if entry.is_dir() {
            continue;
        }
        let path = entry.name().to_string();
        let mut bytes = Vec::new();
        // Checked against its CRC as it's read.
        entry.read_to_end(&mut bytes).map_err(|error| format!("“{path}” in the backup is damaged: {error}"))?;
        out.push((path, bytes));
    }
    Ok(out)
}

// The digest an archive was made with.
fn digest_of(file: &Path) -> Option<String> {
    let archive = open_archive(file).ok()?;
    let comment = String::from_utf8_lossy(archive.comment()).into_owned();
    comment.strip_prefix(COMMENT).map(|rest| rest.trim().to_string())
}

// The archives in `dir`, newest first: (name, time, kind).
fn archives(dir: &Path) -> Vec<(String, i64, Kind)> {
    let Ok(entries) = fs::read_dir(dir) else { return Vec::new() };
    let mut found: Vec<_> = entries
        .flatten()
        .filter_map(|entry| {
            let name = entry.file_name().into_string().ok()?;
            let (at, kind) = parse_name(&name)?;
            Some((name, at, kind))
        })
        .collect();
    found.sort_by(|a, b| b.1.cmp(&a.1).then_with(|| b.0.cmp(&a.0)));
    found
}

// Back up the vault at `root` into `dir`.
fn back_up(root: &Path, dir: &Path, kind: Kind, now: DateTime<Local>) -> Result<Made, String> {
    let mut notes = read_notes(root)?;
    if !notes.unread.is_empty() {
        // Moved or replaced just as it was being read, most likely.
        std::thread::sleep(Duration::from_millis(200));
        notes = read_notes(root)?;
    }
    if notes.files.is_empty() {
        if notes.unread.is_empty() {
            return Ok(Made { file: String::new(), created: false, notes: 0, unread: Vec::new() });
        }
        return Err("The notes can't be read".to_string());
    }
    let digest = digest(&notes);
    let count = notes.files.len();
    if let Some((name, _, _)) = archives(dir).first() {
        if digest_of(&dir.join(name)).as_deref() == Some(digest.as_str()) {
            return Ok(Made { file: name.clone(), created: false, notes: count, unread: notes.unread });
        }
    }

    fs::create_dir_all(dir).map_err(err)?;
    let mut at = now;
    while dir.join(file_name(at, kind)).exists() {
        at += chrono::Duration::seconds(1);
    }
    let name = file_name(at, kind);
    let tmp = dir.join(format!("{name}{TMP_SUFFIX}"));
    let written = (|| -> Result<(), String> {
        let mut file = fs::File::create(&tmp).map_err(err)?;
        write_archive(&mut file, &notes, &digest).map_err(err)?;
        file.sync_all().map_err(err)?;
        drop(file);
        // It counts as a backup only if everything can be read back.
        let read = read_archive(&tmp)?;
        let same = read.len() == count && read.iter().zip(&notes.files).all(|(a, b)| a.0 == b.0 && a.1 == b.1);
        if !same {
            return Err("The backup didn't come out right".to_string());
        }
        fs::rename(&tmp, dir.join(&name)).map_err(err)
    })();
    if let Err(error) = written {
        let _ = fs::remove_file(&tmp);
        return Err(error);
    }
    Ok(Made { file: name, created: true, notes: count, unread: notes.unread })
}

// Delete what's old enough, and what a backup cut short left behind.
fn prune(dir: &Path, now: DateTime<Local>) {
    let oldest = (now - chrono::Duration::days(KEEP_DAYS)).timestamp_millis();
    for (name, at, kind) in archives(dir).into_iter().skip(1) {
        if kind != Kind::Manual && at < oldest {
            let _ = fs::remove_file(dir.join(name));
        }
    }
    for entry in fs::read_dir(dir).into_iter().flatten().flatten() {
        let name = entry.file_name().to_string_lossy().into_owned();
        if name.strip_suffix(TMP_SUFFIX).is_some_and(|name| parse_name(name).is_some()) {
            let _ = fs::remove_file(entry.path());
        }
    }
}

fn same_day(a: i64, b: DateTime<Local>) -> bool {
    Local.timestamp_millis_opt(a).earliest().is_some_and(|a| a.date_naive() == b.date_naive())
}

// ---- The config --------------------------------------------------------------------

fn config_path(app: &AppHandle) -> Result<PathBuf, String> {
    Ok(app.path().app_config_dir().map_err(err)?.join(CONFIG_FILE))
}

fn load(app: &AppHandle) -> Config {
    config_path(app)
        .ok()
        .and_then(|path| fs::read_to_string(path).ok())
        .and_then(|text| serde_json::from_str(&text).ok())
        .unwrap_or_default()
}

fn save(app: &AppHandle, config: &Config) -> Result<(), String> {
    let text = serde_json::to_string_pretty(config).map_err(err)?;
    vault::write_atomic(&config_path(app)?, text.as_bytes())
}

fn info(config: &Config) -> Info {
    Info {
        folder: config.folder.as_ref().map(|path| path.to_string_lossy().into_owned()),
        exists: config.folder.as_ref().is_some_and(|path| path.is_dir()),
        auto: config.auto,
        asked: config.asked,
        vaults: config.vaults.iter().map(|(id, v)| (id.clone(), VaultStatus { checked: v.checked, error: v.error.clone() })).collect(),
    }
}

fn vaults(app: &AppHandle) -> Vec<vault::Vault> {
    let state: State<'_, VaultState> = app.state();
    let registry = state.registry.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
    registry.vaults.clone()
}

// A vault's name as a folder's.
fn dir_name(name: &str) -> String {
    let clean: String = name.chars().map(|c| if c.is_control() || "<>:\"/\\|?*".contains(c) { '-' } else { c }).take(80).collect();
    let clean = clean.trim_matches(|c: char| c == '.' || c.is_whitespace()).to_string();
    let stem = clean.split('.').next().unwrap_or_default().trim().to_ascii_uppercase();
    let numbered = |prefix: &str| stem.strip_prefix(prefix).is_some_and(|n| n.len() == 1 && n.as_bytes()[0].is_ascii_digit());
    if clean.is_empty() {
        "Vault".to_string()
    } else if ["CON", "PRN", "AUX", "NUL"].contains(&stem.as_str()) || numbered("COM") || numbered("LPT") {
        // Names Windows keeps for itself.
        format!("{clean} vault")
    } else {
        clean
    }
}

impl Config {
    // The folder of a vault's backups, chosen the first time. By name, so that
    // a reinstalled Quicknote finds them again.
    fn dir_of(&mut self, id: &str, name: &str) -> Result<PathBuf, String> {
        let folder = self.folder.clone().ok_or("Choose a backup folder first")?;
        let wanted = dir_name(name);
        let taken = |config: &Config, dir: &str| config.vaults.iter().any(|(other, v)| other != id && v.dir.to_lowercase() == dir.to_lowercase());
        if self.vaults.get(id).map_or(true, |v| v.dir.is_empty()) {
            let dir = std::iter::once(wanted.clone()).chain((2..).map(|n| format!("{wanted} {n}"))).find(|dir| !taken(self, dir)).unwrap_or(wanted);
            self.vaults.entry(id.to_string()).or_default().dir = dir;
        }
        Ok(folder.join(&self.vaults[id].dir))
    }
}

// Backups inside a vault would be synced and listed as its files.
fn check_folder(folder: &Path, roots: &[PathBuf]) -> Result<(), String> {
    let inside = |root: &PathBuf| fs::canonicalize(root).is_ok_and(|root| folder.starts_with(root));
    if roots.iter().any(inside) {
        return Err("That folder is inside a vault. Choose one outside your notes.".to_string());
    }
    Ok(())
}

// Back up one vault and remember how it went.
fn run(app: &AppHandle, config: &mut Config, vault: &vault::Vault, kind: Kind) -> Result<Made, String> {
    let result = (|| -> Result<Made, String> {
        let dir = config.dir_of(&vault.id, &vault.name)?;
        // Never made here: it would hide that a drive isn't connected.
        let folder = config.folder.as_ref().filter(|folder| folder.is_dir()).ok_or("The backup folder isn’t there. Is its drive connected?")?;
        check_folder(&fs::canonicalize(folder).map_err(err)?, &vaults(app).iter().map(|v| PathBuf::from(&v.path)).collect::<Vec<_>>())?;
        let made = back_up(Path::new(&vault.path), &dir, kind, Local::now())?;
        if made.notes > 0 && made.unread.is_empty() {
            prune(&dir, Local::now());
        }
        Ok(made)
    })();
    let entry = config.vaults.entry(vault.id.clone()).or_default();
    match &result {
        Ok(made) => {
            // With something left out too: done for today, but said.
            entry.checked = Some(Local::now().timestamp_millis());
            entry.error = made.unread.first().map(|first| match made.unread.len() {
                1 => format!("“{first}” couldn’t be read, so it isn’t in the last backup"),
                n => format!("“{first}” and {} more couldn’t be read, so they aren’t in the last backup", n - 1),
            });
        }
        Err(error) => entry.error = Some(error.clone()),
    }
    save(app, config)?;
    result
}

// The daily backups that are due.
fn run_due(app: &AppHandle) {
    let _guard = lock();
    let mut config = load(app);
    if !config.auto || config.folder.is_none() {
        return;
    }
    let mut any = false;
    for vault in vaults(app) {
        let done = config.vaults.get(&vault.id).and_then(|v| v.checked).is_some_and(|at| same_day(at, Local::now()));
        if done || !Path::new(&vault.path).is_dir() {
            continue;
        }
        any = true;
        if let Err(error) = run(app, &mut config, &vault, Kind::Daily) {
            eprintln!("[Quicknote] Backing up “{}” failed: {error}", vault.name);
        }
    }
    if any {
        let _ = app.emit("quicknote://backups", info(&config));
    }
}

pub fn start_at_launch(app: &AppHandle) {
    let app = app.clone();
    std::thread::spawn(move || {
        std::thread::sleep(FIRST_LOOK);
        loop {
            run_due(&app);
            std::thread::sleep(LOOK_EVERY);
        }
    });
}

// ---- Commands ----------------------------------------------------------------------

async fn blocking<T: Send + 'static>(work: impl FnOnce() -> Result<T, String> + Send + 'static) -> Result<T, String> {
    tauri::async_runtime::spawn_blocking(work).await.map_err(err)?
}

fn find_vault(app: &AppHandle, id: &str) -> Result<vault::Vault, String> {
    vaults(app).into_iter().find(|vault| vault.id == id).ok_or_else(|| "Unknown vault".to_string())
}

// An archive of a vault, by the name backup_list gave.
fn archive_path(app: &AppHandle, id: &str, file: &str) -> Result<PathBuf, String> {
    parse_name(file).ok_or("Unknown backup")?;
    let vault = find_vault(app, id)?;
    Ok(load(app).dir_of(&vault.id, &vault.name)?.join(file))
}

#[tauri::command]
pub async fn backup_get(app: AppHandle) -> Result<Info, String> {
    blocking(move || Ok(info(&load(&app)))).await
}

// Ask for the folder. None if the user cancelled. The first one chosen turns
// daily backups on.
#[tauri::command]
pub async fn backup_pick_folder(app: AppHandle) -> Result<Option<Info>, String> {
    let (tx, rx) = std::sync::mpsc::channel();
    let mut dialog = app.dialog().file().set_title("Choose a folder for your backups");
    if let Some(window) = app.get_webview_window("main") {
        dialog = dialog.set_parent(&window);
    }
    dialog.pick_folder(move |folder| {
        let _ = tx.send(folder.and_then(|f| f.into_path().ok()));
    });
    blocking(move || {
        let Some(picked) = rx.recv().ok().flatten() else { return Ok(None) };
        let picked = fs::canonicalize(&picked).map_err(err)?;
        check_folder(&picked, &vaults(&app).iter().map(|v| PathBuf::from(&v.path)).collect::<Vec<_>>())?;
        let next = {
            let _guard = lock();
            let mut config = load(&app);
            config.auto = config.auto || config.folder.is_none();
            config.asked = true;
            if config.folder.as_ref() != Some(&picked) {
                // Nothing is backed up there yet.
                config.vaults.values_mut().for_each(|v| {
                    v.checked = None;
                    v.error = None;
                });
            }
            config.folder = Some(picked);
            save(&app, &config)?;
            info(&config)
        };
        let later = app.clone();
        std::thread::spawn(move || run_due(&later));
        Ok(Some(next))
    })
    .await
}

#[tauri::command]
pub async fn backup_update(app: AppHandle, auto: Option<bool>, asked: Option<bool>) -> Result<Info, String> {
    blocking(move || {
        let next = {
            let _guard = lock();
            let mut config = load(&app);
            config.auto = auto.unwrap_or(config.auto);
            config.asked = asked.unwrap_or(config.asked);
            save(&app, &config)?;
            info(&config)
        };
        if auto == Some(true) {
            let later = app.clone();
            std::thread::spawn(move || run_due(&later));
        }
        Ok(next)
    })
    .await
}

#[tauri::command]
pub async fn backup_run(app: AppHandle, id: String, kind: Kind) -> Result<Made, String> {
    blocking(move || {
        let vault = find_vault(&app, &id)?;
        let _guard = lock();
        run(&app, &mut load(&app), &vault, kind)
    })
    .await
}

#[tauri::command]
pub async fn backup_list(app: AppHandle, id: String) -> Result<Vec<Backup>, String> {
    blocking(move || {
        let vault = find_vault(&app, &id)?;
        let mut config = load(&app);
        if config.folder.is_none() {
            return Ok(Vec::new());
        }
        let dir = config.dir_of(&vault.id, &vault.name)?;
        Ok(archives(&dir)
            .into_iter()
            .map(|(file, at, kind)| {
                let path = dir.join(&file);
                Backup { at, kind, size: fs::metadata(&path).map(|m| m.len()).unwrap_or(0), notes: open_archive(&path).ok().map(|archive| archive.len()), file }
            })
            .collect())
    })
    .await
}

// The notes in a backup, with their text.
#[tauri::command]
pub async fn backup_open(app: AppHandle, id: String, file: String) -> Result<Vec<SavedNote>, String> {
    blocking(move || {
        let notes = read_archive(&archive_path(&app, &id, &file)?)?;
        Ok(notes.into_iter().map(|(path, bytes)| SavedNote { path, text: String::from_utf8_lossy(&bytes).into_owned() }).collect())
    })
    .await
}

#[tauri::command]
pub async fn backup_reveal(app: AppHandle) -> Result<(), String> {
    let folder = load(&app).folder.filter(|folder| folder.is_dir()).ok_or("The backup folder isn’t there. Is its drive connected?")?;
    app.opener().open_path(folder.to_string_lossy(), None::<&str>).map_err(err)
}

#[cfg(test)]
mod tests {
    use super::*;

    struct Dir(PathBuf);
    impl Dir {
        fn new(name: &str) -> Dir {
            let path = std::env::temp_dir().join(format!("qn-backup-{name}-{}-{}", std::process::id(), vault::now_millis()));
            fs::create_dir_all(&path).unwrap();
            Dir(fs::canonicalize(path).unwrap())
        }
        fn write(&self, path: &str, text: &str) {
            let file = self.0.join(path);
            fs::create_dir_all(file.parent().unwrap()).unwrap();
            fs::write(file, text).unwrap();
        }
    }
    impl Drop for Dir {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    fn at(text: &str) -> DateTime<Local> {
        Local.from_local_datetime(&NaiveDateTime::parse_from_str(text, STAMP).unwrap()).unwrap()
    }

    #[test]
    fn a_backup_holds_every_note_and_nothing_else() {
        let (vault, out) = (Dir::new("all-vault"), Dir::new("all-out"));
        vault.write("Plan.md", "the plan");
        vault.write("Projects/Ünï – code.MD", "deep\n");
        vault.write("Empty.md", "");
        vault.write("attachments/a.png", "not a note");
        vault.write(".trash/1/Old.md", "deleted");
        let made = back_up(&vault.0, &out.0, Kind::Manual, at("2026-12-31 14-05-12")).unwrap();
        assert!(made.created && made.unread.is_empty());
        assert_eq!((made.file.as_str(), made.notes), ("2026-12-31 14-05-12 (manual).zip", 3));
        let read = read_archive(&out.0.join(&made.file)).unwrap();
        let expected = [("Empty.md", ""), ("Plan.md", "the plan"), ("Projects/Ünï – code.MD", "deep\n")];
        assert_eq!(read, expected.map(|(p, t)| (p.to_string(), t.as_bytes().to_vec())));
        assert_eq!(fs::read_dir(&out.0).unwrap().count(), 1); // no temporary file
    }

    #[test]
    fn nothing_new_makes_no_backup() {
        let (vault, out) = (Dir::new("same-vault"), Dir::new("same-out"));
        assert!(!back_up(&vault.0, &out.0, Kind::Daily, at("2026-12-01 09-00-00")).unwrap().created); // no notes yet
        vault.write("a.md", "one");
        assert!(back_up(&vault.0, &out.0, Kind::Daily, at("2026-12-01 09-00-00")).unwrap().created);
        let again = back_up(&vault.0, &out.0, Kind::Daily, at("2026-12-02 09-00-00")).unwrap();
        assert!(!again.created);
        assert_eq!(again.file, "2026-12-01 09-00-00 (daily).zip");
        vault.write("a.md", "two");
        assert!(back_up(&vault.0, &out.0, Kind::Daily, at("2026-12-03 09-00-00")).unwrap().created);
        // The same second twice.
        vault.write("a.md", "three");
        assert_eq!(back_up(&vault.0, &out.0, Kind::Daily, at("2026-12-03 09-00-00")).unwrap().file, "2026-12-03 09-00-01 (daily).zip");
        // A damaged newest one doesn't count as a backup.
        fs::write(out.0.join("2026-12-03 09-00-01 (daily).zip"), "junk").unwrap();
        assert!(back_up(&vault.0, &out.0, Kind::Daily, at("2026-12-04 09-00-00")).unwrap().created);
    }

    #[test]
    fn old_daily_backups_go_and_the_rest_stay() {
        let out = Dir::new("prune");
        let old = ["2026-10-01 09-00-00 (daily).zip", "2026-10-02 09-00-00 (before restore).zip", "2026-12-01 08-00-00 (manual).zip.qn-tmp"];
        let kept = ["2026-10-01 10-00-00 (manual).zip", "2026-12-02 09-00-00 (daily).zip", "2026-10-01 09-00-00 (daily) (1).zip", "holiday.zip", "notes.md.qn-tmp"];
        for name in old.iter().chain(&kept) {
            out.write(name, "x");
        }
        prune(&out.0, at("2026-12-31 12-00-00"));
        for name in old {
            assert!(!out.0.join(name).exists(), "{name}");
        }
        for name in kept {
            assert!(out.0.join(name).exists(), "{name}");
        }
        // The newest stays, however old.
        prune(&out.0, at("2028-01-01 12-00-00"));
        assert!(out.0.join("2026-12-02 09-00-00 (daily).zip").exists());
    }

    #[test]
    fn only_names_of_its_own_are_backups() {
        let now = at("2026-02-03 04-05-06");
        for kind in [Kind::Daily, Kind::Manual, Kind::Restore] {
            assert_eq!(parse_name(&file_name(now, kind)), Some((now.timestamp_millis(), kind)));
        }
        for name in ["../2026-02-03 04-05-06 (daily).zip", "2026-02-03 04-05-06 (daily).zip/..", "2026-2-3 4-5-6 (daily).zip", "2026-02-03 04-05-06 (other).zip", "a (daily).zip", ""] {
            assert_eq!(parse_name(name), None, "{name}");
        }
        assert!(same_day(at("2026-02-03 00-00-01").timestamp_millis(), at("2026-02-03 23-59-59")));
        assert!(!same_day(at("2026-02-03 23-59-59").timestamp_millis(), at("2026-02-04 00-00-01")));
    }

    #[test]
    fn a_vault_keeps_its_folder() {
        let mut config = Config { folder: Some("/b".into()), ..Config::default() };
        assert_eq!(config.dir_of("v1", "Work: 2026").unwrap(), Path::new("/b/Work- 2026"));
        assert_eq!(config.dir_of("v1", "Renamed").unwrap(), Path::new("/b/Work- 2026"));
        assert_eq!(config.dir_of("v2", "work- 2026").unwrap(), Path::new("/b/work- 2026 2"));
        assert_eq!(config.dir_of("v3", " .. ").unwrap(), Path::new("/b/Vault"));
        assert_eq!(config.dir_of("v4", "../up").unwrap(), Path::new("/b/-up"));
        assert_eq!(dir_name("con"), "con vault");
        assert!(Config::default().dir_of("v1", "x").is_err());
    }

    #[test]
    fn backups_stay_out_of_vaults() {
        let vault = Dir::new("inside");
        vault.write("sub/a.md", "");
        let roots = [vault.0.clone()];
        assert!(check_folder(&vault.0, &roots).is_err());
        assert!(check_folder(&vault.0.join("sub"), &roots).is_err());
        assert!(check_folder(vault.0.parent().unwrap(), &roots).is_ok());
    }

    // A file named by bytes only, or one without permission: said, not skipped.
    #[cfg(unix)]
    #[test]
    fn notes_that_cannot_be_read_are_reported() {
        use std::os::unix::fs::{symlink, PermissionsExt};
        let (vault, out) = (Dir::new("unread-vault"), Dir::new("unread-out"));
        vault.write("ok.md", "fine");
        vault.write("locked.md", "secret");
        symlink("/nowhere", vault.0.join("gone.md")).unwrap(); // not a regular file: left out, like everywhere
        fs::set_permissions(vault.0.join("locked.md"), fs::Permissions::from_mode(0o000)).unwrap();
        if fs::read(vault.0.join("locked.md")).is_ok() {
            return; // root reads anything
        }
        let made = back_up(&vault.0, &out.0, Kind::Daily, at("2026-12-01 09-00-00")).unwrap();
        assert_eq!((made.created, made.notes, made.unread), (true, 1, vec!["locked.md".to_string()]));
    }
}
