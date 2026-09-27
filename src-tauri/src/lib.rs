// Learn more about Tauri commands at https://tauri.app/develop/calling-rust/
use std::path::{Component, Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use tauri::{Emitter, LogicalSize, Manager, Size, WebviewWindow};
use tauri_plugin_opener::OpenerExt;

// Opens a temporary note that is never written to the vault.
const SCRATCHPAD_ARG: &str = "--scratchpad";

// Set when a `--scratchpad` relaunch reaches this instance. Its event is lost
// if the frontend isn't listening yet (still starting up), so `launch_options`
// reports it too.
#[derive(Default)]
struct PendingScratchpad(AtomicBool);

#[derive(serde::Serialize)]
struct LaunchOptions {
    scratchpad: bool,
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
    }
}

#[tauri::command]
fn quit_app(app: tauri::AppHandle) {
    app.exit(0);
}

#[tauri::command]
fn open_notes_folder(app: tauri::AppHandle) -> Result<(), String> {
    println!("Quicknote: Opening notes folder");
    let notes_dir = app
        .path()
        .app_data_dir()
        .map_err(|error| error.to_string())?
        .join("vault")
        .join("notes");

    std::fs::create_dir_all(&notes_dir).map_err(|error| error.to_string())?;

    #[cfg(target_os = "windows")]
    {
        std::process::Command::new("explorer")
            .arg(&notes_dir)
            .spawn()
            .map_err(|error| error.to_string())?;
    }

    #[cfg(target_os = "macos")]
    {
        std::process::Command::new("open")
            .arg(&notes_dir)
            .spawn()
            .map_err(|error| error.to_string())?;
    }

    #[cfg(target_os = "linux")]
    {
        std::process::Command::new("xdg-open")
            .arg(&notes_dir)
            .spawn()
            .map_err(|error| error.to_string())?;
    }

    Ok(())
}

// The attachment types `open_asset` hands to their default app. Anything else
// (programs, scripts, shortcuts, unknown types) is only shown in its folder: a
// file copied into the vault has lost its Mark-of-the-Web, so nothing would
// warn before it ran. This list alone decides; the frontend just asks.
const OPENABLE_EXTENSIONS: &[&str] = &[
    "pdf", "png", "jpg", "jpeg", "gif", "webp", "svg", "bmp", "avif", "ico", "mp3", "wav", "flac",
    "ogg", "m4a", "aac", "mp4", "webm", "mov", "m4v", "ogv", "mkv", "avi", "txt", "md", "csv",
    "json", "log", "docx", "xlsx", "pptx", "odt", "ods", "odp", "odf",
];

const NOT_AN_ATTACHMENT: &str = "Only attachments inside the vault can be opened";

// Whether `path` names something inside `dir`, by name only (letter case
// ignored, nothing on disk is touched).
fn starts_with_ignoring_case(path: &Path, dir: &Path) -> bool {
    let mut components = path.components();
    dir.components().all(|expected| {
        components.next().map_or(false, |actual| {
            actual.as_os_str().to_string_lossy().to_lowercase()
                == expected.as_os_str().to_string_lossy().to_lowercase()
        })
    })
}

// A note's attachment: a file inside a `<title>.assets` folder of the vault.
// Returns its canonical path and the same file under the notes folder as the
// app names it (on Windows the canonical form is a `\\?\` path, which the
// shell doesn't always accept), or NOT_AN_ATTACHMENT.
fn vault_attachment(app: &tauri::AppHandle, path: &str) -> Result<(PathBuf, PathBuf), String> {
    let notes_dir = app
        .path()
        .app_data_dir()
        .map_err(|error| error.to_string())?
        .join("vault")
        .join("notes");
    // By name first, so a path somewhere else (a network share, say) is never
    // even touched; the canonical check below is the one that decides.
    if !starts_with_ignoring_case(Path::new(path), &notes_dir) {
        return Err(NOT_AN_ATTACHMENT.to_string());
    }
    // Both canonical: `..`, symlinks, letter case and (on Windows) short names
    // and trailing dots are resolved before comparing.
    let canonical_notes = std::fs::canonicalize(&notes_dir).map_err(|error| error.to_string())?;
    let canonical_file = std::fs::canonicalize(path).map_err(|error| error.to_string())?;
    let relative = canonical_file
        .strip_prefix(&canonical_notes)
        .map_err(|_| NOT_AN_ATTACHMENT.to_string())?;
    let in_assets_folder = relative.parent().map_or(false, |folders| {
        folders.components().any(|component| {
            matches!(component, Component::Normal(name) if name.to_string_lossy().ends_with(".assets"))
        })
    });
    if !in_assets_folder {
        return Err(NOT_AN_ATTACHMENT.to_string());
    }
    let target = notes_dir.join(relative);
    Ok((canonical_file, target))
}

