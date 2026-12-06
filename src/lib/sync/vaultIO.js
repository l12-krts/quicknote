// A vault as the sync engine sees it (engine.js `io`), through the app's
// backend. When the vault is open, writes go through its note store: one at
// a time with the store's own saves, never over a note with unsaved edits
// (refused as `busy`; the save brings another sync), and a written note
// shows its new text at once.
import { backend } from '../backend.js';
import { isNotePath } from '../noteFile.js';
import { decodeUtf8 } from './hash.js';

const HASH_BATCH = 256;

export function createVaultIO(vaultId, getStore) {
  const guarded = (path, operation, after) => {
    const store = getStore();
    if (!store?.loaded) return operation();
    return store.exclusive(async () => {
      const note = store.byPath(path);
      if (note && store.hasUnsaved(note.id)) return { ok: false, busy: true };
      const result = await operation();
      if (result?.ok && after) await after(store, result);
      return result;
    });
  };

  return {
    list: () => backend.scan(vaultId),
    read: (path) => backend.syncReadFile(vaultId, path),
    async hashes(paths) {
      const out = {};
      for (let i = 0; i < paths.length; i += HASH_BATCH) Object.assign(out, await backend.syncHashFiles(vaultId, paths.slice(i, i + HASH_BATCH)));
      return out;
    },
    write: (path, bytes, expect) => guarded(path, () => backend.syncWriteFile(vaultId, path, bytes, expect), async (store, result) => {
      const text = isNotePath(path) ? decodeUtf8(bytes) : null;
      if (text !== null) await store.adoptDiskText(path, text, result.mtime);
    }),
    remove: (path, expect) => guarded(path, () => backend.syncRemoveFile(vaultId, path, expect ?? null)),
    move: (from, to, expect) => guarded(from, () => backend.syncMoveFile(vaultId, from, to, expect ?? null))
  };
}
