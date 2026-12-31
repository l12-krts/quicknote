// The customizable interface as data: named layouts (what sits in the bars,
// the side columns and over the notes), the user's own components, and the
// user's own windows. Customize mode (custom/Customize.jsx) edits it, the
// workspace draws it, interface.json keeps it. Pure, so Node can test it.
//
// Everything placed is a piece:
//   { id, type, props, style?, w?, h?, place?, children? }
// Pieces live in zones: lists in a fixed order (a bar, a column, a stack) or
// free areas where each piece has a `place` (see lib/placing.js). A layout, a
// component and a window all have `zones: { [zoneId]: [pieces] }`, so the same
// functions (and the same editor) work on all three. A stack's children are a
// zone too, named `in:<the stack's id>`.
import { normalizePlace } from './placing.js';

export const INTERFACE_VERSION = 1;

// The zones of a layout. `kind` decides what fits (custom/catalog.js).
export const SHELL_ZONES = [
  { id: 'start', kind: 'bar', label: 'Top bar, left' },
  { id: 'center', kind: 'bar', label: 'Top bar, middle' },
  { id: 'end', kind: 'bar', label: 'Top bar, right' },
  { id: 'left', kind: 'column', label: 'Left column' },
  { id: 'right', kind: 'column', label: 'Right column' },
  { id: 'bottomStart', kind: 'bar', label: 'Bottom bar, left' },
  { id: 'bottomCenter', kind: 'bar', label: 'Bottom bar, middle' },
  { id: 'bottomEnd', kind: 'bar', label: 'Bottom bar, right' },
  { id: 'float', kind: 'free', label: 'Floating' }
];
export const CANVAS_ZONE = 'canvas';
const CANVAS_ZONES = [CANVAS_ZONE];
const SHELL_ZONE_IDS = SHELL_ZONES.map((zone) => zone.id);
export const BOTTOM_ZONES = ['bottomStart', 'bottomCenter', 'bottomEnd'];

export const COLUMN_DEFAULT = 264;
export const COLUMN_MIN = 180;
export const COLUMN_MAX = 560;

const MAX_PIECES = 400; // in one layout, component or window
const MAX_DEPTH = 6; // stacks in stacks
const MAX_TEXT = 60000; // the longest prop (a component's code)

let counter = 0;
export function newId(prefix = 'p') {
  counter += 1;
  return `${prefix}${Date.now().toString(36)}${counter.toString(36)}${Math.random().toString(36).slice(2, 6)}`;
}

export const piece = (type, props = {}, extra = {}) => ({ id: newId(), type, props, ...extra });

// ---- Reading what was stored (or imported) ------------------------------------------

const isObject = (value) => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
const text = (value, fallback, max = 80) => (typeof value === 'string' && value.trim() ? value.trim().slice(0, max) : fallback);
const number = (value, min, max, fallback) => (Number.isFinite(value) ? Math.min(max, Math.max(min, value)) : fallback);
const idOf = (value, prefix) => (typeof value === 'string' && /^[\w-]{1,64}$/.test(value) ? value : newId(prefix));

// Colors are a theme color's name or a hex value: nothing else reaches CSS.
export const COLOR_NAMES = ['bg', 'surface', 'surface2', 'text', 'textSoft', 'muted', 'border', 'accent', 'accentSoft', 'danger'];
export const isColor = (value) => COLOR_NAMES.includes(value) || /^#([0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i.test(value);

const STYLE = {
  background: (value) => isColor(value),
  color: (value) => isColor(value),
  borderColor: (value) => isColor(value),
  borderWidth: [0, 12],
  radius: [0, 200],
  padding: [0, 80],
  gap: [0, 80],
  size: [8, 160],
  weight: [300, 800],
  opacity: [0.1, 1],
  align: (value) => ['start', 'center', 'end'].includes(value),
  font: (value) => ['ui', 'note', 'mono'].includes(value),
  shadow: (value) => ['none', 'sm', 'md', 'lg'].includes(value)
};

export function normalizeStyle(style) {
  if (!isObject(style)) return undefined;
  const out = {};
  for (const [key, rule] of Object.entries(STYLE)) {
    const value = style[key];
    if (value === undefined || value === null) continue;
    if (Array.isArray(rule)) {
      if (Number.isFinite(value)) out[key] = Math.min(rule[1], Math.max(rule[0], value));
    } else if (typeof value === 'string' && rule(value)) out[key] = value;
  }
  return Object.keys(out).length ? out : undefined;
}

