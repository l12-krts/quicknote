// Vaults: folders the user picked to keep their notes in. The registry (which
// vaults exist and where) lives in the app's config folder and only Rust
// writes it: a folder becomes a vault only through a native folder dialog the
// user answered (or the default location they accepted). Every file command
// takes a vault id and a path relative to that vault, and refuses anything
// that would leave it (absolute paths, `..`, symlinks pointing outside).
use serde::{Deserialize, Serialize};
use std::fs;
use std::io::Write;
use std::path::{Component, Path, PathBuf};
use std::sync::Mutex;
use std::time::{SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, Manager, State};
use tauri_plugin_dialog::DialogExt;
use tauri_plugin_opener::OpenerExt;

const REGISTRY_FILE: &str = "vaults.json";
// Deleted notes and attachments are moved here (inside the vault) instead of
// being destroyed, so a delete can always be undone by hand.
pub const TRASH_DIR: &str = ".trash";
const TMP_SUFFIX: &str = ".qn-tmp";

#[derive(Clone, Serialize, Deserialize)]
pub struct Vault {
    pub id: String,
    pub name: String,
    pub path: String,
}

#[derive(Clone, Default, Serialize, Deserialize)]
pub struct Registry {
    pub vaults: Vec<Vault>,
    pub last: Option<String>,
}

#[derive(Default)]
pub struct VaultState {
    pub registry: Mutex<Registry>,
    // The folder the user picked last; `vault_add` / `vault_relocate` use it,
    // so the webview can never register a path the user didn't choose.
    pub picked: Mutex<Option<PathBuf>>,
}

#[derive(Serialize)]
pub struct Entry {
    pub(crate) path: String,
    pub(crate) dir: bool,
    pub(crate) size: u64,
    pub(crate) mtime: u64,
    // It's there, but can't be looked at (no permission, a failing drive):
    // sync must not take it, or what's in it, for deleted.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub(crate) unreadable: bool,
}

#[derive(Serialize)]
pub struct VaultInfo {
    #[serde(flatten)]
    vault: Vault,
    exists: bool,
}

#[derive(Serialize)]
pub struct RegistryInfo {
    vaults: Vec<VaultInfo>,
    last: Option<String>,
    default_path: Option<String>,
}

fn err<E: ToString>(error: E) -> String {
    error.to_string()
}

pub(crate) fn now_millis() -> u128 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or(0)
}

fn registry_path(app: &AppHandle) -> Result<PathBuf, String> {
    Ok(app.path().app_config_dir().map_err(err)?.join(REGISTRY_FILE))
}

pub fn load_registry(app: &AppHandle) -> Registry {
    registry_path(app)
        .ok()
        .and_then(|path| fs::read_to_string(path).ok())
        .and_then(|text| serde_json::from_str(&text).ok())
        .unwrap_or_default()
}

fn save_registry(app: &AppHandle, registry: &Registry) -> Result<(), String> {
    let path = registry_path(app)?;
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(err)?;
    }
    let text = serde_json::to_string_pretty(registry).map_err(err)?;
    write_atomic(&path, text.as_bytes())
}

// Lets the webview load files of this vault through the asset protocol
// (images, video, PDFs in notes). Nothing outside a vault is ever allowed.
pub fn allow_assets(app: &AppHandle, path: &Path) {
    let _ = app.asset_protocol_scope().allow_directory(path, true);
}

fn default_vault_path(app: &AppHandle) -> Option<PathBuf> {
    app.path()
        .document_dir()
        .or_else(|_| app.path().home_dir())
        .ok()
        .map(|dir| dir.join("Quicknote"))
}

fn vault_root(state: &State<'_, VaultState>, id: &str) -> Result<PathBuf, String> {
    let registry = state.registry.lock().map_err(err)?;
    registry
        .vaults
        .iter()
        .find(|vault| vault.id == id)
        .map(|vault| PathBuf::from(&vault.path))
        .ok_or_else(|| "Unknown vault".to_string())
}

