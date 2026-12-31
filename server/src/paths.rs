// What a client may send: vault paths, content hashes, device ids and names.
// Every value is checked before it reaches the index, and none of them ever
// names a file on the server: blobs are stored by their (validated) hash.
//
// A path is a vault-relative file path with `/` separators that every
// desktop system can hold: no root, drive, `.` or `..` segments, no
// backslashes, control characters or characters Windows refuses, no names
// Windows reserves, no hidden (dot) segments (the app never syncs those),
// and limited in length. Paths are compared without case and Unicode
// normalization (NFC + lowercase, like Windows and macOS do): one record per
// identity, which keeps the spelling it was last written with.
use unicode_normalization::UnicodeNormalization;

pub const MAX_PATH_BYTES: usize = 1024;
pub const MAX_SEGMENT_BYTES: usize = 255;
pub const MAX_DEPTH: usize = 32;
const FORBIDDEN: &[char] = &['<', '>', ':', '"', '|', '?', '*', '\\'];
const RESERVED: &[&str] = &[
    "CON", "PRN", "AUX", "NUL", "COM1", "COM2", "COM3", "COM4", "COM5", "COM6", "COM7", "COM8", "COM9", "LPT1",
    "LPT2", "LPT3", "LPT4", "LPT5", "LPT6", "LPT7", "LPT8", "LPT9",
];

pub fn validate_path(path: &str) -> Result<(), &'static str> {
    if path.is_empty() {
        return Err("empty path");
    }
    if path.len() > MAX_PATH_BYTES {
        return Err("path too long");
    }
    let segments: Vec<&str> = path.split('/').collect();
    if segments.len() > MAX_DEPTH {
        return Err("path too deep");
    }
    for segment in segments {
        if segment.is_empty() {
            return Err("empty segment (absolute path or //)");
        }
        if segment.len() > MAX_SEGMENT_BYTES {
            return Err("name too long");
        }
        if segment.starts_with('.') {
            return Err("hidden or relative segment");
        }
        if segment.ends_with('.') || segment.ends_with(' ') {
            return Err("name ends with a dot or space");
        }
        if segment.chars().any(|c| c.is_control() || FORBIDDEN.contains(&c)) {
            return Err("forbidden character");
        }
        let stem = segment.split('.').next().unwrap_or("").trim_end();
        if RESERVED.iter().any(|name| stem.eq_ignore_ascii_case(name)) {
            return Err("reserved name");
        }
    }
    Ok(())
}

// The identity of a path: Unicode NFC, lowercased.
pub fn path_key(path: &str) -> String {
    path.nfc().collect::<String>().to_lowercase()
}

// A SHA-256 hash as 64 lowercase hex digits.
pub fn valid_hash(hash: &str) -> bool {
    hash.len() == 64 && hash.bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}

// Server-made ids (vaults): 32 lowercase hex digits.
pub fn valid_id(id: &str) -> bool {
    id.len() == 32 && id.bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}

// Client-made device ids.
pub fn valid_device(device: &str) -> bool {
    !device.is_empty() && device.len() <= 64 && device.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
}

// A display name (device or vault): trimmed, control characters dropped,
// at most `max` characters. None when nothing is left.
pub fn clean_name(name: &str, max: usize) -> Option<String> {
    let cleaned: String = name.chars().filter(|c| !c.is_control()).take(max).collect();
    let trimmed = cleaned.trim();
    (!trimmed.is_empty()).then(|| trimmed.to_string())
}

// Undo encodeURIComponent; a stray `%` stays as it is.
pub fn percent_decode(value: &str) -> String {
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn accepts_ordinary_paths() {
        for path in ["Note.md", "Projects/Roadmap.md", "attachments/photo 1.png", "Journal/2026-11-28.md", "日本語/メモ.md", "café/naïve résumé.md", "a/b/c/d.txt", "Ünïcödé 🎉.md"] {
            assert_eq!(validate_path(path), Ok(()), "{path}");
        }
    }

    #[test]
    fn refuses_escapes_and_absolute_paths() {
        for path in ["", "/etc/passwd", "../x.md", "a/../b.md", "a/./b.md", ".", "..", "a//b.md", "a/", "C:/x.md", "C:\\x.md", "\\\\server\\share\\x", "a\\b.md", "//server/share"] {
            assert!(validate_path(path).is_err(), "{path:?} should be refused");
        }
    }

    #[test]
    fn refuses_hidden_control_and_windows_names() {
        for path in [".trash/1/a.md", "a/.git/config", "a\u{0}b.md", "a\nb.md", "a\u{7f}.md", "x<y.md", "what?.md", "star*.md", "pipe|.md", "quote\".md", "CON", "con.md", "a/NUL.txt", "lpt1.md", "COM9.tar.gz", "trailing.", "trailing .md/x ", "dir /x.md"] {
            assert!(validate_path(path).is_err(), "{path:?} should be refused");
        }
        assert_eq!(validate_path("console.md"), Ok(()));
        assert_eq!(validate_path("con tent.md"), Ok(()));
    }

    #[test]
    fn limits_lengths() {
        let long_segment = "a".repeat(256);
        assert!(validate_path(&long_segment).is_err());
        assert_eq!(validate_path(&"a".repeat(255)), Ok(()));
        let deep = vec!["d"; 33].join("/");
        assert!(validate_path(&deep).is_err());
        let long = vec!["x".repeat(200); 6].join("/");
        assert!(validate_path(&long).is_err());
    }

    #[test]
    fn keys_ignore_case_and_normalization() {
        assert_eq!(path_key("Notes/Plan.MD"), path_key("notes/plan.md"));
        // "é" precomposed vs e + combining acute.
        assert_eq!(path_key("caf\u{e9}.md"), path_key("cafe\u{301}.md"));
        assert_ne!(path_key("a.md"), path_key("b.md"));
    }

    #[test]
    fn validates_hashes_ids_and_devices() {
        assert!(valid_hash(&"0".repeat(64)));
        assert!(valid_hash("e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"));
        assert!(!valid_hash(&"0".repeat(63)));
        assert!(!valid_hash(&"A".repeat(64)));
        assert!(!valid_hash(&format!("../{}", "0".repeat(61))));
        assert!(valid_id(&"ab".repeat(16)));
        assert!(!valid_id("../../etc"));
        assert!(valid_device("d-3f_9A"));
        assert!(!valid_device(""));
        assert!(!valid_device("a b"));
        assert!(!valid_device(&"a".repeat(65)));
        assert_eq!(clean_name("  Laptop\n ", 64).as_deref(), Some("Laptop"));
        assert_eq!(clean_name("\u{1}\u{2}", 64), None);
        assert_eq!(clean_name("abcdef", 3).as_deref(), Some("abc"));
    }
}
