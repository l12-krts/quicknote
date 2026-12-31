// The note file format of src/lib/noteFile.js, for notes the MCP server
// writes: a one-line metadata comment, then plain Markdown.
//
//   <!-- quicknote: {"id":"n-…","createdAt":"…","updatedAt":"…"} -->
//
// Everything here must produce exactly what the app produces (the tests pin
// strings the JS encodes), so a note written by an agent and one written by
// the app can't be told apart.
use serde_json::Value;
use std::sync::atomic::{AtomicU32, Ordering};

pub const NOTE_EXTENSION: &str = ".md";

#[derive(Clone, Debug, Default, PartialEq)]
pub struct Meta {
    pub id: Option<Value>,
    pub created_at: Option<Value>,
    pub updated_at: Option<Value>,
    pub pinned: bool,
}

impl Meta {
    // The id, when it is one the app keeps (a non-empty string).
    pub fn id_str(&self) -> Option<&str> {
        self.id.as_ref().and_then(Value::as_str).filter(|id| !id.is_empty())
    }

    pub fn time_str(value: &Option<Value>) -> Option<&str> {
        value.as_ref().and_then(Value::as_str).filter(|text| !text.is_empty())
    }
}

#[derive(Debug, PartialEq)]
pub struct NoteFile {
    pub meta: Meta,
    // The header line as it was (with its line break), "" when there is none.
    pub header: String,
    pub body: String,
    pub has_header: bool,
}

// JS truthiness, for `pinned`.
fn truthy(value: &Value) -> bool {
    match value {
        Value::Null => false,
        Value::Bool(b) => *b,
        Value::Number(n) => n.as_f64().is_some_and(|f| f != 0.0 && !f.is_nan()),
        Value::String(s) => !s.is_empty(),
        _ => true,
    }
}

// What JS's `\s` and `trim()` treat as space (Rust's set lacks the BOM).
fn is_js_space(c: char) -> bool {
    c.is_whitespace() || c == '\u{FEFF}'
}

// parseNoteFile: CRLF normalized; the header is
// /^﻿?<!--\s*quicknote:\s*([\s\S]*?)-->[ \t]*(?:\r?\n)?/.
pub fn parse(raw: &str) -> NoteFile {
    let text = raw.replace("\r\n", "\n").replace('\r', "\n");
    let unbom = text.strip_prefix('\u{FEFF}').unwrap_or(&text);
    let headerless = || NoteFile { meta: Meta::default(), header: String::new(), body: unbom.to_string(), has_header: false };
    let Some(rest) = unbom.strip_prefix("<!--") else { return headerless() };
    let rest = rest.trim_start_matches(is_js_space);
    let Some(rest) = rest.strip_prefix("quicknote:") else { return headerless() };
    let rest = rest.trim_start_matches(is_js_space);
    let Some(close) = rest.find("-->") else { return headerless() };
    let json = &rest[..close];
    let mut after = &rest[close + 3..];
    after = after.trim_start_matches([' ', '\t']);
    after = after.strip_prefix('\n').unwrap_or(after);
    let header_len = unbom.len() - after.len();

    let mut meta = Meta::default();
    if let Ok(Value::Object(map)) = serde_json::from_str::<Value>(json.trim_matches(is_js_space)) {
        meta.id = map.get("id").cloned();
        meta.created_at = map.get("createdAt").cloned();
        meta.updated_at = map.get("updatedAt").cloned();
        meta.pinned = map.get("pinned").is_some_and(truthy);
    }
    NoteFile { meta, header: unbom[..header_len].to_string(), body: after.to_string(), has_header: true }
}

// encodeNoteFile: id, then createdAt / updatedAt / pinned when set, in that
// order; `-->` inside a value is escaped so it can't close the comment.
pub fn encode(meta: &Meta, body: &str) -> String {
    let json_of = |value: &Value| serde_json::to_string(value).unwrap_or_else(|_| "null".into());
    let mut fields = Vec::new();
    if let Some(id) = &meta.id {
        fields.push(format!("\"id\":{}", json_of(id)));
    }
    if let Some(value) = meta.created_at.as_ref().filter(|v| truthy(v)) {
        fields.push(format!("\"createdAt\":{}", json_of(value)));
    }
    if let Some(value) = meta.updated_at.as_ref().filter(|v| truthy(v)) {
        fields.push(format!("\"updatedAt\":{}", json_of(value)));
    }
    if meta.pinned {
        fields.push("\"pinned\":true".to_string());
    }
    let json = format!("{{{}}}", fields.join(",")).replace("-->", "--\\u003e");
    format!("<!-- quicknote: {json} -->\n{body}")
}

