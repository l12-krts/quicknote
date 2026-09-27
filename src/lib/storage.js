import {
  BaseDirectory,
  exists,
  mkdir,
  readDir,
  readTextFile,
  remove,
  rename,
  writeFile,
  writeTextFile
} from '@tauri-apps/plugin-fs';
import { appDataDir } from '@tauri-apps/api/path';
import {
  disambiguateRelativePath,
  encodeNoteFile,
  extractAssetsFromContent,
  noteTimestamp,
  parseNoteFile,
  pathKey,
  safePathSegment,
  splitNoteLocation,
  withoutLegacyJunkFolder
} from './vaultFormat';

export { noteTimestamp };

const VAULT_DIR = 'vault';
const NOTES_DIR = `${VAULT_DIR}/notes`;
const SETTINGS_FILE = `${VAULT_DIR}/settings.json`;
const THEMES_FILE = `${VAULT_DIR}/themes.json`;
const LEGACY_NOTES_FILE_NAME = 'notes.json';
const NOTES_STORAGE_KEY = 'quicknote-notes-fallback';
const NOTES_SYNCED_STORAGE_KEY = 'quicknote-notes-synced';
const SETTINGS_STORAGE_KEY = 'quicknote-settings-fallback';
const THEMES_STORAGE_KEY = 'quicknote-themes-fallback';
// Suffix of the temp file a note is written to before it replaces the note.
const TMP_NOTE_SUFFIX = '.qn-tmp';
const SAVE_PASS_WATCHDOG_MS = 10000;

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

function joinAppDataPath(root, relativePath) {
  // Use the platform's native separator so convertFileSrc() resolves the asset on
  // both Windows (backslashes, drive letters) and Unix (forward slashes).
  const usesBackslash = root.includes('\\') || /^[A-Za-z]:/.test(root);
  const separator = usesBackslash ? '\\' : '/';
  const trimmedRoot = root.replace(/[\\/]+$/, '');
  const nativeRelative = relativePath.replace(/[\\/]+/g, separator);
  return `${trimmedRoot}${separator}${nativeRelative}`;
}

// Attachments live in '<title>.assets' folders; files there are assets, never notes.
function isAssetFolder(path) {
  return path.endsWith('.assets');
}

function parentFolder(path) {
  return path.split('/').slice(0, -1).join('/');
}

// The notes folder itself must be listable: that failure is thrown, for the
// caller to handle. An unreadable subfolder is skipped (its notes stay
// unknown, so nothing there is ever deleted).
async function listMarkdownFiles(dir = NOTES_DIR, prefix = '') {
  let entries = [];
  try {
    entries = await readDir(dir, { baseDir: BaseDirectory.AppData });
  } catch (error) {
    if (!prefix) throw error;
    console.error(`[Storage] Could not list the note folder '${prefix}':`, error);
    return [];
  }

  const files = [];
  for (const entry of entries) {
    const name = entry.name;
    if (!name) continue;

    const childPrefix = prefix ? `${prefix}/${name}` : name;
    const childPath = `${dir}/${name}`;

    if (entry.isDirectory) {
      if (isAssetFolder(name)) continue;
      files.push(...await listMarkdownFiles(childPath, childPrefix));
      continue;
    }

    if (entry.isFile && /\.md$/i.test(name)) {
      files.push(childPrefix);
    }
  }

  return files;
}

// Every file under `dir`. A folder that can't be listed is counted in
// `problems.failures` (its files are simply missing from the result).
async function listAllFiles(problems, dir = NOTES_DIR, prefix = '') {
  let entries = [];
  try {
    entries = await readDir(dir, { baseDir: BaseDirectory.AppData });
  } catch (error) {
    console.error(`[Storage] Could not list '${dir}' during cleanup:`, error);
    problems.failures += 1;
    return [];
  }

  const files = [];
  for (const entry of entries) {
    const name = entry.name;
    if (!name) continue;

    const childPrefix = prefix ? `${prefix}/${name}` : name;
    const childPath = `${dir}/${name}`;

    if (entry.isDirectory) {
      files.push(...await listAllFiles(problems, childPath, childPrefix));
      continue;
    }

    if (entry.isFile) {
      files.push(childPrefix);
    }
  }

  return files;
}

