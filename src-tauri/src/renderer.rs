// Which way WebKitGTK draws the window (Linux only).
//
// On the GPU (its default) the page is composited: scrolling, fades and slides
// cost the page next to nothing. With WEBKIT_DISABLE_DMABUF_RENDERER=1 all of
// that is off and every frame is painted by the CPU, several times slower, so
// it is only for the machines where the GPU way is known to fail: NVIDIA's own
// driver, some virtual machines, and any machine where it crashed before.
//
// Decided in main(), before GTK or any thread starts. A value the user set
// wins: 1 draws on the CPU, 0 on the GPU.

use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use tauri::{AppHandle, Manager};
use webkit2gtk::{WebProcessTerminationReason, WebViewExt};

const DISABLE_GPU: &str = "WEBKIT_DISABLE_DMABUF_RENDERER";
const DISABLE_COMPOSITING: &str = "WEBKIT_DISABLE_COMPOSITING_MODE";
const VERSION: &str = env!("CARGO_PKG_VERSION");

static SOFTWARE: AtomicBool = AtomicBool::new(false);
static READY: AtomicBool = AtomicBool::new(false);

// WebKit reads "0" as not set.
fn is_on(value: Option<std::ffi::OsString>) -> Option<bool> {
    value.map(|value| value != "0")
}

pub fn choose() {
    let software = if is_on(std::env::var_os(DISABLE_COMPOSITING)) == Some(true) {
        true
    } else if let Some(on) = is_on(std::env::var_os(DISABLE_GPU)) {
        on
    } else {
        let failed = state_file().is_some_and(|file| failed_before(&file));
        let needed = failed || offloaded_to_nvidia() || needs_software(Path::new("/sys"), Path::new("/dev"));
        if needed {
            std::env::set_var(DISABLE_GPU, "1");
        }
        needed
    };
    SOFTWARE.store(software, Ordering::SeqCst);
}

pub fn is_software() -> bool {
    SOFTWARE.load(Ordering::SeqCst)
}

// ---- What the machine has ---------------------------------------------------------

// The app was started on the NVIDIA GPU of a laptop with two.
fn offloaded_to_nvidia() -> bool {
    is_on(std::env::var_os("__NV_PRIME_RENDER_OFFLOAD")) == Some(true)
        || std::env::var_os("__GLX_VENDOR_LIBRARY_NAME").is_some_and(|name| name == "nvidia")
}

fn names(dir: &Path) -> Vec<String> {
    let Ok(entries) = fs::read_dir(dir) else { return Vec::new() };
    entries.flatten().map(|entry| entry.file_name().to_string_lossy().into_owned()).collect()
}

fn holds(file: &Path, value: &str) -> bool {
    fs::read_to_string(file).is_ok_and(|text| text.trim() == value)
}

fn needs_software(sys: &Path, dev: &Path) -> bool {
    // No GPU to draw with.
    if !names(&dev.join("dri")).iter().any(|name| name.starts_with("renderD")) {
        return true;
    }
    let drm = sys.join("class/drm");
    let entries = names(&drm);
    let mut nvidia_cards = 0;
    // "card0" is a GPU, "card0-eDP-1" one of its outputs.
    for card in entries.iter().filter(|name| name.starts_with("card") && !name.contains('-')) {
        let device = drm.join(card).join("device");
        let driver = fs::read_link(device.join("driver"))
            .ok()
            .and_then(|link| link.file_name().map(|name| name.to_string_lossy().into_owned()))
            .unwrap_or_default();
        match driver.as_str() {
            // VMware and VirtualBox: a blank window.
            "vmwgfx" | "vboxvideo" => return true,
            // NVIDIA's own driver can't share its buffers with GTK. That only
            // matters when it drives a screen: laptops with a second GPU for
            // the screen draw with that one.
            "nvidia" => {
                nvidia_cards += 1;
                let outputs = format!("{card}-");
                if holds(&device.join("boot_vga"), "1")
                    || entries.iter().any(|name| name.starts_with(&outputs) && holds(&drm.join(name).join("status"), "connected"))
                {
                    return true;
                }
            }
            _ => {}
        }
    }
    // NVIDIA's driver without the part that shows its screens here.
    nvidia_cards == 0 && sys.join("module/nvidia").exists()
}

// ---- When the GPU way fails anyway ---------------------------------------------------
// A start on the GPU leaves a mark until the page has drawn. A mark found at
// the next start means the last one died on the way: this version of the app
// then stays on the CPU (the next version tries again). When only WebKit's
// page process dies, the app sees it and restarts itself right away.

fn state_file() -> Option<PathBuf> {
    let absolute = |name: &str| std::env::var_os(name).map(PathBuf::from).filter(|path| path.is_absolute());
    let cache = absolute("XDG_CACHE_HOME").or_else(|| absolute("HOME").map(|home| home.join(".cache")))?;
    Some(cache.join("com.l12.quicknote").join("renderer"))
}

fn starting_mark(pid: u32) -> String {
    format!("starting {VERSION} {pid}")
}

fn failed_mark() -> String {
    format!("failed {VERSION}")
}

fn failed_before(file: &Path) -> bool {
    let Ok(text) = fs::read_to_string(file) else { return false };
    let text = text.trim();
    if text == failed_mark() {
        return true;
    }
    let Some(pid) = text.strip_prefix(&format!("starting {VERSION} ")) else { return false };
    // Launched twice in a row: the first is still starting, nothing failed.
    if pid.parse::<u32>().is_ok_and(is_quicknote) {
        return false;
    }
    let _ = fs::write(file, failed_mark());
    true
}