// `rel` inside `root`, by name: only plain segments (no root, drive, `.` or
// `..`). Forward or back slashes both separate.
pub fn join_relative(root: &Path, rel: &str) -> Result<PathBuf, String> {
    let rel = rel.replace('\\', "/");
    let mut out = root.to_path_buf();
    let mut any = false;
    for part in rel.split('/') {
        if part.is_empty() {
            continue;
        }
        let mut components = Path::new(part).components();
        match (components.next(), components.next()) {
            (Some(Component::Normal(name)), None) => {
                out.push(name);
                any = true;
            }
            _ => return Err(format!("Invalid path: {rel}")),
        }
    }
    if !any {
        return Err("Empty path".to_string());
    }
    Ok(out)
}

// `rel` inside `root`, checked on disk too: its nearest existing ancestor must
// resolve (symlinks followed) to somewhere inside the vault.
pub(crate) fn resolve(root: &Path, rel: &str) -> Result<PathBuf, String> {
    let target = join_relative(root, rel)?;
    let canonical_root = fs::canonicalize(root).map_err(|_| "The vault folder is missing".to_string())?;
    let mut probe = target.as_path();
    loop {
        if probe.exists() {
            let canonical = fs::canonicalize(probe).map_err(err)?;
            if !canonical.starts_with(&canonical_root) {
                return Err("Path leaves the vault".to_string());
            }
            break;
        }
        match probe.parent() {
            Some(parent) => probe = parent,
            None => break,
        }
    }
    Ok(target)
}

pub(crate) fn rel_string(root: &Path, path: &Path) -> String {
    path.strip_prefix(root)
        .map(|rel| {
            rel.components()
                .map(|c| c.as_os_str().to_string_lossy().into_owned())
                .collect::<Vec<_>>()
                .join("/")
        })
        .unwrap_or_default()
}

// Replace `path` atomically: write a temp file beside it and rename it over,
// so a crash mid-write leaves the previous version intact.
// Replace a file in one step. The content is on the disk before the rename:
// after a power cut there's the old file or the new one, never an empty one
// (which sync would pass on as an edit).
pub fn write_atomic(path: &Path, bytes: &[u8]) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(err)?;
    }
    let mut tmp = path.as_os_str().to_owned();
    tmp.push(TMP_SUFFIX);
    let tmp = PathBuf::from(tmp);
    let written = fs::File::create(&tmp).and_then(|mut file| {
        file.write_all(bytes)?;
        file.sync_all()
    });
    if let Err(error) = written {
        let _ = fs::remove_file(&tmp);
        return Err(err(error));
    }
    if let Err(error) = fs::rename(&tmp, path) {
        // A file locked by another program can refuse the rename; write in place.
        let _ = fs::remove_file(&tmp);
        fs::write(path, bytes).map_err(|_| err(error))?;
    }
    Ok(())
}

// `path`, or `name 1.ext`, `name 2.ext`, … — the first that doesn't exist.
pub fn unique_path(path: &Path) -> PathBuf {
    if !path.exists() {
        return path.to_path_buf();
    }
    let stem = path.file_stem().map(|s| s.to_string_lossy().into_owned()).unwrap_or_default();
    let ext = path.extension().map(|s| format!(".{}", s.to_string_lossy())).unwrap_or_default();
    let parent = path.parent().map(Path::to_path_buf).unwrap_or_default();
    (1..)
        .map(|n| parent.join(format!("{stem} {n}{ext}")))
        .find(|candidate| !candidate.exists())
        .unwrap()
}

