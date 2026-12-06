// One vault kept in step with its copy on a sync server. A cycle pulls what
// changed on the server, looks at the files on disk, asks the planner what
// to do (planner.js) and does it; then again while that turned up more (a
// write refused because someone else got there first, a file renamed to
// keep both versions), a few rounds at most.
//
// Nothing here touches the disk or the network itself: `io` reads and
// writes the vault, `api` is the server (client.js vault()), `store` keeps
// this engine's state. So the app, the tests and a headless tool can each
// give it their own. Safety rules it keeps:
//
//   - A write or delete on disk names the content it expects to replace
//     (`expect`: its hash, or null for "nothing there"); if the file changed
//     meanwhile, the write is refused and the file is looked at again.
//   - A write to the server names the rev it replaces; a 409 means pull and
//     think again.
//   - Files are only deleted (moved to the vault's trash) when the other
//     side deleted them and this side didn't change them; an edit always
//     beats a delete.
//   - Two edits that can't be merged become a conflict: this device's text
//     stays in the file, the other one is kept in the state until the user
//     chooses, and the file isn't pushed meanwhile.
//   - Content the server sends is checked against its hash, and paths
//     against the same rules the server applies (paths.js).
import { merge3 } from '../merge3.js';
import { encodeNoteFile, newNoteId, parseNoteFile } from '../noteFile.js';
import { contentOf, idsNeeded, planSync } from './planner.js';
import { mergeNoteText, noteIdOf } from './noteMerge.js';
import { conflictName, freeName, isExcluded, isNote, pathProblem, syncKey } from './paths.js';
import { decodeUtf8, sha256Hex, utf8 } from './hash.js';
import { SyncError } from './client.js';

const MAX_ROUNDS = 5;
const PARALLEL = 4;
export const STATE_VERSION = 1;

export function emptyState() {
  return { version: STATE_VERSION, cursor: 0, remote: {}, base: {}, cache: {}, conflicts: {} };
}

// Run `work` over `items`, `limit` at a time. The first failure stops new
// work from starting; it's thrown once the work under way has finished.
async function pool(items, limit, work) {
  let next = 0;
  let failure = null;
  const runners = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length && !failure) {
      const item = items[next];
      next += 1;
      try {
        await work(item);
      } catch (error) {
        failure ||= error;
      }
    }
  });
  await Promise.all(runners);
  if (failure) throw failure;
}

export class SyncEngine {
  // device: { id, name }; maxFileSize: bytes (from the server's info).
  constructor({ api, io, store, device, maxFileSize = 100 * 1024 * 1024, now = () => new Date(), onConflict = null }) {
    this.api = api;
    this.io = io;
    this.store = store;
    this.device = device;
    this.maxFileSize = maxFileSize;
    this.now = now;
    this.onConflict = onConflict;
    this.state = null;
    this.running = null;
    this.again = false;
    this.report = { skipped: [], errors: [] };
  }

  async loadState() {
    if (!this.state) {
      const saved = await this.store.load();
      this.state = saved?.version === STATE_VERSION ? { ...emptyState(), ...saved } : emptyState();
    }
    return this.state;
  }

  saveState() {
    return this.store.save(this.state);
  }

  get conflicts() {
    return Object.entries(this.state?.conflicts || {}).map(([key, conflict]) => ({ key, ...conflict }));
  }

  // Sync now; a request while a cycle runs makes it go once more after.
  sync() {
    if (this.running) {
      this.again = true;
      return this.running;
    }
    this.running = (async () => {
      try {
        // The report of every cycle run, together.
        const report = { changed: [], skipped: [], errors: [], deferred: false };
        do {
          this.again = false;
          const result = await this.cycle();
          report.changed.push(...result.changed);
          report.skipped = result.skipped;
          report.errors = result.errors;
          report.deferred = result.deferred;
        } while (this.again);
        return report;
      } finally {
        this.running = null;
      }
    })();
    return this.running;
  }

