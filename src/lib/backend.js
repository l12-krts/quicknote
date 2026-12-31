// Everything Quicknote asks of the operating system, in one place: the Tauri
// commands of src-tauri (vaults, files, dialogs, the window) when running as
// the app; the server's web endpoints when it's the web app (web/backend.js);
// or an in-memory stand-in when the UI runs in a plain browser (`npm run
// dev`, UI tests), so every screen can be developed and checked without the
// desktop shell.
import { joinPath, pathKey } from './noteFile.js';
import { sha256Hex } from './sync/hash.js';
import { createWebBackend } from './web/backend.js';

export const isTauri = typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;

// The web app a sync server hosts (`vite --mode web`): the notes are on the
// server, there are no folders of the user's own to show or pick.
export const hosted = typeof __WEB_APP__ !== 'undefined' && __WEB_APP__;

let core = null;
let windowApi = null;
let eventApi = null;

async function tauriCore() {
  if (!core) core = await import('@tauri-apps/api/core');
  return core;
}

async function invoke(command, args, options) {
  const { invoke: call } = await tauriCore();
  return call(command, args, options);
}

async function appWindow() {
  if (!windowApi) {
    const mod = await import('@tauri-apps/api/window');
    windowApi = mod.getCurrentWindow();
  }
  return windowApi;
}

// This window, among the app's (see tellWindows).
const WINDOW_ID = Math.random().toString(36).slice(2);

// ---- Tauri -----------------------------------------------------------------------

