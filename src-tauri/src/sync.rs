// What the sync engine (src/lib/sync, in the page) needs from the app: file
// access that never replaces something it didn't expect, its state per
// vault, and hosting a sync server on this device (Settings → Sync).
//
// Every write, delete and move names the content it expects to find (a
// SHA-256, or none for "nothing there") and is refused if the file holds
// something else: a change made meanwhile, in Quicknote or another app, is
// never overwritten. They hold WRITE_LOCK, which the app's own note saves
// take too, so the check and the write happen as one. Paths follow the sync
// rules (quicknote_sync::paths) on top of the vault's own checks.
use crate::vault::{self, VaultState};
use quicknote_sync::paths::validate_path;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::fs;
use std::io::Read;
use std::net::{IpAddr, Ipv4Addr};
use std::path::{Path, PathBuf};
use std::sync::{Mutex, MutexGuard};
use tauri::{AppHandle, Manager, State};

static WRITE_LOCK: Mutex<()> = Mutex::new(());

// Held while a vault file is written, so a sync write's check-then-write is
// never interleaved with another write.
pub fn write_lock() -> MutexGuard<'static, ()> {
    WRITE_LOCK.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
}

fn err<E: ToString>(error: E) -> String {
    error.to_string()
}

fn vault_root(state: &State<'_, VaultState>, id: &str) -> Result<PathBuf, String> {
    let registry = state.registry.lock().map_err(err)?;
    registry
        .vaults
        .iter()
        .find(|v| v.id == id)
        .map(|v| PathBuf::from(&v.path))
        .ok_or_else(|| "Unknown vault".to_string())
}

// A synced file of the vault: a path the sync rules allow, inside the vault.
fn synced_file(root: &Path, path: &str) -> Result<PathBuf, String> {
    validate_path(path).map_err(|reason| format!("Can't sync {path}: {reason}"))?;
    vault::resolve(root, path)
}

// The SHA-256 of a regular file, or None when there is none (a folder or a
// symlink isn't one).
fn hash_of(file: &Path) -> Result<Option<String>, String> {
    let meta = match fs::symlink_metadata(file) {
        Ok(meta) => meta,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(error) => return Err(err(error)),
    };
    if !meta.is_file() {
        return if meta.is_dir() { Err("A folder has that name".to_string()) } else { Ok(None) };
    }
    let mut reader = fs::File::open(file).map_err(err)?;
    let mut hasher = Sha256::new();
    let mut buffer = vec![0u8; 64 * 1024];
    loop {
        let read = reader.read(&mut buffer).map_err(err)?;
        if read == 0 {
            break;
        }
        hasher.update(&buffer[..read]);
    }
    Ok(Some(hasher.finalize().iter().map(|b| format!("{b:02x}")).collect()))
}

// Remove the folders above `path` that hold nothing any more, as after the
// last file of a folder was deleted or moved on another device.
// (remove_dir refuses a folder with anything in it.)
fn prune_folders(root: &Path, path: &str) {
    let mut folder = path;
    while let Some((parent, _)) = folder.rsplit_once('/') {
        folder = parent;
        let Ok(dir) = vault::resolve(root, folder) else { return };
        if fs::remove_dir(dir).is_err() {
            return;
        }
    }
}

fn expected(value: Option<String>) -> Option<String> {
    value.filter(|v| !v.is_empty())
}

#[derive(Serialize)]
pub struct Done {
    ok: bool,
    mtime: u64,
}

const REFUSED: Done = Done { ok: false, mtime: 0 };

#[tauri::command]
pub async fn sync_read_file(state: State<'_, VaultState>, id: String, path: String) -> Result<tauri::ipc::Response, String> {
    let file = synced_file(&vault_root(&state, &id)?, &path)?;
    let bytes = tauri::async_runtime::spawn_blocking(move || fs::read(file)).await.map_err(err)?.map_err(err)?;
    Ok(tauri::ipc::Response::new(bytes))
}

