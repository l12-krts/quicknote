// Sync in the app: the settings (sync.json in the app's config folder: off
// until set up), one runner per linked vault, and the status the interface
// shows. A runner syncs its vault at startup, a moment after its files change
// here (a save, a rename, a delete, an agent's edit), when the server reports
// a change (a long-poll that's always waiting while online), when the window
// comes back, when the network does, and every few minutes regardless; while
// the server can't be reached it waits longer each time (backoff). Every
// vault linked to a server vault syncs, open or not; the open one syncs
// through its note store (vaultIO.js).
import { backend } from '../backend.js';
import { createClient, LONG_POLL_SECS, normalizeServerUrl, SyncError } from './client.js';
import { SyncEngine } from './engine.js';
import { createVaultIO } from './vaultIO.js';

const CONFIG_FILE = 'sync.json';
const SAVE_DELAY = 1000;
// Something couldn't be done yet (a note being typed in, a locked file):
// tried again soon, less and less often while it stays that way.
const DEFERRED_DELAY = 2500;
const DEFERRED_MAX = 60 * 1000;
const ERRORS_DELAY = 30 * 1000;
// Changes made by other programs show up by looking.
const LOOK_EVERY = 5 * 60 * 1000;
// Vaults that long-poll at once (client.js, on connections); the others ask
// now and then.
const LONG_POLLS = 2;
const ASK_EVERY = 15 * 1000;
const BACKOFF_BASE = 2000;
const BACKOFF_MAX = 5 * 60 * 1000;

// How long to wait before the `failures`th retry: doubling from 2 s up to
// 5 min, with a little jitter so devices don't retry in step.
export function backoffDelay(failures, random = Math.random) {
  const delay = Math.min(BACKOFF_MAX, BACKOFF_BASE * 2 ** Math.max(0, failures - 1));
  return Math.round(delay * (0.85 + random() * 0.3));
}

function randomId() {
  const bytes = crypto.getRandomValues(new Uint8Array(12));
  return `d-${Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')}`;
}

function defaultDeviceName() {
  const platform = `${navigator.userAgentData?.platform || navigator.platform || ''}`.toLowerCase();
  if (platform.includes('win')) return 'Windows PC';
  if (platform.includes('mac')) return 'Mac';
  if (platform.includes('linux')) return 'Linux PC';
  return 'This device';
}

export function defaultSyncConfig() {
  return { version: 1, enabled: false, url: '', key: '', deviceId: randomId(), deviceName: defaultDeviceName(), vaults: {} };
}

// Stored config (any shape) → a complete one.
export function normalizeSyncConfig(saved) {
  const config = { ...defaultSyncConfig(), ...(saved && typeof saved === 'object' ? saved : {}) };
  config.enabled = Boolean(config.enabled);
  for (const field of ['url', 'key', 'deviceName']) if (typeof config[field] !== 'string') config[field] = '';
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(config.deviceId || '')) config.deviceId = randomId();
  if (!config.deviceName.trim()) config.deviceName = defaultDeviceName();
  const vaults = {};
  for (const [id, link] of Object.entries(config.vaults && typeof config.vaults === 'object' ? config.vaults : {})) {
    if (/^[0-9a-f]{32}$/.test(link?.remoteId || '')) vaults[id] = { remoteId: link.remoteId, remoteName: String(link.remoteName || '') };
  }
  config.vaults = vaults;
  return config;
}

const stateName = (vaultId) => `vault-${String(vaultId).replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 50)}`;

const describe = (error) => {
  if (!(error instanceof SyncError)) return String(error?.message || error);
  if (error.kind === 'not_found') return 'The vault is gone from the server';
  return error.message;
};