const tauriBackend = {
  kind: 'tauri',
  launchOptions: () => invoke('launch_options'),
  // The page has drawn: tells the shell that the renderer it chose works.
  pageDrawn: () => invoke('page_drawn'),
  quit: () => invoke('quit_app'),
  configRead: (name) => invoke('config_read', { name }),
  configWrite: (name, text) => invoke('config_write', { name, text }),

  listVaults: () => invoke('vaults_list'),
  pickFolder: () => invoke('vault_pick_folder'),
  addVault: (name, useDefault = false) => invoke('vault_add', { name, useDefault }),
  relocateVault: (id) => invoke('vault_relocate', { id }),
  removeVault: (id) => invoke('vault_remove', { id }),
  renameVault: (id, name) => invoke('vault_rename', { id, name }),
  setLastVault: (id) => invoke('vault_set_last', { id }),

  scan: (id) => invoke('vault_scan', { id }),
  readText: (id, path) => invoke('vault_read_text', { id, path }),
  writeText: (id, path, text) => invoke('vault_write_text', { id, path, text }),
  // Never replaces a file; resolves to the path actually written.
  writeBytes: (id, path, bytes) => invoke('vault_write_bytes', bytes, {
    headers: { 'x-vault': encodeURIComponent(id), 'x-path': encodeURIComponent(path) }
  }),
  mkdir: (id, path) => invoke('vault_mkdir', { id, path }),
  exists: (id, path) => invoke('vault_exists', { id, path }),
  move: (id, from, to) => invoke('vault_move', { id, from, to }),
  trash: (id, path) => invoke('vault_trash', { id, path }),
  restore: (id, from, to) => invoke('vault_restore', { id, from, to }),
  rootPath: (id) => invoke('vault_root_path', { id }),
  open: (id, path) => invoke('vault_open', { id, path }),
  reveal: (id, path = '') => invoke('vault_reveal', { id, path }),
  importFiles: (id, dir) => invoke('vault_import_files', { id, dir }),
  pickVaultIcon: (id) => invoke('vault_pick_icon', { id }),

  // The MCP server for agents (Settings → Agents): { config, status }. Its
  // settings live in Rust only; the key can be replaced, never set.
  mcpGet: () => invoke('mcp_get'),
  mcpUpdate: (patch) => invoke('mcp_update', { patch }),
  mcpRegenerateKey: () => invoke('mcp_regenerate_key'),

  // Sync (src/lib/sync, src-tauri/src/sync.rs). Writes, deletes and moves
  // name the content they expect to find (a hash, or null for nothing) and
  // resolve to { ok: false } when the file holds something else.
  syncReadFile: async (id, path) => new Uint8Array(await invoke('sync_read_file', { id, path })),
  syncHashFiles: (id, paths) => invoke('sync_hash_files', { id, paths }),
  syncWriteFile: (id, path, bytes, expect) => invoke('sync_write_file', bytes, {
    headers: { 'x-vault': encodeURIComponent(id), 'x-path': encodeURIComponent(path), 'x-expect': expect || '' }
  }),
  syncRemoveFile: (id, path, expect) => invoke('sync_remove_file', { id, path, expect }),
  syncMoveFile: (id, from, to, expect) => invoke('sync_move_file', { id, from, to, expect }),
  syncStateRead: (name) => invoke('sync_state_read', { name }),
  syncStateWrite: (name, text) => invoke('sync_state_write', { name, text }),
  syncStateRemove: (name) => invoke('sync_state_remove', { name }),
  // Hosting a sync server here: { config: { enabled, port, lan }, status, key }.
  syncHostGet: () => invoke('sync_host_get'),
  syncHostUpdate: (patch) => invoke('sync_host_update', { patch }),

  // Backups (Settings → Backups, src-tauri/src/backup.rs): zip files of each
  // vault's notes in a folder only the user can choose. `kind`: 'daily',
  // 'manual' or 'restore' (made before notes are put back).
  backups: {
    // { folder, exists, auto, asked, vaults: { [id]: { checked, error } } }
    get: () => invoke('backup_get'),
    pickFolder: () => invoke('backup_pick_folder'),
    update: ({ auto, asked }) => invoke('backup_update', { auto, asked }),
    // { file, created, notes, unread }; nothing is made when nothing changed.
    run: (id, kind) => invoke('backup_run', { id, kind }),
    // Newest first: { file, at, kind, size, notes }.
    list: (id) => invoke('backup_list', { id }),
    // Its notes: { path, text }.
    open: (id, file) => invoke('backup_open', { id, file }),
    reveal: () => invoke('backup_reveal'),
    // Daily ones were made, or failed.
    async onChanged(callback) {
      if (!eventApi) eventApi = await import('@tauri-apps/api/event');
      return eventApi.listen('quicknote://backups', (event) => callback(event.payload));
    }
  },

  async assetUrl(root, path) {
    const { convertFileSrc } = await tauriCore();
    const separator = root.includes('\\') ? '\\' : '/';
    return convertFileSrc(`${root.replace(/[\\/]+$/, '')}${separator}${path.split('/').join(separator)}`);
  },

  legacyList: () => invoke('legacy_list'),
  legacyRead: (path) => invoke('legacy_read', { path }),
  legacyCopy: (path, id, to) => invoke('legacy_copy', { path, id, to }),
  legacyFinish: () => invoke('legacy_finish'),

  markdownImport: () => invoke('markdown_import'),
  markdownExport: (name, text) => invoke('markdown_export', { name, text }),
  // A theme, layout, component or window as a .json file, where the user says.
  jsonExport: (name, text) => invoke('json_export', { name, text }),

  // The user's own windows (custom/CanvasWindow.jsx) as windows of the desktop.
  openCanvasWindow: (options) => invoke('canvas_window_open', { options }),
  closeCanvasWindow: (id) => invoke('canvas_window_close', { id }),

  // Messages between the app's windows: { kind, … }. A window doesn't hear
  // its own.
  async tellWindows(message) {
    if (!eventApi) eventApi = await import('@tauri-apps/api/event');
    return eventApi.emit('quicknote://windows', { ...message, from: WINDOW_ID });
  },
  async onWindowMessage(callback) {
    if (!eventApi) eventApi = await import('@tauri-apps/api/event');
    return eventApi.listen('quicknote://windows', (event) => event.payload?.from !== WINDOW_ID && callback(event.payload));
  },

  async openUrl(url) {
    const { openUrl } = await import('@tauri-apps/plugin-opener');
    return openUrl(url);
  },

  window: {
    minimize: async () => (await appWindow()).minimize(),
    toggleMaximize: async () => (await appWindow()).toggleMaximize(),
    close: async () => (await appWindow()).close(),
    focus: async () => (await appWindow()).setFocus(),
    isMaximized: async () => (await appWindow()).isMaximized(),
    startResize: async (direction) => (await appWindow()).startResizeDragging(direction),
    async onResized(callback) {
      return (await appWindow()).onResized(callback);
    },
    async onCloseRequested(callback) {
      return (await appWindow()).onCloseRequested(callback);
    }
  },

  async onScratchpad(callback) {
    if (!eventApi) eventApi = await import('@tauri-apps/api/event');
    return eventApi.listen('quicknote://scratchpad', callback);
  },

  // A later launch without --scratchpad (the app was brought to the front).
  async onActivate(callback) {
    if (!eventApi) eventApi = await import('@tauri-apps/api/event');
    return eventApi.listen('quicknote://activate', callback);
  },

  // An agent changed files through the MCP server: { vault, paths }.
  async onVaultChanged(callback) {
    if (!eventApi) eventApi = await import('@tauri-apps/api/event');
    return eventApi.listen('quicknote://vault-changed', (event) => callback(event.payload));
  }
};