// Hashes of many files at once: { path: hash or null (unreadable) }.
#[tauri::command]
pub async fn sync_hash_files(state: State<'_, VaultState>, id: String, paths: Vec<String>) -> Result<HashMap<String, Option<String>>, String> {
    let root = vault_root(&state, &id)?;
    tauri::async_runtime::spawn_blocking(move || {
        paths
            .into_iter()
            .map(|path| {
                let hash = synced_file(&root, &path).ok().and_then(|file| hash_of(&file).ok().flatten());
                (path, hash)
            })
            .collect()
    })
    .await
    .map_err(err)
}

// Write a file (the raw request body) at the header `x-path` of vault
// `x-vault`, only if it still holds `x-expect` (a hash; empty: nothing).
#[tauri::command]
pub async fn sync_write_file(state: State<'_, VaultState>, request: tauri::ipc::Request<'_>) -> Result<Done, String> {
    let tauri::ipc::InvokeBody::Raw(data) = request.body() else {
        return Err("Expected raw bytes".to_string());
    };
    let header = |name: &str| {
        request
            .headers()
            .get(name)
            .and_then(|value| value.to_str().ok())
            .map(vault::percent_decode)
    };
    let root = vault_root(&state, &header("x-vault").ok_or("Missing vault")?)?;
    let file = synced_file(&root, &header("x-path").ok_or("Missing path")?)?;
    let expect = expected(header("x-expect"));
    let data = data.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let _guard = write_lock();
        if hash_of(&file)? != expect {
            return Ok(REFUSED);
        }
        vault::write_atomic(&file, &data)?;
        let mtime = fs::metadata(&file).map(|m| vault::mtime_of(&m)).unwrap_or(0);
        Ok(Done { ok: true, mtime })
    })
    .await
    .map_err(err)?
}

// Move a file to the vault's .trash if it still holds `expect`.
#[tauri::command]
pub async fn sync_remove_file(state: State<'_, VaultState>, id: String, path: String, expect: Option<String>) -> Result<Done, String> {
    let root = vault_root(&state, &id)?;
    let file = synced_file(&root, &path)?;
    tauri::async_runtime::spawn_blocking(move || {
        let _guard = write_lock();
        match hash_of(&file)? {
            None => Ok(Done { ok: true, mtime: 0 }),
            Some(hash) if Some(&hash) == expected(expect).as_ref() => {
                vault::trash_within(&root, &path)?;
                prune_folders(&root, &path);
                Ok(Done { ok: true, mtime: 0 })
            }
            Some(_) => Ok(REFUSED),
        }
    })
    .await
    .map_err(err)?
}

// Rename a file that still holds `expect` to a free path (or to another
// letter case of its own).
#[tauri::command]
pub async fn sync_move_file(state: State<'_, VaultState>, id: String, from: String, to: String, expect: Option<String>) -> Result<Done, String> {
    let root = vault_root(&state, &id)?;
    let source = synced_file(&root, &from)?;
    let target = synced_file(&root, &to)?;
    tauri::async_runtime::spawn_blocking(move || {
        let _guard = write_lock();
        let case_only = from.to_lowercase() == to.to_lowercase() && vault::same_file(&source, &target);
        if hash_of(&source)? != expected(expect) || (target.exists() && !case_only) {
            return Ok(REFUSED);
        }
        vault::move_within(&root, &from, &to)?;
        prune_folders(&root, &from);
        Ok(Done { ok: true, mtime: 0 })
    })
    .await
    .map_err(err)?
}

// ---- Engine state, per vault (app data folder, never in the vault) ---------------

fn state_file(app: &AppHandle, name: &str) -> Result<PathBuf, String> {
    let valid = !name.is_empty() && name.len() <= 64 && name.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_');
    if !valid {
        return Err("Invalid sync state name".to_string());
    }
    Ok(app.path().app_data_dir().map_err(err)?.join("sync").join(format!("{name}.json")))
}

