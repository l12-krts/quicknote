// One open vault: its notes (all loaded, so search, links and the graph are
// instant), folders and attachments, and every change to them. Notes are
// immutable objects: an edit replaces the note, so React can compare by
// identity. Writes go through one queue (never two at once), a few hundred
// milliseconds after typing stops; deletes go to the vault's .trash.
import { backend } from '../lib/backend.js';
import {
  ATTACHMENTS_DIR,
  baseName,
  encodeNoteFile,
  isNotePath,
  joinPath,
  newNoteId,
  noteLocation,
  notePathFor,
  noteTimestamp,
  parentPath,
  parseNoteFile,
  pathKey,
  safePathSegment
} from '../lib/noteFile.js';
import { convertLegacyContent, dropDerivedTitle, hasLegacyBlocks, legacyAssetRelative } from '../lib/legacyConvert.js';
import { createLinkResolver, linkTextFor } from '../lib/noteLinks.js';
import { extractLinks, retargetLinks } from '../lib/wikiLinks.js';
import { mergeNoteText } from '../lib/sync/noteMerge.js';

const SAVE_DELAY = 450;
const SAVE_MAX_DELAY = 2000;
const READ_BATCH = 24;

// A note's links. Notes are immutable, so each is read for them only once.
const noteLinks = new WeakMap();
function linksOf(note) {
  let links = noteLinks.get(note);
  if (!links) {
    links = extractLinks(note.content);
    noteLinks.set(note, links);
  }
  return links;
}

const asWritten = (raw) => raw.replace(/\r\n?/g, '\n');

function nowIso() {
  return new Date().toISOString();
}

export class VaultStore {
  constructor(vault) {
    this.vault = vault;
    this.root = vault.path;
    this.notes = new Map(); // id -> note
    this.folders = new Set(); // folder paths (pathKey'd lookups via folderKeys)
    this.files = new Set(); // other files: attachments
    this.listeners = new Set();
    this.version = 0;
    this.loaded = false;
    this.saveState = { pending: 0, error: null, savedAt: null };
    // Counts every change this store made to the vault's files (saves,
    // renames, deletes, attachments), so sync knows there's something to send.
    this.diskChanges = 0;
    this.timers = new Map(); // id -> { timer, first }
    this.dirty = new Set(); // ids with unsaved changes
    this.written = new Map(); // pathKey -> text on disk (as last read/written)
    this.queue = Promise.resolve();
    this.cache = {};
    // Two versions of a note that couldn't be merged (unsaved edits here, a
    // change on disk): ({ path, base, ours, theirs }) => Promise. Sync sets it
    // to record a conflict; without sync the other version is kept as a
    // note of its own.
    this.onConflict = null;
  }

  // ---- Subscriptions -------------------------------------------------------------