// true / false, or null when the check itself failed (the caller must then
// assume the file exists: never overwrite what might be someone's note).
async function noteFileExists(relativePath) {
  try {
    return await exists(`${NOTES_DIR}/${relativePath}`, { baseDir: BaseDirectory.AppData });
  } catch (error) {
    console.error(`[Storage] Could not check whether '${relativePath}' exists:`, error);
    return null;
  }
}

// Replace a note file atomically: write '<file>.qn-tmp' beside it, then rename it
// over the note, so an interrupted write (crash, power loss, the close timeout)
// leaves the previous version intact instead of a truncated file. If the rename
// fails (e.g. the note is locked by another program), fall back to writing in
// place; `onWriteInPlace` runs first, since that write can leave a partial file.
async function writeNoteFile(relativePath, text, onWriteInPlace) {
  const finalPath = `${NOTES_DIR}/${relativePath}`;
  const tmpPath = `${finalPath}${TMP_NOTE_SUFFIX}`;
  await writeTextFile(tmpPath, text, { baseDir: BaseDirectory.AppData });

  try {
    await rename(tmpPath, finalPath, {
      oldPathBaseDir: BaseDirectory.AppData,
      newPathBaseDir: BaseDirectory.AppData
    });
  } catch (renameError) {
    console.warn(`[Storage] Could not replace '${relativePath}' atomically, writing in place:`, renameError);
    onWriteInPlace();
    try {
      await writeTextFile(finalPath, text, { baseDir: BaseDirectory.AppData });
    } finally {
      await remove(tmpPath, { baseDir: BaseDirectory.AppData }).catch(() => {});
    }
  }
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
let pendingSave = null; // { notes, referencedContent } waiting for the next pass

// Assets just copied to disk but whose referencing block may not be committed
// into note content yet. The cleanup pass must not delete these during the gap.
const recentlyCreatedAssets = new Map(); // pathKey(relativePath) -> timestamp
const RECENT_ASSET_GRACE_MS = 60000;

// File text last written to (or loaded from) each note file; unchanged notes aren't rewritten.
const lastWrittenText = new Map(); // pathKey -> text
// Note files this session loaded or wrote. Only these may ever be deleted.
const knownNotePaths = new Map(); // pathKey -> relativePath
// Note files that failed to read at load; never deleted.
const unreadablePaths = new Set(); // pathKey
// Where each note currently lives on disk.
const pathById = new Map(); // note id -> relativePath
// What the last completed cleanup saw; the vault walk is skipped while nothing changed.
let lastCleanupSignature = null;
// Set when the notes folder itself couldn't be listed at load. What's on disk
// is unknown then (every note would look new and be written again beside its
// existing file), so this session never writes or deletes in the vault; edits
// still reach the localStorage copy, which the next launch merges.
let vaultWritesDisabled = false;

export function areVaultWritesDisabled() {
  return vaultWritesDisabled;
}

// The notes folder as a native absolute path (as joinAppDataPath spells it):
// the folder a local asset `src` must be inside for the editor to load it
// (isVaultFile, lib/assetPaths.js). Set when the notes load; null before that
// or if the app data folder can't be resolved, and then no local file loads.
let vaultNotesDir = null;

export function getVaultNotesDir() {
  return vaultNotesDir;
}

// What a save derives from each note, cached per note object: notes are
// replaced on every edit, never mutated, so object identity is a valid key and
// a pass re-derives only the notes that changed.
const locationByNote = new WeakMap();
const fileTextByNote = new WeakMap();
const assetsByNote = new WeakMap();
const fallbackJsonByNote = new WeakMap();

function perNote(cache, note, derive) {
  if (!note || typeof note !== 'object') return derive(note);
  if (!cache.has(note)) cache.set(note, derive(note));
  return cache.get(note);
}

const noteLocation = (note) => perNote(locationByNote, note, splitNoteLocation);
const noteAssets = (note) => perNote(assetsByNote, note, (item) => extractAssetsFromContent(item?.content || ''));
const noteFileText = (note, folder) => perNote(fileTextByNote, note, (item) => encodeNoteFile(item, folder));
// JSON.stringify of each note, joined: the same text as stringifying the list.
const noteJson = (note) => perNote(fallbackJsonByNote, note, (item) => JSON.stringify(item) ?? 'null');

// `referencedContent`: extra content strings (not persisted) whose asset
// references must stay alive, e.g. scratch notes.
export function saveNotesToDisk(notes, referencedContent = []) {
  // Safety net first, synchronously: localStorage mirrors every requested state,
  // even while a disk pass is slow or hung (a hung IPC call never settles).
  // Same text as JSON.stringify({ version: 2, notes }).
  writeFallback(NOTES_STORAGE_KEY, `{"version":2,"notes":[${(notes || []).map(noteJson).join(',')}]}`);
  if (vaultWritesDisabled) return noteSaveQueue;
  pendingSave = { notes, referencedContent };
  noteSaveQueue = noteSaveQueue.then(flushNoteSave).catch((error) => {
    // Keep the chain alive: a rejected link would silently skip every later save.
    console.error('[Storage] Note save pass failed:', error);
  });
  return noteSaveQueue;
}

// Resolves once every save queued so far (including one queued right before this
// call) has finished.
export function flushNotes() {
  return noteSaveQueue.then(() => undefined);
}

async function flushNoteSave() {
  if (!pendingSave) return;
  const { notes, referencedContent } = pendingSave;
  pendingSave = null;

  // A pass stuck on a call that never settles would otherwise fail silently.
  // It keeps running (passes never overlap); the user just gets told.
  const watchdog = setTimeout(() => {
    reportSaveStatus(1, 'Saving to the vault is taking unusually long');
  }, SAVE_PASS_WATCHDOG_MS);

  try {
    await performSaveNotes(notes || [], referencedContent || []);
  } catch (error) {
    console.error('[Storage] Failed to persist notes to disk:', error);
    reportSaveStatus(1, error);
  } finally {
    clearTimeout(watchdog);
  }
}

function reportSaveStatus(failed, error) {
  window.dispatchEvent(new CustomEvent('quicknote:save-status', {
    detail: { ok: failed === 0, failed, message: error ? String(error?.message || error) : '' }
  }));
}

async function performSaveNotes(notes, referencedContent) {
  try {
    await ensureDir(NOTES_DIR);
  } catch (error) {
    console.error('[Storage] Could not create the notes folder:', error);
    reportSaveStatus(1, error);
    return;
  }

  const usedKeys = new Set();
  // Files holding a current note after this pass.
  const persistedKeys = new Set();
  // Previous files of notes whose write failed this pass; they must survive cleanup.
  const protectedKeys = new Set();
  const syncedIds = new Set();
  // Every asset still referenced by ANY note, keyed by its stored relativePath
  // (e.g. "vault/notes/<dir>/<title>.assets/<file>"). Tracking globally means a
  // rename that leaves assets in an old-named folder never orphans live files.
  const globalUsedAssets = new Set();
  // Exact old paths of notes whose path changed only in letter case this pass.
  const caseRenamedFrom = new Set();
  let failed = 0;
  let firstError = null;

  // Notes already living at their target path claim it first, so a new note with
  // the same title never takes over (and rewrites) another note's file.
  const planned = notes.map((note) => {
    const location = noteLocation(note);
    const currentPath = pathById.get(note?.id);
    const ownsPath = Boolean(currentPath) && pathKey(currentPath) === pathKey(location.relativePath);
    return { note, location, ownsPath };
  });
  planned.sort((a, b) => Number(b.ownsPath) - Number(a.ownsPath));

  for (const { note, location } of planned) {
    for (const assetPath of noteAssets(note)) {
      globalUsedAssets.add(assetPath);
    }

    // Set only if the note file itself was written in place (non-atomically).
    let inPlaceTarget = null;
    try {
      let relativePath = disambiguateRelativePath(location.relativePath, note, usedKeys);
      // Never replace a note file this session doesn't own (added outside the
      // app, or unreadable at load); take the next free name instead. If the
      // check fails, assume it exists and take the next name without probing
      // again (a failing check would otherwise loop through names).
      while (!knownNotePaths.has(pathKey(relativePath))) {
        const found = await noteFileExists(relativePath);
        if (found === false) break;
        usedKeys.add(pathKey(relativePath));
        relativePath = disambiguateRelativePath(location.relativePath, note, usedKeys);
        if (found === null) break;
      }
      const key = pathKey(relativePath);
      usedKeys.add(key);

      const text = noteFileText(note, location.folder);
      if (lastWrittenText.get(key) !== text) {
        const parentParts = relativePath.split('/').slice(0, -1);
        if (parentParts.length > 0) {
          await ensureDir(`${NOTES_DIR}/${parentParts.join('/')}`);
        }
        await writeNoteFile(relativePath, text, () => {
          inPlaceTarget = { key, relativePath };
        });
      }

      const previousPath = pathById.get(note.id);
      if (previousPath && previousPath !== relativePath && pathKey(previousPath) === key) {
        // Renaming the temp file onto the new spelling replaces the old file on
        // Windows/macOS, but leaves it beside the new one on a case-sensitive filesystem.
        caseRenamedFrom.add(previousPath);
      }
      persistedKeys.add(key);
      lastWrittenText.set(key, text);
      knownNotePaths.set(key, relativePath);
      pathById.set(note.id, relativePath);
      syncedIds.add(note.id);
    } catch (error) {
      failed += 1;
      firstError = firstError || error;
      console.error(`[Storage] Failed to write note '${note?.title || note?.id}':`, error);
      // Its previous file is now the only on-disk copy of this note.
      const previousPath = pathById.get(note?.id);
      if (previousPath) protectedKeys.add(pathKey(previousPath));
      if (inPlaceTarget) {
        // A failed in-place write may have left a partial note file: own it, so
        // the next pass rewrites it (or cleanup removes it once the note has
        // moved on). A failed temp-file write never touches the note file, and
        // its leftover '.qn-tmp' is removed by cleanup.
        knownNotePaths.set(inPlaceTarget.key, inPlaceTarget.relativePath);
        lastWrittenText.delete(inPlaceTarget.key);
      }
    }
  }

  for (const content of referencedContent) {
    for (const assetPath of extractAssetsFromContent(content || '')) {
      globalUsedAssets.add(assetPath);
    }
  }

  // Ids whose current version is on disk; load uses this to tell "never reached
  // the disk" apart from "deleted outside the app".
  writeFallback(NOTES_SYNCED_STORAGE_KEY, JSON.stringify([...syncedIds]));

  // Walking the vault is only needed when the set of files or referenced assets
  // changed, an asset is waiting out its grace period, or something failed.
  const signature = `${[...persistedKeys].sort().join('\n')}\n--\n${[...globalUsedAssets].sort().join('\n')}`;
  const needsCleanup = signature !== lastCleanupSignature
    || recentlyCreatedAssets.size > 0
    || failed > 0
    || caseRenamedFrom.size > 0;
  if (needsCleanup) {
    try {
      const failures = await cleanupVault({ persistedKeys, protectedKeys, globalUsedAssets, caseRenamedFrom });
      // A removal or listing that failed is retried by the next pass.
      lastCleanupSignature = failures === 0 ? signature : null;
    } catch (error) {
      console.error('[Storage] Asset/note cleanup pass failed:', error);
    }
  }

  reportSaveStatus(failed, firstError);
}

// Reconcile the on-disk tree against what notes still reference. Resolves to
// the number of listings / removals that failed (0: the pass is complete).
async function cleanupVault({ persistedKeys, protectedKeys, globalUsedAssets, caseRenamedFrom }) {
  const problems = { failures: 0 };
  const removeCounted = (path, options, what) => remove(path, { baseDir: BaseDirectory.AppData, ...options })
    .then(() => true, (error) => {
      console.error(`[Storage] Could not remove ${what} '${path}':`, error);
      problems.failures += 1;
      return false;
    });

  const existingFiles = await listAllFiles(problems);
  // A folder that couldn't be listed may hold notes that reference any asset.
  const listingIncomplete = problems.failures > 0;
  const listedPaths = new Set(existingFiles);
  const assetDirs = new Set();
  let sawExternalNotes = false;

  // Leftovers of interrupted atomic writes. App-owned by their suffix, and no
  // write is in flight here (passes never overlap), so they can all go. They
  // are neither notes nor assets for the passes below.
  for (const path of existingFiles) {
    if (!path.endsWith(TMP_NOTE_SUFFIX)) continue;
    await removeCounted(`${NOTES_DIR}/${path}`, {}, 'leftover temp file');
  }

  // Pass 1: note files. Only files this session loaded or wrote may be deleted.
  for (const path of existingFiles) {
    if (!/\.md$/i.test(path) || parentFolder(path).split('/').some(isAssetFolder)) continue;
    const key = pathKey(path);

    if (!knownNotePaths.has(key)) {
      // Added outside the app (or unreadable at load): leave it alone.
      sawExternalNotes = true;
      continue;
    }
    if (protectedKeys.has(key) || unreadablePaths.has(key)) continue;

    if (persistedKeys.has(key)) {
      // On a case-sensitive filesystem a case-only rename leaves the old spelling
      // beside the new file; only there can both spellings be listed at once.
      if (caseRenamedFrom.has(path) && listedPaths.has(knownNotePaths.get(key))) {
        await removeCounted(`${NOTES_DIR}/${path}`, {}, 'old note file');
      }
      continue;
    }

    if (await removeCounted(`${NOTES_DIR}/${path}`, {}, 'stale note file')) {
      knownNotePaths.delete(key);
      lastWrittenText.delete(key);
    }
    // Note the matching folder for the empty-dir sweep below, but do NOT
    // delete it wholesale — a renamed note still references assets that
    // live in its old-named folder.
    assetDirs.add(path.replace(/\.md$/i, '.assets'));
  }

  // Pass 2: asset files. Delete only when no note references them anymore, and
  // never while unknown notes exist, or a folder couldn't be listed (either may
  // reference any asset). Compared case-insensitively: on Windows a case-only
  // rename keeps the old folder name.
  const usedAssetKeys = new Set([...globalUsedAssets].map(pathKey));
  for (const path of existingFiles) {
    const parentDir = parentFolder(path);
    if (!isAssetFolder(parentDir) || path.endsWith(TMP_NOTE_SUFFIX)) continue;
    assetDirs.add(parentDir);
    // A .md here may be a note the user filed under a folder named '*.assets';
    // never risk deleting it as an asset (an unused .md attachment just stays).
    if (/\.md$/i.test(path)) continue;

    const fullRelative = `${NOTES_DIR}/${path}`;
    const assetKey = pathKey(fullRelative);
    if (usedAssetKeys.has(assetKey)) {
      recentlyCreatedAssets.delete(assetKey); // now referenced; no longer needs grace
      continue;
    }
    const createdAt = recentlyCreatedAssets.get(assetKey);
    if (createdAt && (Date.now() - createdAt) < RECENT_ASSET_GRACE_MS) continue;
    recentlyCreatedAssets.delete(assetKey);
    if (sawExternalNotes || listingIncomplete) continue;
    await removeCounted(fullRelative, {}, 'unused asset');
  }

  // Forget expired grace entries whose files are gone, so they stop forcing cleanups.
  for (const [assetKey, createdAt] of recentlyCreatedAssets) {
    if ((Date.now() - createdAt) >= RECENT_ASSET_GRACE_MS) recentlyCreatedAssets.delete(assetKey);
  }

  // Remove asset folders that are now empty (truly deleted notes, not renames).
  // A folder that can't be read is usually one that never existed.
  for (const dir of assetDirs) {
    const entries = await readDir(`${NOTES_DIR}/${dir}`, { baseDir: BaseDirectory.AppData }).catch(() => null);
    if (entries && entries.length === 0) {
      await removeCounted(`${NOTES_DIR}/${dir}`, { recursive: true }, 'empty asset folder');
    }
  }

  return problems.failures;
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
  recentlyCreatedAssets.set(pathKey(relativeAssetPath), Date.now());

  const appDataRoot = await appDataDir();
  return {
    src: joinAppDataPath(appDataRoot, relativeAssetPath),
    relativePath: relativeAssetPath,
    title: file.name || storedName,
    mime: file.type || '',
    size: file.size || 0
  };
}

function readFallbackNotes() {
  try {
    const fallbackRaw = readFallback(NOTES_STORAGE_KEY, '');
    if (!fallbackRaw) return [];
    const parsed = JSON.parse(fallbackRaw);
    return Array.isArray(parsed?.notes) ? parsed.notes : [];
  } catch {
    return [];
  }
}

// The ids the last save pass wrote, or null if no pass ever recorded them
// (a version before synced ids, or an unreadable record).
function readSyncedIds() {
  const raw = readFallback(NOTES_SYNCED_STORAGE_KEY, '');
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? new Set(parsed) : null;
  } catch {
    return null;
  }
}