  // Resolves once the server has changes past what this device has seen
  // (true) or the wait ran out (false). Throws on network errors.
  async waitForChanges(signal) {
    const state = await this.loadState();
    const page = await this.api.changes(state.cursor, { wait: 25, signal });
    return page.reset || page.changes.length > 0;
  }

  async cycle() {
    const state = await this.loadState();
    this.report = { skipped: [], errors: [] };
    this.blobs = new Map();
    this.changed = new Set();
    this.deferred = false;
    for (let round = 0; round < MAX_ROUNDS; round += 1) {
      await this.pull(state);
      const { local, skip } = await this.scan(state);
      const input = { base: state.base, remote: state.remote, local, conflicts: state.conflicts, skip };
      const need = idsNeeded(input);
      if (need) input.ids = await this.gatherIds(need, local, state);
      const actions = planSync(input);
      if (!actions.length) break;
      this.retry = false;
      this.local = local;
      try {
        await pool(actions, PARALLEL, (action) => this.run(action, state));
      } finally {
        await this.saveState();
      }
      if (!this.retry) break;
    }
    this.blobs = null;
    return { changed: [...this.changed], skipped: this.report.skipped, errors: this.report.errors, deferred: this.deferred };
  }

  // ---- Pull ------------------------------------------------------------------------

  async pull(state) {
    for (;;) {
      const page = await this.api.changes(state.cursor);
      if (page.reset) {
        // The server's copy started over (restored, or wiped): what was
        // agreed with it means nothing now. Start from a union, like a
        // first sync: nothing is deleted on either side.
        state.remote = {};
        state.base = {};
        state.cursor = 0;
      }
      for (const record of page.changes || []) {
        if (typeof record?.path !== 'string' || pathProblem(record.path) || isExcluded(record.path)) continue;
        if (!record.deleted && !/^[0-9a-f]{64}$/.test(record.hash || '')) continue;
        state.remote[syncKey(record.path)] = record;
      }
      state.cursor = page.seq;
      if (!page.more) break;
    }
  }

  // ---- Local files -------------------------------------------------------------------

  async scan(state) {
    const entries = await this.io.list();
    const local = {};
    const skip = new Set();
    const toHash = [];
    const seen = new Set();
    for (const entry of entries) {
      if (entry.dir || isExcluded(entry.path)) continue;
      const key = syncKey(entry.path);
      const problem = pathProblem(entry.path);
      if (problem) {
        this.report.skipped.push({ path: entry.path, reason: problem });
        skip.add(key);
        continue;
      }
      if (seen.has(key)) {
        this.report.skipped.push({ path: entry.path, reason: 'another file differs only in letter case' });
        skip.add(key);
        continue;
      }
      seen.add(key);
      if (entry.size > this.maxFileSize) {
        this.report.skipped.push({ path: entry.path, reason: 'too large for the server' });
        skip.add(key);
        continue;
      }
      const cached = state.cache[key];
      if (cached && cached.path === entry.path && cached.size === entry.size && cached.mtime === entry.mtime) {
        local[key] = { path: entry.path, hash: cached.hash, size: entry.size, mtime: entry.mtime };
      } else {
        toHash.push(entry);
      }
    }
    const hashes = await this.hashFiles(toHash.map((entry) => entry.path));
    for (const entry of toHash) {
      const key = syncKey(entry.path);
      const hash = hashes[entry.path];
      if (!hash) {
        // Unreadable right now (locked, just deleted): leave it for later
        // rather than take it for deleted.
        skip.add(key);
        continue;
      }
      local[key] = { path: entry.path, hash, size: entry.size, mtime: entry.mtime };
    }
    state.cache = Object.fromEntries(Object.entries(local).map(([key, file]) => [key, { path: file.path, size: file.size, mtime: file.mtime, hash: file.hash }]));
    return { local, skip };
  }

