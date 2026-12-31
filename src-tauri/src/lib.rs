mod backup;
mod mcp;
#[cfg(target_os = "linux")]
pub mod renderer;
mod sync;
mod vault;

use serde::{Deserialize, Serialize};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use tauri::{AppHandle, Emitter, Manager, WebviewUrl, WebviewWindowBuilder};
use tauri_plugin_dialog::DialogExt;
use vault::{join_relative, unique_path, write_atomic, VaultState};

// Opens a temporary note that is never written to the vault.
const SCRATCHPAD_ARG: &str = "--scratchpad";

// How long a close request waits for the page before the window is destroyed
// regardless (the page normally destroys it well before).
const CLOSE_GRACE_MS: u64 = 4000;

// Set when a `--scratchpad` relaunch reaches this instance. Its event is lost
// if the frontend isn't listening yet (still starting up), so `launch_options`
// reports it too.
#[derive(Default)]
struct PendingScratchpad(AtomicBool);

#[derive(Serialize)]
struct LaunchOptions {
    scratchpad: bool,
    platform: &'static str,
    // The window is drawn by the CPU (see renderer.rs): the page goes easy on
    // effects that repaint all of it.
    software: bool,
}

fn err<E: ToString>(error: E) -> String {
    error.to_string()
}

// How this process was launched, plus a pending `--scratchpad` relaunch (taken,
// so it's reported once); the frontend asks once, at startup.
#[tauri::command]
fn launch_options(pending: tauri::State<'_, PendingScratchpad>) -> LaunchOptions {
    let relaunched = pending.0.swap(false, Ordering::SeqCst);
    // args_os: a non-Unicode argument must not panic the command.
    let launched = std::env::args_os().any(|arg| arg == SCRATCHPAD_ARG);
    LaunchOptions {
        scratchpad: launched || relaunched,
        platform: std::env::consts::OS,
        #[cfg(target_os = "linux")]
        software: renderer::is_software(),
        #[cfg(not(target_os = "linux"))]
        software: false,
    }
}

// The page has drawn (Linux: the renderer it started with works).
#[tauri::command]
fn page_drawn() {
    #[cfg(target_os = "linux")]
    renderer::ready();
}

#[tauri::command]
fn quit_app(app: AppHandle) {
    app.exit(0);
}

// ---- App configuration (settings, themes, workspace) ---------------------------

const CONFIG_FILES: &[&str] = &["settings.json", "themes.json", "workspace.json", "interface.json", "sync.json"];

fn config_file(app: &AppHandle, name: &str) -> Result<PathBuf, String> {
    if !CONFIG_FILES.contains(&name) {
        return Err("Unknown config file".to_string());
    }
    Ok(app.path().app_config_dir().map_err(err)?.join(name))
}

// A config file's text, or None. Settings and themes used to live in the old
// AppData vault; they are read from there until first written here.
#[tauri::command]
fn config_read(app: AppHandle, name: String) -> Result<Option<String>, String> {
    let path = config_file(&app, &name)?;
    if let Ok(text) = fs::read_to_string(&path) {
        return Ok(Some(text));
    }
    let legacy = app.path().app_data_dir().map_err(err)?.join("vault").join(&name);
    Ok(fs::read_to_string(legacy).ok())
}

#[tauri::command]
fn config_write(app: AppHandle, name: String, text: String) -> Result<(), String> {
    write_atomic(&config_file(&app, &name)?, text.as_bytes())
}

// ---- The pre-3.1 vault (AppData/vault/notes), moved into a vault on first run ---

#[derive(Serialize)]
struct LegacyFile {
    path: String,
    size: u64,
}

fn legacy_dir(app: &AppHandle) -> Result<PathBuf, String> {
    Ok(app.path().app_data_dir().map_err(err)?.join("vault").join("notes"))
}

fn walk(root: &Path, dir: &Path, out: &mut Vec<LegacyFile>) {
    let Ok(entries) = fs::read_dir(dir) else { return };
    for entry in entries.flatten() {
        let Ok(meta) = entry.path().symlink_metadata() else { continue };
        if meta.is_dir() {
            walk(root, &entry.path(), out);
        } else if meta.is_file() {
            let rel = entry.path().strip_prefix(root).map(|p| {
                p.components()
                    .map(|c| c.as_os_str().to_string_lossy().into_owned())
                    .collect::<Vec<_>>()
                    .join("/")
            });
            if let Ok(path) = rel {
                if !path.ends_with(".qn-tmp") {
                    out.push(LegacyFile { path, size: meta.len() });
                }
            }
        }
    }
}

