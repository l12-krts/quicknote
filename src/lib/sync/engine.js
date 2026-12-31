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
//   - What was sent is remembered until the server's answer is known. When
//     the answer got lost, the version found there later is recognized as
//     this device's own, never merged as if someone else had written it.
//   - Most of the vault gone at once is more likely a folder that isn't
//     there (a drive not mounted) than a wish: those deletes are held until
//     the user confirms them (`held`, settleDeletes()).
import { mergeText } from '../merge3.js';
import { encodeNoteFile, newNoteId, parseNoteFile } from '../noteFile.js';
import { contentOf, idsNeeded, planSync } from './planner.js';
import { mergeNoteText, noteIdOf } from './noteMerge.js';
import { conflictName, freeName, isExcluded, isNote, pathProblem, respelled, syncKey } from './paths.js';
import { decodeUtf8, sha256Hex, utf8 } from './hash.js';
import { SyncError } from './client.js';

const MAX_ROUNDS = 5;
const PARALLEL = 4;
// Deletes held for the user: at least this many, and over half of what syncs.
const HELD_DELETES = 5;
// A file changed this recently is hashed again next time: another change
// could still leave it with the same time and size.
const RACY_MS = 2000;
const PROGRESS_FROM = 20;
const MAX_SENT = 8;
const MAX_EPOCHS = 20;
export const STATE_VERSION = 1;

// `vault`: the server vault this was agreed with. `cursor`, `epoch`: how much
// of its history this device has seen; `epochs`: how much of it under earlier
// epochs, [{ epoch, cursor }]. `sent`: per file, the hashes of the
// latest uploads whose answer isn't known.
export function emptyState(vault = null) {
  return { version: STATE_VERSION, vault, cursor: 0, epoch: null, epochs: [], remote: {}, base: {}, cache: {}, conflicts: {}, sent: {} };
}

