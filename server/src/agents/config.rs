// The MCP server's settings: `mcp.json` in the app's config folder, read and
// written only here (the webview asks through commands, never sees the file,
// and can't set the access key: only have a new one made).
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use base64::Engine;
use serde::{Deserialize, Serialize};
use std::fs;
use std::path::Path;

pub const FILE_NAME: &str = "mcp.json";
pub const DEFAULT_PORT: u16 = 7820;
const KEY_PREFIX: &str = "qnk_";
const KEY_BYTES: usize = 32;
const MAX_VAULTS: usize = 256;
const MAX_URL: usize = 300;

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Config {
    pub enabled: bool,
    pub port: u16,
    pub key: String,
    // Every vault, or only `vaults` (ids).
    pub all_vaults: bool,
    pub vaults: Vec<String>,
    pub read_only: bool,
    // Also accept the key as the last path segment, `/mcp/<key>`, for clients
    // that can't send headers.
    pub key_in_path: bool,
    // The tunnel's public address, only to fill in the connection snippets.
    pub public_url: String,
}

impl Default for Config {
    fn default() -> Self {
        Config {
            enabled: false,
            port: DEFAULT_PORT,
            key: String::new(),
            all_vaults: true,
            vaults: Vec::new(),
            read_only: false,
            key_in_path: false,
            public_url: String::new(),
        }
    }
}

// What the settings panel may change.
#[derive(Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Patch {
    pub enabled: Option<bool>,
    pub port: Option<u16>,
    pub all_vaults: Option<bool>,
    pub vaults: Option<Vec<String>>,
    pub read_only: Option<bool>,
    pub key_in_path: Option<bool>,
    pub public_url: Option<String>,
}

// 256 random bits, URL-safe, with a prefix secret scanners can spot.
pub fn new_key() -> Result<String, String> {
    let mut bytes = [0u8; KEY_BYTES];
    getrandom::fill(&mut bytes).map_err(|_| "No secure random numbers on this system".to_string())?;
    Ok(format!("{KEY_PREFIX}{}", URL_SAFE_NO_PAD.encode(bytes)))
}

// A key this app made (anything else in the file, say a hand-edited short
// one, is replaced).
pub fn is_valid_key(key: &str) -> bool {
    key.strip_prefix(KEY_PREFIX)
        .and_then(|rest| URL_SAFE_NO_PAD.decode(rest).ok())
        .is_some_and(|bytes| bytes.len() == KEY_BYTES)
}

impl Config {
    pub fn apply(&mut self, patch: Patch) -> Result<(), String> {
        if let Some(port) = patch.port {
            if port < 1024 {
                return Err("Choose a port from 1024 to 65535".to_string());
            }
            self.port = port;
        }
        if let Some(url) = patch.public_url {
            let url = url.trim().trim_end_matches('/').to_string();
            let scheme_ok = url.is_empty() || url.starts_with("https://") || url.starts_with("http://");
            if !scheme_ok || url.len() > MAX_URL || url.chars().any(|c| c.is_whitespace() || c.is_control()) {
                return Err("The public URL should look like https://name.example.ts.net".to_string());
            }
            self.public_url = url;
        }
        if let Some(vaults) = patch.vaults {
            let mut seen = std::collections::HashSet::new();
            let mut vaults: Vec<String> = vaults
                .into_iter()
                .filter(|id| !id.is_empty() && id.len() <= 64 && seen.insert(id.clone()))
                .collect();
            vaults.truncate(MAX_VAULTS);
            self.vaults = vaults;
        }
        if let Some(value) = patch.enabled {
            self.enabled = value;
        }
        if let Some(value) = patch.all_vaults {
            self.all_vaults = value;
        }
        if let Some(value) = patch.read_only {
            self.read_only = value;
        }
        if let Some(value) = patch.key_in_path {
            self.key_in_path = value;
        }
        Ok(())
    }

    pub fn exposes(&self, vault_id: &str) -> bool {
        self.all_vaults || self.vaults.iter().any(|id| id == vault_id)
    }
}

// The saved settings, with a key made (and saved) if there is none yet.
pub fn load(path: &Path) -> Result<Config, String> {
    load_or(path, Config::default())
}

// The same, starting from `fresh` when nothing was ever saved. Settings that
// can't be read are never taken for that: they become the defaults (off).
pub fn load_or(path: &Path, fresh: Config) -> Result<Config, String> {
    let mut config = match fs::read_to_string(path) {
        Ok(text) => serde_json::from_str(&text).unwrap_or_default(),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => fresh,
        Err(_) => Config::default(),
    };
    if config.port < 1024 {
        config.port = DEFAULT_PORT;
    }
    if !is_valid_key(&config.key) {
        config.key = new_key()?;
        save(path, &config)?;
    }
    Ok(config)
}

// Written atomically, readable by this user only (it holds the key).
pub fn save(path: &Path, config: &Config) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    let text = serde_json::to_string_pretty(config).map_err(|e| e.to_string())?;
    let tmp = path.with_extension("json.qn-tmp");
    let mut options = fs::OpenOptions::new();
    options.write(true).create(true).truncate(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    {
        use std::io::Write;
        let mut file = options.open(&tmp).map_err(|e| e.to_string())?;
        file.write_all(text.as_bytes()).map_err(|e| e.to_string())?;
        file.sync_all().map_err(|e| e.to_string())?;
    }
    fs::rename(&tmp, path).map_err(|e| {
        let _ = fs::remove_file(&tmp);
        e.to_string()
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn keys_are_long_random_and_url_safe() {
        let a = new_key().unwrap();
        let b = new_key().unwrap();
        assert_ne!(a, b);
        assert!(is_valid_key(&a));
        assert_eq!(a.len(), KEY_PREFIX.len() + 43);
        assert!(a.chars().all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-'));
        assert!(!is_valid_key("qnk_short"));
        assert!(!is_valid_key(""));
    }

    #[test]
    fn defaults_are_safe() {
        let config = Config::default();
        assert!(!config.enabled);
        assert!(!config.key_in_path);
        assert!(!config.read_only);
        assert_eq!(config.port, DEFAULT_PORT);
    }

    #[test]
    fn patches_are_validated() {
        let mut config = Config::default();
        assert!(config.apply(Patch { port: Some(80), ..Patch::default() }).is_err());
        assert!(config.apply(Patch { public_url: Some("javascript:alert(1)".into()), ..Patch::default() }).is_err());
        config.apply(Patch { public_url: Some(" https://box.tail1.ts.net/ ".into()), port: Some(9000), ..Patch::default() }).unwrap();
        assert_eq!(config.public_url, "https://box.tail1.ts.net");
        assert_eq!(config.port, 9000);
        assert!(serde_json::from_str::<Patch>(r#"{"key":"mine"}"#).is_err());
    }

    #[test]
    fn a_fresh_start_is_not_a_broken_file() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join(FILE_NAME);
        let fresh = Config { enabled: true, ..Config::default() };
        assert!(load_or(&path, fresh.clone()).unwrap().enabled);
        fs::write(&path, "{ not json").unwrap();
        assert!(!load_or(&path, fresh).unwrap().enabled);
    }

    #[test]
    fn load_makes_and_keeps_a_key() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join(FILE_NAME);
        let first = load(&path).unwrap();
        assert!(is_valid_key(&first.key));
        assert_eq!(load(&path).unwrap().key, first.key);
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            assert_eq!(fs::metadata(&path).unwrap().permissions().mode() & 0o777, 0o600);
        }
    }
}