  subscribe(listener) {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  emit(keepCache = false) {
    this.version += 1;
    if (!keepCache) this.cache = {};
    for (const listener of this.listeners) listener();
  }

  // `next` in place of `note`, where only its text or times changed: the
  // sorted list and the links' lookup stay when the note is the newest, as the
  // one being typed in is. False when they have to be made again.
  replaceNote(note, next) {
    this.notes.set(note.id, next);
    const { list, resolver } = this.cache;
    if (!list || list[0] !== note || next.path !== note.path) return false;
    const kept = [next, ...list.slice(1)];
    this.cache = { list: kept, resolver };
    return true;
  }

  get list() {
    if (!this.cache.list) {
      this.cache.list = [...this.notes.values()].sort((a, b) => noteTimestamp(b) - noteTimestamp(a));
    }
    return this.cache.list;
  }

  get resolver() {
    if (!this.cache.resolver) this.cache.resolver = createLinkResolver(this.list);
    return this.cache.resolver;
  }

  get(id) {
    return this.notes.get(id) || null;
  }

  byPath(path) {
    const key = pathKey(path);
    return this.list.find((note) => pathKey(note.path) === key) || null;
  }

  // The lookup outlives edits to a note's text: the note as it is now.
  resolve(target) {
    const found = this.resolver(target);
    return found && (this.get(found.id) || found);
  }

  // Links: { [noteId]: Set of noteIds it links to } and the reverse.
  get linkIndex() {
    if (!this.cache.links) {
      const outgoing = new Map();
      const incoming = new Map();
      const unresolved = new Map();
      for (const note of this.list) {
        if (note.scratch) continue;
        const targets = new Set();
        for (const link of linksOf(note)) {
          const found = this.resolver(link.ref);
          if (found && found.id !== note.id) targets.add(found.id);
          else if (!found && link.target) unresolved.set(link.target, (unresolved.get(link.target) || 0) + 1);
        }
        outgoing.set(note.id, targets);
        for (const target of targets) {
          if (!incoming.has(target)) incoming.set(target, new Set());
          incoming.get(target).add(note.id);
        }
      }
      this.cache.links = { outgoing, incoming, unresolved };
    }
    return this.cache.links;
  }

  backlinks(id) {
    return [...(this.linkIndex.incoming.get(id) || [])].map((noteId) => this.get(noteId)).filter(Boolean);
  }

  // ---- Loading --------------------------------------------------------------------

  async load() {
    this.root = await backend.rootPath(this.vault.id);
    const entries = await backend.scan(this.vault.id);
    const notePaths = [];
    for (const entry of entries) {
      if (entry.dir) {
        if (!entry.path.toLowerCase().endsWith('.assets')) this.folders.add(entry.path);
      } else if (isNotePath(entry.path) && !parentPath(entry.path).toLowerCase().endsWith('.assets')) {
        notePaths.push(entry);
      } else {
        this.files.add(entry.path);
      }
    }
    const seen = new Set();
    for (let i = 0; i < notePaths.length; i += READ_BATCH) {
      const batch = notePaths.slice(i, i + READ_BATCH);
      const texts = await Promise.all(batch.map((entry) => backend.readText(this.vault.id, entry.path).catch((error) => {
        console.error(`[Vault] Could not read '${entry.path}':`, error);
        return null;
      })));
      batch.forEach((entry, index) => {
        if (texts[index] == null) return;
        const note = this.noteFromFile(entry.path, texts[index], entry.mtime, seen);
        this.notes.set(note.id, note);
      });
    }
    this.loaded = true;
    this.emit();
    // Notes converted from the pre-3.1 block format are written back once.
    for (const id of this.dirty) this.scheduleSave(id, 0);
  }

  noteFromFile(path, raw, mtime, seen = new Set()) {
    const { meta, content: rawContent } = parseNoteFile(raw);
    let content = rawContent;
    let converted = false;
    if (hasLegacyBlocks(content)) {
      // Attachments of an old note that sits in this vault: their stored path
      // was relative to the old notes folder, which is this vault's root.
      content = convertLegacyContent(content, {
        mapAsset: (stored) => {
          const rel = legacyAssetRelative(stored);
          return this.files.has(rel) || [...this.files].some((file) => pathKey(file) === pathKey(rel)) ? rel : null;
        }
      });
      converted = true;
    }
    const { title, folder } = noteLocation(path);
    const untitled = dropDerivedTitle(meta, content, title);
    if (untitled !== content) {
      content = untitled;
      converted = true;
    }
    let id = typeof meta.id === 'string' && meta.id ? meta.id : `p:${pathKey(path)}`;
    if (seen.has(id)) id = newNoteId();
    seen.add(id);
    const note = {
      id,
      path,
      title,
      folder,
      content,
      createdAt: meta.createdAt || null,
      updatedAt: meta.updatedAt || null,
      pinned: Boolean(meta.pinned),
      mtime: mtime || 0
    };
    this.written.set(pathKey(path), asWritten(raw));
    if (converted || (meta.id !== id && meta.id)) this.dirty.add(id);
    return note;
  }

  hasUnsaved(id) {
    return this.dirty.has(id) || this.timers.has(id);
  }

  // Edits that may not outlive a page that goes away right now, even with a
  // flush() on the way: they couldn't be saved, or are too long to be sent
  // while it goes (the web app; see SMALL_BYTES in lib/web/vault.js).
  get atRisk() {
    return this.dirty.size > 0 && (Boolean(this.saveState.error) || [...this.dirty].some((id) => (this.get(id)?.content.length || 0) > 20000));
  }

  touched() {
    this.diskChanges += 1;
    this.emit();
  }

  // Would `raw`, written to the note's file, merge cleanly with the edits
  // not saved yet? (adoptDiskText does that merge.)
  canAbsorb(id, raw) {
    const note = this.get(id);
    if (!note) return false;
    return mergeNoteText(this.written.get(pathKey(note.path)) ?? '', encodeNoteFile(note, note.content), asWritten(raw)).clean;
  }

  // The file at `from` is at `to` now (inside exclusive()): its note, with
  // any unsaved edits, goes along.
  adoptMove(from, to) {
    const known = this.written.get(pathKey(from));
    this.written.delete(pathKey(from));
    this.cache = {};
    const note = this.byPath(from);
    if (!note) return;
    if (known !== undefined) this.written.set(pathKey(to), known);
    this.notes.set(note.id, { ...note, path: to, ...noteLocation(to) });
    this.cache = {};
  }

  // A file changed on disk under a note with unsaved edits: the edits are
  // merged into the new text (the text last read or written is the common
  // ancestor). Clean: the note shows the merge, saved soon. Not clean: the
  // note keeps the user's text and the other version goes to onConflict.
  async mergeFromDisk(note, raw, mtime) {
    const key = pathKey(note.path);
    const theirs = asWritten(raw);
    const base = this.written.get(key) ?? '';
    const ours = encodeNoteFile(note, note.content);
    this.written.set(key, theirs);
    const result = mergeNoteText(base, ours, theirs);
    if (result.clean) {
      const { meta, content } = parseNoteFile(result.text);
      const current = this.get(note.id) || note;
      this.notes.set(note.id, { ...current, content, pinned: Boolean(meta.pinned), updatedAt: meta.updatedAt || current.updatedAt, mtime });
    } else {
      this.notes.set(note.id, { ...(this.get(note.id) || note), mtime });
      await this.keepOtherVersion({ path: note.path, base, ours, theirs: raw });
    }
    this.scheduleSave(note.id, 0);
  }

  async keepOtherVersion(conflict) {
    try {
      if (this.onConflict) {
        await this.onConflict(conflict);
        return;
      }
    } catch (error) {
      console.error('[Vault] Recording a conflict failed:', error);
    }
    // Not awaited: this may run inside exclusive(), which the new note's
    // save would wait for. The note is in memory meanwhile.
    const { content } = parseNoteFile(conflict.theirs);
    const { folder, title } = noteLocation(conflict.path);
    this.createNote({ folder, title: `${title} (conflict)`, content }).catch((error) => console.error('[Vault] Keeping the other version failed:', error));
  }

  // Run `work` between two saves (sync writes go through here, so a save
  // never lands between their check and their write).
  exclusive(work) {
    const run = this.queue.then(work);
    this.queue = run.catch(() => {});
    return run;
  }

  // Sync wrote `raw` at `path` (inside exclusive()): the note follows at once.
  async adoptDiskText(path, raw, mtime) {
    const key = pathKey(path);
    const existing = this.byPath(path);
    if (!existing) return;
    if (this.hasUnsaved(existing.id)) {
      await this.mergeFromDisk(existing, raw, mtime);
    } else {
      const seen = new Set([...this.notes.keys()].filter((id) => id !== existing.id));
      const note = this.noteFromFile(existing.path, raw, mtime, seen);
      if (note.id !== existing.id) this.notes.delete(existing.id);
      this.notes.set(note.id, note);
      this.written.set(key, asWritten(raw));
    }
    this.emit();
  }

  // Pick up changes made outside the app (another editor, a sync tool):
  // files whose time changed are read again; under unsaved edits the change
  // is merged in (mergeFromDisk). Between two saves: a file read before a
  // save and looked at after it would put the old text back.
  refresh() {
    return this.exclusive(() => this.readChanges());
  }

  async readChanges() {
    if (!this.loaded) return;
    let entries;
    try {
      entries = await backend.scan(this.vault.id);
    } catch {
      return;
    }
    let changed = false;
    const byPath = new Map(this.list.filter((n) => !n.scratch).map((note) => [pathKey(note.path), note]));
    // A note whose file is gone (and has no unsaved edits) gives up its id: a
    // file renamed or moved outside the app comes back as the same note.
    const onDisk = new Set(entries.filter((entry) => !entry.dir).map((entry) => pathKey(entry.path)));
    const gone = (note) => !note.scratch && !onDisk.has(pathKey(note.path)) && !this.dirty.has(note.id) && !this.timers.has(note.id);
    const present = new Set();
    const folders = new Set();
    const files = new Set();
    for (const entry of entries) {
      if (entry.dir) {
        if (!entry.path.toLowerCase().endsWith('.assets')) folders.add(entry.path);
        continue;
      }
      if (!isNotePath(entry.path) || parentPath(entry.path).toLowerCase().endsWith('.assets')) {
        files.add(entry.path);
        continue;
      }
      const key = pathKey(entry.path);
      present.add(key);
      const existing = byPath.get(key);
      if (existing && existing.mtime === entry.mtime) continue;
      let text;
      try {
        text = await backend.readText(this.vault.id, entry.path);
      } catch {
        continue;
      }
      if (existing && this.written.get(key) === asWritten(text)) {
        this.notes.set(existing.id, { ...(this.get(existing.id) || existing), mtime: entry.mtime });
        continue;
      }
      if (existing && this.hasUnsaved(existing.id)) {
        await this.mergeFromDisk(this.get(existing.id) || existing, text, entry.mtime);
        changed = true;
        continue;
      }
      const seen = new Set([...this.notes.values()].filter((n) => n.id !== existing?.id && !gone(n)).map((n) => n.id));
      const note = this.noteFromFile(entry.path, text, entry.mtime, seen);
      if (existing && note.id !== existing.id) {
        this.notes.delete(existing.id);
      }
      this.notes.set(note.id, existing ? { ...note, pinned: note.pinned } : note);
      changed = true;
    }
    for (const [key, note] of byPath) {
      if (!present.has(key) && !this.dirty.has(note.id) && !this.timers.has(note.id)) {
        // Unless it was read again at its new path just now.
        if (pathKey(this.notes.get(note.id)?.path) === key) this.notes.delete(note.id);
        this.written.delete(key);
        changed = true;
      }
    }
    if (folders.size !== this.folders.size || [...folders].some((f) => !this.folders.has(f))) {
      this.folders = folders;
      changed = true;
    }
    // What shows a file waits to hear of it.
    if (files.size !== this.files.size || [...files].some((f) => !this.files.has(f))) changed = true;
    this.files = files;
    if (changed) this.emit();
  }

  // ---- Saving ---------------------------------------------------------------------

  setSaveState(patch) {
    this.saveState = { ...this.saveState, ...patch };
    // No note changed: `version` stays, so only what shows the save state
    // (and sync, which waits for it) hears of it.
    for (const listener of this.listeners) listener();
  }

  scheduleSave(id, delay = SAVE_DELAY) {
    const note = this.get(id);
    if (!note || note.scratch) return;
    this.dirty.add(id);
    const existing = this.timers.get(id);
    const first = existing?.first ?? Date.now();
    if (existing) clearTimeout(existing.timer);
    const wait = Math.max(0, Math.min(delay, SAVE_MAX_DELAY - (Date.now() - first)));
    const timer = setTimeout(() => {
      this.timers.delete(id);
      this.enqueueWrite(id);
    }, wait);
    this.timers.set(id, { timer, first });
  }

  enqueueWrite(id) {
    this.saveState = { ...this.saveState, pending: this.saveState.pending + 1 };
    this.queue = this.queue.then(() => this.writeNote(id)).catch((error) => {
      console.error('[Vault] Save failed:', error);
    }).finally(() => {
      this.setSaveState({ pending: Math.max(0, this.saveState.pending - 1) });
    });
    return this.queue;
  }

  async writeNote(id) {
    const note = this.get(id);
    if (!note || note.scratch) {
      this.dirty.delete(id);
      return;
    }
    const text = encodeNoteFile(note, note.content);
    const key = pathKey(note.path);
    const known = this.written.get(key);
    if (known === text) {
      this.dirty.delete(id);
      return;
    }
    if (known !== undefined) {
      // Another program may have changed the file since it was read: that
      // change is merged in, not overwritten (and saved right after).
      const disk = await backend.readText(this.vault.id, note.path).catch(() => null);
      if (disk !== null && asWritten(disk) !== known) {
        await this.mergeFromDisk(this.get(id) || note, disk, note.mtime);
        // The end of a save alone doesn't show the note again.
        this.emit();
        return;
      }
    } else {
      // A new note where there already is a file that was never read here (put
      // there meanwhile, or unreadable when the vault was opened): never
      // written over. Both are kept, or the save waits until it can be read.
      let disk = null;
      try {
        if (await backend.exists(this.vault.id, note.path)) disk = await backend.readText(this.vault.id, note.path);
      } catch (error) {
        this.saveFailed(id, error);
        throw error;
      }
      if (disk !== null && asWritten(disk) !== text) {
        await this.mergeFromDisk(this.get(id) || note, disk, note.mtime);
        this.emit();
        return;
      }
    }
    try {
      const mtime = await backend.writeText(this.vault.id, note.path, text);
      this.written.set(key, text);
      const current = this.get(id);
      if (current && pathKey(current.path) === key && !this.replaceNote(current, { ...current, mtime: mtime || Date.now() })) this.cache = {};
      if (this.get(id)?.content === note.content) this.dirty.delete(id);
      this.saveState = { ...this.saveState, error: null, savedAt: Date.now() };
      this.diskChanges += 1;
    } catch (error) {
      if (error?.code === 'changed') {
        // Someone else wrote the file at that very moment (the web app's
        // server says so): their text is merged in first, like any change.
        if (known === undefined) this.written.set(key, '');
        this.scheduleSave(id, 200);
        return;
      }
      this.saveFailed(id, error);
      throw error;
    }
  }

  // Try again a little later; the edit stays in memory meanwhile.
  saveFailed(id, error) {
    this.saveState = { ...this.saveState, error: String(error?.message || error) };
    setTimeout(() => this.scheduleSave(id, 0), 3000);
  }

  // Write everything pending now (window closing, switching vaults).
  async flush() {
    // Again when a save found something to merge, which it leaves to be saved.
    for (let round = 0; round < 3; round += 1) {
      for (const [id, { timer }] of this.timers) {
        clearTimeout(timer);
        this.timers.delete(id);
        this.enqueueWrite(id);
      }
      await this.queue;
      if (!this.timers.size) return;
    }
  }

  async flushNote(id) {
    const pending = this.timers.get(id);
    if (pending) {
      clearTimeout(pending.timer);
      this.timers.delete(id);
      this.enqueueWrite(id);
    }
    await this.queue;
  }

  // ---- Note changes ---------------------------------------------------------------

  updateContent(id, content) {
    const note = this.get(id);
    if (!note || note.content === content) return;
    this.emit(this.replaceNote(note, { ...note, content, updatedAt: nowIso() }));
    this.scheduleSave(id);
  }

  setPinned(id, pinned) {
    const note = this.get(id);
    if (!note) return;
    this.notes.set(id, { ...note, pinned });
    this.emit();
    this.scheduleSave(id, 0);
  }

  takenPaths() {
    const taken = new Set([...this.notes.values()].map((note) => pathKey(note.path)));
    for (const folder of this.folders) taken.add(pathKey(folder));
    for (const file of this.files) taken.add(pathKey(file));
    return taken;
  }

  // A free note path for `title` in `folder` ("Untitled", "Untitled 1", …).
  freeNotePath(folder, title, exceptId = null) {
    const taken = this.takenPaths();
    if (exceptId) taken.delete(pathKey(this.get(exceptId)?.path));
    const base = safePathSegment(title);
    let candidate = notePathFor(folder, base);
    for (let n = 1; taken.has(pathKey(candidate)); n += 1) candidate = notePathFor(folder, `${base} ${n}`);
    return candidate;
  }

  async createNote({ folder = '', title = 'Untitled', content = '', id = newNoteId(), createdAt = null, pinned = false } = {}) {
    const path = this.freeNotePath(folder, title);
    const stamp = nowIso();
    const note = {
      id,
      path,
      ...noteLocation(path),
      content,
      createdAt: createdAt || stamp,
      updatedAt: stamp,
      pinned,
      mtime: Date.now()
    };
    this.notes.set(note.id, note);
    if (folder) this.addFolderChain(folder);
    this.emit();
    this.dirty.add(note.id);
    await this.enqueueWrite(note.id);
    return note;
  }

  addScratch(note) {
    this.notes.set(note.id, note);
    this.emit();
  }

  async keepScratch(id, title) {
    const note = this.get(id);
    if (!note?.scratch) return null;
    const path = this.freeNotePath('', title || 'Scratchpad');
    const kept = { ...note, scratch: false, path, ...noteLocation(path), updatedAt: nowIso() };
    this.notes.set(id, kept);
    this.emit();
    this.dirty.add(id);
    await this.enqueueWrite(id);
    return kept;
  }

  addFolderChain(folder) {
    const parts = folder.split('/');
    for (let i = 1; i <= parts.length; i += 1) this.folders.add(parts.slice(0, i).join('/'));
  }

  // Move notes to new paths, on disk and in links. `moves`: [{ id, path }].
  // Links that pointed at a moved note and would no longer find it are
  // rewritten to its new name.
  async relocateNotes(moves) {
    const before = createLinkResolver(this.list);
    const movedIds = new Set(moves.map((move) => move.id));
    for (const { id } of moves) await this.flushNote(id);
    for (const { id, path } of moves) {
      const note = this.get(id);
      if (!note || note.path === path) continue;
      if (note.scratch) {
        this.notes.set(id, { ...note, path, ...noteLocation(path) });
        continue;
      }
      // Between two saves: one in the middle would write the old path again.
      await this.exclusive(async () => {
        const from = this.get(id)?.path;
        if (!from) return;
        await backend.move(this.vault.id, from, path);
        this.adoptMove(from, path);
        this.diskChanges += 1;
      });
    }
    this.cache = {};
    const after = createLinkResolver(this.list);
    const list = this.list;
    for (const note of list) {
      if (note.scratch) continue;
      const content = retargetLinks(note.content, (target) => {
        const old = before(target);
        if (!old || !movedIds.has(old.id)) return null;
        if (after(target)?.id === old.id) return null;
        const moved = this.get(old.id);
        return linkTextFor(moved, list) || null;
      }, before.split);
      if (content !== note.content) {
        this.notes.set(note.id, { ...this.get(note.id), content });
        this.scheduleSave(note.id, 0);
      }
    }
    this.emit();
  }

  async renameNote(id, title) {
    const note = this.get(id);
    const clean = String(title ?? '').trim();
    if (!note || !clean || clean === note.title) return note;
    if (note.scratch) {
      this.notes.set(id, { ...note, title: clean });
      this.emit();
      return this.get(id);
    }
    const wanted = notePathFor(note.folder, clean);
    const taken = this.takenPaths();
    taken.delete(pathKey(note.path));
    if (taken.has(pathKey(wanted))) throw new Error(`“${clean}” already exists in this folder`);
    await this.relocateNotes([{ id, path: wanted }]);
    return this.get(id);
  }

  async moveNote(id, folder) {
    const note = this.get(id);
    if (!note || note.folder === folder) return;
    const target = this.freeNotePath(folder, note.title, id);
    if (folder) {
      this.addFolderChain(folder);
      await backend.mkdir(this.vault.id, folder);
    }
    await this.relocateNotes([{ id, path: target }]);
  }

  async duplicateNote(id) {
    const note = this.get(id);
    if (!note) return null;
    return this.createNote({ folder: note.folder, title: `${note.title} copy`, content: note.content });
  }

  // The note a backed-up file is a version of: the one with its id, wherever
  // that is now, else the one at its path.
  backedUp(path, meta) {
    const note = (meta.id && this.get(meta.id)) || this.byPath(path);
    return note && !note.scratch ? note : null;
  }

  // Puts a backed-up version of a note (its file as text) in place of its text
  // now, or brings the note back if it's gone. { note, undo }.
  async restoreNote(path, raw) {
    const { meta, content } = parseNoteFile(raw);
    const note = this.backedUp(path, meta);
    if (!note) {
      const { folder, title } = noteLocation(path);
      const back = await this.createNote({ folder, title, content, id: meta.id || newNoteId(), createdAt: meta.createdAt, pinned: Boolean(meta.pinned) });
      return { note: back, undo: () => this.deleteNote(back.id) };
    }
    this.updateContent(note.id, content);
    await this.flushNote(note.id);
    return {
      note: this.get(note.id),
      undo: async () => {
        // Written in since: that isn't thrown away.
        if (this.get(note.id)?.content !== content) throw new Error(`“${note.title}” has changed since. Its earlier text is in the newest backup.`);
        this.updateContent(note.id, note.content);
        await this.flushNote(note.id);
      }
    };
  }

  // To the vault's .trash. Returns an undo function.
  async deleteNote(id) {
    // Edits not saved yet go to the trash with it.
    if (this.get(id) && !this.get(id).scratch) await this.flushNote(id);
    const note = this.get(id);
    if (!note) return null;
    const timer = this.timers.get(id);
    if (timer) clearTimeout(timer.timer);
    this.timers.delete(id);
    this.dirty.delete(id);
    await this.queue;
    this.notes.delete(id);
    this.emit();
    if (note.scratch) return async () => this.addScratch(note);
    const trashed = await this.exclusive(() => backend.trash(this.vault.id, note.path));
    this.written.delete(pathKey(note.path));
    this.touched();
    return async () => {
      const path = this.freeNotePath(note.folder, note.title);
      await backend.restore(this.vault.id, trashed, path);
      this.notes.set(note.id, { ...note, path, ...noteLocation(path) });
      this.written.set(pathKey(path), encodeNoteFile(note, note.content));
      this.touched();
      return this.get(note.id);
    };
  }

  // ---- Folders --------------------------------------------------------------------

  async createFolder(parent, name) {
    const folderName = safePathSegment(name, 'New folder');
    const taken = this.takenPaths();
    let path = joinPath(parent, folderName);
    for (let n = 1; taken.has(pathKey(path)); n += 1) path = joinPath(parent, `${folderName} ${n}`);
    await backend.mkdir(this.vault.id, path);
    this.addFolderChain(path);
    this.emit();
    return path;
  }

  notesIn(folder) {
    const prefix = `${pathKey(folder)}/`;
    return this.list.filter((note) => !note.scratch && pathKey(note.path).startsWith(prefix));
  }

  // Rename or move a folder to `target` (its full new path).
  async moveFolder(folder, target) {
    if (pathKey(folder) === pathKey(target) && folder === target) return folder;
    if (pathKey(target).startsWith(`${pathKey(folder)}/`)) throw new Error('A folder can’t go inside itself');
    const taken = this.takenPaths();
    if (pathKey(folder) !== pathKey(target) && taken.has(pathKey(target))) throw new Error('Something with that name already exists');
    const inside = this.notesIn(folder);
    for (const note of inside) await this.flushNote(note.id);
    const before = createLinkResolver(this.list);
    const rebase = (path) => target + path.slice(folder.length);
    await this.exclusive(async () => {
      await backend.move(this.vault.id, folder, target);
      for (const { id } of inside) {
        const from = this.get(id)?.path;
        if (from) this.adoptMove(from, rebase(from));
      }
      this.diskChanges += 1;
    });
    const prefix = `${pathKey(folder)}/`;
    this.folders = new Set([...this.folders].map((f) => (pathKey(f) === pathKey(folder) || pathKey(f).startsWith(prefix) ? rebase(f) : f)));
    this.addFolderChain(target);
    this.files = new Set([...this.files].map((f) => (pathKey(f).startsWith(prefix) ? rebase(f) : f)));
    this.cache = {};
    // Path-style links into the folder follow it.
    const after = createLinkResolver(this.list);
    const movedIds = new Set(inside.map((note) => note.id));
    const list = this.list;
    for (const note of list) {
      if (note.scratch) continue;
      const content = retargetLinks(note.content, (t) => {
        const old = before(t);
        if (!old || !movedIds.has(old.id) || after(t)?.id === old.id) return null;
        return linkTextFor(this.get(old.id), list) || null;
      }, before.split);
      if (content !== note.content) {
        this.notes.set(note.id, { ...this.get(note.id), content });
        this.scheduleSave(note.id, 0);
      }
    }
    this.emit();
    return target;
  }

  async renameFolder(folder, name) {
    const target = joinPath(parentPath(folder), safePathSegment(name, 'Folder'));
    return this.moveFolder(folder, target);
  }

  // The folder and everything in it to .trash. Returns an undo function.
  async deleteFolder(folder) {
    for (const note of this.notesIn(folder)) await this.flushNote(note.id);
    const inside = this.notesIn(folder);
    for (const note of inside) {
      const timer = this.timers.get(note.id);
      if (timer) clearTimeout(timer.timer);
      this.timers.delete(note.id);
      this.dirty.delete(note.id);
    }
    const trashed = await this.exclusive(() => backend.trash(this.vault.id, folder));
    const prefix = `${pathKey(folder)}/`;
    const removedFolders = [...this.folders].filter((f) => pathKey(f) === pathKey(folder) || pathKey(f).startsWith(prefix));
    for (const note of inside) this.notes.delete(note.id);
    for (const f of removedFolders) this.folders.delete(f);
    this.touched();
    return async () => {
      await backend.restore(this.vault.id, trashed, folder);
      for (const note of inside) this.notes.set(note.id, note);
      for (const f of removedFolders) this.folders.add(f);
      this.touched();
    };
  }

  // ---- Attachments ----------------------------------------------------------------

  // Save bytes as an attachment (attachments/<name>, numbered if taken).
  // Returns its vault path.
  async saveAttachment(name, bytes) {
    const fileName = safePathSegment(name || 'attachment', 'attachment');
    const path = await backend.writeBytes(this.vault.id, joinPath(ATTACHMENTS_DIR, fileName), bytes);
    this.files.add(path);
    this.addFolderChain(ATTACHMENTS_DIR);
    this.touched();
    return path;
  }

  async importAttachments() {
    const paths = await backend.importFiles(this.vault.id, ATTACHMENTS_DIR);
    paths.forEach((path) => this.files.add(path));
    if (paths.length) {
      this.addFolderChain(ATTACHMENTS_DIR);
      this.touched();
    }
    return paths;
  }

  hasFile(path) {
    const key = pathKey(path);
    for (const file of this.files) if (pathKey(file) === key) return true;
    return false;
  }

  // ---- Folder tree ---------------------------------------------------------------

  // { folders: Map<path, { path, name, children: [paths], notes: [notes] }> }
  get tree() {
    if (!this.cache.tree) {
      const nodes = new Map();
      const node = (path) => {
        if (!nodes.has(path)) nodes.set(path, { path, name: baseName(path), folders: [], notes: [] });
        return nodes.get(path);
      };
      node('');
      // The attachments folder is managed by the app: hidden unless notes
      // were put in it.
      const attachments = pathKey(ATTACHMENTS_DIR);
      const managed = (path) => pathKey(path) === attachments || pathKey(path).startsWith(`${attachments}/`);
      const allFolders = new Set([...this.folders].filter((folder) => !managed(folder)));
      for (const note of this.list) {
        if (!note.scratch && note.folder) {
          const parts = note.folder.split('/');
          for (let i = 1; i <= parts.length; i += 1) allFolders.add(parts.slice(0, i).join('/'));
        }
      }
      for (const folder of [...allFolders].sort((a, b) => a.localeCompare(b))) {
        const parent = node(parentPath(folder));
        const child = node(folder);
        if (!parent.folders.includes(child)) parent.folders.push(child);
      }
      for (const note of this.list) {
        if (note.scratch) node('').notes.push(note);
        else node(note.folder).notes.push(note);
      }
      this.cache.tree = nodes;
    }
    return this.cache.tree;
  }
}
