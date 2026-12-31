// Quicknote's files when it runs in a browser, from the server that sent the
// page (see lib/backend.js for the interface, server/src/web.rs for the
// other side). The notes are on the server; settings, the layout and the
// vault opened last are this browser's own.
import { joinPath } from '../noteFile.js';
import { createApi, WebError } from './api.js';
import { WebVault } from './vault.js';

const PREFIX = 'quicknote:';
// The server answers a waiting request within WAIT_SECONDS; one that takes
// much longer has lost its connection (a phone that slept).
const WAIT_SECONDS = 25;
const POLL_TIMEOUT = 40000;
const RETRY_MIN = 1000;
const RETRY_MAX = 15000;
const ICON_TYPES = ['png', 'jpg', 'jpeg', 'webp', 'gif', 'svg', 'ico'];

const nothing = async () => null;
const unsubscribe = async () => () => {};
const notHere = async () => {
  throw new WebError('This isn’t possible in the browser', 'unsupported');
};

function createStorage() {
  return {
    get(name) {
      try {
        return JSON.parse(localStorage.getItem(PREFIX + name));
      } catch {
        return null;
      }
    },
    set(name, value) {
      try {
        localStorage.setItem(PREFIX + name, JSON.stringify(value));
      } catch {
        // No storage (private browsing): it lasts as long as the page.
      }
    }
  };
}

// Named in the files' history, so people can tell where a change came from.
function deviceName(agent = globalThis.navigator?.userAgent || '') {
  const known = [['iPhone', /iPhone/], ['iPad', /iPad/], ['Android', /Android/], ['Windows', /Windows/], ['Mac', /Mac OS/], ['Linux', /Linux|CrOS/]];
  const system = known.find(([, pattern]) => pattern.test(agent))?.[0];
  return system ? `Web (${system})` : 'Web';
}

function createDevice(storage) {
  let id = storage.get('device');
  if (typeof id !== 'string' || !/^[0-9a-f]{32}$/.test(id)) {
    id = Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) => byte.toString(16).padStart(2, '0')).join('');
    storage.set('device', id);
  }
  return { id, name: deviceName() };
}

// The files the user picks ([] when they changed their mind). Call from a tap.
function pickFiles({ accept = '', multiple = false } = {}) {
  return new Promise((resolve) => {
    const input = Object.assign(document.createElement('input'), { type: 'file', accept, multiple });
    input.style.display = 'none';
    const done = (files) => {
      input.remove();
      resolve(files);
    };
    input.addEventListener('change', () => done([...input.files]));
    input.addEventListener('cancel', () => done([]));
    // Safari drops the event of an input that isn't in the page.
    document.body.append(input);
    input.click();
  });
}

const bytesOf = async (file) => new Uint8Array(await file.arrayBuffer());

function download(name, text, type) {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const anchor = Object.assign(document.createElement('a'), { href: url, download: name });
  document.body.append(anchor);
  anchor.click();
  anchor.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
  return true;
}