// A note from localStorage or a legacy file, as a note of this session.
function fromLocalCopy(note) {
  return { ...note, folder: withoutLegacyJunkFolder(note.folder) };
}

function localCopies(notes) {
  return notes.filter((note) => note && typeof note === 'object').map(fromLocalCopy);
}

// Recover edits that reached the localStorage safety net but not the disk (a
// failed write, or the app closing mid-save).
function mergeFallbackNotes(notes) {
  const syncedIds = readSyncedIds();
  const diskNotesById = new Map(notes.map((note) => [note.id, note]));
  const newestOnDisk = notes.reduce((newest, note) => Math.max(newest, noteTimestamp(note)), 0);

  for (const localNote of readFallbackNotes()) {
    if (!localNote?.id) continue;
    const diskNote = diskNotesById.get(localNote.id);

    if (diskNote) {
      if (noteTimestamp(localNote) > noteTimestamp(diskNote)) {
        Object.assign(diskNote, {
          title: localNote.title,
          folder: withoutLegacyJunkFolder(localNote.folder),
          content: localNote.content,
          manuallyRenamed: localNote.manuallyRenamed,
          createdAt: localNote.createdAt,
          updatedAt: localNote.updatedAt
        });
        console.warn(`[Storage] Recovered newer local copy of '${diskNote.title}'`);
      }
    } else if (syncedIds ? !syncedIds.has(localNote.id) : noteTimestamp(localNote) > newestOnDisk) {
      // It never reached the disk. (Synced ids missing on disk were deleted
      // outside the app and stay deleted.) Without a synced-id record — the
      // first launch after upgrading — the two can't be told apart; only a note
      // edited after everything on disk is taken as never having reached it.
      notes.push(fromLocalCopy(localNote));
    }
  }
}

