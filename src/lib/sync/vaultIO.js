// A vault as the sync engine sees it (engine.js `io`), through the app's
// backend. When the vault is open, writes go through its note store: one at
// a time with the store's own saves, and what's written shows at once. Under
// a note with unsaved edits the new text is written if the two merge
// cleanly; if not (or to delete it) the write is refused as `busy`: the edits
// are saved first, and the save brings another sync.
import { backend } from '../backend.js';
import { isNotePath } from '../noteFile.js';
import { decodeUtf8 } from './hash.js';

const HASH_BATCH = 256;

// `getOpen`: the vault's { store, commit } while it's open, else null
// (`commit` hands the store what was typed but isn't in it yet).
export function createVaultIO(vaultId, getOpen) {
  // Run `operation` on the file at `path`, then `after` when it went through.
  // `absorbs`: may it go ahead under unsaved edits?
  const guarded = (path, operation, { after = null, absorbs = () => false } = {}) => {
    const open = getOpen();
    const store = open?.store;
    if (!store?.loaded) return operation();
    return store.exclusive(async () => {
      open.commit?.();
      const note = store.byPath(path);
      if (note && store.hasUnsaved(note.id) && !absorbs(store, note)) return { ok: false, busy: true };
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
    write(path, bytes, expect) {
      const text = isNotePath(path) ? decodeUtf8(bytes) : null;
      return guarded(path, () => backend.syncWriteFile(vaultId, path, bytes, expect), {
        absorbs: (store, note) => text !== null && store.canAbsorb(note.id, text),
        after: async (store, result) => {
          if (text !== null) await store.adoptDiskText(path, text, result.mtime);
        }
      });
    },
    // A new file, without waiting for the store (nothing of its can be there).
    create: (path, bytes) => backend.syncWriteFile(vaultId, path, bytes, null),
    remove: (path, expect) => guarded(path, () => backend.syncRemoveFile(vaultId, path, expect ?? null)),
    // An open note stays open, unsaved edits included, under its new name.
    move: (from, to, expect) => guarded(from, () => backend.syncMoveFile(vaultId, from, to, expect ?? null), {
      absorbs: () => true,
      after: (store) => {
        store.adoptMove(from, to);
        store.emit();
      }
    })
  };
}