// ---- Browser stand-in ------------------------------------------------------------
// Vaults and files live in memory (mirrored to localStorage, so a reload keeps
// them). `?reset` starts fresh; `?demo` seeds a sample vault.

const MOCK_KEY = 'quicknote-mock-backend';

function loadMock() {
  const params = new URLSearchParams(globalThis.location?.search || '');
  if (params.has('reset')) localStorage.removeItem(MOCK_KEY);
  try {
    const saved = JSON.parse(localStorage.getItem(MOCK_KEY) || 'null');
    if (saved) return saved;
  } catch {
    // Start fresh.
  }
  const state = { registry: { vaults: [], last: null }, files: {}, config: {}, legacy: {} };
  if (params.has('demo')) seedDemo(state);
  if (params.has('legacy')) seedLegacy(state);
  return state;
}

let mock = null;
const mockState = () => {
  if (!mock) mock = loadMock();
  return mock;
};
const persist = () => {
  try {
    localStorage.setItem(MOCK_KEY, JSON.stringify(mock));
  } catch {
    // Big files: keep them in memory only.
  }
};
const delay = (value) => new Promise((resolve) => setTimeout(() => resolve(value), 0));
const mockFiles = (id) => {
  const state = mockState();
  state.files[id] ||= {};
  return state.files[id];
};
// Strictly increasing, so two writes in one millisecond still differ in time
// (sync notices changes by size and time).
let lastNow = 0;
const now = () => {
  lastNow = Math.max(Date.now(), lastNow + 1);
  return lastNow;
};

// The MCP server can't run in a browser. This stand-in keeps its settings in
// memory only (the key is a secret: never in localStorage) and "starts" at
// once; ports 3000 and 8080 play "in use".
const MOCK_BUSY_PORTS = [3000, 8080];
let mockMcp = null;

function mockKey() {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return `qnk_${btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')}`;
}

function mockMcpInfo() {
  mockMcp ||= {
    enabled: false,
    port: 7820,
    key: mockKey(),
    allVaults: true,
    vaults: [],
    readOnly: false,
    keyInPath: false,
    publicUrl: ''
  };
  const { enabled, port } = mockMcp;
  let status = { state: 'off', port: 0, code: null, message: null };
  if (enabled && MOCK_BUSY_PORTS.includes(port)) status = { state: 'error', port, code: 'port-in-use', message: `Port ${port} is in use` };
  else if (enabled) status = { state: 'running', port, code: null, message: null };
  return { config: { ...mockMcp, vaults: [...mockMcp.vaults] }, status };
}

// A mock file's bytes, and the file for some bytes: text stays text (notes
// are edited as text), anything else a data URL the preview can show.
const TEXT_FILE = /\.(md|markdown|txt|csv|json|svg)$/i;
const MIME = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', svg: 'image/svg+xml', pdf: 'application/pdf' };

function mockBytes(file) {
  if (typeof file.text === 'string') return new TextEncoder().encode(file.text);
  const url = file.dataUrl || '';
  const comma = url.indexOf(',');
  const data = url.slice(comma + 1);
  if (url.slice(0, comma).endsWith(';base64')) return Uint8Array.from(atob(data), (c) => c.charCodeAt(0));
  return new TextEncoder().encode(decodeURIComponent(data));
}

