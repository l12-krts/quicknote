// Sync in the app: the settings (sync.json in the app's config folder: off
// until set up), one runner per linked vault, and the status the interface
// shows. A runner syncs its vault at startup, a moment after saves, when the
// server reports a change (a long-poll that's always waiting while online),
// when the window comes back and when the network does; while the server
// can't be reached it waits longer each time (backoff). Every vault linked
// to a server vault syncs, open or not; the open one syncs through its note
// store (vaultIO.js).
import { backend } from '../backend.js';
import { createClient, normalizeServerUrl, SyncError } from './client.js';
import { SyncEngine } from './engine.js';
import { createVaultIO } from './vaultIO.js';

const CONFIG_FILE = 'sync.json';
const SAVE_DELAY = 1500;
const DEFERRED_DELAY = 2500;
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
    this.timers = new Set();
    this.waker = null;
    this.poll = null;
    this.status = { state: 'idle', at: null, error: null, conflicts: 0, skipped: [], errors: [] };
    const { config } = manager;
    const client = createClient({ url: config.url, key: config.key });
    const device = { id: config.deviceId, name: config.deviceName };
    this.engine = new SyncEngine({
      api: client.vault(link.remoteId, device),
      io: createVaultIO(vaultId, () => manager.stores.get(vaultId)?.store || null),
      device,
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
    this.client.info().then((info) => {
      if (info?.maxFileSize > 0) this.engine.maxFileSize = info.maxFileSize;
    }).catch(() => {});
    this.loop();
  }

  stop() {
    this.active = false;
    this.wake();
    for (const timer of this.timers) clearTimeout(timer);
    this.timers.clear();
  }

  // Sync soon: now, or after `delay` (later requests within it join it).
  request(delay = 0) {
    if (!this.active) return;
    if (delay) {
      clearTimeout(this.debounce);
      this.debounce = setTimeout(() => this.request(0), delay);
      return;
    }
    this.pending = true;
    this.wake();
  }

  // Interrupt the long-poll or the backoff wait.
  wake() {
    this.poll?.abort();
    this.waker?.();
  }

  sleep(ms) {
    return new Promise((resolve) => {
      const timer = setTimeout(done, ms);
      this.timers.add(timer);
      function done() {
        resolve();
      }
      this.waker = () => {
        clearTimeout(timer);
        resolve();
      };
    }).finally(() => {
      this.waker = null;
    });
  }

  async loop() {
    while (this.active) {
      if (this.manager.offline) {
        this.set({ state: 'offline', error: null });
        await this.sleep(BACKOFF_MAX);
        continue;
      }
      if (this.pending) {
        this.pending = false;
        const ok = await this.cycle();
        if (!this.active) break;
        if (!ok) {
          if (this.status.state === 'error' && this.stopped) {
            // Nothing a retry fixes (wrong key, vault gone): wait for a change.
            await this.sleep(BACKOFF_MAX);
          } else {
            await this.sleep(backoffDelay(this.failures));
          }
          this.pending = true;
          continue;
        }
      }
      // Wait for the server to report changes from another device.
      this.poll = new AbortController();
      try {
        if (await this.engine.waitForChanges(this.poll.signal)) this.pending = true;
      } catch (error) {
        if (error instanceof SyncError && error.kind === 'aborted') continue;
        this.failed(error);
        await this.sleep(backoffDelay(this.failures));
        this.pending = true;
      } finally {
        this.poll = null;
      }
    }
  }

  async cycle() {
    this.set({ state: 'syncing' });
    try {
      const attached = this.manager.stores.get(this.vaultId);
      await attached?.flush?.();
      const report = await this.engine.sync();
      if (attached?.store && (report.changed.length || report.deferred)) await attached.store.refresh();
      if (report.deferred) this.request(DEFERRED_DELAY);
      this.failures = 0;
      this.stopped = false;
      this.set({ state: 'synced', at: Date.now(), error: null, conflicts: this.engine.conflicts.length, skipped: report.skipped, errors: report.errors });
      return true;
    } catch (error) {
      this.failed(error);
      return false;
    }
  }

  failed(error) {
    this.failures += 1;
    const kind = error instanceof SyncError ? error.kind : 'other';
    this.stopped = kind === 'auth' || kind === 'not_found';
    if (kind === 'network') this.set({ state: 'offline', error: null });
    else this.set({ state: 'error', error: describe(error) });
  }
}