fn is_quicknote(pid: u32) -> bool {
    let name = |pid: &str| fs::read_to_string(format!("/proc/{pid}/comm")).ok();
    name(&pid.to_string()).is_some_and(|other| Some(other) == name("self"))
}

fn clear_starting(file: &Path) {
    if fs::read_to_string(file).is_ok_and(|text| text.trim() == starting_mark(std::process::id())) {
        let _ = fs::remove_file(file);
    }
}

// From the app's setup: a second launch never gets here (it hands over to the
// running app and exits), so it leaves no mark.
pub fn watch(app: &AppHandle) {
    let chosen_by_user = !is_software() && std::env::var_os(DISABLE_GPU).is_some();
    if is_software() || chosen_by_user {
        return;
    }
    let Some(file) = state_file() else { return };
    if let Some(dir) = file.parent() {
        let _ = fs::create_dir_all(dir);
    }
    let _ = fs::write(&file, starting_mark(std::process::id()));

    let Some(window) = app.get_webview_window("main") else { return };
    let app = app.clone();
    let _ = window.with_webview(move |webview| {
        webview.inner().connect_web_process_terminated(move |_, reason| {
            if reason != WebProcessTerminationReason::Crashed || READY.load(Ordering::SeqCst) {
                return;
            }
            eprintln!("Drawing on the GPU failed; restarting without it.");
            // Unless that's on record, a restart could go on forever.
            if fs::write(&file, failed_mark()).is_ok() {
                app.request_restart();
            }
        });
    });
}

// The page has drawn its first frames.
pub fn ready() {
    if !READY.swap(true, Ordering::SeqCst) {
        finished();
    }
}

// Closed in good order, drawn or not: no failure.
pub fn finished() {
    if let Some(file) = state_file() {
        clear_starting(&file);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::os::unix::fs::symlink;

    struct Machine(PathBuf);

    impl Machine {
        fn new(name: &str) -> Self {
            let root = std::env::temp_dir().join(format!("qn-renderer-{}-{name}", std::process::id()));
            fs::create_dir_all(root.join("dev/dri")).unwrap();
            fs::create_dir_all(root.join("sys/class/drm")).unwrap();
            fs::write(root.join("dev/dri/renderD128"), "").unwrap();
            Self(root)
        }
        fn card(self, card: &str, driver: &str, boot: bool, output: Option<(&str, &str)>) -> Self {
            let drm = self.0.join("sys/class/drm");
            fs::create_dir_all(drm.join(card).join("device")).unwrap();
            symlink(format!("/sys/bus/pci/drivers/{driver}"), drm.join(card).join("device/driver")).unwrap();
            fs::write(drm.join(card).join("device/boot_vga"), if boot { "1\n" } else { "0\n" }).unwrap();
            if let Some((output, status)) = output {
                let dir = drm.join(format!("{card}-{output}"));
                fs::create_dir_all(&dir).unwrap();
                fs::write(dir.join("status"), format!("{status}\n")).unwrap();
            }
            self
        }
        fn module(self, name: &str) -> Self {
            fs::create_dir_all(self.0.join("sys/module").join(name)).unwrap();
            self
        }
        fn software(&self) -> bool {
            needs_software(&self.0.join("sys"), &self.0.join("dev"))
        }
    }

    impl Drop for Machine {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    #[test]
    fn mesa_draws_on_the_gpu() {
        for driver in ["i915", "xe", "amdgpu", "radeon", "nouveau"] {
            assert!(!Machine::new(driver).card("card1", driver, true, Some(("eDP-1", "connected"))).software(), "{driver}");
        }
    }

    #[test]
    fn nvidia_driving_a_screen_draws_on_the_cpu() {
        assert!(Machine::new("nv-boot").module("nvidia").card("card0", "nvidia", true, None).software());
        assert!(Machine::new("nv-external")
            .module("nvidia")
            .card("card0", "i915", true, Some(("eDP-1", "connected")))
            .card("card1", "nvidia", false, Some(("HDMI-A-1", "connected")))
            .software());
        assert!(Machine::new("nv-no-kms").module("nvidia").software());
    }

    #[test]
    fn a_laptop_on_its_integrated_gpu_uses_it() {
        assert!(!Machine::new("hybrid")
            .module("nvidia")
            .card("card0", "i915", true, Some(("eDP-1", "connected")))
            .card("card1", "nvidia", false, Some(("HDMI-A-1", "disconnected")))
            .software());
    }

    #[test]
    fn no_gpu_or_a_virtual_one_draws_on_the_cpu() {
        assert!(Machine::new("vmware").card("card0", "vmwgfx", true, None).software());
        assert!(needs_software(Path::new("/nonexistent"), Path::new("/nonexistent")));
    }

    #[test]
    fn a_start_that_died_is_remembered_for_this_version() {
        let machine = Machine::new("marks");
        let file = machine.0.join("renderer");
        assert!(!failed_before(&file));
        // Still starting (this very process), then closed in good order.
        fs::write(&file, starting_mark(std::process::id())).unwrap();
        assert!(!failed_before(&file));
        clear_starting(&file);
        assert!(!file.exists());
        // Died: no process has this id.
        fs::write(&file, starting_mark(u32::MAX)).unwrap();
        assert!(failed_before(&file));
        clear_starting(&file);
        assert!(failed_before(&file));
        // Another version tries again.
        fs::write(&file, "failed 0.0.1").unwrap();
        assert!(!failed_before(&file));
        fs::write(&file, "starting 0.0.1 1").unwrap();
        assert!(!failed_before(&file));
    }
}
