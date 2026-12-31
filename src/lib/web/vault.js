// A vault as the web app sees it: the server's list of its files, kept up to
// date by its change feed, with the texts of the notes. Every write names the
// revision it replaces, so a change made elsewhere is never overwritten: such
// a write fails with code 'changed', and the reader has to look again.
import { baseName, isNotePath, parentPath } from '../noteFile.js';
import { syncKey } from '../sync/paths.js';
import { sha256Fallback, sha256Hex, utf8 } from '../sync/hash.js';
import { WebError } from './api.js';

const MAX_HASHES = 200; // the server's limit for one request
// Hashed at once and sent as a request that outlives the page: what is saved
// while the page goes away has no time for more.
const SMALL_BYTES = 60 * 1024;
const PARALLEL = 4;
const ATTEMPTS = 4;

const EXISTS = 'Something with that name already exists';
const changed = () => new WebError('Changed on another device', 'changed');
const depth = (path) => path.split('/').length;

// The time a file shows. Its revision is in the fraction, so that every
// change to it changes the time.
export const entryTime = (record) => (record.mtime || record.updated || 0) + (record.rev % 1000) / 1000;

// `name 1.png`, `name 2.png`…
function numbered(path, n) {
  if (!n) return path;
  const name = baseName(path);
  const dot = name.lastIndexOf('.');
  const at = path.length - name.length + (dot > 0 ? dot : name.length);
  return `${path.slice(0, at)} ${n}${path.slice(at)}`;
}

async function eachOf(items, work) {
  const waiting = [...items];
  const errors = [];
  await Promise.all(Array.from({ length: Math.min(PARALLEL, waiting.length) }, async () => {
    while (waiting.length && !errors.length) {
      try {
        await work(waiting.shift());
      } catch (error) {
        errors.push(error);
      }
    }
  }));
  if (errors.length) throw errors[0];
}

export class WebVault {
  // `storage`: { get(name), set(name, value) }, for the empty folders (the
  // server only knows files). `device`: { id, name }.
  constructor(id, { api, storage, device }) {
    this.id = id;
    this.api = api;
    this.storage = storage;
    this.device = device;
    this.records = new Map(); // syncKey -> the server's record, deleted ones too
    this.since = 0;
    this.epoch = undefined;
    this.texts = new Map(); // hash -> text
    this.seen = new Map(); // syncKey -> revision of the text last handed out
    this.empty = new Set(storage.get(`folders:${id}`) || []);
    this.loading = null;
  }

  url(rest) {
    return `/web/vaults/${encodeURIComponent(this.id)}${rest}`;
  }

  // ---- What the server has ---------------------------------------------------

  // Loaded once. `retry(error)` says whether (and when) to try again.
  ready(retry) {
    this.loading ||= (async () => {
      for (;;) {
        try {
          await this.pull();
          await this.prefetch();
          return;
        } catch (error) {
          if (!(await retry?.(error))) {
            this.loading = null;
            throw error;
          }
        }
      }
    })();
    return this.loading;
  }

  // Changes since the last look; with `wait`, once there are some (or that
  // many seconds went by). Answers the paths that aren't what they were.
  async pull({ wait = 0, signal } = {}) {
    const paths = new Set();
    let hold = wait;
    // The server's history isn't the one we know (restored from a backup):
    // its files replace ours, once they're all here.
    let fresh = null;
    for (;;) {
      const page = await this.api.request('GET', this.url('/changes'), { query: { since: this.since, epoch: this.epoch, wait: hold || undefined }, signal });
      if (page.reset) fresh = new Map();
      for (const record of page.changes) {
        if (fresh) fresh.set(syncKey(record.path), record);
        else if (this.apply(record)) paths.add(record.path);
      }
      if (page.epoch !== this.epoch || page.reset || page.seq > this.since) this.since = page.seq;
      this.epoch = page.epoch;
      hold = 0;
      if (!page.more) break;
    }
    if (fresh) {
      for (const record of [...this.records.values(), ...fresh.values()]) paths.add(record.path);
      this.records = fresh;
      this.seen.clear();
    }
    return [...paths];
  }

  // False when that's known already.
  apply(record) {
    const key = syncKey(record.path);
    const known = this.records.get(key);
    if (known && known.rev >= record.rev) return false;
    if (known?.hash && known.hash !== record.hash) this.texts.delete(known.hash);
    this.records.set(key, record);
    return true;
  }

  live(path) {
    const record = this.records.get(syncKey(path));
    return record && !record.deleted ? record : null;
  }

  files() {
    return [...this.records.values()].filter((record) => !record.deleted);
  }