// One linked vault.
class Runner {
  constructor(manager, vaultId, link) {
    this.manager = manager;
    this.vaultId = vaultId;
    this.link = link;
    this.active = false;
    this.pending = true;
    this.failures = 0;
    this.unsettled = 0;
    this.retryAfter = 0;
    this.stopped = false;
    this.knowsServer = false;
    this.cycledAt = 0;
    this.saveTimer = null;
    this.againTimer = null;
    this.wakeUp = null;
    this.poll = null;
    this.stopper = new AbortController();
    this.idle = []; // told when nothing is left to do (finish)
    this.done = Promise.resolve();
    this.status = { state: 'idle', at: null, error: null, conflicts: 0, held: null, progress: null, skipped: [], errors: [] };
    const { config } = manager;
    const client = createClient({ url: config.url, key: config.key });
    const device = { id: config.deviceId, name: config.deviceName };
    this.engine = new SyncEngine({
      api: client.vault(link.remoteId, device, { signal: this.stopper.signal }),
      io: createVaultIO(vaultId, () => manager.stores.get(vaultId) || null),
      device,
      vault: link.remoteId,
      store: {
        load: async () => {
          const text = await backend.syncStateRead(stateName(vaultId));
          return text ? JSON.parse(text) : null;
        },
        save: (state) => backend.syncStateWrite(stateName(vaultId), JSON.stringify(state))
      },
      onConflict: (key, conflict) => {
        this.set({ conflicts: this.engine.conflicts.length });
        manager.emitConflict(vaultId, conflict);
      },
      onProgress: (progress) => {
        if (progress || this.status.progress) this.set({ progress });
      }
    });
    this.client = client;
  }

  set(patch) {
    this.status = { ...this.status, ...patch };
    this.manager.changed();
  }

  start() {
    if (this.active) return;
    this.active = true;
    this.engine.loadState().then(() => this.set({ conflicts: this.engine.conflicts.length })).catch(() => {});
    this.done = this.loop().catch((error) => console.error('[Sync] Stopped:', error));
  }

  // Resolves once nothing of it runs any more: only then may another runner
  // take over the vault and its saved state.
  stop() {
    this.active = false;
    this.stopper.abort();
    clearTimeout(this.saveTimer);
    clearTimeout(this.againTimer);
    this.wake();
    this.settled();
    return this.done;
  }

  // Sync now, whatever it was waiting for.
  request() {
    if (!this.active) return;
    clearTimeout(this.saveTimer);
    this.saveTimer = null;
    this.pending = true;
    this.wake();
  }

  // Something changed here: sync in a moment, together with what else changes
  // by then. While the server can't be reached that's no reason to try sooner.
  changedHere() {
    if (!this.active || this.saveTimer) return;
    this.saveTimer = setTimeout(() => {
      this.saveTimer = null;
      this.pending = true;
      if (!this.failures) this.wake();
    }, SAVE_DELAY);
  }

  // Interrupt the long-poll or the wait.
  wake() {
    this.poll?.abort();
    this.wakeUp?.();
  }

  sleep(ms) {
    return new Promise((resolve) => {
      const timer = setTimeout(resolve, ms);
      this.wakeUp = () => {
        clearTimeout(timer);
        resolve();
      };
    }).finally(() => {
      this.wakeUp = null;
    });
  }

  settled() {
    this.idle.splice(0).forEach((resolve) => resolve());
  }

  // Send what's not sent yet; resolves when that's done or can't be now.
  finish() {
    const busy = this.saveTimer || this.pending || this.status.state === 'syncing';
    if (!this.active || !busy || this.failures) return Promise.resolve();
    const done = new Promise((resolve) => this.idle.push(resolve));
    if (this.saveTimer) this.request();
    return done;
  }

  retryDelay() {
    if (this.retryAfter) return this.retryAfter * 1000;
    // Nothing a retry fixes (wrong key, vault gone): wait for a change.
    return this.stopped ? BACKOFF_MAX : backoffDelay(this.failures);
  }

