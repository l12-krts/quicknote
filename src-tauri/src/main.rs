// Prevents additional console window on Windows in release, DO NOT REMOVE!!
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    // Before any thread starts: it sets an environment variable.
    #[cfg(target_os = "linux")]
    quicknote_lib::renderer::choose();
    quicknote_lib::run()
}