// Props are settings of a piece: text, numbers, switches, or one flat object
// of those (an action: { do, arg }).
function normalizeProps(props, nested = false) {
  const out = {};
  if (!isObject(props)) return out;
  for (const [key, value] of Object.entries(props).slice(0, 40)) {
    if (!/^\w{1,40}$/.test(key) || key === '__proto__') continue;
    if (typeof value === 'string') out[key] = value.slice(0, MAX_TEXT);
    else if (typeof value === 'boolean' || value === null || Number.isFinite(value)) out[key] = value;
    else if (!nested && isObject(value)) out[key] = normalizeProps(value, true);
  }
  return out;
}

function normalizePieces(list, seen, budget, { free = false, depth = 0 } = {}) {
  if (!Array.isArray(list) || depth > MAX_DEPTH) return [];
  const out = [];
  for (const item of list) {
    if (!isObject(item) || typeof item.type !== 'string' || !/^[\w-]{1,40}$/.test(item.type)) continue;
    if (budget.left <= 0) break;
    // The files list is there once, and only in the main window.
    if (item.type === 'files') {
      if (!budget.files || depth) continue;
      budget.files = false;
    }
    budget.left -= 1;
    let id = idOf(item.id, 'p');
    if (seen.has(id)) id = newId();
    seen.add(id);
    const next = { id, type: item.type, props: normalizeProps(item.props) };
    const style = normalizeStyle(item.style);
    if (style) next.style = style;
    if (Number.isFinite(item.w)) next.w = number(item.w, 16, 4000);
    if (Number.isFinite(item.h)) next.h = number(item.h, 8, 4000);
    if (free) next.place = normalizePlace(item.place);
    if (Array.isArray(item.children)) next.children = normalizePieces(item.children, seen, budget, { depth: depth + 1 });
    out.push(next);
  }
  return out;
}

function normalizeZones(zones, ids) {
  const seen = new Set();
  const budget = { left: MAX_PIECES, files: ids !== CANVAS_ZONES };
  const out = {};
  for (const id of ids) out[id] = normalizePieces(isObject(zones) ? zones[id] : null, seen, budget, { free: id === 'float' || id === CANVAS_ZONE });
  return out;
}

const normalizeColumn = (column, open) => ({
  open: typeof column?.open === 'boolean' ? column.open : open,
  width: Math.round(number(column?.width, COLUMN_MIN, COLUMN_MAX, COLUMN_DEFAULT))
});

export function normalizeLayout(value) {
  const layout = isObject(value) ? value : {};
  return {
    id: idOf(layout.id, 'l'),
    name: text(layout.name, 'Layout'),
    ...(typeof layout.preset === 'string' && PRESETS.some((preset) => preset.id === layout.preset) ? { preset: layout.preset } : {}),
    zones: normalizeZones(layout.zones, SHELL_ZONE_IDS),
    columns: { left: normalizeColumn(layout.columns?.left, true), right: normalizeColumn(layout.columns?.right, true) },
    ownBar: layout.ownBar === true,
    note: {
      status: layout.note?.status !== false,
      mentions: layout.note?.mentions !== false,
      handles: layout.note?.handles !== false
    },
    opens: typeof layout.opens === 'string' && layout.opens ? layout.opens.slice(0, 64) : null
  };
}

function normalizeCanvas(value, prefix, name, width, height) {
  const canvas = isObject(value) ? value : {};
  const style = normalizeStyle(canvas.style);
  return {
    id: idOf(canvas.id, prefix),
    name: text(canvas.name, name),
    icon: text(canvas.icon, '', 24),
    width: Math.round(number(canvas.width, 24, 2400, width)),
    height: Math.round(number(canvas.height, 16, 2400, height)),
    ...(style ? { style } : {}),
    zones: normalizeZones(canvas.zones, CANVAS_ZONES)
  };
}
export const normalizeComponent = (value) => normalizeCanvas(value, 'c', 'Component', 240, 120);
export const normalizeWindow = (value) => ({
  ...normalizeCanvas(value, 'w', 'Window', 720, 480),
  opensAs: ['tab', 'float', 'desktop'].includes(value?.opensAs) ? value.opensAs : 'tab',
  onTop: value?.onTop === true
});

