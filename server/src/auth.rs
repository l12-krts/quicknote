// The access key: one bearer token for the whole server, compared in
// constant time, with failed attempts rate-limited per client address.
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::fs;
use std::io::Write;
use std::net::IpAddr;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::{Duration, Instant};

pub const KEY_FILE: &str = "access-key";
// Keys people choose themselves (QUICKNOTE_SYNC_KEY) must be at least this long.
pub const MIN_KEY_LENGTH: usize = 16;
const MAX_FAILURES: u32 = 10;
const FAILURE_WINDOW: Duration = Duration::from_secs(10 * 60);
const MAX_TRACKED: usize = 10_000;

// 32 random bytes, base64url without padding (43 characters).
pub fn generate_key() -> String {
    let mut bytes = [0u8; 32];
    getrandom::getrandom(&mut bytes).expect("the system has no random source");
    const ALPHABET: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
    let mut out = String::with_capacity(43);
    let mut buffer = 0u32;
    let mut bits = 0;
    for byte in bytes {
        buffer = (buffer << 8) | byte as u32;
        bits += 8;
        while bits >= 6 {
            bits -= 6;
            out.push(ALPHABET[((buffer >> bits) & 63) as usize] as char);
        }
    }
    if bits > 0 {
        out.push(ALPHABET[((buffer << (6 - bits)) & 63) as usize] as char);
    }
    out
}

pub fn key_path(data_dir: &Path) -> PathBuf {
    data_dir.join(KEY_FILE)
}

// The key stored in the data folder, or a new one saved there (readable by
// this user only). Returns (key, newly created).
pub fn load_or_create_key(data_dir: &Path) -> std::io::Result<(String, bool)> {
    let path = key_path(data_dir);
    if let Ok(text) = fs::read_to_string(&path) {
        let key = text.trim().to_string();
        if key.len() >= MIN_KEY_LENGTH {
            return Ok((key, false));
        }
    }
    fs::create_dir_all(data_dir)?;
    let key = generate_key();
    let mut options = fs::OpenOptions::new();
    options.write(true).create(true).truncate(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    let mut file = options.open(&path)?;
    file.write_all(key.as_bytes())?;
    file.write_all(b"\n")?;
    file.sync_all()?;
    Ok((key, true))
}

// Equal keys, without the time taken depending on where they differ (both
// are hashed first, so their lengths don't show either).
pub fn keys_match(given: &str, expected: &str) -> bool {
    let a = Sha256::digest(given.as_bytes());
    let b = Sha256::digest(expected.as_bytes());
    a.iter().zip(b.iter()).fold(0u8, |acc, (x, y)| acc | (x ^ y)) == 0
}

// Failed attempts per client address in a sliding-ish window.
#[derive(Default)]
pub struct FailureLimiter {
    entries: Mutex<HashMap<IpAddr, (u32, Instant)>>,
}

impl FailureLimiter {
    // Seconds to wait when this address is locked out.
    pub fn blocked(&self, ip: IpAddr) -> Option<u64> {
        let entries = self.entries.lock().unwrap_or_else(|p| p.into_inner());
        let (count, since) = entries.get(&ip)?;
        let elapsed = since.elapsed();
        (*count >= MAX_FAILURES && elapsed < FAILURE_WINDOW).then(|| (FAILURE_WINDOW - elapsed).as_secs().max(1))
    }

    pub fn fail(&self, ip: IpAddr) {
        let mut entries = self.entries.lock().unwrap_or_else(|p| p.into_inner());
        if entries.len() >= MAX_TRACKED {
            entries.retain(|_, (_, since)| since.elapsed() < FAILURE_WINDOW);
        }
        let entry = entries.entry(ip).or_insert((0, Instant::now()));
        if entry.1.elapsed() >= FAILURE_WINDOW {
            *entry = (0, Instant::now());
        }
        entry.0 += 1;
    }

    pub fn succeed(&self, ip: IpAddr) {
        self.entries.lock().unwrap_or_else(|p| p.into_inner()).remove(&ip);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn generated_keys_are_long_and_distinct() {
        let a = generate_key();
        let b = generate_key();
        assert_eq!(a.len(), 43);
        assert_ne!(a, b);
        assert!(a.bytes().all(|c| c.is_ascii_alphanumeric() || c == b'-' || c == b'_'));
    }

    #[test]
    fn compares_keys() {
        assert!(keys_match("secret-key-123456", "secret-key-123456"));
        assert!(!keys_match("secret-key-123457", "secret-key-123456"));
        assert!(!keys_match("", "secret-key-123456"));
        assert!(!keys_match("secret-key-1234567", "secret-key-123456"));
    }

    #[test]
    fn stores_the_key_once() {
        let dir = tempfile::tempdir().unwrap();
        let (key, created) = load_or_create_key(dir.path()).unwrap();
        assert!(created);
        let (again, created) = load_or_create_key(dir.path()).unwrap();
        assert!(!created);
        assert_eq!(key, again);
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = fs::metadata(key_path(dir.path())).unwrap().permissions().mode();
            assert_eq!(mode & 0o077, 0);
        }
    }

    #[test]
    fn locks_out_after_repeated_failures() {
        let limiter = FailureLimiter::default();
        let ip: IpAddr = "203.0.113.7".parse().unwrap();
        let other: IpAddr = "203.0.113.8".parse().unwrap();
        for _ in 0..MAX_FAILURES - 1 {
            limiter.fail(ip);
        }
        assert!(limiter.blocked(ip).is_none());
        limiter.fail(ip);
        assert!(limiter.blocked(ip).is_some());
        assert!(limiter.blocked(other).is_none());
        limiter.succeed(ip);
        assert!(limiter.blocked(ip).is_none());
    }
}