  async hashFiles(paths) {
    if (!paths.length) return {};
    if (this.io.hashes) return this.io.hashes(paths);
    const out = {};
    await pool(paths, PARALLEL, async (path) => {
      try {
        out[path] = await sha256Hex(await this.io.read(path));
      } catch {
        out[path] = null;
      }
    });
    return out;
  }

  async readLocal(path, expectHash) {
    let bytes;
    try {
      bytes = await this.io.read(path);
    } catch {
      return null;
    }
    const hash = await sha256Hex(bytes);
    if (expectHash && hash !== expectHash) return null;
    return { bytes, hash };
  }

  async blob(hash) {
    if (this.blobs?.has(hash)) return this.blobs.get(hash);
    const bytes = await this.api.blob(hash);
    if (this.blobs && bytes.length < 4 * 1024 * 1024) this.blobs.set(hash, bytes);
    return bytes;
  }

  // A merge base: gone from the server (collected after its retention) is
  // the same as having none.
  async baseText(hash) {
    if (!hash) return '';
    try {
      return decodeUtf8(await this.blob(hash)) ?? '';
    } catch (error) {
      if (error instanceof SyncError && error.kind === 'not_found') return '';
      throw error;
    }
  }

  async gatherIds(need, local, state) {
    const ids = { local: {}, remote: {} };
    await pool(need.local, PARALLEL, async (key) => {
      const file = await this.readLocal(local[key].path);
      ids.local[key] = file ? noteIdOf(decodeUtf8(file.bytes) ?? '') : null;
    });
    await pool(need.remote, PARALLEL, async (key) => {
      const hash = contentOf(state.remote[key]);
      ids.remote[key] = hash ? noteIdOf(decodeUtf8(await this.blob(hash)) ?? '') : null;
    });
    return ids;
  }

  // ---- Actions ---------------------------------------------------------------------

  async run(action, state) {
    try {
      await this[`do_${action.type.replace(/-/g, '_')}`](action, state);
    } catch (error) {
      if (error instanceof SyncError && error.kind === 'conflict') {
        // Someone else wrote first: take their record and think again.
        const key = syncKey(error.current?.path || action.path);
        if (error.current) state.remote[key] = error.current;
        this.retry = true;
        return;
      }
      if (error instanceof SyncError && ['network', 'auth', 'rate_limited', 'aborted', 'server'].includes(error.kind)) throw error;
      this.report.errors.push({ path: action.path, message: String(error?.message || error) });
    }
  }

  agree(state, key, path, hash, rev) {
    state.base[key] = { path, hash, rev };
  }

  // A local write, delete or move was refused: the file changed under us
  // (look again next round), or it has edits not saved yet (`busy`: the
  // save will bring another sync).
  refused(result) {
    if (result?.ok) return false;
    if (result?.busy) this.deferred = true;
    else this.retry = true;
    return true;
  }

  async writeLocal(path, bytes, expect) {
    const result = await this.io.write(path, bytes, expect);
    if (this.refused(result)) return false;
    this.changed.add(path);
    return true;
  }

  async push(state, key, path, bytes, hash, base) {
    if (bytes.length > this.maxFileSize) {
      this.report.skipped.push({ path, reason: 'too large for the server' });
      return null;
    }
    const known = Object.values(state.remote).some((record) => record.hash === hash);
    let record;
    try {
      record = await this.api.put(path, base, { bytes, hash, reuse: known });
    } catch (error) {
      if (!(known && error instanceof SyncError && error.kind === 'not_found')) throw error;
      record = await this.api.put(path, base, { bytes, hash });
    }
    state.remote[key] = record;
    this.agree(state, key, record.path, hash, record.rev);
    return record;
  }

  async do_upload(action, state) {
    const file = await this.readLocal(action.path);
    if (!file) {
      this.retry = true;
      return;
    }
    await this.push(state, action.key, action.path, file.bytes, file.hash, action.base);
  }