function mockFileFor(path, bytes) {
  if (TEXT_FILE.test(path)) {
    try {
      const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
      const svg = /\.svg$/i.test(path) ? { dataUrl: `data:image/svg+xml,${encodeURIComponent(text)}` } : {};
      return { text, ...svg, mtime: now() };
    } catch {
      // Not UTF-8 after all: kept as bytes.
    }
  }
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  const ext = path.split('.').pop().toLowerCase();
  return { dataUrl: `data:${MIME[ext] || 'application/octet-stream'};base64,${btoa(binary)}`, size: bytes.length, mtime: now() };
}

async function mockHash(id, path) {
  const files = mockFiles(id);
  const key = findKey(files, path);
  if (key === undefined) return null;
  if (files[key].dir) throw new Error('A folder has that name');
  return sha256Hex(mockBytes(files[key]));
}

// Folders a sync left empty go, as in src-tauri/src/sync.rs.
function mockPrune(id, path) {
  const files = mockFiles(id);
  for (let folder = path.replace(/\/?[^/]*$/, ''); folder; folder = folder.replace(/\/?[^/]*$/, '')) {
    const key = findKey(files, folder);
    if (Object.keys(files).some((other) => pathKey(other).startsWith(`${pathKey(folder)}/`))) return;
    if (key !== undefined) delete files[key];
  }
  persist();
}

// No server runs in a browser: the stand-in only keeps its settings and
// says it runs (in memory).
let mockHost = null;
function mockHostInfo() {
  mockHost ||= { config: { enabled: false, port: 8787, lan: false }, key: null };
  const { config } = mockHost;
  if (config.enabled && !mockHost.key) {
    const bytes = crypto.getRandomValues(new Uint8Array(32));
    mockHost.key = btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  }
  return {
    config: { ...config },
    status: config.enabled ? { state: 'running', port: config.port, message: null } : { state: 'off', port: 0, message: null },
    key: config.enabled ? mockHost.key : null
  };
}

function mockEntries(id) {
  const files = mockFiles(id);
  const out = [];
  const dirs = new Map();
  for (const [path, file] of Object.entries(files)) {
    if (path.startsWith('.')) continue;
    const parts = path.split('/');
    for (let i = 1; i < parts.length; i += 1) {
      const dir = parts.slice(0, i).join('/');
      if (!dirs.has(dir)) dirs.set(dir, file.mtime);
    }
    if (file.dir) {
      dirs.set(path, file.mtime);
      continue;
    }
    out.push({ path, dir: false, size: file.text?.length || file.size || 0, mtime: file.mtime });
  }
  for (const [path, mtime] of dirs) out.push({ path, dir: true, size: 0, mtime });
  return out;
}

function findKey(files, path) {
  const key = pathKey(path);
  return Object.keys(files).find((candidate) => pathKey(candidate) === key);
}

function mockUnique(files, path) {
  if (!findKey(files, path)) return path;
  const dot = path.lastIndexOf('.');
  const slash = path.lastIndexOf('/');
  const stem = dot > slash ? path.slice(0, dot) : path;
  const ext = dot > slash ? path.slice(dot) : '';
  for (let n = 1; ; n += 1) {
    const candidate = `${stem} ${n}${ext}`;
    if (!findKey(files, candidate)) return candidate;
  }
}

// The browser's other tabs stand in for the app's other windows. They share
// localStorage, so what another one wrote is read again.
let channel = null;
function mockChannel() {
  if (!channel) {
    channel = new BroadcastChannel('quicknote-windows');
    channel.addEventListener('message', () => {
      mock = null;
    });
  }
  return channel;
}

// Backups in the browser: kept with the files, never made by themselves.
const mockBackups = () => {
  const state = mockState();
  state.backups ||= { folder: null, exists: true, auto: false, asked: false, vaults: {}, made: {} };
  return state.backups;
};
const mockBackupInfo = () => {
  const { made, ...info } = mockBackups();
  return structuredClone(info);
};