pub(crate) fn mtime_of(meta: &fs::Metadata) -> u64 {
    meta.modified()
        .ok()
        .and_then(|time| time.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

pub(crate) fn is_skipped(name: &str) -> bool {
    name.starts_with('.') || name == "node_modules" || name.ends_with(TMP_SUFFIX)
}

pub(crate) fn scan_dir(root: &Path, dir: &Path, depth: usize, out: &mut Vec<Entry>) {
    if depth > 32 {
        return;
    }
    let unreadable = |path: &Path, dir: bool| Entry { path: rel_string(root, path), dir, size: 0, mtime: 0, unreadable: true };
    let Ok(entries) = fs::read_dir(dir) else {
        out.push(unreadable(dir, true));
        return;
    };
    for entry in entries {
        let Ok(entry) = entry else {
            // The listing broke off: anything in here may be missing from it.
            out.push(unreadable(dir, true));
            continue;
        };
        let name = entry.file_name().to_string_lossy().into_owned();
        if is_skipped(&name) {
            continue;
        }
        // symlink_metadata: a symlinked folder is not followed (it could loop,
        // or lead out of the vault).
        let path = entry.path();
        let meta = match path.symlink_metadata() {
            Ok(meta) => meta,
            // Deleted just now.
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => continue,
            Err(_) => {
                out.push(unreadable(&path, false));
                continue;
            }
        };
        if meta.is_dir() {
            out.push(Entry { path: rel_string(root, &path), dir: true, size: 0, mtime: mtime_of(&meta), unreadable: false });
            scan_dir(root, &path, depth + 1, out);
        } else if meta.is_file() {
            out.push(Entry { path: rel_string(root, &path), dir: false, size: meta.len(), mtime: mtime_of(&meta), unreadable: false });
        }
    }
}

// ---- Registry commands -------------------------------------------------------

#[tauri::command]
pub fn vaults_list(app: AppHandle, state: State<'_, VaultState>) -> Result<RegistryInfo, String> {
    let registry = state.registry.lock().map_err(err)?.clone();
    Ok(RegistryInfo {
        vaults: registry
            .vaults
            .into_iter()
            .map(|vault| {
                let exists = Path::new(&vault.path).is_dir();
                VaultInfo { vault, exists }
            })
            .collect(),
        last: registry.last,
        default_path: default_vault_path(&app).map(|p| p.to_string_lossy().into_owned()),
    })
}

// Ask the user for a folder. Returns its path (for display) or None if they
// cancelled; remembered for the next vault_add / vault_relocate.
#[tauri::command]
pub async fn vault_pick_folder(app: AppHandle, state: State<'_, VaultState>) -> Result<Option<String>, String> {
    let (tx, rx) = std::sync::mpsc::channel();
    let mut dialog = app.dialog().file().set_title("Choose a folder for your notes");
    if let Some(window) = app.get_webview_window("main") {
        dialog = dialog.set_parent(&window);
    }
    dialog.pick_folder(move |folder| {
        let _ = tx.send(folder.and_then(|f| f.into_path().ok()));
    });
    let picked = tauri::async_runtime::spawn_blocking(move || rx.recv().ok().flatten())
        .await
        .map_err(err)?;
    *state.picked.lock().map_err(err)? = picked.clone();
    Ok(picked.map(|p| p.to_string_lossy().into_owned()))
}

fn add_vault(app: &AppHandle, state: &State<'_, VaultState>, name: String, path: PathBuf) -> Result<Vault, String> {
    fs::create_dir_all(&path).map_err(err)?;
    let path = fs::canonicalize(&path).map_err(err)?;
    let path_text = path.to_string_lossy().into_owned();
    let mut registry = state.registry.lock().map_err(err)?;
    if let Some(existing) = registry.vaults.iter().find(|v| Path::new(&v.path) == path) {
        let existing = existing.clone();
        registry.last = Some(existing.id.clone());
        save_registry(app, &registry)?;
        return Ok(existing);
    }
    let name = name.trim();
    let name = if name.is_empty() {
        path.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_else(|| "Notes".into())
    } else {
        name.to_string()
    };
    let vault = Vault { id: format!("v{:x}", now_millis()), name, path: path_text };
    registry.vaults.push(vault.clone());
    registry.last = Some(vault.id.clone());
    save_registry(app, &registry)?;
    allow_assets(app, &path);
    Ok(vault)
}

// Register the folder picked last (or, with `use_default`, Documents/Quicknote)
// as a vault and make it the current one.
#[tauri::command]
pub fn vault_add(app: AppHandle, state: State<'_, VaultState>, name: String, use_default: bool) -> Result<Vault, String> {
    let path = if use_default {
        default_vault_path(&app).ok_or("No documents folder")?
    } else {
        state.picked.lock().map_err(err)?.take().ok_or("No folder picked")?
    };
    add_vault(&app, &state, name, path)
}

// Point a vault whose folder went missing at the folder picked last.
#[tauri::command]
pub fn vault_relocate(app: AppHandle, state: State<'_, VaultState>, id: String) -> Result<Vault, String> {
    let path = state.picked.lock().map_err(err)?.take().ok_or("No folder picked")?;
    let path = fs::canonicalize(&path).map_err(err)?;
    let mut registry = state.registry.lock().map_err(err)?;
    let vault = registry.vaults.iter_mut().find(|v| v.id == id).ok_or("Unknown vault")?;
    vault.path = path.to_string_lossy().into_owned();
    let updated = vault.clone();
    save_registry(&app, &registry)?;
    allow_assets(&app, &path);
    Ok(updated)
}

// Forget a vault. Its folder and notes stay where they are.
#[tauri::command]
pub fn vault_remove(app: AppHandle, state: State<'_, VaultState>, id: String) -> Result<(), String> {
    let mut registry = state.registry.lock().map_err(err)?;
    registry.vaults.retain(|v| v.id != id);
    if registry.last.as_deref() == Some(id.as_str()) {
        registry.last = registry.vaults.first().map(|v| v.id.clone());
    }
    save_registry(&app, &registry)
}

#[tauri::command]
pub fn vault_rename(app: AppHandle, state: State<'_, VaultState>, id: String, name: String) -> Result<(), String> {
    let mut registry = state.registry.lock().map_err(err)?;
    let vault = registry.vaults.iter_mut().find(|v| v.id == id).ok_or("Unknown vault")?;
    let name = name.trim();
    if !name.is_empty() {
        vault.name = name.to_string();
    }
    save_registry(&app, &registry)
}

#[tauri::command]
pub fn vault_set_last(app: AppHandle, state: State<'_, VaultState>, id: String) -> Result<(), String> {
    let mut registry = state.registry.lock().map_err(err)?;
    if registry.vaults.iter().any(|v| v.id == id) {
        registry.last = Some(id);
        save_registry(&app, &registry)?;
    }
    Ok(())
}

// ---- File commands -------------------------------------------------------------

// Every folder and file of the vault (hidden ones, `.trash` included, left out).
#[tauri::command]
pub async fn vault_scan(state: State<'_, VaultState>, id: String) -> Result<Vec<Entry>, String> {
    let root = vault_root(&state, &id)?;
    if !root.is_dir() {
        return Err("The vault folder is missing".to_string());
    }
    tauri::async_runtime::spawn_blocking(move || {
        let mut out = Vec::new();
        // Like a missing folder: no listing at all, rather than an empty one.
        fs::read_dir(&root).map_err(|error| format!("The vault folder can't be read: {error}"))?;
        scan_dir(&root, &root, 0, &mut out);
        Ok(out)
    })
    .await
    .map_err(err)?
}

#[tauri::command]
pub async fn vault_read_text(state: State<'_, VaultState>, id: String, path: String) -> Result<String, String> {
    let file = resolve(&vault_root(&state, &id)?, &path)?;
    let bytes = fs::read(&file).map_err(err)?;
    Ok(String::from_utf8_lossy(&bytes).into_owned())
}

#[tauri::command]
pub async fn vault_write_text(state: State<'_, VaultState>, id: String, path: String, text: String) -> Result<u64, String> {
    let file = resolve(&vault_root(&state, &id)?, &path)?;
    if file.is_dir() {
        return Err("A folder has that name".to_string());
    }
    // Never in the middle of a sync write's check-then-write (sync.rs).
    let _guard = crate::sync::write_lock();
    write_atomic(&file, text.as_bytes())?;
    Ok(fs::metadata(&file).map(|m| mtime_of(&m)).unwrap_or(0))
}

pub(crate) fn percent_decode(value: &str) -> String {
    let bytes = value.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            let hex = std::str::from_utf8(&bytes[i + 1..i + 3]).unwrap_or("");
            if let Ok(byte) = u8::from_str_radix(hex, 16) {
                out.push(byte);
                i += 3;
                continue;
            }
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

// Write an attachment: the raw request body, at the header `x-path`
// (URI-encoded) in vault `x-vault`. Never replaces a file: a taken name gets a
// number. Returns the path it was written to.
#[tauri::command]
pub async fn vault_write_bytes(state: State<'_, VaultState>, request: tauri::ipc::Request<'_>) -> Result<String, String> {
    let tauri::ipc::InvokeBody::Raw(data) = request.body() else {
        return Err("Expected raw bytes".to_string());
    };
    let header = |name: &str| {
        request
            .headers()
            .get(name)
            .and_then(|value| value.to_str().ok())
            .map(percent_decode)
            .ok_or_else(|| format!("Missing header {name}"))
    };
    let root = vault_root(&state, &header("x-vault")?)?;
    let file = unique_path(&resolve(&root, &header("x-path")?)?);
    if let Some(parent) = file.parent() {
        fs::create_dir_all(parent).map_err(err)?;
    }
    fs::write(&file, data).map_err(err)?;
    Ok(rel_string(&root, &file))
}

#[tauri::command]
pub async fn vault_mkdir(state: State<'_, VaultState>, id: String, path: String) -> Result<(), String> {
    let dir = resolve(&vault_root(&state, &id)?, &path)?;
    fs::create_dir_all(dir).map_err(err)
}

#[tauri::command]
pub async fn vault_exists(state: State<'_, VaultState>, id: String, path: String) -> Result<bool, String> {
    let target = resolve(&vault_root(&state, &id)?, &path)?;
    Ok(target.exists())
}

// `a` and `b` are one file (`a.md` and `A.md` on a file system that ignores
// case). Where case counts (Linux) they can be two, and a rename from one to
// the other would replace it.
#[cfg(unix)]
pub(crate) fn same_file(a: &Path, b: &Path) -> bool {
    use std::os::unix::fs::MetadataExt;
    match (fs::metadata(a), fs::metadata(b)) {
        (Ok(a), Ok(b)) => a.dev() == b.dev() && a.ino() == b.ino(),
        _ => false,
    }
}

// Windows ignores case (std can't compare file ids there yet).
#[cfg(not(unix))]
pub(crate) fn same_file(_: &Path, _: &Path) -> bool {
    true
}

// Move or rename a file or folder inside `root`. Refuses to replace anything,
// except a change of letter case only (same file on Windows / macOS).
pub(crate) fn move_within(root: &Path, from: &str, to: &str) -> Result<(), String> {
    let source = resolve(root, from)?;
    let target = resolve(root, to)?;
    if !source.exists() {
        return Err("Nothing to move".to_string());
    }
    let case_only = from.to_lowercase() == to.to_lowercase();
    if target.exists() && !(case_only && same_file(&source, &target)) {
        return Err("Something with that name already exists".to_string());
    }
    if source.is_dir() && target.starts_with(&source) && !case_only {
        return Err("A folder can't move into itself".to_string());
    }
    if let Some(parent) = target.parent() {
        fs::create_dir_all(parent).map_err(err)?;
    }
    fs::rename(&source, &target).map_err(err)
}

// Move a file or folder of `root` into its .trash (keeping its path under a
// time-stamped folder). Returns where it went ("" if there was nothing).
pub(crate) fn trash_within(root: &Path, path: &str) -> Result<String, String> {
    let source = resolve(root, path)?;
    if !source.exists() {
        return Ok(String::new());
    }
    let trash_rel = format!("{TRASH_DIR}/{}/{}", now_millis(), path.replace('\\', "/"));
    let target = unique_path(&join_relative(root, &trash_rel)?);
    if let Some(parent) = target.parent() {
        fs::create_dir_all(parent).map_err(err)?;
    }
    fs::rename(&source, &target).map_err(err)?;
    Ok(rel_string(root, &target))
}

#[tauri::command]
pub async fn vault_move(state: State<'_, VaultState>, id: String, from: String, to: String) -> Result<(), String> {
    let root = vault_root(&state, &id)?;
    let _guard = crate::sync::write_lock();
    move_within(&root, &from, &to)
}

// To the vault's .trash. Returns where it went, for an undo.
#[tauri::command]
pub async fn vault_trash(state: State<'_, VaultState>, id: String, path: String) -> Result<String, String> {
    let root = vault_root(&state, &id)?;
    let _guard = crate::sync::write_lock();
    trash_within(&root, &path)
}

// Put something from .trash back at `to` (fails if that's taken now).
#[tauri::command]
pub async fn vault_restore(state: State<'_, VaultState>, id: String, from: String, to: String) -> Result<(), String> {
    if !from.replace('\\', "/").starts_with(&format!("{TRASH_DIR}/")) {
        return Err("Only trashed items can be restored".to_string());
    }
    let root = vault_root(&state, &id)?;
    let source = join_relative(&root, &from)?;
    let target = resolve(&root, &to)?;
    let _guard = crate::sync::write_lock();
    if target.exists() {
        return Err("Something with that name already exists".to_string());
    }
    if let Some(parent) = target.parent() {
        fs::create_dir_all(parent).map_err(err)?;
    }
    fs::rename(source, target).map_err(err)
}

// The vault's folder as an absolute path, for building asset URLs.
#[tauri::command]
pub fn vault_root_path(state: State<'_, VaultState>, id: String) -> Result<String, String> {
    Ok(vault_root(&state, &id)?.to_string_lossy().into_owned())
}

// Attachment types handed to their default app. Anything else (programs,
// scripts, shortcuts, unknown types) is only shown in its folder: a file
// copied into the vault has lost its Mark-of-the-Web, so nothing would warn
// before it ran. This list alone decides; the frontend just asks.
const OPENABLE_EXTENSIONS: &[&str] = &[
    "pdf", "png", "jpg", "jpeg", "gif", "webp", "svg", "bmp", "avif", "ico", "mp3", "wav", "flac",
    "ogg", "m4a", "aac", "mp4", "webm", "mov", "m4v", "ogv", "mkv", "avi", "txt", "md", "csv",
    "json", "log", "docx", "xlsx", "pptx", "odt", "ods", "odp", "odf",
];

pub fn is_openable(path: &Path) -> bool {
    path.is_file()
        && path
            .extension()
            .and_then(|extension| extension.to_str())
            .is_some_and(|extension| OPENABLE_EXTENSIONS.contains(&extension.to_ascii_lowercase().as_str()))
}

// Open a vault file with its default app when its type is safe to open, else
// show it in its folder. Returns "opened" or "revealed".
#[tauri::command]
pub async fn vault_open(app: AppHandle, state: State<'_, VaultState>, id: String, path: String) -> Result<&'static str, String> {
    let file = resolve(&vault_root(&state, &id)?, &path)?;
    if is_openable(&file) {
        app.opener()
            .open_path(file.to_string_lossy().into_owned(), None::<&str>)
            .map_err(err)?;
        Ok("opened")
    } else {
        app.opener().reveal_item_in_dir(&file).map_err(err)?;
        Ok("revealed")
    }
}

// Show a vault file or folder in the file manager (the vault itself for "").
#[tauri::command]
pub async fn vault_reveal(app: AppHandle, state: State<'_, VaultState>, id: String, path: String) -> Result<(), String> {
    let root = vault_root(&state, &id)?;
    if path.trim().is_empty() {
        return app
            .opener()
            .open_path(root.to_string_lossy().into_owned(), None::<&str>)
            .map_err(err);
    }
    let target = resolve(&root, &path)?;
    app.opener().reveal_item_in_dir(&target).map_err(err)
}

// Pick files from anywhere and copy them into the vault's `dir`. Returns the
// vault paths they were copied to (taken names get a number).
#[tauri::command]
pub async fn vault_import_files(app: AppHandle, state: State<'_, VaultState>, id: String, dir: String) -> Result<Vec<String>, String> {
    let root = vault_root(&state, &id)?;
    let (tx, rx) = std::sync::mpsc::channel();
    let mut dialog = app.dialog().file().set_title("Attach files");
    if let Some(window) = app.get_webview_window("main") {
        dialog = dialog.set_parent(&window);
    }
    dialog.pick_files(move |files| {
        let paths: Vec<PathBuf> = files
            .unwrap_or_default()
            .into_iter()
            .filter_map(|f| f.into_path().ok())
            .collect();
        let _ = tx.send(paths);
    });
    let picked = tauri::async_runtime::spawn_blocking(move || rx.recv().unwrap_or_default())
        .await
        .map_err(err)?;
    let target_dir = resolve(&root, &dir)?;
    fs::create_dir_all(&target_dir).map_err(err)?;
    let mut out = Vec::new();
    for source in picked {
        let Some(name) = source.file_name() else { continue };
        let target = unique_path(&target_dir.join(name));
        fs::copy(&source, &target).map_err(err)?;
        out.push(rel_string(&root, &target));
    }
    Ok(out)
}

pub const ICON_EXTENSIONS: &[&str] = &["png", "jpg", "jpeg", "webp", "gif", "svg", "ico"];

// Pick an image to be the vault's icon. It's copied into the vault's root as
// `vault-icon.<ext>` (replacing an earlier one), so the icon travels with
// the vault. Returns that path, or None if nothing was picked.
#[tauri::command]
pub async fn vault_pick_icon(app: AppHandle, state: State<'_, VaultState>, id: String) -> Result<Option<String>, String> {
    let root = vault_root(&state, &id)?;
    let (tx, rx) = std::sync::mpsc::channel();
    let mut dialog = app
        .dialog()
        .file()
        .set_title("Choose a vault icon")
        .add_filter("Images", ICON_EXTENSIONS);
    if let Some(window) = app.get_webview_window("main") {
        dialog = dialog.set_parent(&window);
    }
    dialog.pick_file(move |file| {
        let _ = tx.send(file.and_then(|f| f.into_path().ok()));
    });
    let picked = tauri::async_runtime::spawn_blocking(move || rx.recv().ok().flatten())
        .await
        .map_err(err)?;
    let Some(source) = picked else { return Ok(None) };
    let extension = source
        .extension()
        .and_then(|e| e.to_str())
        .map(|e| e.to_ascii_lowercase())
        .filter(|e| ICON_EXTENSIONS.contains(&e.as_str()))
        .ok_or_else(|| "That file isn't an image".to_string())?;
    for old in ICON_EXTENSIONS {
        let _ = fs::remove_file(root.join(format!("vault-icon.{old}")));
    }
    let target = root.join(format!("vault-icon.{extension}"));
    fs::copy(&source, &target).map_err(err)?;
    Ok(Some(rel_string(&root, &target)))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn join_relative_accepts_plain_segments() {
        let root = Path::new("/vault");
        assert_eq!(join_relative(root, "a/b.md").unwrap(), PathBuf::from("/vault/a/b.md"));
        assert_eq!(join_relative(root, "a\\b.md").unwrap(), PathBuf::from("/vault/a/b.md"));
        assert_eq!(join_relative(root, "/a//b.md").unwrap(), PathBuf::from("/vault/a/b.md"));
    }

    #[test]
    fn join_relative_refuses_escapes() {
        let root = Path::new("/vault");
        assert!(join_relative(root, "../etc/passwd").is_err());
        assert!(join_relative(root, "a/../../b").is_err());
        assert!(join_relative(root, ".").is_err());
        assert!(join_relative(root, "").is_err());
        assert!(join_relative(root, "a/./b").is_err());
    }

    #[test]
    fn resolve_refuses_symlink_escape() {
        let base = std::env::temp_dir().join(format!("qn-test-{}", now_millis()));
        let root = base.join("vault");
        let outside = base.join("outside");
        fs::create_dir_all(&root).unwrap();
        fs::create_dir_all(&outside).unwrap();
        #[cfg(unix)]
        {
            std::os::unix::fs::symlink(&outside, root.join("link")).unwrap();
            assert!(resolve(&root, "link/x.md").is_err());
        }
        assert!(resolve(&root, "inside/x.md").is_ok());
        fs::remove_dir_all(&base).unwrap();
    }

    // A folder that can't be opened is reported, not left out.
    #[cfg(unix)]
    #[test]
    fn scan_tells_unreadable_folders() {
        use std::os::unix::fs::PermissionsExt;
        let root = std::env::temp_dir().join(format!("qn-scan-{}", now_millis()));
        fs::create_dir_all(root.join("locked")).unwrap();
        write_atomic(&root.join("locked/x.md"), b"x").unwrap();
        write_atomic(&root.join("open.md"), b"o").unwrap();
        fs::set_permissions(root.join("locked"), fs::Permissions::from_mode(0o000)).unwrap();
        let is_root = fs::read_dir(root.join("locked")).is_ok();
        let mut out = Vec::new();
        scan_dir(&root, &root, 0, &mut out);
        fs::set_permissions(root.join("locked"), fs::Permissions::from_mode(0o755)).unwrap();
        assert!(out.iter().any(|entry| entry.path == "open.md" && !entry.unreadable));
        // (Root reads everything.)
        assert!(is_root || out.iter().any(|entry| entry.path == "locked" && entry.unreadable));
        fs::remove_dir_all(&root).unwrap();
    }

    #[test]
    fn unique_path_numbers_taken_names() {
        let base = std::env::temp_dir().join(format!("qn-unique-{}", now_millis()));
        fs::create_dir_all(&base).unwrap();
        fs::write(base.join("a.png"), b"x").unwrap();
        assert_eq!(unique_path(&base.join("a.png")), base.join("a 1.png"));
        assert_eq!(unique_path(&base.join("b.png")), base.join("b.png"));
        fs::remove_dir_all(&base).unwrap();
    }

    #[cfg(unix)]
    #[test]
    fn case_renames_never_replace_another_file() {
        let root = std::env::temp_dir().join(format!("qn-case-{}", now_millis()));
        fs::create_dir_all(&root).unwrap();
        fs::write(root.join("a.md"), "small a").unwrap();
        fs::write(root.join("A.md"), "big A").unwrap();
        // Two files where case counts: the rename is refused, both stay.
        if fs::read(root.join("a.md")).unwrap() != fs::read(root.join("A.md")).unwrap() {
            assert!(move_within(&root, "a.md", "A.md").is_err());
            assert_eq!(fs::read_to_string(root.join("A.md")).unwrap(), "big A");
            assert_eq!(fs::read_to_string(root.join("a.md")).unwrap(), "small a");
        }
        // One file in another case is still renamed.
        fs::write(root.join("b.md"), "b").unwrap();
        move_within(&root, "b.md", "B.md").unwrap();
        assert!(fs::read_dir(&root).unwrap().flatten().any(|e| e.file_name() == "B.md"));
        fs::remove_dir_all(&root).unwrap();
    }

    #[test]
    fn percent_decode_round_trips() {
        assert_eq!(percent_decode("attachments%2Fmy%20file%C3%A9.png"), "attachments/my fileé.png");
        assert_eq!(percent_decode("100%"), "100%");
    }
}
