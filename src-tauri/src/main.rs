// Prevents additional console window on Windows in release, DO NOT REMOVE!!
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    // WebKitGTK's DMA-BUF renderer aborts at start on some GPU drivers
    // ("Could not create surfaceless EGL display: EGL_BAD_ALLOC"), notably
    // NVIDIA's and in AppImages whose bundled libraries don't match the
    // system's. The shared-memory renderer works everywhere and is plenty
    // for a notes app. Set before any thread starts; a value the user set
    // themselves wins.
    #[cfg(target_os = "linux")]
    if std::env::var_os("WEBKIT_DISABLE_DMABUF_RENDERER").is_none() {
        std::env::set_var("WEBKIT_DISABLE_DMABUF_RENDERER", "1");
    }
    quicknote_lib::run()
}