// Every file of the old vault (notes and their `.assets`), or [] if there is none.
#[tauri::command]
fn legacy_list(app: AppHandle) -> Result<Vec<LegacyFile>, String> {
    let root = legacy_dir(&app)?;
    let mut out = Vec::new();
    if root.is_dir() {
        walk(&root, &root, &mut out);
    }
    Ok(out)
}

#[tauri::command]
fn legacy_read(app: AppHandle, path: String) -> Result<String, String> {
    let file = join_relative(&legacy_dir(&app)?, &path)?;
    let bytes = fs::read(file).map_err(err)?;
    Ok(String::from_utf8_lossy(&bytes).into_owned())
}

// Copy an old attachment into vault `id` at `to` (a taken name gets a number).
// Returns the vault path it was copied to.
#[tauri::command]
fn legacy_copy(app: AppHandle, state: tauri::State<'_, VaultState>, path: String, id: String, to: String) -> Result<String, String> {
    let source = join_relative(&legacy_dir(&app)?, &path)?;
    let root = {
        let registry = state.registry.lock().map_err(err)?;
        registry
            .vaults
            .iter()
            .find(|v| v.id == id)
            .map(|v| PathBuf::from(&v.path))
            .ok_or("Unknown vault")?
    };
    let target = unique_path(&join_relative(&root, &to)?);
    if let Some(parent) = target.parent() {
        fs::create_dir_all(parent).map_err(err)?;
    }
    fs::copy(&source, &target).map_err(err)?;
    Ok(target
        .strip_prefix(&root)
        .map(|p| p.to_string_lossy().replace('\\', "/"))
        .unwrap_or_default())
}

// Once everything was copied: the old notes folder is renamed out of the way
// (kept as a backup, never deleted), so the move doesn't run again.
#[tauri::command]
fn legacy_finish(app: AppHandle) -> Result<String, String> {
    let root = legacy_dir(&app)?;
    if !root.exists() {
        return Ok(String::new());
    }
    let backup = unique_path(&root.with_file_name("notes-moved-to-vault"));
    fs::rename(&root, &backup).map_err(err)?;
    Ok(backup.to_string_lossy().into_owned())
}

// ---- Markdown import / export ---------------------------------------------------

#[derive(Serialize)]
struct ImportedFile {
    name: String,
    text: String,
}

async fn wait_for<T: Send + 'static>(rx: std::sync::mpsc::Receiver<T>) -> Result<Option<T>, String> {
    tauri::async_runtime::spawn_blocking(move || rx.recv().ok())
        .await
        .map_err(err)
}

#[tauri::command]
async fn markdown_import(app: AppHandle) -> Result<Option<ImportedFile>, String> {
    let (tx, rx) = std::sync::mpsc::channel();
    let mut dialog = app
        .dialog()
        .file()
        .set_title("Import Markdown")
        .add_filter("Markdown", &["md", "markdown", "txt"]);
    if let Some(window) = app.get_webview_window("main") {
        dialog = dialog.set_parent(&window);
    }
    dialog.pick_file(move |file| {
        let _ = tx.send(file.and_then(|f| f.into_path().ok()));
    });
    let Some(Some(path)) = wait_for(rx).await? else { return Ok(None) };
    let bytes = fs::read(&path).map_err(err)?;
    let name = path
        .file_stem()
        .map(|s| s.to_string_lossy().into_owned())
        .unwrap_or_else(|| "Imported".to_string());
    Ok(Some(ImportedFile { name, text: String::from_utf8_lossy(&bytes).into_owned() }))
}

#[tauri::command]
async fn markdown_export(app: AppHandle, name: String, text: String) -> Result<bool, String> {
    let (tx, rx) = std::sync::mpsc::channel();
    let mut dialog = app
        .dialog()
        .file()
        .set_title("Export Markdown")
        .set_file_name(format!("{name}.md"))
        .add_filter("Markdown", &["md"]);
    if let Some(window) = app.get_webview_window("main") {
        dialog = dialog.set_parent(&window);
    }
    dialog.save_file(move |file| {
        let _ = tx.send(file.and_then(|f| f.into_path().ok()));
    });
    let Some(Some(path)) = wait_for(rx).await? else { return Ok(false) };
    write_atomic(&path, text.as_bytes())?;
    Ok(true)
}