  // A file, or everything in a folder.
  under(path) {
    const key = syncKey(path);
    const own = this.live(path);
    if (own) return [own];
    return this.files().filter((record) => syncKey(record.path).startsWith(`${key}/`));
  }

  // ---- Folders -----------------------------------------------------------------

  // Folders with files in them, and the empty ones made or left here.
  folders() {
    const found = new Set();
    const add = (folder) => {
      for (let path = folder; path && !found.has(path); path = parentPath(path)) found.add(path);
    };
    for (const record of this.files()) add(parentPath(record.path));
    const taken = new Set([...found].map(syncKey));
    const empty = [...this.empty].filter((folder) => !taken.has(syncKey(folder)));
    if (empty.length !== this.empty.size) this.keepEmpty(new Set(empty));
    empty.forEach(add);
    return [...found];
  }

  keepEmpty(folders) {
    this.empty = folders;
    this.storage.set(`folders:${this.id}`, [...folders]);
  }

  mkdir(path) {
    if (path && !this.exists(path)) this.keepEmpty(new Set([...this.empty, path]));
  }

  exists(path) {
    const key = syncKey(path);
    return Boolean(this.live(path)) || this.folders().some((folder) => syncKey(folder) === key);
  }

  // The empty folders at and in `path`, taken off the list.
  takeEmpty(path) {
    const key = syncKey(path);
    const taken = [...this.empty].filter((folder) => syncKey(folder) === key || syncKey(folder).startsWith(`${key}/`));
    if (taken.length) this.keepEmpty(new Set([...this.empty].filter((folder) => !taken.includes(folder))));
    return taken;
  }

  scan() {
    return [
      ...this.folders().map((path) => ({ path, dir: true, size: 0, mtime: 0 })),
      ...this.files().map((record) => ({ path: record.path, dir: false, size: record.size, mtime: entryTime(record) }))
    ];
  }

  // ---- Reading -----------------------------------------------------------------

  // The texts of all notes that aren't here yet, many at a time.
  async prefetch() {
    const missing = () => [...new Set(this.files().filter((record) => isNotePath(record.path) && !this.texts.has(record.hash)).map((record) => record.hash))];
    const refused = new Set();
    for (;;) {
      const hashes = missing().filter((hash) => !refused.has(hash)).slice(0, MAX_HASHES);
      if (!hashes.length) return;
      const { texts } = await this.api.json('POST', '/web/texts', { hashes });
      for (const [hash, text] of Object.entries(texts)) {
        if (text === null) refused.add(hash);
        else this.texts.set(hash, text);
      }
      // Never the same request for ever.
      if (!hashes.some((hash) => hash in texts)) return;
    }
  }

  async readText(path) {
    const record = this.live(path);
    if (!record) throw new WebError(`No such file: ${path}`, 'not_found');
    let text = this.texts.get(record.hash);
    if (text === undefined) {
      const { texts } = await this.api.json('POST', '/web/texts', { hashes: [record.hash] });
      text = texts[record.hash];
      if (text == null) throw new WebError(`“${baseName(path)}” can’t be read`, 'unreadable');
      if (this.live(path)?.hash === record.hash) this.texts.set(record.hash, text);
    }
    this.seen.set(syncKey(path), record.rev);
    return text;
  }

  // ---- Writing -----------------------------------------------------------------

  // The server's new record. When someone was faster: what is there now is
  // noted, and it fails with code 'changed'.
  async send(method, path, query, options) {
    try {
      const saved = await this.api.request(method, this.url('/files'), {
        query: { path, device: this.device.id, name: this.device.name, mtime: Date.now(), ...query },
        ...options
      });
      this.apply(saved);
      if (saved.moved) this.apply(saved.moved);
      return saved;
    } catch (error) {
      if (error.status !== 409) throw error;
      const current = error.body?.current;
      if (current) this.apply(current);
      else if (!query.from) this.records.delete(syncKey(path));
      throw changed();
    }
  }

  put(path, base, { hash, bytes }, extra) {
    return this.send('PUT', path, { base, hash, ...extra }, { body: bytes, type: 'application/octet-stream', keepalive: bytes.length <= SMALL_BYTES });
  }

  // `path`, the revision it has now or, deleted, had last.
  base(path) {
    return this.records.get(syncKey(path))?.rev ?? 0;
  }