  async do_delete_remote(action, state) {
    const record = await this.api.del(action.path, action.base);
    state.remote[action.key] = record;
    this.agree(state, action.key, record.path, null, record.rev);
  }

  async do_download(action, state) {
    const { record } = action;
    const bytes = await this.blob(record.hash);
    if (await this.writeLocal(action.path, bytes, action.expect)) this.agree(state, action.key, action.path, record.hash, record.rev);
  }

  async do_delete_local(action, state) {
    const result = await this.io.remove(action.path, action.expect);
    if (this.refused(result)) return;
    this.changed.add(action.path);
    this.agree(state, action.key, action.path, null, action.record.rev);
  }

  async do_adopt(action, state) {
    const { record } = action;
    this.agree(state, action.key, this.local[action.key]?.path || record.path, contentOf(record), record.rev);
  }

  // Both sides edited a text file: merge, or keep both when they are two
  // different notes that happen to share a name.
  async do_merge(action, state) {
    const { key, path, record } = action;
    const mine = await this.readLocal(path, action.localHash);
    if (!mine) {
      this.retry = true;
      return;
    }
    const theirsBytes = await this.blob(record.hash);
    const ours = decodeUtf8(mine.bytes);
    const theirs = decodeUtf8(theirsBytes);
    if (ours === null || theirs === null) return this.do_keep_both({ ...action, distinct: false }, state);
    const note = isNote(path);
    if (note && !action.baseHash) {
      const a = noteIdOf(ours);
      const b = noteIdOf(theirs);
      if (a && b && a !== b) return this.do_keep_both({ ...action, distinct: true }, state);
    }
    const base = await this.baseText(action.baseHash);
    const result = note ? mergeNoteText(base, ours, theirs) : merge3(base, ours, theirs);
    if (!result.clean) {
      this.addConflict(state, key, { path, base: { hash: action.baseHash, text: base }, record, theirs, oursHash: mine.hash });
      return;
    }
    await this.applyMerged(state, key, path, result.text, { ours, oursHash: mine.hash, theirs, record });
  }

  // Write a clean merge here and on the server, as needed.
  async applyMerged(state, key, path, merged, { ours, oursHash, theirs, record, remoteBase = record.rev, expect = oursHash }) {
    if (merged === theirs) {
      if (merged !== ours && !(await this.writeLocal(path, utf8(merged), expect))) return false;
      this.agree(state, key, path, record.hash, record.rev);
      return true;
    }
    const bytes = utf8(merged);
    const hash = await sha256Hex(bytes);
    if (merged !== ours && !(await this.writeLocal(path, bytes, expect))) return false;
    await this.push(state, key, path, bytes, hash, remoteBase);
    return true;
  }

  addConflict(state, key, { path, base, record, theirs, oursHash }) {
    state.conflicts[key] = {
      path,
      at: this.now().toISOString(),
      oursHash,
      base,
      theirs: { hash: record.hash, rev: record.rev, text: theirs, device: record.device, deviceName: record.deviceName, updated: record.updated }
    };
    this.onConflict?.(key, state.conflicts[key]);
  }

  // Both kept: this device's file moves aside, the other one takes its place.
  async do_keep_both(action, state) {
    const { key, path, record } = action;
    const taken = new Set([...Object.keys(this.local), ...Object.keys(state.remote).filter((k) => contentOf(state.remote[k]))]);
    const target = action.distinct ? freeName(path, taken) : conflictName(path, this.device.name, this.now(), taken);
    const moved = await this.io.move(path, target, action.localHash);
    if (this.refused(moved)) return;
    this.changed.add(target);
    // Nothing is at the path now; the moved file is pushed next round.
    this.local[key] = null;
    this.retry = true;
    const bytes = await this.blob(record.hash);
    if (await this.writeLocal(path, bytes, null)) this.agree(state, key, path, record.hash, record.rev);
  }