export function createWebBackend() {
  const storage = createStorage();
  const connection = new Set();
  const api = createApi({ onState: (state) => connection.forEach((listener) => listener(state)) });
  let device = null;

  const vaults = new Map(); // id -> WebVault
  const vaultOf = (id) => {
    if (!vaults.has(id)) {
      device ||= createDevice(storage);
      vaults.set(id, new WebVault(id, { api, storage, device }));
    }
    return vaults.get(id);
  };
  const isLost = (error) => error.code === 'offline' || error.code === 'signed_out' || error.status >= 500;
  // What the app can't start without goes on until the server answers.
  const patience = () => {
    let wait = RETRY_MIN;
    return async (error) => {
      if (!isLost(error)) return false;
      await pause(wait);
      wait = Math.min(wait * 2, RETRY_MAX);
      return true;
    };
  };
  const loaded = async (id) => {
    const vault = vaultOf(id);
    await vault.ready(patience());
    return vault;
  };
  let started = false;
  const vaultList = async () => {
    const again = patience();
    for (;;) {
      try {
        const { vaults: list } = await api.request('GET', '/web/vaults');
        started = true;
        return list;
      } catch (error) {
        if (started || !(await again(error))) throw error;
      }
    }
  };

  // ---- Changes made elsewhere ----------------------------------------------------

  // Only the open vault's, and only while the page can be seen: browsers
  // allow a handful of connections to a server, for all tabs together.
  const watchers = new Set();
  let watched = null;
  let request = null;
  const wakers = new Set();
  const visible = () => document.visibilityState !== 'hidden';
  const wake = () => {
    request?.abort();
    [...wakers].forEach((go) => go());
  };
  // `ms`, or until the page is looked at again.
  function pause(ms) {
    return new Promise((resolve) => {
      const go = () => {
        clearTimeout(timer);
        wakers.delete(go);
        resolve();
      };
      const timer = ms === Infinity ? null : setTimeout(go, ms);
      wakers.add(go);
    });
  }

  async function watch(id) {
    if (watched === id) return;
    watched = id;
    request?.abort();
    const vault = await loaded(id);
    const paths = new Set();
    let failures = 0;
    while (watched === id) {
      if (!visible()) {
        await pause(Infinity);
        continue;
      }
      const started = Date.now();
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), POLL_TIMEOUT);
      request = controller;
      try {
        for (const path of await vault.pull({ wait: paths.size ? 0 : WAIT_SECONDS, signal: controller.signal })) paths.add(path);
        if (paths.size) {
          await vault.prefetch();
          const change = { vault: id, paths: [...paths] };
          paths.clear();
          watchers.forEach((listener) => listener(change));
        } else if (Date.now() - started < 1000) {
          await pause(1000); // something in between doesn't let requests wait
        }
        failures = 0;
      } catch (error) {
        if (error.code === 'not_found') return;
        if (!controller.signal.aborted) {
          await pause(Math.min(RETRY_MIN * 2 ** failures, RETRY_MAX));
          failures += 1;
        }
      } finally {
        clearTimeout(timer);
        if (request === controller) request = null;
      }
    }
  }

  document.addEventListener('visibilitychange', wake);
  window.addEventListener('online', wake);
  window.addEventListener('pageshow', (event) => event.persisted && wake());

  // ---- The app's other windows (tabs) --------------------------------------------

  const WINDOW_ID = Math.random().toString(36).slice(2);
  let channel = null;
  const windows = () => (channel ||= new BroadcastChannel('quicknote-windows'));

  const assetUrl = (id, path) => {
    const vault = vaults.get(id);
    // Of a vault that isn't open (its icon): the server knows.
    const found = vault?.epoch === undefined ? path : vault.live(path)?.path;
    return found ? `/web/vaults/${encodeURIComponent(id)}/asset/${found.split('/').map(encodeURIComponent).join('/')}` : '';
  };
  // A vault's `path` here, for assetUrl.
  const rootOf = (id) => `web:${id}`;

  const agents = ({ config, status }) => ({ config: { ...config, publicUrl: location.origin }, status });

  return {
    kind: 'web',
    launchOptions: async () => ({ scratchpad: new URLSearchParams(location.search).has('scratchpad'), platform: 'browser' }),
    quit: nothing,
    // 'ok', 'offline' or 'signedOut', whenever it changes.
    onConnection(callback) {
      connection.add(callback);
      if (api.state !== 'ok') callback(api.state);
      return () => connection.delete(callback);
    },
    configRead: async (name) => storage.get(`config:${name}`),
    configWrite: async (name, text) => storage.set(`config:${name}`, text),

    async listVaults() {
      return {
        vaults: (await vaultList()).map(({ id, name }) => ({ id, name, path: rootOf(id), exists: true })),
        last: storage.get('last-vault'),
        default_path: ''
      };
    },
    pickFolder: nothing,
    async addVault(name) {
      const { id, name: given } = await api.json('POST', '/web/vaults', { name: name?.trim() || 'Notes' });
      storage.set('last-vault', id);
      return { id, name: given, path: rootOf(id) };
    },
    relocateVault: notHere,
    removeVault: notHere,
    async renameVault(id, name) {
      if (name.trim()) await api.json('PATCH', `/web/vaults/${encodeURIComponent(id)}`, { name: name.trim() });
      return null;
    },
    setLastVault: async (id) => storage.set('last-vault', id),

    scan: async (id) => (await loaded(id)).scan(),
    readText: async (id, path) => (await loaded(id)).readText(path),
    // Not async before it's sent: a page going away has no time for it.
    writeText: (id, path, text) => vaultOf(id).writeText(path, text),
    writeBytes: async (id, path, bytes) => (await loaded(id)).writeBytes(path, bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes)),
    mkdir: async (id, path) => (await loaded(id)).mkdir(path),
    exists: async (id, path) => (await loaded(id)).exists(path),
    move: async (id, from, to) => (await loaded(id)).move(from, to),
    trash: async (id, path) => (await loaded(id)).trash(path),
    restore: async (id, token, to) => (await loaded(id)).restore(token, to),
    // Asked for when a vault opens: its changes are followed from then on.
    async rootPath(id) {
      watch(id).catch((error) => console.error('[Web] Following changes stopped:', error));
      return rootOf(id);
    },
    async open(id, path) {
      window.open(assetUrl(id, path), '_blank', 'noopener');
      return 'opened';
    },
    reveal: nothing,
    async importFiles(id, dir) {
      const files = await pickFiles({ multiple: true });
      const vault = files.length ? await loaded(id) : null;
      const paths = [];
      for (const file of files) paths.push(await vault.writeBytes(joinPath(dir, file.name), await bytesOf(file)));
      return paths;
    },
    async pickVaultIcon(id) {
      const [file] = await pickFiles({ accept: 'image/*' });
      if (!file) return null;
      const type = file.name.split('.').pop().toLowerCase();
      if (!ICON_TYPES.includes(type)) throw new Error('That kind of image can’t be an icon');
      const vault = await loaded(id);
      const path = `vault-icon.${type}`;
      await vault.replaceBytes(path, await bytesOf(file));
      for (const old of ICON_TYPES) if (old !== type && vault.live(`vault-icon.${old}`)) await vault.trash(`vault-icon.${old}`);
      return path;
    },
    assetUrl: async (root, path) => assetUrl(root.slice('web:'.length), path),

    // What was deleted lately, on any device.
    deletedFiles: async (id) => (await loaded(id)).deleted(),
    async restoreDeleted(id, file) {
      const path = await (await loaded(id)).undelete(file);
      watchers.forEach((listener) => listener({ vault: id, paths: [path] }));
      return path;
    },

    // The key devices sync with (the address is the page's own).
    serverKey: async () => (await api.request('GET', '/web/sync')).key,

    mcpGet: async () => agents(await api.request('GET', '/web/mcp')),
    async mcpUpdate({ publicUrl, port, ...patch }) {
      return agents(await api.json('PATCH', '/web/mcp', patch));
    },
    mcpRegenerateKey: async () => agents(await api.request('POST', '/web/mcp/key')),

    legacyList: async () => [],

    async markdownImport() {
      const [file] = await pickFiles({ accept: '.md,.markdown,.txt,text/markdown,text/plain' });
      return file ? { name: file.name.replace(/\.[^.]+$/, ''), text: await file.text() } : null;
    },
    markdownExport: async (name, text) => download(`${name}.md`, text, 'text/markdown'),
    jsonExport: async (name, text) => download(`${name}.json`, text, 'application/json'),

    async openCanvasWindow({ id, vault, title, width, height }) {
      const url = new URL(location.href);
      url.search = new URLSearchParams({ canvas: id, vault, title }).toString();
      window.open(url, `canvas-${id}`, `popup,width=${width},height=${height}`);
      return null;
    },
    closeCanvasWindow: nothing,
    async tellWindows(message) {
      windows().postMessage({ ...message, from: WINDOW_ID });
      return null;
    },
    async onWindowMessage(callback) {
      const listener = (event) => callback(event.data);
      windows().addEventListener('message', listener);
      return () => windows().removeEventListener('message', listener);
    },
    async openUrl(url) {
      window.open(url, '_blank', 'noopener');
      return null;
    },

    window: {
      minimize: nothing,
      toggleMaximize: nothing,
      close: nothing,
      focus: nothing,
      isMaximized: async () => false,
      startResize: nothing,
      onResized: unsubscribe,
      onCloseRequested: unsubscribe
    },
    onScratchpad: unsubscribe,
    async onVaultChanged(callback) {
      watchers.add(callback);
      return () => watchers.delete(callback);
    }
  };
}

