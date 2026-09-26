// Learn more about Tauri commands at https://tauri.app/develop/calling-rust/
use std::sync::atomic::{AtomicBool, Ordering};
use tauri::{Emitter, LogicalSize, Manager, Size, WebviewWindow};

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
        .invoke_handler(tauri::generate_handler![launch_options, quit_app, open_notes_folder])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