const uniqueIds = (list) => {
  const seen = new Set();
  return list.filter((item) => !seen.has(item.id) && seen.add(item.id));
};

// Stored text's object (any version, or nothing) → a complete interface.
// `legacy`: the settings from before layouts, for the files column.
export function normalizeInterface(value, legacy = {}) {
  if (!isObject(value) || !Array.isArray(value.layouts)) return defaultInterface(legacy);
  const layouts = uniqueIds(value.layouts.filter(isObject).map(normalizeLayout));
  if (!layouts.length) return defaultInterface(legacy);
  const ids = new Set(layouts.map((layout) => layout.id));
  const vaults = {};
  for (const [vault, id] of Object.entries(isObject(value.vaults) ? value.vaults : {})) if (ids.has(id)) vaults[vault] = id;
  return {
    version: INTERFACE_VERSION,
    active: ids.has(value.active) ? value.active : layouts[0].id,
    vaults,
    layouts,
    components: uniqueIds((Array.isArray(value.components) ? value.components : []).filter(isObject).map(normalizeComponent)),
    windows: uniqueIds((Array.isArray(value.windows) ? value.windows : []).filter(isObject).map(normalizeWindow))
  };
}

// ---- The layouts to start from ----------------------------------------------------------

const baseZones = () => ({
  start: [piece('sideToggle', { side: 'left' }), piece('nav')],
  center: [],
  end: [piece('search')],
  left: [piece('files')],
  right: [],
  bottomStart: [],
  bottomCenter: [],
  bottomEnd: [],
  float: []
});

const at = (x, y, w, h, type, props = {}, extra = {}) => piece(type, props, { w, h, place: normalizePlace({ h: 'left', v: 'top', x, y, ...extra.place }), ...(extra.style ? { style: extra.style } : {}) });

export const dashboardWindow = () => ({
  id: 'dashboard',
  name: 'Dashboard',
  icon: 'home',
  width: 960,
  height: 640,
  onTop: false,
  zones: {
    [CANVAS_ZONE]: [
      at(32, 28, 560, 44, 'text', { text: '{greeting}' }, { style: { size: 28, weight: 650 } }),
      at(32, 72, 560, 24, 'text', { text: '{weekday}, {date} · {tasks} open tasks' }, { style: { color: 'muted' } }),
      at(32, 120, 432, 336, 'tasks', { title: 'Tasks', source: 'all' }),
      at(32, 472, 432, 136, 'capture', { title: 'Quick capture', target: 'daily' }),
      at(480, 120, 448, 212, 'notes', { title: 'Recent notes', source: 'recent', limit: 6 }, { place: { h: 'both', x2: 32 } }),
      at(480, 348, 216, 260, 'calendar', {}),
      at(712, 348, 216, 260, 'timer', {}, { place: { h: 'both', x2: 32 } })
    ]
  }
});

export const PRESETS = [
  {
    id: 'default',
    name: 'Default',
    make: () => ({ zones: baseZones() })
  },
  {
    id: 'focus',
    name: 'Focus',
    make: () => ({
      zones: baseZones(),
      columns: { left: { open: false } },
      note: { status: false, mentions: false, handles: false }
    })
  },
  {
    id: 'planner',
    name: 'Planner',
    make: () => ({
      zones: {
        ...baseZones(),
        end: [piece('search'), piece('sideToggle', { side: 'right' })],
        right: [piece('calendar'), piece('tasks', { title: 'Tasks', source: 'all' }), piece('capture', { target: 'daily' })]
      },
      columns: { left: { open: true }, right: { open: true, width: 280 } }
    })
  },
  {
    id: 'dashboard',
    name: 'Dashboard',
    make: () => ({
      zones: {
        ...baseZones(),
        bottomStart: [piece('clock', { date: true })],
        bottomEnd: [piece('words'), piece('sync')]
      },
      note: { status: false },
      opens: 'dashboard'
    })
  }
];

export function layoutFromPreset(id, keep = {}) {
  const preset = PRESETS.find((item) => item.id === id) || PRESETS[0];
  return normalizeLayout({ name: preset.name, preset: preset.id, ...preset.make(), ...keep });
}

