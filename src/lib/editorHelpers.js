// Pure editor helpers: `:command` triggers, block-textarea auto-pairing and
// what a chip opens. No DOM or Tauri imports, so Node can test them.

// ---- :command triggers ----------------------------------------------------

// The `:keyword` right before the caret, only at a word start (start of the text
// or after whitespace), so `http://host:code` or `1:math` never trigger.
// `start` is the index of the ':' — the whitespace before it is kept.
export function matchTrailingCommand(textBefore, keywordPattern) {
  const text = String(textBefore ?? '');
  const match = text.match(new RegExp(`(?:^|\\s):(${keywordPattern})$`));
  if (!match) return null;
  return { keyword: match[1], start: text.length - match[1].length - 1 };
}

// ---- Block textarea auto-pairing -------------------------------------------

const PAIRS = { '(': ')', '[': ']', '{': '}', '<': '>', '"': '"', "'": "'", '`': '`' };
const CLOSERS = new Set(Object.values(PAIRS));
const QUOTES = new Set(['"', "'", '`']);

// What a key does to the block textarea: the next { value, selectionStart,
// selectionEnd }, or null to let the browser handle the key.
export function autoPairEdit(value, selectionStart, selectionEnd, key) {
  const text = String(value ?? '');
  const start = selectionStart;
  const end = selectionEnd;
  const caret = (position) => ({ selectionStart: position, selectionEnd: position });

  if (key === 'Backspace') {
    // Caret inside an empty pair: delete both halves.
    if (start !== end || start === 0) return null;
    const open = text[start - 1];
    if (!PAIRS[open] || text[start] !== PAIRS[open]) return null;
    return { value: text.slice(0, start - 1) + text.slice(start + 1), ...caret(start - 1) };
  }

  if (start !== end) {
    const close = PAIRS[key];
    if (!close) return null;
    // Wrap the selection and keep it selected.
    return {
      value: text.slice(0, start) + key + text.slice(start, end) + close + text.slice(end),
      selectionStart: start + 1,
      selectionEnd: end + 1
    };
  }

  // Typing the closing char that is already next just steps over it.
  if (CLOSERS.has(key) && text[start] === key) {
    return { value: text, ...caret(start + 1) };
  }

  const close = PAIRS[key];
  if (!close) return null;
  // A quote right after a letter or digit is an apostrophe / closing quote (don't).
  if (QUOTES.has(key) && /[\p{L}\p{N}]$/u.test(text.slice(0, start))) return null;
  return { value: text.slice(0, start) + key + close + text.slice(start), ...caret(start + 1) };
}

// ---- Heading serialization ---------------------------------------------------

// What a <br> or nested line inside a heading turns into: a Markdown heading is
// one line, so a break becomes a single space when more content follows (never
// doubled after whitespace or the `# ` marker) and nothing when it is trailing.
export function headingBreakText(textSoFar, contentFollows) {
  if (!contentFollows) return '';
  return /\s$/.test(String(textSoFar ?? '')) ? '' : ' ';
}

// ---- Executables -------------------------------------------------------------

// Display only: the file chip shows these with the EXE glyph. What an "open"
// actually does is decided by the `open_asset` command's allow-list in
// src-tauri/src/lib.rs (anything not on it is shown in its folder, not run).
export const EXECUTABLE_EXTENSIONS = new Set([
  'exe', 'msi', 'bat', 'cmd', 'com', 'scr', 'ps1', 'vbs', 'vbe', 'js', 'jse', 'wsf', 'wsh', 'hta', 'msc', 'lnk',
  'reg', 'jar', 'app', 'sh', 'run', 'appimage', 'desktop', 'cpl', 'pif', 'url', 'appref-ms', 'chm',
  'application', 'inf', 'scf'
]);

function extensionOf(name) {
  const dot = name.lastIndexOf('.');
  return dot === -1 ? '' : name.slice(dot + 1).toLowerCase();
}

// Whether a file path (or name) is a program or script the OS would execute.
// Windows ignores trailing dots/spaces, and `name.exe:stream` is still name.exe.
export function isExecutablePath(path) {
  const name = String(path ?? '').replace(/[\\/.\s]+$/, '').split(/[\\/]/).pop() || '';
  const beforeStream = name.split(':')[0].replace(/[.\s]+$/, '');
  return EXECUTABLE_EXTENSIONS.has(extensionOf(name)) || EXECUTABLE_EXTENSIONS.has(extensionOf(beforeStream));
}

// ---- What a chip opens -------------------------------------------------------

const EXTERNAL_URL = /^(?:https?:\/\/|mailto:|tel:)/i;
const LOCAL_URL = /^(?:asset|file|data|blob):/i;
// convertFileSrc() output: http://asset.localhost/<path> (Windows) or asset://localhost/<path>.
const ASSET_PROTOCOL_URL = /^(?:asset:\/\/localhost|https?:\/\/asset\.localhost)\/(.+)$/i;
const ASSET_BLOCK_TYPES = new Set(['image', 'video', 'file', 'doc']);

// An href the system browser / mail app should open (never the app's own asset URLs).
export function isExternalUrl(href) {
  const value = String(href ?? '').trim();
  return EXTERNAL_URL.test(value) && !ASSET_PROTOCOL_URL.test(value);
}

// A link/embed block value as an openable URL (same rules as the chip's href:
// bare hosts get https://), or null.
export function toExternalUrl(value) {
  const raw = String(value ?? '').trim();
  if (!raw || LOCAL_URL.test(raw) || ASSET_PROTOCOL_URL.test(raw)) return null;
  return EXTERNAL_URL.test(raw) ? raw : `https://${raw}`;
}

// Asset blocks store JSON from the file picker ({ src, relativePath, ... });
// older ones are a plain path or URL.
function assetSource(content) {
  const raw = String(content ?? '').trim();
  try {
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === 'object') return String(parsed.src || '').trim();
  } catch {
    // Plain string.
  }
  return raw;
}

// The picked-file JSON of an image / video / file / doc block (what
// copyAssetToNoteFolder returns: { src, relativePath, title, mime, size, … }),
// or null for anything else — a URL, a plain path, a document link's
// { src, title }. The block editor shows such a file as a card.
export function assetPayload(type, content) {
  if (!ASSET_BLOCK_TYPES.has(type)) return null;
  try {
    const parsed = JSON.parse(String(content ?? ''));
    if (parsed && typeof parsed === 'object' && typeof parsed.relativePath === 'string' && parsed.relativePath.trim()) {
      return parsed;
    }
  } catch {
    // A URL or a plain path.
  }
  return null;
}

// What Ctrl+O / the chip's "open" action opens for a block (canonical type):
// { kind: 'url', value } for the browser, { kind: 'path', value } for an absolute
// file path (the asset's native path, never its asset: URL), or null.
export function getBlockOpenTarget(type, content) {
  if (type === 'link' || type === 'embed') {
    const url = toExternalUrl(content);
    return url ? { kind: 'url', value: url } : null;
  }
  if (!ASSET_BLOCK_TYPES.has(type)) return null;

  const src = assetSource(content);
  if (!src) return null;
  const assetUrl = src.match(ASSET_PROTOCOL_URL);
  if (assetUrl) {
    try {
      return { kind: 'path', value: decodeURIComponent(assetUrl[1]) };
    } catch {
      return null;
    }
  }
  if (EXTERNAL_URL.test(src)) return { kind: 'url', value: src };
  if (LOCAL_URL.test(src)) return null;
  return { kind: 'path', value: src };
}
