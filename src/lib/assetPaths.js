// Which local files a note may make the webview load. Note content is untrusted
// (importmd, pastes, synced vault files), and on Windows merely asking the asset
// protocol about a UNC path (\\host\share\x.png) contacts that host: Tauri's
// scope check looks the path up on disk before matching it, and Windows answers
// the SMB server with the user's NTLM hash. So a chip only loads a local file
// that is, by name alone, inside the vault's notes folder. Revealing a file goes
// through the Rust `reveal_asset` command, which checks the same way before it
// touches anything. No Tauri or DOM imports, so Node can test it.

// Two leading separators in any mix of slashes: a UNC path (\\host\share,
// //host/share) or the Win32 file / device namespaces (\\?\…, \\.\…).
const DOUBLE_SEPARATOR_START = /^[\\/]{2}/;
// The NT object namespace (\??\UNC\host\share\…), which Win32 passes on as is.
const NT_NAMESPACE_START = /^[\\/]\?\?[\\/]/;
// A URL scheme: two characters or more, so a drive letter (C:\…) isn't one.
const URL_SCHEME = /^[a-z][a-z\d+.-]+:/i;
const INLINE_MEDIA_URL = /^(?:https?|data|blob):/i;
const WEB_PAGE_URL = /^https?:\/\//i;

// Whether `path` is a UNC path or a Win32 / NT namespace path (\\host\share,
// //host/share, \\?\…, \\.\…, \??\…): something Windows may resolve to another
// machine or a device.
export function isUncOrDevicePath(path) {
  const value = String(path ?? '');
  return DOUBLE_SEPARATOR_START.test(value) || NT_NAMESPACE_START.test(value);
}

// A path as how many separators it starts with (0 for C:\…, 1 for /home/…, 2
// for UNC) and its names, lower-cased; null when a name is empty or only dots
// and spaces (`.`, `..`, `...`), which Windows would resolve or drop.
function pathParts(path) {
  const root = path.match(/^[\\/]*/)[0].length;
  const names = path.slice(root).split(/[\\/]/);
  if (names.some((name) => /^[.\s]*$/.test(name))) return null;
  return { root, names: names.map((name) => name.toLowerCase()) };
}

// Whether `path` names a file inside the vault's notes folder `notesDir` (the
// native absolute path storage.js reports), by name only: nothing on disk is
// touched. Letter case and the kind of slash are ignored, as on Windows and
// macOS; anything that would need resolving (`..`, `.`, doubled separators) is
// refused, not resolved. A UNC path only counts when the vault itself is on
// that share (an AppData folder redirected to a server); a device path never
// matches a vault folder the app names.
export function isVaultFile(path, notesDir) {
  if (typeof path !== 'string' || typeof notesDir !== 'string' || !notesDir) return false;
  if (isUncOrDevicePath(path) && !isUncOrDevicePath(notesDir)) return false;
  const file = pathParts(path);
  const dir = pathParts(notesDir.replace(/[\\/]+$/, ''));
  if (!file || !dir || file.root !== dir.root || file.names.length <= dir.names.length) return false;
  return dir.names.every((name, index) => file.names[index] === name);
}

// The file path an asset-protocol URL asks for, or null when `value` isn't one.
// convertFileSrc() makes http://asset.localhost/<path> (Windows) or
// asset://localhost/<path>, and the protocol handler reads only the URL's path,
// so every spelling the webview still sends there counts: any host of an asset:
// URL, https, upper case, a port, a trailing dot. '' when the path can't be
// decoded.
export function assetProtocolPath(value) {
  let url;
  try {
    url = new URL(String(value ?? '').trim());
  } catch {
    return null;
  }
  const isAssetUrl =
    url.protocol === 'asset:' ||
    ((url.protocol === 'http:' || url.protocol === 'https:') && url.hostname.replace(/\.$/, '') === 'asset.localhost');
  if (!isAssetUrl) return null;
  try {
    return decodeURIComponent(url.pathname.slice(1));
  } catch {
    return '';
  }
}

// What an image / video / file / doc chip loads for its `src`: { url } for a
// web, data: or blob: URL (loaded as is), { path } for a file inside the notes
// folder (the editor turns it into an asset URL), or null for anything else —
// a UNC or device path, a file outside the vault, a file: URL, another scheme —
// and the chip shows its fallback instead. An asset URL (convertFileSrc output
// an older block may hold) is judged by the path it asks for.
export function resolveMediaSrc(src, notesDir) {
  const value = String(src ?? '').trim();
  if (!value) return null;
  const assetPath = assetProtocolPath(value);
  if (assetPath === null && URL_SCHEME.test(value)) {
    return INLINE_MEDIA_URL.test(value) ? { url: value } : null;
  }
  const path = assetPath ?? value;
  return isVaultFile(path, notesDir) ? { path } : null;
}

// Whether the embed block may frame `url` (its href, a bare host already given
// https://): a web page only, never the asset protocol or a file: URL.
export function isFramableUrl(url) {
  const value = String(url ?? '').trim();
  return WEB_PAGE_URL.test(value) && assetProtocolPath(value) === null;
}