export function defaultInterface({ sidebarOpen, sidebarWidth } = {}) {
  const layouts = PRESETS.map((preset) => layoutFromPreset(preset.id, { id: preset.id }));
  layouts[0].columns.left = normalizeColumn({ open: sidebarOpen, width: sidebarWidth }, true);
  return { version: INTERFACE_VERSION, active: 'default', vaults: {}, layouts, components: [], windows: [normalizeWindow(dashboardWindow())] };
}

export function layoutFor(iface, vaultId) {
  const id = iface.vaults[vaultId] || iface.active;
  return iface.layouts.find((layout) => layout.id === id) || iface.layouts[0];
}

// Whether a layout's column shows: open, with something in it.
export const columnShownIn = (layout, side) => layout.columns[side].open && layout.zones[side].length > 0;

// Shows another layout in a vault: its own choice when it has one, else the
// one all vaults share.
export function chooseLayout(iface, vaultId, id) {
  if (!iface.layouts.some((layout) => layout.id === id)) return iface;
  return iface.vaults[vaultId] ? { ...iface, vaults: { ...iface.vaults, [vaultId]: id } } : { ...iface, active: id };
}

// A layout of the vault's own (or back to the shared one).
export function pinLayout(iface, vaultId, id) {
  const { [vaultId]: mine, ...others } = iface.vaults;
  if (!id) return mine ? { ...iface, vaults: others } : iface;
  return { ...iface, vaults: { ...others, [vaultId]: id } };
}

// ---- Pieces and zones --------------------------------------------------------------------

export const stackZone = (pieceId) => `in:${pieceId}`;
const inStack = (zone) => (zone.startsWith('in:') ? zone.slice(3) : null);

function* walkList(list, zone, parents) {
  for (let index = 0; index < list.length; index += 1) {
    const item = list[index];
    yield { piece: item, zone, index, parents };
    if (item.children) yield* walkList(item.children, stackZone(item.id), [...parents, item]);
  }
}

// Every piece of a layout, component or window: { piece, zone, index, parents }.
export function* walk(doc) {
  for (const [zone, list] of Object.entries(doc.zones)) yield* walkList(list, zone, []);
}

export function find(doc, id) {
  for (const found of walk(doc)) if (found.piece.id === id) return found;
  return null;
}

export function piecesIn(doc, zone) {
  const stack = inStack(zone);
  return (stack ? find(doc, stack)?.piece.children : doc.zones[zone]) || [];
}

const mapList = (list, fn) => {
  let changed = false;
  const next = [];
  for (const item of list) {
    let result = fn(item);
    if (result && result === item && item.children) {
      const children = mapList(item.children, fn);
      if (children !== item.children) result = { ...item, children };
    }
    if (result !== item) changed = true;
    if (result) next.push(result);
  }
  return changed ? next : list;
};

// `fn` for every piece: a changed piece, the same one, or null to drop it.
function mapPieces(doc, fn) {
  let changed = false;
  const zones = {};
  for (const [zone, list] of Object.entries(doc.zones)) {
    zones[zone] = mapList(list, fn);
    if (zones[zone] !== list) changed = true;
  }
  return changed ? { ...doc, zones } : doc;
}

export const removePiece = (doc, id) => mapPieces(doc, (item) => (item.id === id ? null : item));

export function updatePiece(doc, id, patch) {
  return mapPieces(doc, (item) => {
    if (item.id !== id) return item;
    const change = typeof patch === 'function' ? patch(item) : patch;
    const next = { ...item, ...change };
    if (change.props) next.props = { ...item.props, ...change.props };
    if (change.style) {
      next.style = { ...item.style, ...change.style };
      for (const key of Object.keys(next.style)) if (next.style[key] == null) delete next.style[key];
      if (!Object.keys(next.style).length) delete next.style;
    }
    // null: back to the piece's own size.
    for (const key of ['w', 'h']) if (next[key] == null) delete next[key];
    return next;
  });
}

