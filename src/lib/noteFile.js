// A note on disk: `<folder>/<title>.md`, starting with a one-line metadata
// comment, then plain Markdown:
//
//   <!-- quicknote: {"id":"n-…","createdAt":"…","updatedAt":"…"} -->
//   # Plan
//   …
//
// The file's name is its title and its folder is its folder: rename or move a
// file outside the app and the note follows. The comment only carries what a
// path can't (a stable id for links and history, timestamps, pinned). Pure, no
// Tauri or DOM imports, so Node can test it.

import { isExcluded } from './sync/paths.js';

const HEADER = /^﻿?<!--\s*quicknote:\s*([\s\S]*?)-->[ \t]*(?:\r?\n)?/;
const WINDOWS_RESERVED_NAME = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i;

export const NOTE_EXTENSION = '.md';
export const ATTACHMENTS_DIR = 'attachments';

// File systems and sync take names of up to 255 bytes: this leaves room for an
// extension and a number.
const MAX_NAME_CHARS = 120;
const MAX_NAME_BYTES = 240;
const encoder = new TextEncoder();

// Cut by code points, so never in half of a surrogate pair (an emoji).
function sliceChars(text, maxLength, maxBytes) {
  const chars = [];
  let bytes = 0;
  for (const char of text) {
    bytes += encoder.encode(char).length;
    if (chars.length === maxLength || bytes > maxBytes) break;
    chars.push(char);
  }
  return chars.join('');
}

function stripSegmentEdges(text) {
  return text.trim().replace(/[. ]+$/g, '');
}

// A name that is safe as one file or folder name on Windows, macOS and Linux.
// `reserved`: characters to leave free for what comes after it.
export function safePathSegment(value, fallback = 'Untitled', reserved = 0) {
  const cleaned = String(value ?? '')
    .replace(/[\\/]/g, '-')
    .replace(/[<>:"|?*\u0000-\u001F\u007F-\u009F]/g, '');
  const segment = stripSegmentEdges(sliceChars(stripSegmentEdges(cleaned), MAX_NAME_CHARS - reserved, MAX_NAME_BYTES - reserved)).replace(/^\.+/, '') || fallback;
  // Windows reserves device names even with an extension ("nul.txt" is NUL).
  const stemLength = segment.indexOf('.') === -1 ? segment.length : segment.indexOf('.');
  if (WINDOWS_RESERVED_NAME.test(segment.slice(0, stemLength).trim())) {
    return `${segment.slice(0, stemLength)}_${segment.slice(stemLength)}`;
  }
  return segment;
}

// The name a file gets as an attachment: one that syncs, with its extension
// whole. Sync passes over some names (Office's lock files "~$…", Thumbs.db).
export function attachmentName(value) {
  const name = String(value ?? '');
  const ext = name.match(/.(\.[A-Za-z0-9]{1,10})$/s)?.[1] || '';
  let safe = safePathSegment(name.slice(0, name.length - ext.length), 'attachment', ext.length) + ext;
  if (/\.qn-tmp$/i.test(safe)) safe += '_';
  return isExcluded(safe) ? `_${safe}` : safe;
}

// Identity for path sets/maps. Windows and macOS file names ignore case.
export function pathKey(path) {
  return String(path ?? '').replace(/\\/g, '/').toLowerCase();
}

export function joinPath(...parts) {
  return parts
    .flatMap((part) => String(part ?? '').split(/[\\/]/))
    .filter((part) => part && part !== '.')
    .join('/');
}

export function parentPath(path) {
  return String(path ?? '').split('/').slice(0, -1).join('/');
}

export function baseName(path) {
  return String(path ?? '').split('/').pop() || '';
}

export function isNotePath(path) {
  return /\.md$/i.test(String(path ?? ''));
}

// What a note's path says about it: its title and folder.
export function noteLocation(path) {
  const clean = joinPath(path);
  return {
    folder: parentPath(clean),
    title: baseName(clean).replace(/\.md$/i, '')
  };
}

export function notePathFor(folder, title) {
  return joinPath(folder, `${safePathSegment(title)}${NOTE_EXTENSION}`);
}

// { meta, content, hasHeader }. Files written by other apps have no header:
// their metadata is empty and their whole text is content.
export function parseNoteFile(raw) {
  const text = String(raw ?? '').replace(/\r\n?/g, '\n');
  const match = text.match(HEADER);
  if (!match) return { meta: {}, content: text.replace(/^﻿/, ''), hasHeader: false };
  let meta = {};
  try {
    const parsed = JSON.parse(match[1].trim());
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) meta = parsed;
  } catch {
    // A broken comment is still a header: drop it rather than show it.
  }
  return { meta, content: text.slice(match[0].length), hasHeader: true };
}

// Deterministic: the same note always encodes to the same text, so a save can
// skip a file whose text hasn't changed.
export function encodeNoteFile(meta, content) {
  const header = { id: meta?.id };
  if (meta?.createdAt) header.createdAt = meta.createdAt;
  if (meta?.updatedAt) header.updatedAt = meta.updatedAt;
  if (meta?.pinned) header.pinned = true;
  // '-->' can only occur inside a JSON string, where '>' may be escaped; that
  // keeps a value from closing the comment early.
  const json = JSON.stringify(header).replace(/-->/g, '--\\u003e');
  return `<!-- quicknote: ${json} -->\n${String(content ?? '')}`;
}

let idCounter = 0;
export function newNoteId(now = Date.now()) {
  idCounter = (idCounter + 1) % 1296;
  return `n-${now.toString(36)}${idCounter.toString(36).padStart(2, '0')}${Math.random().toString(36).slice(2, 6)}`;
}

// Most-recent-first ordering key (modified time, then created).
export function noteTimestamp(note) {
  for (const value of [note?.updatedAt, note?.createdAt]) {
    const time = value ? Date.parse(value) : NaN;
    if (Number.isFinite(time)) return time;
  }
  return Number(note?.mtime) || 0;
}

// `name` inside `folder`, with ` 1`, ` 2`, … before the extension until it is
// not in `taken` (a Set of pathKey()s).
export function uniqueName(folder, name, taken) {
  const dot = name.lastIndexOf('.');
  const stem = dot > 0 ? name.slice(0, dot) : name;
  const ext = dot > 0 ? name.slice(dot) : '';
  let candidate = joinPath(folder, name);
  for (let n = 1; taken.has(pathKey(candidate)); n += 1) {
    candidate = joinPath(folder, `${stem} ${n}${ext}`);
  }
  return candidate;
}

// A Markdown link destination for a vault path: plain when it can be,
// otherwise in <angle brackets> (spaces and parentheses are fine there).
export function markdownDestination(path) {
  const value = String(path ?? '');
  if (/^[^\s()<>]+$/.test(value)) return value;
  return `<${value.replace(/[<>]/g, (c) => encodeURIComponent(c))}>`;
}

// The inverse: a destination as written in a link, as a path or URL.
export function destinationValue(dest) {
  const value = String(dest ?? '').trim();
  if (value.startsWith('<') && value.endsWith('>')) return value.slice(1, -1);
  return value.split(/\s+/)[0];
}