  // Renamed here (key → to), edited on the other device: the edit follows
  // the note to its new name, and the old name is deleted on the server.
  async do_rename_local(action, state) {
    const { key, to, path, record } = action;
    const mine = await this.readLocal(path, action.localHash);
    if (!mine) {
      this.retry = true;
      return;
    }
    const ours = decodeUtf8(mine.bytes);
    const theirs = decodeUtf8(await this.blob(record.hash));
    const result = ours !== null && theirs !== null ? mergeNoteText(await this.baseText(action.baseHash), ours, theirs) : { clean: false };
    if (!result.clean) {
      // Can't be merged: both versions stay, the other one at the old name.
      await this.do_download({ key, path: record.path, record, expect: null }, state);
      await this.do_upload({ key: to, path, base: action.toRev }, state);
      return;
    }
    const merged = result.text;
    const bytes = utf8(merged);
    if (merged !== ours && !(await this.writeLocal(path, bytes, mine.hash))) return;
    await this.push(state, to, path, bytes, await sha256Hex(bytes), action.toRev);
    await this.do_delete_remote({ key, path: record.path, base: record.rev }, state);
  }

  // Renamed on the other device (key → to), edited here: this device's
  // edit moves to the new name, the old file goes.
  async do_rename_remote(action, state) {
    const { key, to, path, record } = action;
    const mine = await this.readLocal(path, action.localHash);
    if (!mine) {
      this.retry = true;
      return;
    }
    const ours = decodeUtf8(mine.bytes);
    const theirs = decodeUtf8(await this.blob(record.hash));
    const result = ours !== null && theirs !== null ? mergeNoteText(await this.baseText(action.baseHash), ours, theirs) : { clean: false };
    if (!result.clean) {
      // Both stay: this device's edit at the old name, theirs at the new one.
      await this.do_upload({ key, path, base: action.fromRev }, state);
      await this.do_download({ key: to, path: record.path, record, expect: null }, state);
      return;
    }
    const merged = result.text;
    const bytes = utf8(merged);
    if (!(await this.writeLocal(record.path, bytes, null))) return;
    const removed = await this.io.remove(path, mine.hash);
    if (!this.refused(removed)) {
      this.changed.add(path);
      this.agree(state, key, path, null, action.fromRev);
    }
    if (merged === theirs) this.agree(state, to, record.path, record.hash, record.rev);
    else await this.push(state, to, record.path, bytes, await sha256Hex(bytes), record.rev);
  }

  // The other device changed a conflicted file again: try the merge anew.
  async do_conflict_update(action, state) {
    const { key, record } = action;
    const conflict = state.conflicts[key];
    const hash = contentOf(record);
    if (!hash) {
      // Deleted there: this device's version wins (an edit beats a delete).
      delete state.conflicts[key];
      this.retry = true;
      return;
    }
    const theirs = decodeUtf8(await this.blob(hash));
    const mine = await this.readLocal(conflict.path);
    const ours = mine ? decodeUtf8(mine.bytes) : null;
    if (theirs !== null && ours !== null) {
      const result = isNote(conflict.path) ? mergeNoteText(conflict.base.text, ours, theirs) : merge3(conflict.base.text, ours, theirs);
      if (result.clean) {
        delete state.conflicts[key];
        await this.applyMerged(state, key, conflict.path, result.text, { ours, oursHash: mine.hash, theirs, record });
        return;
      }
    }
    // The other version came from another app on this device, never from
    // the server: it's kept as a copy before the server's takes its place.
    if (conflict.theirs.local) await this.keepCopy(conflict.path, conflict.theirs.text);
    state.conflicts[key] = {
      ...conflict,
      theirs: { hash, rev: record.rev, text: theirs ?? '', device: record.device, deviceName: record.deviceName, updated: record.updated }
    };
    this.onConflict?.(key, state.conflicts[key]);
  }