// A theme, layout, component or window as a file.
#[tauri::command]
async fn json_export(app: AppHandle, name: String, text: String) -> Result<bool, String> {
    let (tx, rx) = std::sync::mpsc::channel();
    let mut dialog = app
        .dialog()
        .file()
        .set_title("Export")
        .set_file_name(format!("{name}.json"))
        .add_filter("JSON", &["json"]);
    if let Some(window) = app.get_webview_window("main") {
        dialog = dialog.set_parent(&window);
    }
    dialog.save_file(move |file| {
        let _ = tx.send(file.and_then(|f| f.into_path().ok()));
    });
    let Some(Some(path)) = wait_for(rx).await? else { return Ok(false) };
    write_atomic(&path, text.as_bytes())?;
    Ok(true)
}

// ---- The user's own windows (src/custom/CanvasWindow.jsx) -----------------------

const CANVAS_LABEL: &str = "canvas-";

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct CanvasWindow {
    id: String,
    vault: String,
    title: String,
    width: f64,
    height: f64,
    on_top: bool,
}

// Ids the page makes up: letters, digits, - and _. They go into a window's
// label and address.
fn is_plain_id(id: &str) -> bool {
    !id.is_empty() && id.len() <= 64 && id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
}

fn canvas_address(options: &CanvasWindow, software: bool) -> Result<String, String> {
    if !is_plain_id(&options.id) || !is_plain_id(&options.vault) {
        return Err("Unknown window".to_string());
    }
    Ok(format!(
        "index.html?canvas={}&vault={}&platform={}{}",
        options.id,
        options.vault,
        std::env::consts::OS,
        if software { "&software" } else { "" }
    ))
}

// Async: on Windows, making a window from a synchronous command locks up.
#[tauri::command]
async fn canvas_window_open(app: AppHandle, options: CanvasWindow) -> Result<(), String> {
    #[cfg(target_os = "linux")]
    let software = renderer::is_software();
    #[cfg(not(target_os = "linux"))]
    let software = false;
    let address = canvas_address(&options, software)?;
    let label = format!("{CANVAS_LABEL}{}", options.id);
    if let Some(window) = app.get_webview_window(&label) {
        let _ = window.unminimize();
        return window.set_focus().map_err(err);
    }
    WebviewWindowBuilder::new(&app, label, WebviewUrl::App(address.into()))
        .title(options.title)
        .inner_size(options.width.clamp(200.0, 2400.0), options.height.clamp(120.0, 2400.0))
        .min_inner_size(200.0, 120.0)
        .decorations(false)
        .shadow(true)
        .always_on_top(options.on_top)
        .disable_drag_drop_handler()
        .build()
        .map(|_| ())
        .map_err(err)
}

