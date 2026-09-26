// What pasted or dropped content turns into: a block chip (YouTube / image /
// video / PDF links, files) or plain text. Pure (no DOM or Tauri imports), so
// Node can test it; Editor.jsx reads the DataTransfer and inserts the result.

// Pasted / dropped files above this are skipped (they go through IPC in memory).
export const MAX_ASSET_BYTES = 100 * 1024 * 1024;

// Media the webview can render in an image / video chip (shared with the file
// chip's preview in Editor.jsx). Anything else (TIFF, HEIC, AVI, MKV, …) is
// attached as a file. The MIME types count only for files without an extension.
export const IMAGE_EXTENSIONS = new Set(['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'bmp', 'avif', 'ico']);
export const VIDEO_EXTENSIONS = new Set(['mp4', 'webm', 'mov', 'm4v', 'ogv']);
const IMAGE_MIME_TYPES = new Set([
  'image/png',
  'image/jpeg',
  'image/gif',
  'image/webp',
  'image/svg+xml',
  'image/bmp',
  'image/avif',
  'image/x-icon',
  'image/vnd.microsoft.icon'
]);
const VIDEO_MIME_TYPES = new Set(['video/mp4', 'video/webm', 'video/quicktime', 'video/ogg']);
const DOC_EXTENSIONS = new Set(['pdf', 'doc', 'docx', 'odt', 'odf', 'rtf']);
const DOC_MIME_TYPES = new Set([
  'application/pdf',
  'application/msword',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/vnd.oasis.opendocument.text',
  'application/vnd.oasis.opendocument.formula',
  'application/rtf',
  'text/rtf'
]);

// ---- Video helpers -------------------------------------------------------

export function getYouTubeId(value) {
  const url = String(value || '').trim();
  const patterns = [
    /(?:youtube\.com\/watch\?(?:.*&)?v=|youtu\.be\/|youtube\.com\/embed\/|youtube\.com\/shorts\/)([A-Za-z0-9_-]{11})/
  ];
  for (const pattern of patterns) {
    const match = url.match(pattern);
    if (match) return match[1];
  }
  return null;
}

// The lowercase extension of a name or URL path, or '' when it has none (a
// suffix with no letter or with spaces, e.g. `at 10.30.45`, is not one).
function extensionOf(name) {
  const last = String(name || '').split('/').pop();
  const dot = last.lastIndexOf('.');
  const extension = dot === -1 ? '' : last.slice(dot + 1).toLowerCase();
  return /[a-z]/.test(extension) && !/\s/.test(extension) ? extension : '';
}

// ---- URLs -----------------------------------------------------------------

// A second scheme before any query / hash: two URLs glued together.
const GLUED_URLS = /^https?:\/\/[^?#]*https?:\/\//i;

// The block a pasted / dropped text becomes when it is a single http(s) URL:
// { type, value } with `value` the trimmed URL, or null for anything else.
export function classifyUrl(text) {
  const value = String(text ?? '').trim();
  if (!value || /\s/.test(value) || !/^https?:\/\//i.test(value) || GLUED_URLS.test(value)) return null;

  let url;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;

  if (getYouTubeId(value)) return { type: 'video', value };
  const extension = extensionOf(url.pathname);
  if (IMAGE_EXTENSIONS.has(extension)) return { type: 'image', value };
  if (VIDEO_EXTENSIONS.has(extension)) return { type: 'video', value };
  if (extension === 'pdf') return { type: 'doc', value };
  return { type: 'link', value };
}

// A URL block's stored content: the raw URL, except doc blocks, which store
// { src, title } like picked documents (title: the last path segment).
export function urlBlockContent(type, url) {
  if (type !== 'doc') return url;
  let title = url;
  try {
    const parsed = new URL(url);
    const segment = parsed.pathname.split('/').pop();
    try {
      title = decodeURIComponent(segment);
    } catch {
      title = segment;
    }
    title = title || parsed.hostname;
  } catch {
    // Not a URL: keep it as the title.
  }
  return JSON.stringify({ src: url, title });
}

// ---- Files ----------------------------------------------------------------

// The block a pasted / dropped file becomes. Image / video only for media the
// webview renders: by extension, or by MIME type when the name has none (a
// clipboard screenshot is `image.png`, image/png). Documents by extension or
// MIME type; everything else is a file.
export function classifyFile(file) {
  const mime = String(file?.type || '').toLowerCase();
  const extension = extensionOf(file?.name);
  if (extension ? IMAGE_EXTENSIONS.has(extension) : IMAGE_MIME_TYPES.has(mime)) return 'image';
  if (extension ? VIDEO_EXTENSIONS.has(extension) : VIDEO_MIME_TYPES.has(mime)) return 'video';
  if (DOC_EXTENSIONS.has(extension) || DOC_MIME_TYPES.has(mime)) return 'doc';
  return 'file';
}

// ---- Paste / drop -----------------------------------------------------------

// The first URI of a text/uri-list (one per line, `#` lines are comments), or ''.
export function firstUri(uriList) {
  return String(uriList ?? '')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .find((line) => line && !line.startsWith('#')) || '';
}

// What a paste or an external drop inserts:
//   { kind: 'files' }                   attach the transfer's files as blocks
//   { kind: 'block', type, content }    one URL block
//   { kind: 'text', text }              plain text (never HTML)
//   null                                nothing usable
// `files`: the transfer's files ({ type, name }); `uriList` / `text`: its
// text/uri-list and text/plain; `hasHtml`: it carries text/html; `plainOnly`:
// Ctrl+Shift+V. With `autoConvert` off URLs stay text; files always attach.
export function resolveTransfer({
  files = [],
  uriList = '',
  text = '',
  hasHtml = false,
  autoConvert = true,
  plainOnly = false
} = {}) {
  const plain = String(text ?? '').replace(/\r\n?/g, '\n');
  if (plainOnly) return plain ? { kind: 'text', text: plain } : null;

  // Office apps (Excel, PowerPoint, OneNote) put a picture of the copied cells
  // or text next to the text itself: text + HTML + only images means the text.
  // A browser's "Copy image" also has HTML and text, but the text is its URL.
  const officeSnapshot = files.length > 0
    && hasHtml
    && plain.trim() !== ''
    && !classifyUrl(plain)
    && files.every((file) => classifyFile(file) === 'image');
  if (files.length > 0 && !officeSnapshot) return { kind: 'files' };

  const uri = firstUri(uriList);
  const block = classifyUrl(uri) || classifyUrl(plain);
  if (block && autoConvert) {
    return { kind: 'block', type: block.type, content: urlBlockContent(block.type, block.value) };
  }

  const fallback = plain || uri;
  return fallback ? { kind: 'text', text: fallback } : null;
}

// Whether an external drag carries something a drop can add: files, a link or
// text. Only the type list is readable before the drop.
export function isDroppableTransfer(types) {
  const list = Array.from(types || []);
  return list.includes('Files') || list.includes('text/uri-list') || list.includes('text/plain');
}

// The dropEffect for an external drop onto the editor: a copy when the source
// allows it, else a link. Never a move — the source would delete its original.
export function dropEffectFor(effectAllowed) {
  const allowed = String(effectAllowed || 'uninitialized');
  if (allowed === 'all' || allowed === 'uninitialized' || allowed.startsWith('copy')) return 'copy';
  if (allowed.startsWith('link')) return 'link';
  return 'none';
}

// Whether the window-level guard cancels a dragover / drop: anywhere outside the
// editor (which handles its own), files would navigate the webview to the file
// and links to the page — except text or a link dropped into a text field.
export function shouldGuardDrop({ inEditor, inTextField, hasFiles }) {
  if (inEditor) return false;
  return hasFiles || !inTextField;
}