const mockBackend = {
  kind: 'mock',
  launchOptions: () => delay({ scratchpad: new URLSearchParams(location.search).has('scratchpad'), platform: 'browser' }),
  quit: () => delay(null),
  configRead: (name) => delay(mockState().config[name] ?? null),
  configWrite: (name, text) => {
    mockState().config[name] = text;
    persist();
    return delay(null);
  },

  listVaults: () => {
    const { registry } = mockState();
    return delay({
      vaults: registry.vaults.map((vault) => ({ ...vault, exists: true })),
      last: registry.last,
      default_path: '/home/you/Documents/Quicknote'
    });
  },
  pickFolder() {
    const path = globalThis.prompt?.('Folder for your notes (browser preview)', '/home/you/Notes') || null;
    mockState().picked = path;
    return delay(path);
  },
  addVault(name, useDefault = false) {
    const state = mockState();
    const path = useDefault ? '/home/you/Documents/Quicknote' : state.picked;
    if (!path) return Promise.reject(new Error('No folder picked'));
    const existing = state.registry.vaults.find((vault) => vault.path === path);
    const vault = existing || { id: `v${now().toString(16)}`, name: name?.trim() || path.split('/').pop(), path };
    if (!existing) state.registry.vaults.push(vault);
    state.registry.last = vault.id;
    persist();
    return delay(vault);
  },
  relocateVault(id) {
    const state = mockState();
    const vault = state.registry.vaults.find((item) => item.id === id);
    if (vault && state.picked) vault.path = state.picked;
    persist();
    return delay(vault);
  },
  removeVault(id) {
    const { registry } = mockState();
    registry.vaults = registry.vaults.filter((vault) => vault.id !== id);
    if (registry.last === id) registry.last = registry.vaults[0]?.id || null;
    persist();
    return delay(null);
  },
  renameVault(id, name) {
    const vault = mockState().registry.vaults.find((item) => item.id === id);
    if (vault && name.trim()) vault.name = name.trim();
    persist();
    return delay(null);
  },
  setLastVault(id) {
    mockState().registry.last = id;
    persist();
    return delay(null);
  },

  scan: (id) => delay(mockEntries(id)),
  readText(id, path) {
    const files = mockFiles(id);
    const key = findKey(files, path);
    if (!key || files[key].dir) return Promise.reject(new Error(`No such file: ${path}`));
    return delay(files[key].text ?? '');
  },
  writeText(id, path, text) {
    const files = mockFiles(id);
    const key = findKey(files, path) || path;
    const mtime = now();
    files[key] = { text, mtime };
    persist();
    return delay(mtime);
  },
  async writeBytes(id, path, bytes) {
    const files = mockFiles(id);
    const target = mockUnique(files, path);
    const blob = new Blob([bytes]);
    const url = await new Promise((resolve) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result);
      reader.readAsDataURL(blob);
    });
    files[target] = { dataUrl: url, size: bytes.byteLength ?? bytes.length, mtime: now() };
    persist();
    return target;
  },
  mkdir(id, path) {
    const files = mockFiles(id);
    if (!findKey(files, path)) files[path] = { dir: true, mtime: now() };
    persist();
    return delay(null);
  },
  exists(id, path) {
    const files = mockFiles(id);
    const prefix = `${pathKey(path)}/`;
    return delay(Boolean(findKey(files, path)) || Object.keys(files).some((key) => pathKey(key).startsWith(prefix)));
  },
  move(id, from, to) {
    const files = mockFiles(id);
    const fromKey = pathKey(from);
    const caseOnly = fromKey === pathKey(to);
    if (!caseOnly && (findKey(files, to) || Object.keys(files).some((key) => pathKey(key).startsWith(`${pathKey(to)}/`)))) {
      return Promise.reject(new Error('Something with that name already exists'));
    }
    let moved = false;
    for (const key of Object.keys(files)) {
      const lower = pathKey(key);
      if (lower === fromKey || lower.startsWith(`${fromKey}/`)) {
        const next = to + key.slice(from.length);
        const value = files[key];
        delete files[key];
        files[next] = value;
        moved = true;
      }
    }
    persist();
    return moved ? delay(null) : Promise.reject(new Error('Nothing to move'));
  },
  async trash(id, path) {
    const target = `.trash/${now()}/${path}`;
    await mockBackend.move(id, path, target);
    return target;
  },
  restore: (id, from, to) => mockBackend.move(id, from, to),
  rootPath: (id) => delay(mockState().registry.vaults.find((vault) => vault.id === id)?.path || '/vault'),
  open: () => delay('opened'),
  reveal: () => delay(null),
  importFiles: () => delay([]),
  // A sample SVG stands in for the image the user would pick.
  mcpGet: () => delay(mockMcpInfo()),
  mcpUpdate(patch) {
    mockMcpInfo();
    if (patch.port != null && !(patch.port >= 1024 && patch.port <= 65535)) {
      return Promise.reject(new Error('Choose a port from 1024 to 65535'));
    }
    const url = patch.publicUrl?.trim().replace(/\/+$/, '');
    if (url && !/^https?:\/\/\S+$/.test(url)) {
      return Promise.reject(new Error('The public URL should look like https://name.example.ts.net'));
    }
    Object.assign(mockMcp, patch, url != null ? { publicUrl: url } : {});
    return delay(mockMcpInfo());
  },
  async syncReadFile(id, path) {
    const files = mockFiles(id);
    const key = findKey(files, path);
    if (key === undefined || files[key].dir) throw new Error(`No such file: ${path}`);
    return mockBytes(files[key]);
  },
  async syncHashFiles(id, paths) {
    const out = {};
    for (const path of paths) out[path] = await mockHash(id, path).catch(() => null);
    return out;
  },
  async syncWriteFile(id, path, bytes, expect) {
    if ((await mockHash(id, path)) !== (expect || null)) return { ok: false };
    const files = mockFiles(id);
    const key = findKey(files, path) || path;
    files[key] = mockFileFor(path, bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes));
    persist();
    return { ok: true, mtime: files[key].mtime };
  },
  async syncRemoveFile(id, path, expect) {
    const hash = await mockHash(id, path);
    if (hash === null) return { ok: true };
    if (hash !== (expect || null)) return { ok: false };
    await mockBackend.trash(id, path);
    mockPrune(id, path);
    return { ok: true };
  },
  async syncMoveFile(id, from, to, expect) {
    if ((await mockHash(id, from)) !== (expect || null) || (pathKey(from) !== pathKey(to) && findKey(mockFiles(id), to))) return { ok: false };
    await mockBackend.move(id, from, to);
    mockPrune(id, from);
    return { ok: true };
  },
  syncStateRead: (name) => delay(mockState().syncState?.[name] ?? null),
  syncStateWrite(name, text) {
    const state = mockState();
    state.syncState = { ...state.syncState, [name]: text };
    persist();
    return delay(null);
  },
  syncStateRemove(name) {
    const state = mockState();
    if (state.syncState) delete state.syncState[name];
    persist();
    return delay(null);
  },
  syncHostGet: () => delay(mockHostInfo()),
  syncHostUpdate(patch) {
    mockHostInfo();
    if (patch.port != null && !(patch.port >= 1024 && patch.port <= 65535)) return Promise.reject(new Error('Choose a port from 1024 to 65535'));
    Object.assign(mockHost.config, patch);
    return delay(mockHostInfo());
  },
  mcpRegenerateKey() {
    mockMcpInfo();
    mockMcp.key = mockKey();
    return delay(mockMcpInfo());
  },
  pickVaultIcon(id) {
    const files = mockFiles(id);
    const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 20 20"><rect width="20" height="20" rx="5" fill="#d97757"/><circle cx="10" cy="10" r="5" fill="#fff"/></svg>';
    files['vault-icon.svg'] = { text: svg, dataUrl: `data:image/svg+xml,${encodeURIComponent(svg)}`, mtime: now() };
    persist();
    return delay('vault-icon.svg');
  },
  backups: {
    get: () => delay(mockBackupInfo()),
    pickFolder() {
      const state = mockBackups();
      const folder = globalThis.prompt?.('Folder for your backups (browser preview)', '/home/you/Backups') || null;
      if (!folder) return delay(null);
      Object.assign(state, { auto: state.auto || !state.folder, asked: true, folder });
      persist();
      return delay(mockBackupInfo());
    },
    update(patch) {
      const state = mockBackups();
      for (const key of ['auto', 'asked']) if (typeof patch[key] === 'boolean') state[key] = patch[key];
      persist();
      return delay(mockBackupInfo());
    },
    run(id, kind) {
      const state = mockBackups();
      if (!state.folder) return Promise.reject(new Error('Choose a backup folder first'));
      const made = (state.made[id] ||= []);
      const notes = Object.entries(mockFiles(id)).filter(([path, file]) => /\.md$/i.test(path) && !path.startsWith('.') && !file.dir).map(([path, file]) => ({ path, text: file.text ?? '' }));
      const at = now();
      state.vaults[id] = { checked: at, error: null };
      const same = made[0] && JSON.stringify(made[0].notes) === JSON.stringify(notes);
      const file = same ? made[0].file : `${at} (${kind}).zip`;
      if (!same && notes.length) made.unshift({ file, at, kind, notes });
      persist();
      return delay({ file, created: !same && notes.length > 0, notes: notes.length, unread: [] });
    },
    list: (id) => delay((mockBackups().made[id] || []).map(({ notes, ...item }) => ({ ...item, size: JSON.stringify(notes).length, notes: notes.length }))),
    open(id, file) {
      const found = (mockBackups().made[id] || []).find((item) => item.file === file);
      return found ? delay(structuredClone(found.notes)) : Promise.reject(new Error('Unknown backup'));
    },
    reveal: () => delay(null),
    onChanged: () => delay(() => {})
  },

  assetUrl: async (root, path) => {
    const state = mockState();
    const vaultId = state.registry.vaults.find((vault) => vault.path === root)?.id || state.registry.last;
    const files = mockFiles(vaultId);
    const key = findKey(files, path);
    return key ? files[key].dataUrl || '' : '';
  },

  legacyList: () => delay(Object.entries(mockState().legacy).map(([path, text]) => ({ path, size: text.length }))),
  legacyRead: (path) => delay(mockState().legacy[path] ?? ''),
  legacyCopy(path, id, to) {
    const files = mockFiles(id);
    const target = mockUnique(files, to);
    files[target] = { text: mockState().legacy[path] ?? '', mtime: now() };
    persist();
    return delay(target);
  },
  legacyFinish() {
    mockState().legacy = {};
    persist();
    return delay('backup');
  },

  async markdownImport() {
    return null;
  },
  async markdownExport(name, text) {
    const url = URL.createObjectURL(new Blob([text], { type: 'text/markdown' }));
    const anchor = Object.assign(document.createElement('a'), { href: url, download: `${name}.md` });
    anchor.click();
    URL.revokeObjectURL(url);
    return true;
  },
  async jsonExport(name, text) {
    const url = URL.createObjectURL(new Blob([text], { type: 'application/json' }));
    const anchor = Object.assign(document.createElement('a'), { href: url, download: `${name}.json` });
    anchor.click();
    URL.revokeObjectURL(url);
    return true;
  },
  openCanvasWindow(options) {
    const url = new URL(location.href);
    url.search = new URLSearchParams({ canvas: options.id, vault: options.vault, title: options.title }).toString();
    window.open(url, `canvas-${options.id}`, `popup,width=${options.width},height=${options.height}`);
    return delay(null);
  },
  closeCanvasWindow: () => delay(null),
  tellWindows(message) {
    mockChannel().postMessage({ ...message, from: WINDOW_ID });
    return delay(null);
  },
  onWindowMessage(callback) {
    const listener = (event) => callback(event.data);
    mockChannel().addEventListener('message', listener);
    return delay(() => mockChannel().removeEventListener('message', listener));
  },
  openUrl: (url) => {
    window.open(url, '_blank', 'noopener');
    return delay(null);
  },

  window: {
    minimize: () => delay(null),
    toggleMaximize: () => delay(null),
    close: () => delay(null),
    focus: () => delay(null),
    isMaximized: () => delay(false),
    startResize: () => delay(null),
    onResized: () => delay(() => {}),
    onCloseRequested: () => delay(() => {})
  },
  onScratchpad: () => delay(() => {}),
  onVaultChanged: () => delay(() => {})
};