// Open a note's attachment (see vault_attachment) with its default app when
// its type is on OPENABLE_EXTENSIONS, else show it in its folder. Returns
// "opened" or "revealed". The webview has no `opener:allow-open-path`
// permission, so this command is the only way it can open a file: a script
// that got into the page can't launch what it wrote.
#[tauri::command]
async fn open_asset(app: tauri::AppHandle, path: String) -> Result<&'static str, String> {
    let (canonical_file, target) = vault_attachment(&app, &path)?;

    // Judged by the file as it is on disk (the canonical name).
    let openable = canonical_file.is_file()
        && canonical_file
            .extension()
            .and_then(|extension| extension.to_str())
            .map_or(false, |extension| {
                OPENABLE_EXTENSIONS.contains(&extension.to_ascii_lowercase().as_str())
            });

    if openable {
        let target = target
            .into_os_string()
            .into_string()
            .map_err(|_| "The attachment's path is not valid Unicode".to_string())?;
        app.opener()
            .open_path(target, None::<&str>)
            .map_err(|error| error.to_string())?;
        Ok("opened")
    } else {
        app.opener()
            .reveal_item_in_dir(&target)
            .map_err(|error| error.to_string())?;
        Ok("revealed")
    }
}

// Show a note's attachment selected in its folder (the editor's "show in
// folder" / Ctrl+Shift+O), for exactly what `open_asset` accepts. The webview
// has no `opener:allow-reveal-item-in-dir`: that command canonicalizes any
// path it's given, and for a UNC path Windows then contacts the host.
#[tauri::command]
async fn reveal_asset(app: tauri::AppHandle, path: String) -> Result<(), String> {
    let (_, target) = vault_attachment(&app, &path)?;
    app.opener()
        .reveal_item_in_dir(&target)
        .map_err(|error| error.to_string())
}

const BASELINE_MONITOR_WIDTH: f64 = 1920.0;
const BASELINE_MONITOR_HEIGHT: f64 = 1080.0;
const BASELINE_WINDOW_WIDTH: f64 = 400.0;
const BASELINE_WINDOW_HEIGHT: f64 = 300.0;
const WINDOW_SCALE_BOOST: f64 = 1.5;

#[cfg(target_os = "linux")]
fn gtk_scale_factor() -> f64 {
    ["GTK_SCALE", "GDK_SCALE"]
        .iter()
        .filter_map(|key| std::env::var(key).ok())
        .filter_map(|value| value.parse::<f64>().ok())
        .find(|value| *value > 0.0)
        .unwrap_or(1.0)
}

#[cfg(not(target_os = "linux"))]
fn gtk_scale_factor() -> f64 {
    1.0
}

fn startup_window_size(window: &WebviewWindow) -> (f64, f64) {
    println!("Quicknote: Set window size");
    let Some(monitor) = window.current_monitor().ok().flatten() else {
        return (BASELINE_WINDOW_WIDTH, BASELINE_WINDOW_HEIGHT);
    };

    let monitor_size = monitor.size();
    let monitor_scale = monitor.scale_factor().max(1.0);
    let gtk_scale = gtk_scale_factor();

    // Convert to logical pixels, then compensate for explicit GTK scaling.
    let monitor_logical_width = (monitor_size.width as f64 / monitor_scale) / gtk_scale;
    let monitor_logical_height = (monitor_size.height as f64 / monitor_scale) / gtk_scale;

    // Keep 1080p and 4K (at 2x scaling) visually equivalent, while shrinking on small screens.
    let monitor_fit = (monitor_logical_width / BASELINE_MONITOR_WIDTH)
        .min(monitor_logical_height / BASELINE_MONITOR_HEIGHT)
        .clamp(0.6, 1.0);

    let width = (BASELINE_WINDOW_WIDTH * monitor_fit * WINDOW_SCALE_BOOST)
        .round()
        .max(290.0);
    let height = (BASELINE_WINDOW_HEIGHT * monitor_fit * WINDOW_SCALE_BOOST)
        .round()
        .max(220.0);
    (width, height)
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
            }
        }))
        .manage(PendingScratchpad::default())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_fs::init()) // Register the FS plugin
        .setup(|app| {
            println!("Quicknote: Backend is running"); // ADDED LINE
            if let Some(window) = app.get_webview_window("main") {
                let (width, height) = startup_window_size(&window);
                let _ = window.set_size(Size::Logical(LogicalSize::new(width, height)));
                let _ = window.center();
            }

            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            launch_options,
            quit_app,
            open_notes_folder,
            open_asset,
            reveal_asset
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