  async loop() {
    while (this.active) {
      if (this.pending) {
        this.pending = false;
        const ok = await this.cycle();
        if (!ok || !this.pending) this.settled();
        if (!this.active) break;
        if (!ok) {
          await this.sleep(this.retryDelay());
          this.pending = true;
        }
        // Asked for again meanwhile: go again before waiting for others.
        if (this.pending) continue;
      }
      // Wait for the server to report changes from another device.
      const longPoll = this.manager.mayLongPoll(this);
      if (!longPoll) {
        await this.sleep(ASK_EVERY);
        if (this.pending || !this.active) continue;
      }
      this.poll = new AbortController();
      try {
        if (await this.engine.waitForChanges(this.poll.signal, longPoll ? LONG_POLL_SECS : 0)) this.pending = true;
        if (Date.now() - this.cycledAt > LOOK_EVERY) this.pending = true;
      } catch (error) {
        if (!this.active || (error instanceof SyncError && error.kind === 'aborted')) continue;
        this.failed(error);
        await this.sleep(this.retryDelay());
        this.pending = true;
      } finally {
        this.poll = null;
      }
    }
  }

  async cycle() {
    this.set({ state: 'syncing' });
    const attached = this.manager.stores.get(this.vaultId);
    try {
      if (!this.knowsServer) {
        const info = await this.client.info();
        if (info?.maxFileSize > 0) this.engine.maxFileSize = info.maxFileSize;
        this.knowsServer = true;
      }
      await attached?.flush?.();
      const report = await this.engine.sync();
      this.cycledAt = Date.now();
      this.failures = 0;
      this.retryAfter = 0;
      this.stopped = false;
      if (attached?.store && (report.changed.length || report.deferred)) await attached.store.refresh();
      this.comeBack(report);
      const held = report.held && { count: report.held.count, total: report.held.total };
      const news = held && !this.status.held;
      this.set({ state: 'synced', at: Date.now(), error: null, conflicts: this.engine.conflicts.length, held, skipped: report.skipped, errors: report.errors });
      if (news) this.manager.emitHeld(this.vaultId, held);
      return true;
    } catch (error) {
      // What did arrive shows, even so.
      if (attached?.store && this.engine.changed?.size) await attached.store.refresh().catch(() => {});
      if (this.active) this.failed(error);
      return false;
    }
  }

  // Try again later what this cycle couldn't do.
  comeBack(report) {
    clearTimeout(this.againTimer);
    if (!report.deferred && !report.errors.length) {
      this.unsettled = 0;
      return;
    }
    const delay = report.deferred ? Math.min(DEFERRED_MAX, DEFERRED_DELAY * 2 ** this.unsettled) : Math.min(BACKOFF_MAX, ERRORS_DELAY * 2 ** this.unsettled);
    this.unsettled += 1;
    this.againTimer = setTimeout(() => this.request(), delay);
  }

  failed(error) {
    this.failures += 1;
    const kind = error instanceof SyncError ? error.kind : 'other';
    this.stopped = kind === 'auth' || kind === 'not_found';
    this.retryAfter = kind === 'rate_limited' ? error.retryAfter : 0;
    if (kind === 'network') this.set({ state: 'offline', error: null });
    else this.set({ state: 'error', error: describe(error) });
  }
}

export class SyncManager {
  constructor() {
    this.config = null;
    this.runners = new Map();
    this.stores = new Map(); // vault id -> { store, flush, commit }
    this.listeners = new Set();
    this.conflictListeners = new Set();
    this.heldListeners = new Set();
    this.version = 0;
    this.ready = null;
    this.restarting = Promise.resolve();
  }

  // ---- State for the interface ---------------------------------------------------