#[tauri::command]
pub fn sync_state_read(app: AppHandle, name: String) -> Result<Option<String>, String> {
    // Only a missing file means there's no state: one that can't be read just
    // now must not make sync start over.
    match fs::read(state_file(&app, &name)?) {
        Ok(bytes) => Ok(Some(String::from_utf8_lossy(&bytes).into_owned())),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(error) => Err(err(error)),
    }
}

#[tauri::command]
pub async fn sync_state_write(app: AppHandle, name: String, text: String) -> Result<(), String> {
    let file = state_file(&app, &name)?;
    tauri::async_runtime::spawn_blocking(move || vault::write_atomic(&file, text.as_bytes())).await.map_err(err)?
}

#[tauri::command]
pub async fn sync_state_remove(app: AppHandle, name: String) -> Result<(), String> {
    let file = state_file(&app, &name)?;
    match fs::remove_file(file) {
        Err(error) if error.kind() != std::io::ErrorKind::NotFound => Err(err(error)),
        _ => Ok(()),
    }
}

// ---- Hosting a server on this device --------------------------------------------

const HOST_FILE: &str = "sync-host.json";
const DEFAULT_PORT: u16 = 8787;

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct HostConfig {
    enabled: bool,
    port: u16,
    // Listen on every network (0.0.0.0), not only this device.
    lan: bool,
}

impl Default for HostConfig {
    fn default() -> Self {
        HostConfig { enabled: false, port: DEFAULT_PORT, lan: false }
    }
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HostStatus {
    // "off", "running" or "error".
    state: &'static str,
    port: u16,
    message: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HostInfo {
    config: HostConfig,
    status: HostStatus,
    // For this device and the others to connect with (only once it runs).
    key: Option<String>,
}

struct Running {
    stop: tokio::sync::oneshot::Sender<()>,
    done: tauri::async_runtime::JoinHandle<()>,
}

pub struct SyncHostState {
    running: tokio::sync::Mutex<Option<Running>>,
    status: Mutex<HostStatus>,
}

impl Default for SyncHostState {
    fn default() -> Self {
        SyncHostState { running: tokio::sync::Mutex::new(None), status: Mutex::new(HostStatus { state: "off", port: 0, message: None }) }
    }
}

fn host_file(app: &AppHandle) -> Result<PathBuf, String> {
    Ok(app.path().app_config_dir().map_err(err)?.join(HOST_FILE))
}

fn host_data(app: &AppHandle) -> Result<PathBuf, String> {
    Ok(app.path().app_data_dir().map_err(err)?.join("sync-server"))
}

fn load_host(app: &AppHandle) -> HostConfig {
    host_file(app)
        .ok()
        .and_then(|file| fs::read_to_string(file).ok())
        .and_then(|text| serde_json::from_str(&text).ok())
        .unwrap_or_default()
}

impl SyncHostState {
    fn set_status(&self, status: HostStatus) {
        if let Ok(mut slot) = self.status.lock() {
            *slot = status;
        }
    }

    fn info(&self, app: &AppHandle) -> Result<HostInfo, String> {
        let status = self.status.lock().map_err(err)?.clone();
        let key = if status.state == "running" { quicknote_sync::load_or_create_key(&host_data(app)?).ok().map(|(key, _)| key) } else { None };
        Ok(HostInfo { config: load_host(app), status, key })
    }

    // Stop the server if it runs, and start it again if it's on.
    async fn apply(&self, app: &AppHandle) -> Result<(), String> {
        let config = load_host(app);
        let mut running = self.running.lock().await;
        if let Some(server) = running.take() {
            let _ = server.stop.send(());
            let _ = server.done.await;
        }
        if !config.enabled {
            self.set_status(HostStatus { state: "off", port: 0, message: None });
            return Ok(());
        }
        let data = host_data(app)?;
        let (key, _) = quicknote_sync::load_or_create_key(&data).map_err(|e| format!("Can't create the access key: {e}"))?;
        let mut server_config = quicknote_sync::Config::new(data, key);
        server_config.port = config.port;
        server_config.bind = if config.lan { IpAddr::V4(Ipv4Addr::UNSPECIFIED) } else { IpAddr::V4(Ipv4Addr::LOCALHOST) };
        match quicknote_sync::Server::bind(server_config).await {
            Ok(server) => {
                let (stop, stopped) = tokio::sync::oneshot::channel::<()>();
                let done = tauri::async_runtime::spawn(server.run(async {
                    let _ = stopped.await;
                }));
                *running = Some(Running { stop, done });
                self.set_status(HostStatus { state: "running", port: config.port, message: None });
            }
            Err(error) => {
                let message = match &error {
                    quicknote_sync::StartError::Listen(io) if io.kind() == std::io::ErrorKind::AddrInUse => format!("Port {} is in use", config.port),
                    quicknote_sync::StartError::Listen(io) if io.kind() == std::io::ErrorKind::PermissionDenied => format!("Not allowed to use port {}", config.port),
                    other => other.to_string(),
                };
                self.set_status(HostStatus { state: "error", port: config.port, message: Some(message) });
            }
        }
        Ok(())
    }
}

// At launch: start hosting if it was left on.
pub fn start_at_launch(app: &AppHandle) {
    if !load_host(app).enabled {
        return;
    }
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        if let Some(state) = app.try_state::<SyncHostState>() {
            let _ = state.apply(&app).await;
        }
    });
}

