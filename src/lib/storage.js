import {
  BaseDirectory,
  mkdir,
  readDir,
  readTextFile,
  remove,
  writeFile,
  writeTextFile
} from '@tauri-apps/plugin-fs';
import { appDataDir } from '@tauri-apps/api/path';

const VAULT_DIR = 'vault';
const NOTES_DIR = `${VAULT_DIR}/notes`;
const SETTINGS_FILE = `${VAULT_DIR}/settings.json`;
const THEMES_FILE = `${VAULT_DIR}/themes.json`;
const LEGACY_NOTES_FILE_NAME = 'notes.json';
const NOTES_STORAGE_KEY = 'quicknote-notes-fallback';
const SETTINGS_STORAGE_KEY = 'quicknote-settings-fallback';
const THEMES_STORAGE_KEY = 'quicknote-themes-fallback';

function writeFallback(key, value) {
  try {
    localStorage.setItem(key, value);
  } catch (error) {
    console.error(`[Storage] localStorage fallback failed for '${key}':`, error);
  }
}

function readFallback(key, emptyValue) {
  try {
    return localStorage.getItem(key) ?? emptyValue;
  } catch (error) {
    console.error(`[Storage] localStorage fallback read failed for '${key}':`, error);
    return emptyValue;
  }
}

async function ensureDir(path) {
  try {
    await mkdir(path, { baseDir: BaseDirectory.AppData, recursive: true });
  } catch (error) {
    if (!String(error?.message || error).toLowerCase().includes('exists')) {
      throw error;
    }
  }
}

async function getFullPath(path) {
  const root = await appDataDir();
  return `${root}${path}`;
}

