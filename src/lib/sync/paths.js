// Which files of a vault sync, and the rules a synced path must follow (the
// same as the server's, server/src/paths.rs): every desktop system must be
// able to hold it. Paths are compared without case or Unicode normalization
// differences, like Windows and macOS compare file names. Pure.

const MAX_PATH_BYTES = 1024;
const MAX_SEGMENT_BYTES = 255;
const MAX_DEPTH = 32;
const FORBIDDEN = /[<>:"|?*\\\u0000-\u001f\u007f-\u009f]/;
const RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i;
// Files systems and other apps leave behind, never the user's.
const JUNK = new Set(['.ds_store', 'thumbs.db', 'desktop.ini', 'ehthumbs.db', 'icon\r']);

const bytes = (text) => new TextEncoder().encode(text).length;

// The identity of a path (what the server calls its key).
export function syncKey(path) {
  return String(path ?? '').normalize('NFC').toLowerCase();
}

// Is the file at `a` spelled differently at `b` (the same syncKey)? Only the
// file's own name counts, not its folders': a file can't be renamed into
// another spelling of a folder where the system ignores case. A difference
// in Unicode normalization alone (older macOS) is none.
export function respelled(a, b) {
  const name = (path) => path.slice(path.lastIndexOf('/') + 1).normalize('NFC');
  return name(a) !== name(b);
}

// Why a path can't be synced, or null if it can.
export function pathProblem(path) {
  const value = String(path ?? '');
  if (!value) return 'empty path';
  if (bytes(value) > MAX_PATH_BYTES) return 'path too long';
  const segments = value.split('/');
  if (segments.length > MAX_DEPTH) return 'path too deep';
  for (const segment of segments) {
    if (!segment) return 'empty segment';
    if (bytes(segment) > MAX_SEGMENT_BYTES) return 'name too long';
    if (segment.startsWith('.')) return 'hidden name';
    if (/[. ]$/.test(segment)) return 'name ends with a dot or space';
    if (FORBIDDEN.test(segment)) return 'character other systems refuse';
    if (RESERVED.test(segment.split('.')[0].trimEnd())) return 'name reserved on Windows';
  }
  return null;
}

// Files that are the app's own or the system's, never synced: the trash,
// half-written temp files, hidden files and OS clutter.
export function isExcluded(path) {
  const value = String(path ?? '');
  const segments = value.split('/');
  const name = segments[segments.length - 1].toLowerCase();
  if (segments.some((segment) => segment.startsWith('.') || segment === 'node_modules')) return true;
  if (name.endsWith('.qn-tmp') || JUNK.has(name)) return true;
  // Office lock files ("~$Report.docx").
  return name.startsWith('~$');
}

// Can the file at `path` be merged line by line (else both versions are kept)?
export function isMergeable(path) {
  return /\.(md|markdown|txt)$/i.test(String(path ?? ''));
}

export function isNote(path) {
  return /\.md$/i.test(String(path ?? ''));
}

// "Plan.md" → "Plan (conflict Laptop 2026-12-06).md", numbered when taken
// (`taken`: a Set of syncKeys).
export function conflictName(path, deviceName, date, taken = new Set()) {
  const slash = path.lastIndexOf('/');
  const folder = slash === -1 ? '' : path.slice(0, slash + 1);
  const name = path.slice(slash + 1);
  const dot = name.lastIndexOf('.');
  const stem = dot > 0 ? name.slice(0, dot) : name;
  const ext = dot > 0 ? name.slice(dot) : '';
  const device = String(deviceName || 'device').replace(/[<>:"|?*\\/\u0000-\u001f]/g, '').trim().slice(0, 40) || 'device';
  const day = date.toISOString().slice(0, 10);
  const label = `conflict ${device} ${day}`;
  for (let n = 1; ; n += 1) {
    const candidate = `${folder}${stem} (${label}${n > 1 ? ` ${n}` : ''})${ext}`;
    if (!taken.has(syncKey(candidate))) return candidate;
  }
}

// "Untitled.md" → "Untitled 1.md", the first free one.
export function freeName(path, taken) {
  const slash = path.lastIndexOf('/');
  const folder = slash === -1 ? '' : path.slice(0, slash + 1);
  const name = path.slice(slash + 1);
  const dot = name.lastIndexOf('.');
  const stem = dot > 0 ? name.slice(0, dot) : name;
  const ext = dot > 0 ? name.slice(dot) : '';
  for (let n = 1; ; n += 1) {
    const candidate = `${folder}${stem} ${n}${ext}`;
    if (!taken.has(syncKey(candidate))) return candidate;
  }
}