const nameOf = (path) => path.slice(path.lastIndexOf('/') + 1);
const folderOf = (path) => path.slice(0, Math.max(0, path.lastIndexOf('/')));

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
  // device: { id, name }; vault: the server vault's id; maxFileSize: bytes
  // (from the server's info); onProgress: ({ done, total } or null).
  constructor({ api, io, store, device, vault = null, maxFileSize = 100 * 1024 * 1024, now = () => new Date(), onConflict = null, onProgress = null }) {
    this.api = api;
    this.io = io;
    this.store = store;
    this.device = device;
    this.maxFileSize = maxFileSize;
    this.now = now;
    this.onConflict = onConflict;
    this.onProgress = onProgress;
    this.vault = vault;
    this.state = null;
    this.running = null;
    this.queue = Promise.resolve();
    // Deletes waiting for the user: { keys, count, total } or null.
    this.held = null;
    this.approved = new Set();
    this.again = false;
    this.report = { skipped: [], errors: [] };
  }

  // What was agreed so far. State that can't be read as JSON, or was agreed
  // with another server vault, is worth nothing: start from a union.
  loadState() {
    this.loading ||= (async () => {
      let saved = null;
      try {
        saved = await this.store.load();
      } catch (error) {
        if (!(error instanceof SyntaxError)) throw error;
      }
      const usable = saved?.version === STATE_VERSION && (!saved.vault || !this.vault || saved.vault === this.vault);
      this.state = { ...emptyState(this.vault), ...(usable ? saved : {}), vault: this.vault };
      return this.state;
    })().catch((error) => {
      this.loading = null;
      throw error;
    });
    return this.loading;
  }

  // Cycles and the user's decisions change the state one at a time.
  serial(work) {
    const run = this.queue.then(work);
    this.queue = run.catch(() => {});
    return run;
  }

  saveState() {
    this.dirty = false;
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
        const report = { changed: [], skipped: [], errors: [], deferred: false, held: null };
        do {
          this.again = false;
          const result = await this.serial(() => this.cycle());
          report.changed.push(...result.changed);
          report.skipped = result.skipped;
          report.errors = result.errors;
          report.deferred = result.deferred;
          report.held = result.held;
        } while (this.again);
        return report;
      } finally {
        this.running = null;
      }
    })();
    return this.running;
  }

  // Resolves once the server has changes this device didn't make or hasn't
  // seen (true) or the wait ran out (false). Throws on network errors.
  async waitForChanges(signal, wait = 25) {
    const state = await this.loadState();
    const { cursor } = state;
    const page = await this.api.changes(cursor, { epoch: state.epoch, wait, signal });
    if (page.reset || page.more) return true;
    const news = page.changes.some((record) => typeof record?.path === 'string' && this.syncs(record) && state.remote[syncKey(record.path)]?.rev !== record.rev);
    // Only this device's own writes coming back: nothing to do for them.
    if (!news && state.cursor === cursor) this.seen(state, page);
    return news;
  }

  seen(state, page) {
    if (state.cursor === page.seq && state.epoch === (page.epoch ?? null)) return;
    const epoch = page.epoch ?? null;
    if (state.epoch && state.epoch !== epoch) state.epochs = [...state.epochs, { epoch: state.epoch, cursor: state.cursor }].slice(-MAX_EPOCHS);
    state.cursor = page.seq;
    state.epoch = epoch;
    this.dirty = true;
  }

  // The server doesn't know the epoch this device was in (it began after the
  // backup was made): an earlier one may still tell what both share.
  async commonHistory(state) {
    for (const { epoch, cursor } of [...state.epochs].reverse()) {
      const page = await this.api.changes(cursor, { epoch });
      if (!page.reset) return cursor;
      if (page.common) return page.common;
    }
    return 0;
  }

  async cycle() {
    const state = await this.loadState();
    this.report = { skipped: [], errors: [] };
    this.blobs = new Map();
    this.changed = new Set();
    this.deferred = false;
    this.held = null;
    try {
      for (let round = 0; round < MAX_ROUNDS; round += 1) {
        this.report = { skipped: [], errors: [] };
        await this.pull(state);
        const { local, skip } = await this.scan(state);
        const input = { base: state.base, remote: state.remote, local, conflicts: state.conflicts, skip };
        const need = idsNeeded(input);
        if (need) input.ids = await this.gatherIds(need, local, state);
        const actions = this.holdDeletes(planSync(input), state, local);
        if (!actions.length) break;
        this.retry = false;
        this.local = local;
        this.stored = new Set(Object.values(state.remote).map(contentOf));
        await this.announce(actions, state);
        await this.perform(actions, state);
        if (!this.retry) break;
        // Still not settled: soon again, rather than calling it synced.
        if (round === MAX_ROUNDS - 1) this.deferred = true;
      }
    } finally {
      this.blobs = null;
      this.onProgress?.(null);
      if (this.dirty) await this.saveState();
    }
    return { changed: [...this.changed], skipped: this.report.skipped, errors: this.report.errors, deferred: this.deferred, held: this.held };
  }

  // Remember what's about to be uploaded, on disk: should the app be closed
  // or the connection drop before the answer, it's known next time.
  async announce(actions, state) {
    let any = false;
    for (const action of actions) {
      if (action.type !== 'upload' && action.type !== 'move-remote') continue;
      this.remember(state, action.to ?? action.key, action.hash);
      any = true;
    }
    this.dirty = true;
    if (any) await this.saveState();
  }

  remember(state, key, hash) {
    state.sent[key] = [...(state.sent[key] || []).filter((other) => other !== hash), hash].slice(-MAX_SENT);
    this.dirty = true;
  }

  // Deletes go last: when the connection drops halfway, a file may be there
  // twice for a while, never not at all.
  async perform(actions, state) {
    const last = (action) => action.type === 'delete-local' || action.type === 'delete-remote';
    const total = actions.length;
    let done = 0;
    const progress = () => {
      if (total >= PROGRESS_FROM) this.onProgress?.({ done, total });
    };
    progress();
    for (const phase of [actions.filter((action) => !last(action)), actions.filter(last)]) {
      await pool(phase, PARALLEL, async (action) => {
        await this.run(action, state);
        done += 1;
        progress();
      });
    }
  }

  // Leave out the deletes to hold, and note them in `held`. With no file
  // left here at all, nothing is done meanwhile: the folder may not be the
  // vault (a mount point without its drive).
  holdDeletes(actions, state, local) {
    this.held = null;
    const deletes = actions.filter((action) => action.type === 'delete-remote' && !this.approved.has(action.key));
    const total = Object.values(state.base).filter((entry) => entry.hash).length;
    const empty = !Object.keys(local).length;
    if (!(empty ? deletes.length > 1 : deletes.length >= HELD_DELETES && deletes.length > total / 2)) return actions;
    this.held = { keys: deletes.map((action) => action.key), count: deletes.length, total };
    return empty ? [] : actions.filter((action) => !deletes.includes(action));
  }

  // The user's answer about the deletes held: 'delete' them on every device,
  // or 'restore' the files here. Takes effect with the next sync.
  settleDeletes(choice) {
    return this.serial(async () => {
      const state = await this.loadState();
      const keys = this.held?.keys || [];
      this.held = null;
      if (choice === 'delete') {
        keys.forEach((key) => this.approved.add(key));
        return;
      }
      // Nothing agreed about them: files only the server has.
      for (const key of keys) delete state.base[key];
      await this.saveState();
    });
  }

  // ---- Pull ------------------------------------------------------------------------

  // Is this a record of a file this device may hold?
  syncs(record) {
    if (pathProblem(record.path) || isExcluded(record.path)) return false;
    return record.deleted || /^[0-9a-f]{64}$/.test(record.hash || '');
  }

  async pull(state) {
    // After a reset the records are gathered aside, and take over once all
    // are here: stopped halfway, the next pull is told to reset again.
    let fresh = null;
    let common = 0;
    let { cursor, epoch } = state;
    for (;;) {
      const page = await this.api.changes(cursor, { epoch });
      if (page.reset) {
        fresh = {};
        common = page.common || (await this.commonHistory(state));
      }
      for (const record of page.changes || []) {
        if (typeof record?.path !== 'string' || !this.syncs(record)) continue;
        const key = syncKey(record.path);
        if (fresh) fresh[key] = record;
        else this.learn(state, key, record);
      }
      cursor = page.seq;
      epoch = page.epoch ?? null;
      if (!fresh) this.seen(state, page);
      if (!page.more) break;
    }
    if (!fresh) return;
    this.rebase(state, fresh, common);
    state.epochs = state.epochs.filter((past) => past.cursor <= common);
    state.cursor = cursor;
    state.epoch = epoch;
    this.dirty = true;
  }

  learn(state, key, record) {
    state.remote[key] = record;
    this.dirty = true;
    // An upload that did arrive, though its answer never came back.
    const hash = contentOf(record);
    if (hash && state.sent[key]?.includes(hash) && !state.conflicts[key]) this.agree(state, key, record.path, hash, record.rev);
  }

  // The server went back in time (restored from a backup, or wiped): its
  // history and the one this device knows agree up to `common`. What was
  // agreed since is this device's news now, to be sent again; where another
  // device wrote something else meanwhile, nothing is agreed.
  rebase(state, records, common) {
    state.remote = records;
    for (const [key, base] of Object.entries(state.base)) {
      if (base.rev <= common) continue;
      const record = records[key];
      if (record && (record.rev <= common || contentOf(record) === base.hash)) state.base[key] = { ...base, hash: contentOf(record), rev: record.rev };
      else delete state.base[key];
    }
  }

  // ---- Local files -------------------------------------------------------------------

  async scan(state) {
    const entries = await this.io.list();
    const local = {};
    const skip = new Set();
    const toHash = [];
    const seen = new Set();
    const unreadable = [];
    // Folder key → how it's spelled here.
    this.folders = new Map();
    for (const entry of entries) {
      const key = syncKey(entry.path);
      if (entry.unreadable && !isExcluded(entry.path)) {
        // Not to be taken for deleted.
        this.report.skipped.push({ path: entry.path, reason: 'can’t be read' });
        if (entry.dir) unreadable.push(key && `${key}/`);
        else skip.add(key);
        continue;
      }
      if (entry.dir && !this.folders.has(key)) this.folders.set(key, entry.path);
      if (entry.dir || isExcluded(entry.path)) continue;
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
    if (unreadable.length) {
      for (const key of [...Object.keys(state.base), ...Object.keys(state.remote)]) if (unreadable.some((prefix) => key.startsWith(prefix))) skip.add(key);
    }
    const started = Date.now();
    const hashes = await this.hashFiles(toHash.map((entry) => entry.path));
    for (const entry of toHash) {
      const key = syncKey(entry.path);
      const hash = hashes[entry.path];
      if (!hash) {
        // Unreadable right now (locked, just deleted): leave it for later
        // rather than take it for deleted.
        skip.add(key);
        this.deferred = true;
        continue;
      }
      local[key] = { path: entry.path, hash, size: entry.size, mtime: entry.mtime };
      this.dirty = true;
    }
    state.cache = Object.fromEntries(Object.entries(local)
      .filter(([, file]) => Math.abs(started - file.mtime) > RACY_MS)
      .map(([key, file]) => [key, { path: file.path, size: file.size, mtime: file.mtime, hash: file.hash }]));
    return { local, skip };
  }

  // A path from another device, in this device's spelling of its folders:
  // "projects" there goes into "Projects" here, not into a second folder.
  localPath(path) {
    const parts = path.split('/');
    for (let n = parts.length - 1; n > 0; n -= 1) {
      const folder = this.folders?.get(syncKey(parts.slice(0, n).join('/')));
      if (folder) return [folder, ...parts.slice(n)].join('/');
    }
    return path;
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
        if (error.current) this.learn(state, key, error.current);
        this.retry = true;
        return;
      }
      if (error instanceof SyncError && ['network', 'auth', 'rate_limited', 'aborted', 'server'].includes(error.kind)) throw error;
      this.report.errors.push({ path: action.path, message: String(error?.message || error) });
    }
  }

  agree(state, key, path, hash, rev) {
    state.base[key] = { path, hash, rev };
    delete state.sent[key];
    this.dirty = true;
  }

  // What both versions of a file grew from: the content last agreed on, or
  // a later upload of this device whose answer got lost, when the server's
  // version came after it.
  async ancestor(state, key, path, baseHash) {
    const sent = state.sent[key];
    if (!sent?.length || !this.api.versions) return baseHash;
    let versions;
    try {
      versions = await this.api.versions(path, state.base[key]?.rev ?? 0);
    } catch (error) {
      // A server from before it kept versions.
      if (error instanceof SyncError && ['not_found', 'protocol'].includes(error.kind)) return baseHash;
      throw error;
    }
    return versions.reverse().find((version) => sent.includes(version.hash))?.hash ?? baseHash;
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

  // Write a file on the server over its rev `base`. With `from` ({ key, path,
  // rev }) it's a rename: that file goes in the same step.
  async push(state, key, path, bytes, hash, base, from = null) {
    if (bytes.length > this.maxFileSize) {
      this.report.skipped.push({ path, reason: 'too large for the server' });
      return null;
    }
    this.remember(state, key, hash);
    const known = this.stored.has(hash);
    const send = (reuse) => this.api.put(path, base, { bytes, hash, reuse, from });
    let result;
    try {
      result = await send(known);
    } catch (error) {
      if (!(known && error instanceof SyncError && error.kind === 'not_found')) throw error;
      result = await send(false);
    }
    const { moved, ...record } = result;
    state.remote[key] = record;
    this.stored.add(hash);
    this.agree(state, key, path, hash, record.rev);
    if (moved) {
      state.remote[from.key] = moved;
      this.agree(state, from.key, from.path, null, moved.rev);
    } else if (from) {
      // A server that doesn't know renames.
      await this.do_delete_remote({ key: from.key, path: from.path, base: from.rev }, state);
    }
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

  // Renamed here: the same on the server, as one step.
  async do_move_remote(action, state) {
    const { key, to, path } = action;
    const file = await this.readLocal(path);
    if (!file) {
      this.retry = true;
      return;
    }
    await this.push(state, to, path, file.bytes, file.hash, action.base, { key, path: action.from, rev: action.fromRev });
  }

  // Renamed there: the file here follows.
  async do_move_local(action, state) {
    const { key, to, path, record } = action;
    const target = this.localPath(record.path);
    if (this.refused(await this.io.move(path, target, action.expect))) return;
    this.changed.add(path).add(target);
    this.agree(state, key, path, null, action.fromRev);
    this.agree(state, to, target, record.hash, record.rev);
  }

  // Its name got another letter case there.
  async do_respell_local(action, state) {
    const { key, path, record } = action;
    const folder = folderOf(path);
    const target = folder ? `${folder}/${nameOf(record.path)}` : record.path;
    if (this.refused(await this.io.move(path, target, action.expect))) return;
    this.changed.add(path).add(target);
    this.agree(state, key, target, record.hash, record.rev);
  }

  async do_delete_remote(action, state) {
    const record = await this.api.del(action.path, action.base);
    this.approved.delete(action.key);
    state.remote[action.key] = record;
    this.agree(state, action.key, record.path, null, record.rev);
  }

  async do_download(action, state) {
    const { record } = action;
    const bytes = await this.blob(record.hash);
    // A new file goes where this device spells the folder.
    const path = action.expect === null ? this.localPath(action.path) : action.path;
    if (!(await this.writeLocal(path, bytes, action.expect))) return;
    // Agreed under the name it has here; a respelled one follows next round.
    const previous = state.base[action.key]?.path;
    this.agree(state, action.key, path, record.hash, record.rev);
    if (previous && respelled(path, record.path)) this.retry = true;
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
    const baseHash = await this.ancestor(state, key, path, action.baseHash);
    const base = await this.baseText(baseHash);
    const result = note ? mergeNoteText(base, ours, theirs) : mergeText(base, ours, theirs);
    if (!result.clean) {
      this.addConflict(state, key, { path, base: { hash: baseHash, text: base }, record, theirs, oursHash: mine.hash });
      return;
    }
    await this.applyMerged(state, key, path, result.text, { ours, oursHash: mine.hash, theirs, record });
  }

  // Write a clean merge here and on the server, as needed.
  async applyMerged(state, key, path, merged, { ours, oursHash, theirs, record }) {
    if (merged === theirs) {
      if (merged !== ours && !(await this.writeLocal(path, utf8(merged), oursHash))) return false;
      this.agree(state, key, path, record.hash, record.rev);
      return true;
    }
    const bytes = utf8(merged);
    const hash = await sha256Hex(bytes);
    if (merged !== ours && !(await this.writeLocal(path, bytes, oursHash))) return false;
    await this.push(state, key, path, bytes, hash, record.rev);
    return true;
  }

  addConflict(state, key, { path, base, record, theirs, oursHash }) {
    delete state.sent[key];
    this.dirty = true;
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
    const taken = new Set([...Object.keys(this.local).filter((k) => this.local[k]), ...Object.keys(state.remote).filter((k) => contentOf(state.remote[k]))]);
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
    await this.push(state, to, path, bytes, await sha256Hex(bytes), action.toRev, { key, path: record.path, rev: record.rev });
  }

  // Renamed on both devices, to different names: it's one note, so it takes
  // the name the server has, with the edits of both.
  async do_rename_both(action, state) {
    const { key, to, path, record } = action;
    const mine = await this.readLocal(path, action.localHash);
    if (!mine) {
      this.retry = true;
      return;
    }
    const ours = decodeUtf8(mine.bytes);
    const theirs = decodeUtf8(await this.blob(record.hash));
    let merged = ours === theirs ? ours : null;
    let common = null;
    if (merged === null && ours !== null && theirs !== null) {
      // The version both grew from: the one with their id.
      const id = noteIdOf(ours);
      for (const hash of action.bases) {
        const base = await this.baseText(hash);
        if (noteIdOf(base) !== id) continue;
        const result = mergeNoteText(base, ours, theirs);
        if (result.clean) merged = result.text;
        common = hash;
        break;
      }
    }
    if (merged === null) {
      // Can't be merged: both stay.
      await this.do_download({ key: to, path: record.path, record, expect: null }, state);
      await this.do_upload({ key, path, base: state.remote[key]?.rev ?? 0 }, state);
      return;
    }
    const target = this.localPath(record.path);
    if (this.refused(await this.io.move(path, target, mine.hash))) return;
    this.changed.add(path).add(target);
    // As in do_rename_remote.
    if (common) this.agree(state, to, target, common, 0);
    await this.applyMerged(state, to, target, merged, { ours, oursHash: mine.hash, theirs, record });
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
    const target = this.localPath(record.path);
    if (this.refused(await this.io.move(path, target, mine.hash))) return;
    this.changed.add(path).add(target);
    this.agree(state, key, path, null, action.fromRev);
    // Agreed so far: what the edit was made on, now at its new name. Should
    // the rest fail, the next round merges the two again.
    this.agree(state, to, target, action.baseHash, action.fromRev);
    await this.applyMerged(state, to, target, result.text, { ours, oursHash: mine.hash, theirs, record });
  }

  // The other device changed a conflicted file again: try the merge anew.
  async do_conflict_update(action, state) {
    const { key, record } = action;
    let conflict = state.conflicts[key];
    const hash = contentOf(record);
    // The other version came from another app on this device, never from the
    // server (or the server lost it): it's kept as a copy before the
    // conflict goes or the server's version takes its place.
    if ((conflict.theirs.local || !record) && conflict.theirs.hash !== hash && !conflict.copied) {
      await this.keepCopy(conflict.path, conflict.theirs.text);
      conflict = { ...conflict, copied: true };
      state.conflicts[key] = conflict;
      this.dirty = true;
    }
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
      const result = isNote(conflict.path) ? mergeNoteText(conflict.base.text, ours, theirs) : mergeText(conflict.base.text, ours, theirs);
      if (result.clean) {
        if (await this.applyMerged(state, key, conflict.path, result.text, { ours, oursHash: mine.hash, theirs, record })) delete state.conflicts[key];
        return;
      }
    }
    state.conflicts[key] = {
      ...conflict,
      copied: false,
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
    // `create` where there is one: this may run inside the note store's queue
    // (registerConflict), which `write` would wait for.
    const result = await (this.io.create ? this.io.create(target, utf8(copy)) : this.io.write(target, utf8(copy), null));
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
  // `seen`: the hash of the other version it was chosen by; a newer one is refused.
  resolve(key, choice, text = '', seen = null) {
    return this.serial(() => this.settle(key, choice, text, seen));
  }

  async settle(key, choice, text, seen) {
    const state = await this.loadState();
    const conflict = state.conflicts[key];
    if (!conflict) return;
    const { path, theirs } = conflict;
    if (seen && seen !== theirs.hash) throw new Error('The note changed meanwhile; try again');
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
    delete state.sent[key];
    await this.saveState();
  }
}