// ---- Ids and times ------------------------------------------------------------------

fn base36(mut n: u64) -> String {
    const DIGITS: &[u8] = b"0123456789abcdefghijklmnopqrstuvwxyz";
    if n == 0 {
        return "0".into();
    }
    let mut out = Vec::new();
    while n > 0 {
        out.push(DIGITS[(n % 36) as usize]);
        n /= 36;
    }
    out.reverse();
    String::from_utf8(out).unwrap_or_default()
}

static ID_COUNTER: AtomicU32 = AtomicU32::new(0);

// newNoteId: `n-` + time in base 36 + a 2-digit counter + 4 random characters.
pub fn new_note_id(now_ms: u64) -> String {
    let count = (ID_COUNTER.fetch_add(1, Ordering::Relaxed) + 1) % 1296;
    let mut random = [0u8; 4];
    let _ = getrandom::fill(&mut random);
    let tail: String = random.iter().map(|b| base36(u64::from(*b) % 36)).collect();
    format!("n-{}{:0>2}{}", base36(now_ms), base36(u64::from(count)), tail)
}

// Days since 1970-01-01 → (year, month, day), proleptic Gregorian.
fn civil_from_days(days: i64) -> (i64, u32, u32) {
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z.rem_euclid(146_097);
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let day = (doy - (153 * mp + 2) / 5 + 1) as u32;
    let month = if mp < 10 { mp + 3 } else { mp - 9 } as u32;
    let year = yoe + era * 400 + i64::from(month <= 2);
    (year, month, day)
}

fn days_from_civil(year: i64, month: u32, day: u32) -> i64 {
    let year = if month <= 2 { year - 1 } else { year };
    let era = year.div_euclid(400);
    let yoe = year.rem_euclid(400);
    let month = i64::from(month);
    let doy = (153 * (if month > 2 { month - 3 } else { month + 9 }) + 2) / 5 + i64::from(day) - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    era * 146_097 + doe - 719_468
}

// Date#toISOString: `2026-12-06T09:30:00.000Z`.
pub fn iso_time(ms: u64) -> String {
    let ms = ms as i64;
    let (days, rest) = (ms.div_euclid(86_400_000), ms.rem_euclid(86_400_000));
    let (year, month, day) = civil_from_days(days);
    let (h, m, s, milli) = (rest / 3_600_000, rest / 60_000 % 60, rest / 1000 % 60, rest % 1000);
    format!("{year:04}-{month:02}-{day:02}T{h:02}:{m:02}:{s:02}.{milli:03}Z")
}

// Milliseconds of an ISO time like the ones the app writes (`Z` or ±hh:mm,
// optional fraction), or None.
pub fn parse_iso_time(text: &str) -> Option<i64> {
    let b = text.trim().as_bytes();
    let num = |from: usize, len: usize| -> Option<i64> {
        let part = b.get(from..from + len)?;
        part.iter().all(u8::is_ascii_digit).then(|| std::str::from_utf8(part).ok()?.parse().ok())?
    };
    if b.len() < 19 || b[4] != b'-' || b[7] != b'-' || !matches!(b[10], b'T' | b't' | b' ') || b[13] != b':' || b[16] != b':' {
        return None;
    }
    let (year, month, day) = (num(0, 4)?, num(5, 2)?, num(8, 2)?);
    let (hour, minute, second) = (num(11, 2)?, num(14, 2)?, num(17, 2)?);
    if !(1..=12).contains(&month) || !(1..=31).contains(&day) || hour > 23 || minute > 59 || second > 59 {
        return None;
    }
    let mut i = 19;
    let mut millis = 0;
    if b.get(i) == Some(&b'.') {
        let start = i + 1;
        i = start;
        while b.get(i).is_some_and(u8::is_ascii_digit) {
            i += 1;
        }
        if i == start {
            return None;
        }
        let digits = std::str::from_utf8(&b[start..i.min(start + 3)]).ok()?;
        millis = format!("{digits:0<3}").parse::<i64>().ok()?;
    }
    let offset = match b.get(i) {
        Some(b'Z' | b'z') if i + 1 == b.len() => 0,
        Some(sign @ (b'+' | b'-')) if i + 6 == b.len() && b[i + 3] == b':' => {
            let minutes = num(i + 1, 2)? * 60 + num(i + 4, 2)?;
            if *sign == b'+' { minutes } else { -minutes }
        }
        _ => return None,
    };
    let days = days_from_civil(year, month as u32, day as u32);
    Some(((days * 24 + hour) * 60 + minute - offset) * 60_000 + second * 1000 + millis)
}