export function insertPiece(doc, item, { zone, index = Infinity, place = null }) {
  const next = { ...item };
  if (place) next.place = normalizePlace(place);
  else delete next.place;
  const insert = (list) => {
    const position = Math.max(0, Math.min(list.length, index));
    return [...list.slice(0, position), next, ...list.slice(position)];
  };
  const stack = inStack(zone);
  if (stack) return mapPieces(doc, (other) => (other.id === stack ? { ...other, children: insert(other.children || []) } : other));
  if (!(zone in doc.zones)) return doc;
  return { ...doc, zones: { ...doc.zones, [zone]: insert(doc.zones[zone]) } };
}

// Is `zone` inside the piece (a stack can't go into itself)?
export function zoneIsInside(doc, zone, pieceId) {
  const stack = inStack(zone);
  if (!stack) return false;
  if (stack === pieceId) return true;
  return Boolean(find(doc, stack)?.parents.some((parent) => parent.id === pieceId));
}

// `index` counts the zone's other pieces (the moved one left out).
export function movePiece(doc, id, target) {
  const found = find(doc, id);
  if (!found || zoneIsInside(doc, target.zone, id)) return doc;
  return insertPiece(removePiece(doc, id), found.piece, target);
}

// The same piece under new ids (its children too).
export function clonePiece(item) {
  return { ...item, id: newId(), ...(item.children ? { children: item.children.map(clonePiece) } : {}) };
}

// ---- Layouts, components and windows in the interface ----------------------------------------

const LISTS = { layout: 'layouts', component: 'components', window: 'windows' };

export const getDoc = (iface, kind, id) => iface[LISTS[kind]].find((item) => item.id === id) || null;

export function setDoc(iface, kind, id, change) {
  const list = iface[LISTS[kind]];
  let changed = false;
  const next = list.map((item) => {
    if (item.id !== id) return item;
    const result = typeof change === 'function' ? change(item) : { ...item, ...change };
    if (result !== item) changed = true;
    return result;
  });
  return changed ? { ...iface, [LISTS[kind]]: next } : iface;
}

export const addDoc = (iface, kind, doc) => ({ ...iface, [LISTS[kind]]: [...iface[LISTS[kind]], doc] });

// A name not taken yet: "Planner", "Planner 2"…
export function freeName(iface, kind, name) {
  const taken = new Set(iface[LISTS[kind]].map((item) => item.name.toLowerCase()));
  if (!taken.has(name.toLowerCase())) return name;
  const stem = name.replace(/ \d+$/, '');
  for (let n = 2; ; n += 1) if (!taken.has(`${stem} ${n}`.toLowerCase())) return `${stem} ${n}`;
}

const freshZones = (zones) => Object.fromEntries(Object.entries(zones).map(([zone, list]) => [zone, list.map(clonePiece)]));

export function duplicateDoc(iface, kind, id) {
  const source = getDoc(iface, kind, id);
  if (!source) return { iface, id };
  const { preset, ...rest } = source;
  const copy = { ...rest, id: newId(kind[0]), name: freeName(iface, kind, source.name), zones: freshZones(source.zones) };
  return { iface: addDoc(iface, kind, copy), id: copy.id };
}

const usesComponent = (id) => (item) => item.type === 'custom' && item.props.component === id;
const usesWindow = (id) => (item) => item.props.action?.do === 'openWindow' && item.props.action.arg === id;

// Every layout, component and window, with `fn` applied to its pieces.
function mapEverywhere(iface, fn) {
  const next = { ...iface };
  for (const list of Object.values(LISTS)) next[list] = iface[list].map((doc) => mapPieces(doc, fn));
  return next;
}

// Where a component or a window is used: the names of what holds it.
export function usedIn(iface, kind, id) {
  const uses = kind === 'component' ? usesComponent(id) : usesWindow(id);
  const names = [];
  for (const list of Object.values(LISTS)) {
    for (const doc of iface[list]) {
      if (doc.id === id) continue;
      if ((kind === 'window' && doc.opens === id) || [...walk(doc)].some((found) => uses(found.piece))) names.push(doc.name);
    }
  }
  return names;
}