export class SyncManager {
  constructor() {
    this.config = null;
    this.runners = new Map();
    this.stores = new Map(); // vault id -> { store, flush }
    this.listeners = new Set();
    this.conflictListeners = new Set();
    this.version = 0;
    this.offline = typeof navigator !== 'undefined' && navigator.onLine === false;
    this.ready = null;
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
      try {
        saved = JSON.parse((await backend.configRead(CONFIG_FILE)) || 'null');
      } catch {
        // Start from the defaults.
      }
      this.config = normalizeSyncConfig(saved);
      if (!saved) await this.save();
      if (typeof window !== 'undefined') {
        window.addEventListener('online', () => {
          this.offline = false;
          this.wakeAll();
        });
        window.addEventListener('offline', () => {
          this.offline = true;
          this.wakeAll();
        });
        window.addEventListener('focus', () => this.requestAll());
      }
      this.restart();
    })();
    return this.ready;
  }

  async save() {
    await backend.configWrite(CONFIG_FILE, JSON.stringify(this.config, null, 2));
  }

  restart() {
    for (const runner of this.runners.values()) runner.stop();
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
    for (const runner of this.runners.values()) if (runner.status.state !== 'syncing') runner.request();
  }

  async update(patch) {
    await this.init();
    const next = normalizeSyncConfig({ ...this.config, ...patch });
    if (patch.url !== undefined && next.url) next.url = normalizeServerUrl(next.url);
    const restart = ['enabled', 'url', 'key', 'deviceName'].some((field) => next[field] !== this.config[field]);
    this.config = next;
    await this.save();
    if (restart) this.restart();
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
    this.runners.get(vaultId)?.stop();
    this.runners.delete(vaultId);
    await backend.syncStateRemove(stateName(vaultId));
    await this.update({ vaults: { ...this.config.vaults, [vaultId]: { remoteId: remote.id, remoteName: remote.name } } });
    this.restart();
  }

  async unlink(vaultId) {
    await this.init();
    this.runners.get(vaultId)?.stop();
    this.runners.delete(vaultId);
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

  // ---- The open vault ------------------------------------------------------------

  // `flush` saves what's pending (editor and store) before a sync looks at
  // the files.
  attach(vaultId, store, flush) {
    let savedAt = store.saveState.savedAt;
    const unsubscribe = store.subscribe(() => {
      if (store.saveState.savedAt !== savedAt) {
        savedAt = store.saveState.savedAt;
        this.runners.get(vaultId)?.request(SAVE_DELAY);
      }
    });
    store.onConflict = (conflict) => {
      const runner = this.runners.get(vaultId);
      if (!runner) throw new Error('Not syncing');
      return runner.engine.registerConflict(conflict).then(() => runner.set({ conflicts: runner.engine.conflicts.length }));
    };
    this.stores.set(vaultId, { store, flush });
    // A sync that ran before the store was here wrote around it.
    if (this.runners.has(vaultId)) store.refresh().catch(() => {});
    this.runners.get(vaultId)?.request();
    return () => {
      unsubscribe();
      if (store.onConflict) store.onConflict = null;
      if (this.stores.get(vaultId)?.store === store) this.stores.delete(vaultId);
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
  async resolve(vaultId, key, choice, text) {
    const runner = this.runners.get(vaultId);
    if (!runner) throw new Error('This vault doesn’t sync');
    const attached = this.stores.get(vaultId);
    await attached?.flush?.();
    await runner.engine.running?.catch(() => {});
    await runner.engine.resolve(key, choice, text);
    await attached?.store?.refresh();
    runner.set({ conflicts: runner.engine.conflicts.length });
    runner.request();
  }
}

export const syncManager = new SyncManager();