// ---- File names ---------------------------------------------------------------------

pub fn is_windows_reserved(stem: &str) -> bool {
    let lower = stem.to_ascii_lowercase();
    matches!(lower.as_str(), "con" | "prn" | "aux" | "nul")
        || ((lower.starts_with("com") || lower.starts_with("lpt"))
            && lower.len() == 4
            && matches!(lower.as_bytes()[3], b'1'..=b'9'))
}

// `trim()`, then drop trailing dots and spaces.
fn strip_segment_edges(text: &str) -> &str {
    text.trim_matches(is_js_space).trim_end_matches(['.', ' '])
}

// safePathSegment: a name that is safe as one file or folder name on
// Windows, macOS and Linux.
pub fn safe_path_segment(value: &str, fallback: &str) -> String {
    let cleaned: String = value
        .chars()
        .map(|c| if c == '\\' || c == '/' { '-' } else { c })
        .filter(|c| !matches!(c, '<' | '>' | ':' | '"' | '|' | '?' | '*') && !('\u{0}'..='\u{1F}').contains(c))
        .collect();
    let sliced: String = strip_segment_edges(&cleaned).chars().take(120).collect();
    let segment = strip_segment_edges(&sliced).trim_start_matches('.');
    let segment = if segment.is_empty() { fallback } else { segment };
    let stem_len = segment.find('.').unwrap_or(segment.len());
    if is_windows_reserved(segment[..stem_len].trim_matches(is_js_space)) {
        return format!("{}_{}", &segment[..stem_len], &segment[stem_len..]);
    }
    segment.to_string()
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn meta(id: &str, created: Option<&str>, updated: Option<&str>, pinned: bool) -> Meta {
        Meta {
            id: Some(json!(id)),
            created_at: created.map(|t| json!(t)),
            updated_at: updated.map(|t| json!(t)),
            pinned,
        }
    }

    // Strings produced by noteFile.js's encodeNoteFile for the same input.
    #[test]
    fn encode_matches_note_file_js() {
        let m = meta("n-1", Some("2024-01-01T00:00:00.000Z"), Some("2024-01-02T00:00:00.000Z"), true);
        assert_eq!(
            encode(&m, "# Hi\nthere"),
            "<!-- quicknote: {\"id\":\"n-1\",\"createdAt\":\"2024-01-01T00:00:00.000Z\",\"updatedAt\":\"2024-01-02T00:00:00.000Z\",\"pinned\":true} -->\n# Hi\nthere"
        );
        assert_eq!(encode(&meta("n-2", None, None, false), ""), "<!-- quicknote: {\"id\":\"n-2\"} -->\n");
        // Escapes as JSON.stringify does; `-->` can't close the comment.
        assert_eq!(
            encode(&meta("a-->b \"q\" é\u{1}\t", None, None, false), "x"),
            "<!-- quicknote: {\"id\":\"a--\\u003eb \\\"q\\\" é\\u0001\\t\"} -->\nx"
        );
    }

    #[test]
    fn parse_matches_note_file_js() {
        let parsed = parse("<!-- quicknote: {\"id\":\"n-1\",\"createdAt\":\"2024-01-01T00:00:00.000Z\",\"pinned\":true} -->\n# Hi\r\nthere");
        assert!(parsed.has_header);
        assert_eq!(parsed.meta.id_str(), Some("n-1"));
        assert_eq!(Meta::time_str(&parsed.meta.created_at), Some("2024-01-01T00:00:00.000Z"));
        assert!(parsed.meta.pinned);
        assert_eq!(parsed.body, "# Hi\nthere");

        let plain = parse("\u{FEFF}# Title\r\nline\r\n");
        assert!(!plain.has_header);
        assert_eq!(plain.body, "# Title\nline\n");
        assert_eq!(plain.meta, Meta::default());

        let broken = parse("<!-- quicknote: {oops -->\nbody");
        assert!(broken.has_header);
        assert_eq!(broken.meta, Meta::default());
        assert_eq!(broken.body, "body");

        let escaped = parse(&encode(&meta("a-->b", None, None, false), "x"));
        assert_eq!(escaped.meta.id_str(), Some("a-->b"));
        assert_eq!(escaped.body, "x");

        // Spaces around, a comment that isn't ours.
        assert_eq!(parse("<!--  quicknote:  {\"id\":\"x\"}  -->  \nbody").body, "body");
        assert!(!parse("<!-- other: {} -->\nbody").has_header);
    }

    #[test]
    fn round_trip_keeps_body_and_meta() {
        let m = meta("n-9", Some("2024-03-01T10:00:00.000Z"), Some("2024-03-02T10:00:00.000Z"), false);
        let body = "line 1\n\n```\n<!-- quicknote: {} -->\n```\n";
        let parsed = parse(&encode(&m, body));
        assert_eq!(parsed.meta, m);
        assert_eq!(parsed.body, body);
    }

    #[test]
    fn ids_look_like_the_apps() {
        let id = new_note_id(1_733_480_000_000);
        assert!(id.starts_with(&format!("n-{}", base36(1_733_480_000_000))));
        assert_eq!(id.len(), 2 + base36(1_733_480_000_000).len() + 2 + 4);
        assert!(id[2..].chars().all(|c| c.is_ascii_digit() || c.is_ascii_lowercase()));
        assert_ne!(new_note_id(1), new_note_id(1));
    }

    #[test]
    fn iso_times_round_trip() {
        assert_eq!(iso_time(0), "1970-01-01T00:00:00.000Z");
        assert_eq!(iso_time(1_704_067_200_123), "2024-01-01T00:00:00.123Z");
        assert_eq!(iso_time(1_709_164_800_000), "2024-02-29T00:00:00.000Z");
        for ms in [0, 951_782_400_000, 1_704_067_200_123, 4_102_444_799_999] {
            assert_eq!(parse_iso_time(&iso_time(ms)), Some(ms as i64));
        }
        assert_eq!(parse_iso_time("2024-01-01T01:00:00+01:00"), Some(1_704_067_200_000));
        assert_eq!(parse_iso_time("2024-01-01T00:00:00.5Z"), Some(1_704_067_200_500));
        assert_eq!(parse_iso_time("yesterday"), None);
        assert_eq!(parse_iso_time("2024-13-01T00:00:00Z"), None);
    }

    // The cases of tests/noteFile.test.mjs, plus a few more.
    #[test]
    fn safe_path_segment_matches_note_file_js() {
        assert_eq!(safe_path_segment("con", "Untitled"), "con_");
        assert_eq!(safe_path_segment("nul.txt", "Untitled"), "nul_.txt");
        assert_eq!(safe_path_segment("COM1", "Untitled"), "COM1_");
        assert_eq!(safe_path_segment("com0", "Untitled"), "com0");
        assert_eq!(safe_path_segment("  trailing. ", "Untitled"), "trailing");
        assert_eq!(safe_path_segment("..hidden", "Untitled"), "hidden");
        assert_eq!(safe_path_segment("", "Untitled"), "Untitled");
        assert_eq!(safe_path_segment("...", "Folder"), "Folder");
        assert_eq!(safe_path_segment("a<b>c?", "Untitled"), "abc");
        assert_eq!(safe_path_segment("x/y:z", "Untitled"), "x-yz");
        assert_eq!(safe_path_segment("tab\there", "Untitled"), "tabhere");
        assert_eq!(safe_path_segment(&"é".repeat(130), "Untitled").chars().count(), 120);
        assert_eq!(safe_path_segment("😀 note", "Untitled"), "😀 note");
    }
}