function safePathSegment(value, fallback = 'Untitled Note') {
  return String(value || fallback)
    .trim()
    .replace(/[<>:"|?*\u0000-\u001F]/g, '')
    .replace(/[. ]+$/g, '')
    .slice(0, 120) || fallback;
}

function splitNoteLocation(note) {
  const rawTitle = String(note?.title || 'Untitled Note').trim() || 'Untitled Note';
  const titleParts = rawTitle.split(/[\\/]+/).map((part) => part.trim()).filter(Boolean);
  const titleFromPath = titleParts.pop();
  const explicitFolder = String(note?.folder || '').split(/[\\/]+/).map((part) => part.trim()).filter(Boolean);
  const folderParts = [...explicitFolder, ...titleParts].map((part) => safePathSegment(part, 'Folder'));
  const title = safePathSegment(titleFromPath || rawTitle, 'Untitled Note');
  const relativePath = [...folderParts, `${title}.md`].join('/');

  return {
    title,
    folder: folderParts.join('/'),
    relativePath
  };
}

function joinAppDataPath(root, relativePath) {
  // Use the platform's native separator so convertFileSrc() resolves the asset on
  // both Windows (backslashes, drive letters) and Unix (forward slashes).
  const usesBackslash = root.includes('\\') || /^[A-Za-z]:/.test(root);
  const separator = usesBackslash ? '\\' : '/';
  const trimmedRoot = root.replace(/[\\/]+$/, '');
  const nativeRelative = relativePath.replace(/[\\/]+/g, separator);
  return `${trimmedRoot}${separator}${nativeRelative}`;
}

function encodeNoteMetadata(note, title, folder) {
  return `<!-- quicknote: ${JSON.stringify({
    id: note.id,
    title,
    folder,
    manuallyRenamed: note.manuallyRenamed || false,
    createdAt: note.createdAt || null,
    updatedAt: new Date().toISOString()
  })} -->`;
}

// Most-recent-first ordering key for a note (modified time, then created).
export function noteTimestamp(note) {
  const updated = note?.updatedAt ? Date.parse(note.updatedAt) : NaN;
  if (Number.isFinite(updated)) return updated;
  const created = note?.createdAt ? Date.parse(note.createdAt) : NaN;
  return Number.isFinite(created) ? created : 0;
}

function parseNoteFile(raw, relativePath) {
  const text = String(raw || '');
  // Capture everything up to the comment close rather than the first '}', so
  // titles that contain '}' don't truncate the metadata JSON.
  const match = text.match(/^<!--\s*quicknote:\s*([\s\S]*?)-->\s*\n?/);
  let metadata = {};
  let content = text;

  if (match) {
    try {
      metadata = JSON.parse(match[1].trim());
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
    folder: metadata.folder || pathParts.join('/'),
    manuallyRenamed: metadata.manuallyRenamed || false,
    createdAt: metadata.createdAt || null,
    updatedAt: metadata.updatedAt || null,
    path: relativePath,
    content
  };
}

async function listMarkdownFiles(dir = NOTES_DIR, prefix = '') {
  let entries = [];
  try {
    entries = await readDir(dir, { baseDir: BaseDirectory.AppData });
  } catch {
    return [];
  }

  const files = [];
  for (const entry of entries) {
    const name = entry.name;
    if (!name) continue;

    const childPrefix = prefix ? `${prefix}/${name}` : name;
    const childPath = `${dir}/${name}`;

    if (entry.isDirectory) {
      files.push(...await listMarkdownFiles(childPath, childPrefix));
      continue;
    }

    if (entry.isFile && /\.md$/i.test(name)) {
      files.push(childPrefix);
    }
  }

  return files;
}

async function listAllFiles(dir = NOTES_DIR, prefix = '') {
  let entries = [];
  try {
    entries = await readDir(dir, { baseDir: BaseDirectory.AppData });
  } catch {
    return [];
  }

  const files = [];
  for (const entry of entries) {
    const name = entry.name;
    if (!name) continue;

    const childPrefix = prefix ? `${prefix}/${name}` : name;
    const childPath = `${dir}/${name}`;

    if (entry.isDirectory) {
      files.push(...await listAllFiles(childPath, childPrefix));
      continue;
    }

    if (entry.isFile) {
      files.push(childPrefix);
    }
  }

  return files;
}

function extractAssetsFromContent(content) {
  // Match any block; an asset is any block whose JSON payload carries a
  // relativePath (image, img, video, file, doc, ...). Keeping this type-agnostic
  // means new block types automatically participate in asset cleanup.
  const BLOCK_REGEX = /([a-z]+)\+block\{((?:\\}|[^}])*)\}/g;
  const BLOCK_NEWLINE_TOKEN = '__QN_BLOCK_NL__';
  const assets = new Set();
  let match;

  while ((match = BLOCK_REGEX.exec(content)) !== null) {
    const blockContent = match[2].replace(/\\}/g, '}').replaceAll(BLOCK_NEWLINE_TOKEN, '\n');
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

async function readJsonFile(path, fallbackKey, fallbackValue) {
  try {
    const raw = await readTextFile(path, { baseDir: BaseDirectory.AppData });
    writeFallback(fallbackKey, raw);
    return JSON.parse(raw);
  } catch {
    try {
      const fallbackRaw = readFallback(fallbackKey, '');
      return fallbackRaw ? JSON.parse(fallbackRaw) : fallbackValue;
    } catch {
      return fallbackValue;
    }
  }
}

async function writeJsonFile(path, fallbackKey, value) {
  const payload = JSON.stringify(value, null, 2);
  await ensureDir(VAULT_DIR);
  try {
    await writeTextFile(path, payload, { baseDir: BaseDirectory.AppData });
  } catch (error) {
    const fullPath = await getFullPath(path);
    console.error(`[Storage] Failed to write '${fullPath}', using fallback:`, error);
  }
  writeFallback(fallbackKey, payload);
}

// Disk writes are serialized and coalesced: while one save runs, only the most
// recent requested state is kept and flushed next. This prevents the overlapping
// saves that rapid typing would otherwise trigger (which can race and delete files
// another pass is still writing).
let noteSaveQueue = Promise.resolve();
let pendingNotes = null;
let pendingDirty = false;

// Assets just copied to disk but whose referencing block may not be committed
// into note content yet. The cleanup pass must not delete these during the gap.
const recentlyCreatedAssets = new Map(); // relativePath -> timestamp
const RECENT_ASSET_GRACE_MS = 60000;

export function saveNotesToDisk(notes) {
  pendingNotes = notes;
  pendingDirty = true;
  noteSaveQueue = noteSaveQueue.then(flushNoteSave);
  return noteSaveQueue;
}

async function flushNoteSave() {
  if (!pendingDirty) return;
  const notes = pendingNotes;
  pendingDirty = false;
  pendingNotes = null;

  // Safety net first: localStorage always mirrors the latest notes, even if
  // every disk operation below fails.
  writeFallback(NOTES_STORAGE_KEY, JSON.stringify({ version: 2, notes: notes || [] }, null, 2));

  try {
    await performSaveNotes(notes || []);
  } catch (error) {
    console.error('[Storage] Failed to persist notes to disk:', error);
  }
}

function disambiguateRelativePath(relativePath, note, used) {
  if (!used.has(relativePath)) return relativePath;
  const suffix = String(note?.id || '').replace(/[^a-zA-Z0-9_-]/g, '').slice(-6) || String(used.size + 1);
  let candidate = relativePath.replace(/\.md$/i, ` (${suffix}).md`);
  let counter = 2;
  while (used.has(candidate)) {
    candidate = relativePath.replace(/\.md$/i, ` (${suffix}-${counter}).md`);
    counter += 1;
  }
  return candidate;
}

async function performSaveNotes(notes) {
  await ensureDir(NOTES_DIR);

  const persistedPaths = new Set();
  const usedRelativePaths = new Set();
  // Every asset still referenced by ANY note, keyed by its stored relativePath
  // (e.g. "vault/notes/<dir>/<title>.assets/<file>"). Tracking globally means a
  // rename that leaves assets in an old-named folder never orphans live files.
  const globalUsedAssets = new Set();

  for (const note of notes) {
    try {
      const { title, folder, relativePath } = splitNoteLocation(note);
      // Two notes can resolve to the same filename (e.g. same auto-title); give
      // collisions a stable, unique name so neither note is overwritten.
      const finalRelative = disambiguateRelativePath(relativePath, note, usedRelativePaths);
      usedRelativePaths.add(finalRelative);

      const filePath = `${NOTES_DIR}/${finalRelative}`;
      const parentParts = finalRelative.split('/').slice(0, -1);
      if (parentParts.length > 0) {
        await ensureDir(`${NOTES_DIR}/${parentParts.join('/')}`);
      }

      const content = `${encodeNoteMetadata(note, title, folder)}\n${String(note.content || '')}`;
      await writeTextFile(filePath, content, { baseDir: BaseDirectory.AppData });
      persistedPaths.add(finalRelative);

      for (const assetPath of extractAssetsFromContent(note.content || '')) {
        globalUsedAssets.add(assetPath);
      }
    } catch (error) {
      console.error(`[Storage] Failed to write note '${note?.title || note?.id}':`, error);
    }
  }

  // Reconcile the on-disk tree against what notes still reference.
  try {
    const existingFiles = await listAllFiles();
    const assetDirs = new Set();

    for (const path of existingFiles) {
      const fullRelative = `${NOTES_DIR}/${path}`;

      if (path.endsWith('.md')) {
        if (!persistedPaths.has(path)) {
          await remove(fullRelative, { baseDir: BaseDirectory.AppData }).catch(() => {});
          // Note the matching folder for the empty-dir sweep below, but do NOT
          // delete it wholesale — a renamed note still references assets that
          // live in its old-named folder.
          assetDirs.add(path.replace(/\.md$/i, '.assets'));
        }
        continue;
      }

      // Asset file: delete only when no note references it anymore.
      const parentDir = path.split('/').slice(0, -1).join('/');
      if (parentDir.endsWith('.assets')) {
        assetDirs.add(parentDir);
        if (globalUsedAssets.has(fullRelative)) {
          recentlyCreatedAssets.delete(fullRelative); // now referenced; no longer needs grace
        } else {
          const createdAt = recentlyCreatedAssets.get(fullRelative);
          const withinGrace = createdAt && (Date.now() - createdAt) < RECENT_ASSET_GRACE_MS;
          if (!withinGrace) {
            recentlyCreatedAssets.delete(fullRelative);
            await remove(fullRelative, { baseDir: BaseDirectory.AppData }).catch(() => {});
          }
        }
      }
    }

    // Remove asset folders that are now empty (truly deleted notes, not renames).
    for (const dir of assetDirs) {
      const entries = await readDir(`${NOTES_DIR}/${dir}`, { baseDir: BaseDirectory.AppData }).catch(() => null);
      if (entries && entries.length === 0) {
        await remove(`${NOTES_DIR}/${dir}`, { baseDir: BaseDirectory.AppData, recursive: true }).catch(() => {});
      }
    }
  } catch (error) {
    console.error('[Storage] Asset/note cleanup pass failed:', error);
  }
}

export async function copyAssetToNoteFolder(note, file) {
  const { title, relativePath } = splitNoteLocation(note);
  const noteDir = relativePath.split('/').slice(0, -1).join('/');
  const safeFileName = safePathSegment(file?.name || 'attachment', 'attachment');
  const assetDirName = `${title}.assets`;
  const assetDir = [NOTES_DIR, noteDir, assetDirName].filter(Boolean).join('/');
  const storedName = `${Date.now()}-${safeFileName}`;
  const relativeAssetPath = [assetDir, storedName].join('/');

  await ensureDir(assetDir);
  const bytes = new Uint8Array(await file.arrayBuffer());
  await writeFile(relativeAssetPath, bytes, { baseDir: BaseDirectory.AppData });
  // Protect this file from the cleanup pass until its block is committed.
  recentlyCreatedAssets.set(relativeAssetPath, Date.now());

  const appDataRoot = await appDataDir();
  return {
    src: joinAppDataPath(appDataRoot, relativeAssetPath),
    relativePath: relativeAssetPath,
    title: file.name || storedName,
    mime: file.type || '',
    size: file.size || 0
  };
}

export async function loadNotesFromDisk() {
  await ensureDir(NOTES_DIR);
  const markdownFiles = await listMarkdownFiles();

  if (markdownFiles.length > 0) {
    const notes = [];
    for (const relativePath of markdownFiles) {
      const raw = await readTextFile(`${NOTES_DIR}/${relativePath}`, { baseDir: BaseDirectory.AppData });
      notes.push(parseNoteFile(raw, relativePath));
    }
    return notes.sort((a, b) => noteTimestamp(b) - noteTimestamp(a));
  }

  try {
    const legacyRaw = await readTextFile(LEGACY_NOTES_FILE_NAME, { baseDir: BaseDirectory.AppData });
    const legacy = JSON.parse(legacyRaw);
    if (Array.isArray(legacy?.notes)) return legacy.notes;
  } catch {
    // No legacy JSON file available.
  }

  try {
    const fallbackRaw = readFallback(NOTES_STORAGE_KEY, '');
    if (!fallbackRaw) return [];
    const parsed = JSON.parse(fallbackRaw);
    return Array.isArray(parsed?.notes) ? parsed.notes : [];
  } catch {
    return [];
  }
}

export async function saveAppSettingsToDisk(settings) {
  await writeJsonFile(SETTINGS_FILE, SETTINGS_STORAGE_KEY, { version: 1, settings });
}

export async function loadAppSettingsFromDisk() {
  const payload = await readJsonFile(SETTINGS_FILE, SETTINGS_STORAGE_KEY, { settings: null });
  return payload?.settings || null;
}

export async function saveThemesToDisk(themes) {
  await writeJsonFile(THEMES_FILE, THEMES_STORAGE_KEY, { version: 1, themes });
}

export async function loadThemesFromDisk() {
  const payload = await readJsonFile(THEMES_FILE, THEMES_STORAGE_KEY, { themes: null });
  return payload?.themes || null;
}