  // Over the text last read (or written) here, and no other. Answers the
  // file's new time.
  async writeText(path, text) {
    const key = syncKey(path);
    const live = this.live(path);
    const seen = this.seen.get(key);
    if (live && seen === undefined) throw changed();
    const base = live ? seen : this.base(path);
    const bytes = utf8(text);
    const hash = bytes.length <= SMALL_BYTES ? sha256Fallback(bytes) : await sha256Hex(bytes);
    const saved = await this.put(live?.path || path, base, { hash, bytes });
    if (this.live(path)?.hash === hash) this.texts.set(hash, text);
    this.seen.set(key, saved.rev);
    return entryTime(saved);
  }

  // A new file, numbered when the name is taken. Answers its path.
  async writeBytes(path, bytes) {
    const hash = await sha256Hex(bytes);
    for (let n = 0; ; n += 1) {
      const target = numbered(path, n);
      if (this.exists(target)) continue;
      try {
        await this.put(target, this.base(target), { hash, bytes });
        return target;
      } catch (error) {
        if (error.code !== 'changed') throw error;
      }
    }
  }

  // Runs `work` again on fresh revisions when the file changed under it: for
  // what's done to a file whatever is in it (moving, deleting).
  async insist(work) {
    for (let attempt = 1; ; attempt += 1) {
      try {
        return await work();
      } catch (error) {
        if (error.code !== 'changed' || attempt === ATTEMPTS) throw error;
        await this.pull();
      }
    }
  }

  replaceBytes(path, bytes) {
    return this.insist(async () => this.put(path, this.base(path), { hash: await sha256Hex(bytes), bytes }));
  }

  moveFile(from, to) {
    const fromKey = syncKey(from);
    const toKey = syncKey(to);
    return this.insist(async () => {
      const source = this.live(from);
      if (!source) throw new WebError('Nothing to move', 'not_found');
      if (source.path === to) return;
      const respelled = fromKey === toKey;
      if (!respelled && this.live(to)) throw new WebError(EXISTS, 'exists');
      const saved = await this.send('PUT', to, {
        base: this.base(to),
        hash: source.hash,
        reuse: 1,
        mtime: source.mtime || undefined,
        ...(respelled ? {} : { from: source.path, fromBase: source.rev })
      });
      const known = this.seen.get(fromKey) === source.rev;
      this.seen.delete(fromKey);
      if (known) this.seen.set(toKey, saved.rev);
      else this.seen.delete(toKey);
    });
  }

  // A file or a folder with everything in it.
  async move(from, to) {
    const inside = this.under(from);
    if (!inside.length && !this.exists(from)) throw new WebError('Nothing to move', 'not_found');
    if (syncKey(from) !== syncKey(to) && this.exists(to)) throw new WebError(EXISTS, 'exists');
    const level = depth(from);
    const rebase = (path) => [to, ...path.split('/').slice(level)].join('/');
    await eachOf(inside, (record) => this.moveFile(record.path, rebase(record.path)));
    const empty = this.takeEmpty(from).map(rebase);
    if (empty.length) this.keepEmpty(new Set([...this.empty, ...empty]));
    this.mkdir(parentPath(from));
  }

  // Deleted files stay on the server for a while. Answers what restore() takes.
  async trash(path) {
    const inside = this.under(path);
    if (!inside.length && !this.exists(path)) throw new WebError(`No such file: ${path}`, 'not_found');
    const files = [];
    await eachOf(inside, (record) => this.insist(async () => {
      const current = this.live(record.path);
      if (!current) return;
      await this.send('DELETE', current.path, { base: current.rev });
      this.seen.delete(syncKey(current.path));
      files.push({ path: current.path, hash: current.hash, mtime: current.mtime });
    }));
    const folders = this.takeEmpty(path);
    this.mkdir(parentPath(path));
    return { path, files, folders };
  }

  async restore({ path, files, folders = [] }, to = path) {
    const level = depth(path);
    const rebase = (item) => [to, ...item.split('/').slice(level)].join('/');
    await eachOf(files, (file) => {
      const target = rebase(file.path);
      return this.insist(async () => {
        if (this.live(target)) throw new WebError(EXISTS, 'exists');
        await this.send('PUT', target, { base: this.base(target), hash: file.hash, reuse: 1, mtime: file.mtime || undefined });
      });
    });
    if (folders.length) this.keepEmpty(new Set([...this.empty, ...folders.map(rebase)]));
  }

  // Files deleted lately, by anyone, newest first.
  async deleted() {
    return (await this.api.request('GET', this.url('/deleted'))).files;
  }

  // One of them back where it was, or next to what is there now.
  async undelete(file) {
    await this.pull();
    for (let n = 0; ; n += 1) {
      const target = numbered(file.path, n);
      if (this.exists(target)) continue;
      await this.restore({ path: file.path, files: [file] }, target);
      return target;
    }
  }
}