// ---- Demo content (browser preview) ----------------------------------------------

function header(id, daysAgo, extra = {}) {
  const at = new Date(Date.UTC(2026, 10, 30) - daysAgo * 86400000).toISOString();
  return `<!-- quicknote: ${JSON.stringify({ id, createdAt: at, updatedAt: at, ...extra })} -->\n`;
}

function seedDemo(state) {
  const id = 'vdemo';
  state.registry = { vaults: [{ id, name: 'Notes', path: '/home/you/Notes' }, { id: 'vwork', name: 'Work', path: '/home/you/Work' }], last: id };
  const files = {};
  const add = (path, text, daysAgo = 1, extra) => {
    files[path] = { text: header(`n-${path}`, daysAgo, extra) + text, mtime: Date.UTC(2026, 10, 30) - daysAgo * 86400000 };
  };
  add('Welcome.md', [
    'Quicknote keeps your notes as **plain Markdown** files in a folder you choose. Link notes with [[Projects/Roadmap|wiki links]], press `Ctrl+P` for the command palette, and open the [[Ideas]] note to see backlinks.',
    '',
    'Type `:` at the start of a line to insert a block — a table, a callout, math, a chart.',
    '',
    '## What you can write',
    '',
    '- [x] Tasks with real checkboxes',
    '- [ ] Smart lists that continue when you press Enter',
    '- *Italic*, **bold**, ~~strikethrough~~ and `inline code`',
    '',
    '> Quotes look like quotes, and the syntax hides until you need it.',
    '',
    '| Item | Qty | Price | Total |',
    '| ---- | --: | ----: | ----: |',
    '| Coffee | 2 | 3.5 | =B2*C2 |',
    '| Bagel | 3 | 2 | =B3*C3 |',
    '| **Sum** | | | =SUM(D2:D3) |',
    '',
    '```js',
    'export function greet(name) {',
    '  return `Hello, ${name}!`;',
    '}',
    '```',
    '',
    '$$',
    'e^{i\\pi} + 1 = 0',
    '$$',
    '',
    '---',
    '',
    '```qn-pie',
    'Writing: 45',
    'Reading: 30',
    'Linking: 25',
    '```',
    ''
  ].join('\n'), 0, { pinned: true });
  add('Ideas.md', '- A graph of everything, see [[Welcome]]\n- Better tables\n- [[Reading list]]\n', 2);
  add('Reading list.md', '1. *The Design of Everyday Things*\n2. *Thinking, Fast and Slow*\n\nBack to [[Ideas]].\n', 5);
  add('Projects/Roadmap.md', '## Q1\n\n- [ ] Vaults\n- [ ] Graph view, linked from [[Ideas]]\n- [x] Release builds\n\nSee also [[Projects/Launch plan]].\n', 3);
  add('Projects/Launch plan.md', 'Draft the announcement and share it with [[Welcome|everyone]].\n', 8);
  add('Journal/2026-11-28.md', 'Quiet day. Finished the [[Projects/Roadmap|roadmap]].\n', 9);
  add('Journal/2026-11-29.md', 'Tried the new editor. ==Loved it.==\n', 1);
  add('Snippets/Shell.md', '```bash\nfind . -name "*.md" | xargs wc -l\n```\n', 12);
  state.files[id] = files;
  state.files.vwork = {};
  state.config['settings.json'] = JSON.stringify({ version: 2, settings: { onboarded: true } });
}

function seedLegacy(state) {
  state.legacy = {
    'Old note.md': '<!-- quicknote: {"id":"note-1","title":"Old note","folder":"","manuallyRenamed":false,"createdAt":"2024-01-01T00:00:00.000Z","updatedAt":"2024-01-01T00:00:00.000Z"} -->\nOld note\ncode+block{```js__QN_BLOCK_NL__let a = 1;__QN_BLOCK_NL__```}\n',
    'work/Plan.md': '<!-- quicknote: {"id":"note-2","title":"Plan","folder":"work","createdAt":"2024-01-02T00:00:00.000Z","updatedAt":"2024-01-02T00:00:00.000Z"} -->\nPlan\ntable+block{{"header":true,"rows":[["a","b"],["1","2"]]\\}}\n'
  };
}

export const backend = isTauri ? tauriBackend : hosted ? createWebBackend() : mockBackend;

export function vaultFileUrl(root, path) {
  return backend.assetUrl(root, joinPath(path));
}
