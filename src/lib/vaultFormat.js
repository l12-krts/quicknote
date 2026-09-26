// Pure helpers for the on-disk vault format: file naming, note (de)serialization
// and asset reference extraction. No Tauri or DOM imports, so Node can test them.
import { BLOCK_TOKEN_REGEX, unescapeBlockContent } from './blockTokens.js';

const WINDOWS_RESERVED_NAME = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i;
const METADATA_COMMENT = /^<!--\s*quicknote:\s*([\s\S]*?)-->[ \t]*\n?/;

// Slice by code points so a cut never leaves half of a surrogate pair (an emoji),
// which would make the path unencodable.
function sliceChars(text, maxLength) {
  return Array.from(text).slice(0, maxLength).join('');
}

function stripSegmentEdges(text) {
  return text.trim().replace(/[. ]+$/g, '');
}

export function safePathSegment(value, fallback = 'Untitled Note') {
  const cleaned = String(value || fallback)
    .replace(/[\\/]/g, '-')
    .replace(/[<>:"|?*\u0000-\u001F]/g, '');
  const segment = stripSegmentEdges(sliceChars(stripSegmentEdges(cleaned), 120)) || fallback;

  // Windows reserves device names even with an extension ("nul.txt" is NUL), so
  // the underscore goes right after the reserved stem.
  const stemLength = segment.indexOf('.') === -1 ? segment.length : segment.indexOf('.');
  if (WINDOWS_RESERVED_NAME.test(segment.slice(0, stemLength).trim())) {
    return `${segment.slice(0, stemLength)}_${segment.slice(stemLength)}`;
  }
  return segment;
}

// Where a note lives inside the vault. Folders come only from note.folder, so a
// '/' or '\' typed into a title can never create directories.
export function splitNoteLocation(note) {
  const folderSegments = String(note?.folder || '')
    .split(/[\\/]/)
    .map((part) => part.trim())
    .filter((part) => part && part !== '.' && part !== '..')
    .map((part) => safePathSegment(part, 'Folder'));
  const title = safePathSegment(note?.title, 'Untitled Note');

  return {
    title,
    folder: folderSegments.join('/'),
    relativePath: [...folderSegments, `${title}.md`].join('/')
  };
}

// Deterministic: an unchanged note always encodes to the identical string, which
// lets the save pass skip files whose text hasn't changed.
export function encodeNoteFile(note, folder = '') {
  const meta = {
    id: note.id,
    title: String(note.title || 'Untitled Note'),
    folder,
    manuallyRenamed: Boolean(note.manuallyRenamed),
    createdAt: note.createdAt || null,
    updatedAt: note.updatedAt || note.createdAt || null
  };
  // '-->' can only occur inside a JSON string, where '>' is an equivalent
  // escape; this keeps a title like "a --> b" from closing the comment early.
  const json = JSON.stringify(meta).replace(/-->/g, '--\\u003e');
  return `<!-- quicknote: ${json} -->\n${String(note.content || '')}`;
}

// An old title-splitting bug filed notes under folders cut out of a block
// token (a title like `table+block{… "Cost / unit" …}` became folders at its
// '/'). A folder with such a segment is dropped on load, so the note moves back
// to the vault root on its next save.
export function withoutLegacyJunkFolder(folder) {
  const value = String(folder || '');
  return value.split(/[\\/]/).some((segment) => segment.includes('+block{')) ? '' : value;
}

export function parseNoteFile(raw, relativePath) {
  const text = String(raw || '').replace(/^﻿/, '').replace(/\r\n/g, '\n');
  // Capture everything up to the comment close rather than the first '}', so
  // titles that contain '}' don't truncate the metadata JSON.
  const match = text.match(METADATA_COMMENT);
  let metadata = {};
  let content = text;

  if (match) {
    try {
      const parsed = JSON.parse(match[1].trim());
      metadata = parsed && typeof parsed === 'object' ? parsed : {};
      content = text.slice(match[0].length);
    } catch {
      metadata = {};
    }
  }

  const pathParts = relativePath.replace(/\\/g, '/').split('/').filter(Boolean);
  const fileName = pathParts.pop() || 'Untitled Note.md';
  const fallbackTitle = fileName.replace(/\.md$/i, '');

  return {
    id: metadata.id || `note-${relativePath}`,
    title: metadata.title || fallbackTitle,
    folder: withoutLegacyJunkFolder(metadata.folder || pathParts.join('/')),
    manuallyRenamed: metadata.manuallyRenamed || false,
    createdAt: metadata.createdAt || null,
    updatedAt: metadata.updatedAt || null,
    path: relativePath,
    content
  };
}

// Most-recent-first ordering key for a note (modified time, then created).
export function noteTimestamp(note) {
  const updated = note?.updatedAt ? Date.parse(note.updatedAt) : NaN;
  if (Number.isFinite(updated)) return updated;
  const created = note?.createdAt ? Date.parse(note.createdAt) : NaN;
  return Number.isFinite(created) ? created : 0;
}

export function extractAssetsFromContent(content) {
  // Match any block; an asset is any block whose JSON payload carries a
  // relativePath (image, img, video, file, doc, ...). Keeping this type-agnostic
  // means new block types automatically participate in asset cleanup.
  const assets = new Set();

  for (const match of String(content || '').matchAll(BLOCK_TOKEN_REGEX)) {
    const blockContent = unescapeBlockContent(match[2]);
    try {
      const data = JSON.parse(blockContent);
      if (data && data.relativePath) {
        assets.add(data.relativePath);
      }
    } catch {
      // Not JSON or missing relativePath
    }
  }
  return assets;
}

// Identity for path sets/maps. Windows and macOS filenames are case-insensitive,
// so 'Foo.md' and 'foo.md' are the same file.
export function pathKey(relativePath) {
  return String(relativePath).replace(/\\/g, '/').toLowerCase();
}

// Two notes can resolve to the same filename (e.g. same auto-title); give
// collisions a stable, id-based suffix so neither note is overwritten.
export function disambiguateRelativePath(relativePath, note, usedKeys) {
  if (!usedKeys.has(pathKey(relativePath))) return relativePath;
  const suffix = String(note?.id || '').replace(/[^a-zA-Z0-9_-]/g, '').slice(-6) || String(usedKeys.size + 1);
  let candidate = relativePath.replace(/\.md$/i, ` (${suffix}).md`);
  let counter = 2;
  while (usedKeys.has(pathKey(candidate))) {
    candidate = relativePath.replace(/\.md$/i, ` (${suffix}-${counter}).md`);
    counter += 1;
  }
  return candidate;
}