  subscribe(listener) {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  onConflict(listener) {
    this.conflictListeners.add(listener);
    return () => this.conflictListeners.delete(listener);
  }

  changed() {
    this.version += 1;
    for (const listener of this.listeners) listener();
  }

  emitConflict(vaultId, conflict) {
    for (const listener of this.conflictListeners) listener(vaultId, conflict);
  }

  // Most of a vault was deleted here: `listener(vaultId, { count, total })`.
  onHeld(listener) {
    this.heldListeners.add(listener);
    return () => this.heldListeners.delete(listener);
  }

  emitHeld(vaultId, held) {
    for (const listener of this.heldListeners) listener(vaultId, held);
  }

  // The open vault comes first.
  mayLongPoll(runner) {
    const order = [...this.runners.values()].sort((a, b) => this.stores.has(b.vaultId) - this.stores.has(a.vaultId));
    return order.indexOf(runner) < LONG_POLLS;
  }

  // null when the vault doesn't sync.
  status(vaultId) {
    return this.runners.get(vaultId)?.status || null;
  }

  linkOf(vaultId) {
    return this.config?.vaults[vaultId] || null;
  }

  // ---- Lifecycle -----------------------------------------------------------------

  init() {
    this.ready ||= (async () => {
      let saved = null;
      let missing = false;
      try {
        const text = await backend.configRead(CONFIG_FILE);
        missing = !text;
        saved = JSON.parse(text || 'null');
      } catch (error) {
        // Start from the defaults, but leave the file: the key and the links
        // may still be read next time.
        console.error('[Sync] Can’t read the settings:', error);
      }
      this.config = normalizeSyncConfig(saved);
      if (missing) await this.save();
      if (typeof window !== 'undefined') {
        // Only hints: some systems say "offline" with the server in reach
        // (it may be on this very device), so it's always tried.
        window.addEventListener('online', () => this.wakeAll());
        window.addEventListener('offline', () => this.wakeAll());
        window.addEventListener('focus', () => this.requestAll());
        document.addEventListener('visibilitychange', () => {
          if (document.visibilityState === 'visible') this.requestAll();
        });
        // What one of the user's own windows saved (custom/CanvasWindow.jsx).
        backend.onWindowMessage?.((message) => {
          if (message?.kind === 'vault') this.runners.get(message.vault)?.changedHere();
        });
      }
      // An agent's edits (MCP), in any vault.
      backend.onVaultChanged?.((change) => this.runners.get(change?.vault)?.changedHere());
      await this.restart();
    })();
    return this.ready;
  }

  async save() {
    await backend.configWrite(CONFIG_FILE, JSON.stringify(this.config, null, 2));
  }

  // One after the other, and only when the runners before have ended: two on
  // one vault would overwrite each other's state.
  restart() {
    const run = this.restarting.then(() => this.startRunners());
    this.restarting = run.catch((error) => console.error('[Sync] Couldn’t start:', error));
    return run;
  }

  async startRunners() {
    await Promise.all([...this.runners.values()].map((runner) => runner.stop()));
    this.runners.clear();
    if (this.config.enabled && this.config.url && this.config.key) {
      for (const [vaultId, link] of Object.entries(this.config.vaults)) {
        let runner;
        try {
          runner = new Runner(this, vaultId, link);
        } catch (error) {
          // A config edited by hand into something unusable (a bad address).
          console.error('[Sync] Can’t sync this vault:', error);
          continue;
        }
        this.runners.set(vaultId, runner);
        runner.start();
      }
    }
    this.changed();
  }

  wakeAll() {
    for (const runner of this.runners.values()) {
      runner.failures = 0;
      runner.request();
    }
    this.changed();
  }

  requestAll() {
    for (const runner of this.runners.values()) if (runner.status.state !== 'syncing' && !runner.stopped && !runner.retryAfter) runner.request();
  }

  async update(patch) {
    await this.init();
    const next = normalizeSyncConfig({ ...this.config, ...patch });
    if (patch.url !== undefined && next.url) next.url = normalizeServerUrl(next.url);
    const restart = ['enabled', 'url', 'key', 'deviceName'].some((field) => next[field] !== this.config[field]);
    this.config = next;
    await this.save();
    if (restart) await this.restart();
    else this.changed();
  }

  // ---- The server ----------------------------------------------------------------

  client(url = this.config?.url, key = this.config?.key) {
    return createClient({ url, key });
  }

  // Is there a sync server at `url`, and does `key` open it? Resolves to
  // its vaults; throws SyncError (kind: network, protocol, auth, …).
  async test(url, key) {
    const client = this.client(url, key);
    await client.health();
    return client.vaults();
  }

  async remoteVaults() {
    return this.client().vaults();
  }

  async createRemoteVault(name) {
    return this.client().createVault(name);
  }

  // Link a vault of this device to a server vault. Starts from nothing
  // agreed: the first sync is a union of both (nothing is deleted).
  async link(vaultId, remote) {
    await this.init();
    await this.drop(vaultId);
    await backend.syncStateRemove(stateName(vaultId));
    await this.update({ vaults: { ...this.config.vaults, [vaultId]: { remoteId: remote.id, remoteName: remote.name } } });
    await this.restart();
  }

  async drop(vaultId) {
    await this.restarting;
    await this.runners.get(vaultId)?.stop();
    this.runners.delete(vaultId);
  }

  async unlink(vaultId) {
    await this.init();
    await this.drop(vaultId);
    const vaults = { ...this.config.vaults };
    delete vaults[vaultId];
    await this.update({ vaults });
    await backend.syncStateRemove(stateName(vaultId));
    this.changed();
  }

  syncNow(vaultId) {
    const runner = this.runners.get(vaultId);
    if (!runner) return;
    runner.failures = 0;
    runner.request();
  }

  // Before the app closes: send what's not sent yet.
  finish() {
    return Promise.all([...this.runners.values()].map((runner) => runner.finish()));
  }

  // 'delete' the files held back on every device, or 'restore' them here.
  async settleDeletes(vaultId, choice) {
    const runner = this.runners.get(vaultId);
    if (!runner) return;
    await runner.engine.settleDeletes(choice);
    runner.set({ held: null });
    runner.request();
  }

  // ---- The open vault ------------------------------------------------------------

  // `flush` saves what's pending (editor and store) before a sync looks at
  // the files; `commit` only hands the store what the editor still holds.
  attach(vaultId, store, flush, commit) {
    let seen = store.diskChanges;
    const unsubscribe = store.subscribe(() => {
      if (store.diskChanges !== seen) {
        seen = store.diskChanges;
        this.runners.get(vaultId)?.changedHere();
      }
    });
    store.onConflict = (conflict) => {
      const runner = this.runners.get(vaultId);
      if (!runner) throw new Error('Not syncing');
      return runner.engine.registerConflict(conflict).then(() => runner.set({ conflicts: runner.engine.conflicts.length }));
    };
    this.stores.set(vaultId, { store, flush, commit });
    // A sync that ran before the store was here wrote around it.
    if (this.runners.has(vaultId)) store.refresh().catch(() => {});
    this.runners.get(vaultId)?.request();
    return () => {
      unsubscribe();
      if (store.onConflict) store.onConflict = null;
      if (this.stores.get(vaultId)?.store === store) this.stores.delete(vaultId);
      // What it still saves on its way out.
      this.runners.get(vaultId)?.changedHere();
    };
  }

  // ---- Conflicts -----------------------------------------------------------------

  async conflicts(vaultId) {
    const runner = this.runners.get(vaultId);
    if (!runner) return [];
    await runner.engine.loadState();
    return runner.engine.conflicts;
  }

  // choice: 'ours' | 'theirs' | 'both' | 'text' (with `text`).
  async resolve(vaultId, key, choice, text, seen) {
    const runner = this.runners.get(vaultId);
    if (!runner) throw new Error('This vault doesn’t sync');
    const attached = this.stores.get(vaultId);
    await attached?.flush?.();
    await runner.engine.resolve(key, choice, text, seen);
    await attached?.store?.refresh();
    runner.set({ conflicts: runner.engine.conflicts.length });
    runner.request();
  }
}

export const syncManager = new SyncManager();