#[tauri::command]
fn canvas_window_close(app: AppHandle, id: String) {
    if let Some(window) = app.get_webview_window(&format!("{CANVAS_LABEL}{id}")) {
        let _ = window.close();
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        // First plugin, as the plugin requires. A second launch never opens a
        // second window (two processes would race on the vault): it exits and
        // hands its arguments to this instance, which comes to the front.
        .plugin(tauri_plugin_single_instance::init(|app, args, _cwd| {
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.show();
                let _ = window.unminimize();
                let _ = window.set_focus();
            }
            if args.iter().any(|arg| arg == SCRATCHPAD_ARG) {
                if let Some(pending) = app.try_state::<PendingScratchpad>() {
                    pending.0.store(true, Ordering::SeqCst);
                }
                let _ = app.emit("quicknote://scratchpad", ());
            } else {
                // A plain launch wants the whole app (leaves scratchpad mode).
                let _ = app.emit("quicknote://activate", ());
            }
        }))
        .plugin(
            tauri_plugin_window_state::Builder::default()
                .with_state_flags(
                    tauri_plugin_window_state::StateFlags::SIZE
                        | tauri_plugin_window_state::StateFlags::POSITION
                        | tauri_plugin_window_state::StateFlags::MAXIMIZED,
                )
                .build(),
        )
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        // Closing: the page saves what's pending and then destroys the window
        // itself (see App.jsx), which Tauri leaves to it as long as it listens
        // for close requests. Should the page not get there (busy, crashed),
        // the window goes anyway after a few seconds: closing always closes.
        .on_window_event(|window, event| {
            // The user's own windows go with the main one (they save first).
            if matches!(event, tauri::WindowEvent::Destroyed) && window.label() == "main" {
                for (label, other) in window.app_handle().webview_windows() {
                    if label.starts_with(CANVAS_LABEL) {
                        let _ = other.close();
                    }
                }
            }
            if let tauri::WindowEvent::CloseRequested { .. } = event {
                let window = window.clone();
                std::thread::spawn(move || {
                    std::thread::sleep(std::time::Duration::from_millis(CLOSE_GRACE_MS));
                    let _ = window.destroy();
                });
            }
        })
        .manage(PendingScratchpad::default())
        .manage(VaultState::default())
        .manage(mcp::McpState::default())
        .manage(sync::SyncHostState::default())
        .setup(|app| {
            let handle = app.handle().clone();
            let registry = vault::load_registry(&handle);
            for vault in &registry.vaults {
                vault::allow_assets(&handle, Path::new(&vault.path));
            }
            if let Some(state) = app.try_state::<VaultState>() {
                if let Ok(mut current) = state.registry.lock() {
                    *current = registry;
                }
            }
            #[cfg(target_os = "linux")]
            renderer::watch(&handle);
            mcp::start_at_launch(&handle);
            sync::start_at_launch(&handle);
            backup::start_at_launch(&handle);
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            launch_options,
            page_drawn,
            quit_app,
            config_read,
            config_write,
            legacy_list,
            legacy_read,
            legacy_copy,
            legacy_finish,
            markdown_import,
            markdown_export,
            json_export,
            canvas_window_open,
            canvas_window_close,
            vault::vaults_list,
            vault::vault_pick_folder,
            vault::vault_add,
            vault::vault_relocate,
            vault::vault_remove,
            vault::vault_rename,
            vault::vault_set_last,
            vault::vault_scan,
            vault::vault_read_text,
            vault::vault_write_text,
            vault::vault_write_bytes,
            vault::vault_mkdir,
            vault::vault_exists,
            vault::vault_move,
            vault::vault_trash,
            vault::vault_restore,
            vault::vault_root_path,
            vault::vault_open,
            vault::vault_reveal,
            vault::vault_import_files,
            vault::vault_pick_icon,
            mcp::mcp_get,
            mcp::mcp_update,
            mcp::mcp_regenerate_key,
            sync::sync_read_file,
            sync::sync_hash_files,
            sync::sync_write_file,
            sync::sync_remove_file,
            sync::sync_move_file,
            sync::sync_state_read,
            sync::sync_state_write,
            sync::sync_state_remove,
            sync::sync_host_get,
            sync::sync_host_update,
            backup::backup_get,
            backup::backup_pick_folder,
            backup::backup_update,
            backup::backup_run,
            backup::backup_list,
            backup::backup_open,
            backup::backup_reveal
        ])
        .build(tauri::generate_context!())
        .expect("error while running tauri application")
        .run(|_app, _event| {
            #[cfg(target_os = "linux")]
            if let tauri::RunEvent::Exit = _event {
                renderer::finished();
            }
        });
}

#[cfg(test)]
mod tests {
    use super::*;

    fn canvas(id: &str, vault: &str) -> CanvasWindow {
        CanvasWindow { id: id.into(), vault: vault.into(), title: "Board".into(), width: 1.0, height: 1.0, on_top: false }
    }

    #[test]
    fn a_window_gets_an_address_of_plain_ids_only() {
        let address = canvas_address(&canvas("dashboard", "v-1_a"), true).unwrap();
        assert!(address.starts_with("index.html?canvas=dashboard&vault=v-1_a&platform="));
        assert!(address.ends_with("&software"));
        for bad in ["", "a&b", "../x", "a b", "é", &"a".repeat(65)] {
            assert!(canvas_address(&canvas(bad, "v"), false).is_err());
            assert!(canvas_address(&canvas("w", bad), false).is_err());
        }
    }
}