  // `text` saved beside `path` as "Name (conflict).ext" (numbered when
  // taken). A note copy gets an id of its own, so the two don't collide.
  async keepCopy(path, text) {
    const taken = new Set((await this.io.list()).map((entry) => syncKey(entry.path)));
    const slash = path.lastIndexOf('/');
    const dot = path.lastIndexOf('.');
    const stem = dot > slash ? path.slice(0, dot) : path;
    const ext = dot > slash ? path.slice(dot) : '';
    let target = `${stem} (conflict)${ext}`;
    for (let n = 2; taken.has(syncKey(target)); n += 1) target = `${stem} (conflict ${n})${ext}`;
    let copy = text;
    if (isNote(path)) {
      const { meta, content, hasHeader } = parseNoteFile(copy);
      if (hasHeader) copy = encodeNoteFile({ ...meta, id: newNoteId() }, content);
    }
    const result = await this.io.write(target, utf8(copy), null);
    if (!result?.ok) throw new Error('Couldn’t save the other version');
    this.changed?.add(target);
    return target;
  }

  // Two versions met outside a sync (unsaved edits here, the file changed
  // on disk): the file keeps this device's, the other waits in a conflict.
  async registerConflict({ path, base, theirs }) {
    const state = await this.loadState();
    const key = syncKey(path);
    const remote = state.remote[key];
    const hash = await sha256Hex(utf8(theirs));
    const fromServer = contentOf(remote) === hash;
    const previous = state.conflicts[key];
    if (previous?.theirs.local && previous.theirs.hash !== hash) await this.keepCopy(path, previous.theirs.text);
    state.conflicts[key] = {
      path,
      at: this.now().toISOString(),
      oursHash: null,
      base: previous?.base || { hash: null, text: base },
      theirs: {
        hash,
        rev: remote?.rev ?? 0,
        text: theirs,
        device: fromServer ? remote.device : null,
        deviceName: fromServer ? remote.deviceName : null,
        updated: fromServer ? remote.updated : Date.parse(this.now().toISOString()),
        local: !fromServer
      }
    };
    await this.saveState();
    this.onConflict?.(key, state.conflicts[key]);
  }

  async do_conflict_settled(action, state) {
    delete state.conflicts[action.key];
    this.agree(state, action.key, action.path, action.record.hash, action.record.rev);
  }

  // ---- Resolving a conflict ------------------------------------------------------------

  // choice: 'ours' (keep this device's), 'theirs', 'both' (theirs saved
  // beside as "Title (conflict).md") or 'text' (an edited merge, `text`).
  // The chosen text is written here and pushed over the other device's version.
  async resolve(key, choice, text = '') {
    const state = await this.loadState();
    const conflict = state.conflicts[key];
    if (!conflict) return;
    const { path, theirs } = conflict;
    const mine = await this.readLocal(path);
    const expect = mine ? mine.hash : null;
    if (choice === 'theirs' || choice === 'text') {
      const bytes = utf8(choice === 'theirs' ? theirs.text : text);
      const result = await this.io.write(path, bytes, expect);
      if (!result?.ok) throw new Error(result?.busy ? 'The note has unsaved edits; try again in a moment' : 'The note changed meanwhile; try again');
      this.changed = new Set([path]);
    } else if (choice === 'both') {
      this.changed = new Set([await this.keepCopy(path, theirs.text)]);
    }
    // Agreed with the other device's version (or, when the other version
    // never was on the server, with the server's): whatever the file holds
    // now is a change over it, pushed by the next sync.
    const remote = state.remote[key];
    if (!theirs.local) state.base[key] = { path, hash: theirs.hash, rev: theirs.rev };
    else if (remote) state.base[key] = { path, hash: contentOf(remote), rev: remote.rev };
    else delete state.base[key];
    delete state.conflicts[key];
    await this.saveState();
  }
}
