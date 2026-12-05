// Moving the pre-3.1 notes (AppData/vault/notes) into the user's first vault:
// every note keeps its folder and name, its blocks become Markdown
// (lib/legacyConvert.js) and its attachments move to the vault's attachments
// folder. The old folder is then renamed (kept as a backup), so this runs once.
import { backend } from './backend.js';
import { convertLegacyContent, dropDerivedTitle, legacyAssetPaths, legacyAssetRelative } from './legacyConvert.js';
import { ATTACHMENTS_DIR, encodeNoteFile, isNotePath, joinPath, newNoteId, noteLocation, parseNoteFile, pathKey } from './noteFile.js';

const isAssetPath = (path) => path.split('/').slice(0, -1).some((part) => part.toLowerCase().endsWith('.assets'));

export async function legacyNoteCount() {
  try {
    const files = await backend.legacyList();
    return files.filter((file) => isNotePath(file.path) && !isAssetPath(file.path)).length;
  } catch {
    return 0;
  }
}

// Returns how many notes were moved. `onProgress(done, total)`.
export async function migrateLegacyNotes(vaultId, onProgress = () => {}) {
  const files = await backend.legacyList();
  const notes = files.filter((file) => isNotePath(file.path) && !isAssetPath(file.path));
  const assets = new Map(files.filter((file) => isAssetPath(file.path)).map((file) => [pathKey(file.path), file.path]));
  const copied = new Map(); // legacy asset pathKey -> vault path
  const existing = new Set((await backend.scan(vaultId)).map((entry) => pathKey(entry.path)));
  const seenIds = new Set();
  let done = 0;

  for (const file of notes) {
    const raw = await backend.legacyRead(file.path);
    const { meta, content } = parseNoteFile(raw);

    for (const stored of legacyAssetPaths(content)) {
      const legacy = assets.get(pathKey(legacyAssetRelative(stored)));
      if (!legacy || copied.has(pathKey(legacy))) continue;
      const name = legacy.split('/').pop().replace(/^\d{13}-/, '') || 'attachment';
      copied.set(pathKey(legacy), await backend.legacyCopy(legacy, vaultId, joinPath(ATTACHMENTS_DIR, name)));
    }

    const converted = dropDerivedTitle(meta, convertLegacyContent(content, {
      mapAsset: (stored) => copied.get(pathKey(legacyAssetRelative(stored))) || null
    }), noteLocation(file.path).title);

    let target = file.path;
    for (let n = 1; existing.has(pathKey(target)); n += 1) target = file.path.replace(/\.md$/i, ` ${n}.md`);
    existing.add(pathKey(target));
    let id = typeof meta.id === 'string' && meta.id ? meta.id : newNoteId();
    if (seenIds.has(id)) id = newNoteId();
    seenIds.add(id);

    await backend.writeText(vaultId, target, encodeNoteFile({ ...meta, id }, converted));
    done += 1;
    onProgress(done, notes.length);
  }

  if (notes.length) await backend.legacyFinish();
  return done;
}