// Deleting takes the component's copies out of everything that uses it. The
// last layout stays.
export function removeDoc(iface, kind, id) {
  if (kind === 'layout') {
    const layouts = iface.layouts.filter((layout) => layout.id !== id);
    if (!layouts.length) return iface;
    const vaults = Object.fromEntries(Object.entries(iface.vaults).filter(([, layout]) => layout !== id));
    return { ...iface, layouts, vaults, active: iface.active === id ? layouts[0].id : iface.active };
  }
  const next = { ...iface, [LISTS[kind]]: iface[LISTS[kind]].filter((doc) => doc.id !== id) };
  if (kind === 'component') return mapEverywhere(next, (item) => (usesComponent(id)(item) ? null : item));
  return { ...next, layouts: next.layouts.map((layout) => (layout.opens === id ? { ...layout, opens: null } : layout)) };
}

// Would putting component `child` into component `parent` make it hold itself?
export function wouldLoop(iface, parent, child, seen = new Set()) {
  if (parent === child) return true;
  if (seen.has(child)) return false;
  seen.add(child);
  const doc = getDoc(iface, 'component', child);
  if (!doc) return false;
  return [...walk(doc)].some(({ piece: item }) => item.type === 'custom' && wouldLoop(iface, parent, item.props.component, seen));
}

// ---- Files ---------------------------------------------------------------------------------

// A layout, component or window as one file's object, with the components and
// windows it uses.
export function exportDoc(iface, kind, id) {
  const components = new Map();
  const windows = new Map();
  const collect = (doc) => {
    for (const { piece: item } of walk(doc)) {
      if (item.type === 'custom') add(components, 'component', item.props.component);
      if (item.props.action?.do === 'openWindow') add(windows, 'window', item.props.action.arg);
    }
    if (doc.opens) add(windows, 'window', doc.opens);
  };
  const add = (map, type, docId) => {
    const doc = map.has(docId) || (type === kind && docId === id) ? null : getDoc(iface, type, docId);
    if (!doc) return;
    map.set(docId, doc);
    collect(doc);
  };
  const doc = getDoc(iface, kind, id);
  if (!doc) return null;
  collect(doc);
  return { quicknote: kind, version: INTERFACE_VERSION, [kind]: doc, components: [...components.values()], windows: [...windows.values()] };
}

// Adds a file's layout, component or window under new ids and free names.
// Returns { iface, kind, id, code } (code: it brings code blocks), or null
// when the object isn't one.
export function importDoc(iface, file) {
  const kind = isObject(file) && Object.hasOwn(LISTS, file.quicknote) ? file.quicknote : null;
  if (!kind || !isObject(file[kind])) return null;
  const normalize = { layout: normalizeLayout, component: normalizeComponent, window: normalizeWindow };
  const ids = { component: new Map(), window: new Map() };
  const docs = [];
  const take = (type, value) => {
    const doc = normalize[type](value);
    const { preset, ...rest } = doc;
    const next = { ...rest, id: newId(type[0]) };
    if (type !== 'layout') ids[type].set(doc.id, next.id);
    docs.push({ type, doc: next });
    return next;
  };
  const main = take(kind, file[kind]);
  for (const type of ['component', 'window']) {
    const extra = Array.isArray(file[LISTS[type]]) ? file[LISTS[type]] : [];
    for (const value of extra.slice(0, 100)) if (isObject(value) && !ids[type].has(value.id)) take(type, value);
  }
  let next = iface;
  let code = false;
  for (const { type, doc } of docs) {
    const linked = mapPieces({ ...doc, zones: freshZones(doc.zones) }, (item) => {
      if (item.type === 'code') code = true;
      if (item.type === 'custom') return ids.component.has(item.props.component) ? { ...item, props: { ...item.props, component: ids.component.get(item.props.component) } } : null;
      if (item.props.action?.do === 'openWindow') {
        return { ...item, props: { ...item.props, action: { ...item.props.action, arg: ids.window.get(item.props.action.arg) || '' } } };
      }
      return item;
    });
    if (type === 'layout') linked.opens = ids.window.get(doc.opens) || null;
    next = addDoc(next, type, { ...linked, name: freeName(next, type, doc.name) });
  }
  // A file could describe a component that holds itself.
  for (const component of next.components) {
    if (!ids.component.size || ![...ids.component.values()].includes(component.id)) continue;
    const loops = [...walk(component)].some(({ piece: item }) => item.type === 'custom' && wouldLoop(next, component.id, item.props.component));
    if (loops) return null;
  }
  return { iface: next, kind, id: main.id, code };
}