#[tauri::command]
pub fn sync_host_get(app: AppHandle, state: State<'_, SyncHostState>) -> Result<HostInfo, String> {
    state.info(&app)
}

#[derive(Deserialize)]
pub struct HostPatch {
    enabled: Option<bool>,
    port: Option<u16>,
    lan: Option<bool>,
}

#[tauri::command]
pub async fn sync_host_update(app: AppHandle, state: State<'_, SyncHostState>, patch: HostPatch) -> Result<HostInfo, String> {
    let mut config = load_host(&app);
    if let Some(port) = patch.port {
        if port < 1024 {
            return Err("Choose a port from 1024 to 65535".to_string());
        }
        config.port = port;
    }
    if let Some(enabled) = patch.enabled {
        config.enabled = enabled;
    }
    if let Some(lan) = patch.lan {
        config.lan = lan;
    }
    let text = serde_json::to_string_pretty(&config).map_err(err)?;
    vault::write_atomic(&host_file(&app)?, text.as_bytes())?;
    state.apply(&app).await?;
    state.info(&app)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn hashes_files_and_tells_missing_from_folders() {
        let dir = std::env::temp_dir().join(format!("qn-sync-hash-{}", vault::now_millis()));
        fs::create_dir_all(dir.join("folder")).unwrap();
        fs::write(dir.join("a.md"), b"hello").unwrap();
        assert_eq!(hash_of(&dir.join("a.md")).unwrap().as_deref(), Some("2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824"));
        assert_eq!(hash_of(&dir.join("missing.md")).unwrap(), None);
        assert!(hash_of(&dir.join("folder")).is_err());
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn empty_folders_go_up_to_one_in_use() {
        let root = std::env::temp_dir().join(format!("qn-sync-prune-{}", vault::now_millis()));
        fs::create_dir_all(root.join("a/b/c")).unwrap();
        fs::write(root.join("a/keep.md"), b"x").unwrap();
        prune_folders(&root, "a/b/c/gone.md");
        assert!(!root.join("a/b").exists() && root.join("a/keep.md").exists());
        prune_folders(&root, "a/other.md");
        prune_folders(&root, "top.md");
        assert!(root.join("a").exists());
        fs::remove_dir_all(&root).unwrap();
    }

    #[test]
    fn synced_paths_follow_the_sync_rules() {
        let root = std::env::temp_dir();
        assert!(synced_file(&root, "notes/a.md").is_ok());
        for bad in ["../x.md", ".trash/1/a.md", "/etc/passwd", "a\\b.md", "C:/x", "con.md", ""] {
            assert!(synced_file(&root, bad).is_err(), "{bad}");
        }
    }
}