export async function loadNotesFromDisk() {
  try {
    vaultNotesDir = joinAppDataPath(await appDataDir(), NOTES_DIR);
  } catch (error) {
    console.error('[Storage] Could not resolve the app data folder:', error);
  }

  try {
    await ensureDir(NOTES_DIR);
  } catch (error) {
    // Still read what's there; with no files the local copy below is used.
    console.error('[Storage] Could not create the notes folder:', error);
  }

  let markdownFiles;
  try {
    markdownFiles = await listMarkdownFiles();
  } catch (error) {
    // Not an empty vault: an unknown one. Show the local copy, but never write
    // or delete in the vault this session (see vaultWritesDisabled).
    console.error('[Storage] Could not list the notes folder; vault saving is off for this session:', error);
    vaultWritesDisabled = true;
    return localCopies(readFallbackNotes());
  }

  if (markdownFiles.length > 0) {
    const notes = [];
    const seenIds = new Set();
    for (const relativePath of markdownFiles) {
      const key = pathKey(relativePath);
      let raw;
      try {
        raw = await readTextFile(`${NOTES_DIR}/${relativePath}`, { baseDir: BaseDirectory.AppData });
      } catch (error) {
        // One unreadable file must not hide the rest of the vault.
        console.error(`[Storage] Could not read note file '${relativePath}':`, error);
        unreadablePaths.add(key);
        continue;
      }

      const note = parseNoteFile(raw, relativePath);
      // A note file copied outside the app carries its original's id; two notes
      // sharing an id would overwrite each other, so the copy gets its own.
      if (seenIds.has(note.id)) {
        let uniqueId = `note-${relativePath}`;
        for (let counter = 2; seenIds.has(uniqueId); counter += 1) {
          uniqueId = `note-${relativePath}-${counter}`;
        }
        note.id = uniqueId;
      }
      seenIds.add(note.id);

      lastWrittenText.set(key, raw);
      knownNotePaths.set(key, relativePath);
      pathById.set(note.id, relativePath);
      notes.push(note);
    }

    mergeFallbackNotes(notes);
    return notes.sort((a, b) => noteTimestamp(b) - noteTimestamp(a));
  }

  try {
    const legacyRaw = await readTextFile(LEGACY_NOTES_FILE_NAME, { baseDir: BaseDirectory.AppData });
    const legacy = JSON.parse(legacyRaw);
    if (Array.isArray(legacy?.notes)) return localCopies(legacy.notes);
  } catch {
    // No legacy JSON file available.
  }

  return localCopies(readFallbackNotes());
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
