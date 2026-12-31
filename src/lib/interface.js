// The customizable interface as data: named layouts (what sits in the bars,
// the side columns and over the notes), the user's own components, and the
// user's own windows. Customize mode (custom/Customize.jsx) edits it, the
// workspace draws it, interface.json keeps it. Pure, so Node can test it.
//
// Everything placed is a piece:
//   { id, type, props, style?, w?, h?, cell?, place?, children? }
// Pieces live in zones: lists in a fixed order (a bar, a column) or grids,
// where each piece has a `cell` (see lib/grid.js). A layout, a component and
// a window all have `zones: { [zoneId]: [pieces] }`, so the same functions
// (and the same editor) work on all three. What floats over the notes are
// panels: pieces with a `place` (lib/placing.js) and a grid of their own. A
// panel's children (or a stack's, from earlier versions) are a zone too, named
// `in:<its id>`.
import { bottomOf, cellsFromBoxes, freeCell, gridOf, GRIDS, heightOf, MAX_COLS, MAX_ROWS, normalizeCell, panelGrid, rowsIn, untangle } from './grid.js';
import { FALLBACK_SIZE, PIECE_SIZES } from './pieceSizes.js';
import { boxOf, normalizePlace, placeOf } from './placing.js';

// 2: grids instead of free placement, panels, lines between a column's pieces.
export const INTERFACE_VERSION = 2;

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
  { id: 'float', kind: 'float', label: 'Floating' }
];
export const CANVAS_ZONE = 'canvas';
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

// Settings that used to be called something else.
const OLD_LOOKS = { normal: 'secondary', primary: 'accent' };
function currentProps(type, props, { w, h }) {
  const next = { ...props };
  if (OLD_LOOKS[next.look]) next.look = OLD_LOOKS[next.look];
  if (next.plain === true && !next.look) next.look = 'ghost';
  delete next.plain;
  if (type === 'search' && typeof next.icon === 'boolean') {
    if (next.icon) next.show = 'icon';
    delete next.icon;
  }
  if (type === 'spacer' && next.fill === undefined) next.fill = !Number.isFinite(w) && !Number.isFinite(h);
  return next;
}

// `within`: what holds them. 'window', 'component' and 'panel' are grids,
// 'float' holds panels, anything else is a list.
function normalizePieces(list, seen, budget, { within = 'list', depth = 0 } = {}) {
  if (!Array.isArray(list) || depth > MAX_DEPTH) return [];
  const out = [];
  for (const item of list) {
    if (!isObject(item) || typeof item.type !== 'string' || !/^[\w-]{1,40}$/.test(item.type)) continue;
    if (budget.left <= 0) break;
    // The files list is there once, and only in the main window.
    if (item.type === 'files') {
      if (!budget.files || (depth && within !== 'panel')) continue;
      budget.files = false;
    }
    budget.left -= 1;
    let id = idOf(item.id, 'p');
    if (seen.has(id)) id = newId();
    seen.add(id);
    const next = { id, type: item.type, props: currentProps(item.type, normalizeProps(item.props), item) };
    const style = normalizeStyle(item.style);
    if (style) next.style = style;
    if (Number.isFinite(item.w)) next.w = number(item.w, 16, 4000);
    if (Number.isFinite(item.h)) next.h = number(item.h, 8, 4000);
    const isPanel = item.type === 'panel';
    if (isPanel !== (within === 'float') && isPanel) continue;
    if (within === 'float') next.place = normalizePlace(item.place);
    if (Object.hasOwn(GRIDS, within)) {
      const cell = normalizeCell(item.cell);
      if (cell) next.cell = cell;
      else if (item.place) next.place = normalizePlace(item.place); // until it has a cell (toCells)
    }
    if (Array.isArray(item.children) || isPanel) next.children = normalizePieces(item.children, seen, budget, { within: isPanel ? 'panel' : 'list', depth: depth + 1 });
    if (!isPanel) out.push(next);
    else if (next.children.length) out.push(normalizePanel(next));
  }
  return out;
}

// ---- Grids -------------------------------------------------------------------------------

export const PANEL_MIN = 32;

// A background: it lies under the pieces and takes no room.
export const isUnder = (item) => item.type === 'box';
export const gridItems = (pieces) => pieces.map((item) => ({ id: item.id, cell: item.cell, under: isUnder(item) }));

const withCells = (pieces, cells) => {
  let changed = false;
  const next = pieces.map((item) => {
    const cell = cells.get(item.id);
    const { x, y, w, h } = item.cell || {};
    if (!cell || (cell.x === x && cell.y === y && cell.w === w && cell.h === h)) return item;
    changed = true;
    return { ...item, cell };
  });
  return changed ? next : pieces;
};

const isAlone = (panel) => panel.children.length === 1;

// A panel around its pieces: no empty rows or columns at its edges, and a
// piece on its own takes all of it. `trim`: it lost a piece.
export function fitPanel(panel, trim = false) {
  const cols = panel.props.cols;
  const rows = panel.props.rows;
  if (isAlone(panel)) {
    const [only] = panel.children;
    const { w, h } = trim && only.cell ? only.cell : { w: cols, h: rows };
    const children = withCells(panel.children, new Map([[only.id, { x: 0, y: 0, w, h }]]));
    if (children === panel.children && w === cols && h === rows) return panel;
    const next = { ...panel, props: { ...panel.props, cols: w, rows: h }, children };
    return trim ? sizedPanel(next, panel) : next;
  }
  const cells = panel.children.map((item) => item.cell);
  const left = trim ? Math.min(...cells.map((cell) => cell.x)) : 0;
  const top = trim ? Math.min(...cells.map((cell) => cell.y)) : 0;
  const right = Math.max(...cells.map((cell) => cell.x + cell.w));
  const bottom = bottomOf(cells);
  const size = { cols: trim ? right - left : Math.max(cols, right), rows: trim ? bottom - top : Math.max(rows, bottom) };
  if (size.cols === cols && size.rows === rows && !left && !top) return panel;
  const moved = new Map(panel.children.map((item) => [item.id, { ...item.cell, x: item.cell.x - left, y: item.cell.y - top }]));
  return sizedPanel({ ...panel, props: { ...panel.props, ...size }, children: withCells(panel.children, moved) }, panel);
}

// The panel's size in pixels, its cells staying as large as they were.
function sizedPanel(panel, before) {
  const inner = GRIDS.panel.pad * 2 - GRIDS.panel.gap;
  return {
    ...panel,
    w: Math.round(((before.w - inner) / before.props.cols) * panel.props.cols + inner),
    h: Math.round(((before.h - inner) / before.props.rows) * panel.props.rows + inner)
  };
}

function normalizePanel(panel) {
  const { pitch, pad, gap } = GRIDS.panel;
  const inner = pad * 2 - gap;
  const across = (size) => Math.max(1, Math.round((size - inner) / pitch));
  const w = Math.round(number(panel.w, PANEL_MIN, 4000, 320));
  const h = Math.round(number(panel.h, PANEL_MIN, 4000, 320));
  const cols = Math.round(number(panel.props.cols, 1, MAX_COLS, Math.min(MAX_COLS, across(w))));
  const rows = Math.round(number(panel.props.rows, 1, MAX_ROWS, across(h)));
  const cells = panel.children.map((item) => item.cell).filter(Boolean);
  const placed = panel.children.map((item) => {
    if (item.cell) return { ...item, cell: normalizeCell(item.cell, cols) };
    const cell = freeCell(cells, 4, 4, cols, rows);
    cells.push(cell);
    const { place, ...rest } = item;
    return { ...rest, cell };
  });
  const children = placed.map(({ w: ownWidth, h: ownHeight, ...item }) => item);
  return fitPanel({ ...panel, w, h, props: { ...panel.props, cols, rows }, children: withCells(children, untangle(gridItems(children))) });
}

// A piece in a panel of its own, w × h pixels large.
export function panelAround(item, { w, h, place }) {
  const { pitch } = GRIDS.panel;
  const { place: old, cell, w: ownWidth, h: ownHeight, ...rest } = item;
  const cols = Math.min(MAX_COLS, Math.max(1, Math.round(w / pitch)));
  const rows = Math.min(MAX_ROWS, Math.max(1, Math.round(h / pitch)));
  return { id: newId(), type: 'panel', props: { cols, rows }, w: Math.max(PANEL_MIN, Math.round(w)), h: Math.max(PANEL_MIN, Math.round(h)), place: normalizePlace(place), children: [{ ...rest, cell: { x: 0, y: 0, w: cols, h: rows } }] };
}

const sizeIn = (item, componentSize) => {
  const [w, h] = (item.type === 'custom' && componentSize?.(item.props.component)) || PIECE_SIZES[item.type] || FALLBACK_SIZE;
  return { w: item.w ?? w, h: item.h ?? h };
};

// Pieces without a cell get the one they lie on (they were placed freely in an
// earlier version), and nothing overlaps.
function toCells(pieces, kind, doc, componentSize) {
  const grid = gridOf(doc, kind);
  const { width: W, height: H } = doc;
  const loose = pieces.filter((item) => !item.cell);
  const boxes = loose.map((item) => {
    const { w, h } = sizeIn(item, componentSize);
    return { id: item.id, under: isUnder(item), box: boxOf(item.place || normalizePlace(null), w, h, W, H) };
  });
  const cells = cellsFromBoxes(boxes, grid, W, H);
  const placed = pieces.map(({ w, h, place, ...item }) => ({ ...item, cell: normalizeCell(item.cell || cells.get(item.id), grid.cols) }));
  return withCells(placed, untangle(gridItems(placed)));
}

function normalizeZones(zones, ids, componentSize) {
  const seen = new Set();
  const budget = { left: MAX_PIECES, files: true };
  const out = {};
  for (const id of ids) {
    const list = isObject(zones) ? zones[id] : null;
    if (id !== 'float') out[id] = normalizePieces(list, seen, budget);
    // Pieces used to float by themselves.
    else out[id] = normalizePieces(list, seen, budget, { within: 'float' }).map((item) => (item.type === 'panel' ? item : panelAround(item, { ...sizeIn(item, componentSize), place: item.place })));
  }
  return out;
}

const DIVIDED = new Set(['divider', 'spacer']);
// Lines between a column's pieces used to be drawn by themselves.
const withLines = (list) => list.flatMap((item, index) => (index && !DIVIDED.has(item.type) && !DIVIDED.has(list[index - 1].type) ? [piece('divider'), item] : [item]));
const floatFromApp = (panel, layout) => {
  const { place } = panel;
  const side = (name) => (layout.columns[name].open && layout.zones[name].length ? layout.columns[name].width : 0);
  const off = { left: side('left'), right: side('right'), center: 0, both: side('left') }[place.h];
  const down = { top: 40, bottom: BOTTOM_ZONES.some((zone) => layout.zones[zone].length) ? 28 : 0, center: 0, both: 40 }[place.v];
  return { ...panel, place: normalizePlace({ ...place, x: place.h === 'center' ? place.x : Math.max(0, place.x - off), y: place.v === 'center' ? place.y : Math.max(0, place.y - down) }) };
};

const normalizeColumn = (column, open) => ({
  open: typeof column?.open === 'boolean' ? column.open : open,
  width: Math.round(number(column?.width, COLUMN_MIN, COLUMN_MAX, COLUMN_DEFAULT))
});

// `version`: the one it was stored by. `componentSize(id)`: [w, h], for
// components that floated.
export function normalizeLayout(value, { version = INTERFACE_VERSION, componentSize = null } = {}) {
  const layout = isObject(value) ? value : {};
  const next = {
    id: idOf(layout.id, 'l'),
    name: text(layout.name, 'Layout'),
    ...(typeof layout.preset === 'string' && PRESETS.some((preset) => preset.id === layout.preset) ? { preset: layout.preset } : {}),
    zones: normalizeZones(layout.zones, SHELL_ZONE_IDS, componentSize),
    columns: { left: normalizeColumn(layout.columns?.left, true), right: normalizeColumn(layout.columns?.right, true) },
    ownBar: layout.ownBar === true,
    note: {
      status: layout.note?.status !== false,
      mentions: layout.note?.mentions !== false,
      handles: layout.note?.handles !== false
    },
    opens: typeof layout.opens === 'string' && layout.opens ? layout.opens.slice(0, 64) : null
  };
  if (version < 2) {
    next.zones = { ...next.zones, left: withLines(next.zones.left), right: withLines(next.zones.right), float: next.zones.float.map((panel) => floatFromApp(panel, next)) };
  }
  return next;
}

function normalizeCanvas(value, kind, prefix, name, width, height, componentSize) {
  const canvas = isObject(value) ? value : {};
  const style = normalizeStyle(canvas.style);
  const size = { width: Math.round(number(canvas.width, 24, 2400, width)), height: Math.round(number(canvas.height, 16, 2400, height)) };
  const list = normalizePieces(isObject(canvas.zones) ? canvas.zones[CANVAS_ZONE] : null, new Set(), { left: MAX_PIECES, files: false }, { within: kind });
  const pieces = toCells(list, kind, size, componentSize);
  return {
    id: idOf(canvas.id, prefix),
    name: text(canvas.name, name),
    icon: text(canvas.icon, '', 24),
    ...size,
    height: heightFor(size.height, kind, pieces),
    ...(style ? { style } : {}),
    zones: { [CANVAS_ZONE]: pieces }
  };
}
// High enough for everything in it.
const heightFor = (height, kind, pieces) => {
  const rows = bottomOf(pieces.map((item) => item.cell));
  return rows > rowsIn(kind, height) ? heightOf(kind, rows) : height;
};
export const normalizeComponent = (value, { componentSize = null } = {}) => normalizeCanvas(value, 'component', 'c', 'Component', 240, 116, componentSize);
export const normalizeWindow = (value, { componentSize = null } = {}) => ({
  ...normalizeCanvas(value, 'window', 'w', 'Window', 720, 504, componentSize),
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
  const read = { version: Number.isFinite(value.version) ? value.version : INTERFACE_VERSION, componentSize: componentSizes(value.components) };
  const layouts = uniqueIds(value.layouts.filter(isObject).map((layout) => normalizeLayout(layout, read)));
  if (!layouts.length) return defaultInterface(legacy);
  const ids = new Set(layouts.map((layout) => layout.id));
  const vaults = {};
  for (const [vault, id] of Object.entries(isObject(value.vaults) ? value.vaults : {})) if (ids.has(id)) vaults[vault] = id;
  return {
    version: INTERFACE_VERSION,
    active: ids.has(value.active) ? value.active : layouts[0].id,
    vaults,
    layouts,
    components: uniqueIds((Array.isArray(value.components) ? value.components : []).filter(isObject).map((item) => normalizeComponent(item, read))),
    windows: uniqueIds((Array.isArray(value.windows) ? value.windows : []).filter(isObject).map((item) => normalizeWindow(item, read)))
  };
}

const componentSizes = (list) => (id) => {
  const found = (Array.isArray(list) ? list : []).find((item) => isObject(item) && item.id === id);
  return found && Number.isFinite(found.width) && Number.isFinite(found.height) ? [found.width, found.height] : null;
};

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

const at = (x, y, w, h, type, props = {}, extra = {}) => piece(type, props, { cell: { x, y, w, h }, ...extra });

export const dashboardWindow = () => ({
  id: 'dashboard',
  name: 'Dashboard',
  icon: 'home',
  width: 960,
  height: heightOf('window', 14),
  onTop: false,
  zones: {
    [CANVAS_ZONE]: [
      at(0, 0, 12, 1, 'text', { text: '{greeting}', as: 'heading' }),
      at(0, 1, 12, 1, 'text', { text: '{weekday}, {date} · {tasks} open tasks' }, { style: { color: 'muted' } }),
      at(0, 2, 6, 8, 'tasks', { title: 'Tasks', source: 'all' }),
      at(0, 10, 6, 4, 'capture', { title: 'Quick capture', target: 'daily' }),
      at(6, 2, 6, 5, 'notes', { title: 'Recent notes', source: 'recent', limit: 6 }),
      at(6, 7, 3, 7, 'calendar', {}),
      at(9, 7, 3, 7, 'timer', {})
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
        right: [piece('calendar'), piece('divider'), piece('tasks', { title: 'Tasks', source: 'all' }), piece('divider'), piece('capture', { target: 'daily' })]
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

// Whether the top bar is a row of its own rather than lying over the tabs: by
// choice, or since something in it needs all of the row.
export const needsBar = (layout) =>
  layout.ownBar || layout.zones.center.length > 0 || [...layout.zones.start, ...layout.zones.end].some((item) => item.props.fill === true);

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
    if (change.props) {
      next.props = { ...item.props, ...change.props };
      // undefined: back to what it does by itself.
      for (const key of Object.keys(next.props)) if (next.props[key] === undefined) delete next.props[key];
    }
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

export function insertPiece(doc, item, { zone, index = Infinity, place = null, cell = null }) {
  const next = { ...item };
  if (place) next.place = normalizePlace(place);
  else delete next.place;
  if (cell) {
    next.cell = normalizeCell(cell);
    // Its size is its cells.
    delete next.w;
    delete next.h;
  } else delete next.cell;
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

// Cells for a grid's pieces: a Map of id → cell.
export function setCells(doc, zone, cells) {
  const stack = inStack(zone);
  if (stack) return mapPieces(doc, (item) => (item.id === stack ? replaced(item, 'children', withCells(item.children, cells)) : item));
  const list = withCells(doc.zones[zone], cells);
  return list === doc.zones[zone] ? doc : { ...doc, zones: { ...doc.zones, [zone]: list } };
}
const replaced = (object, key, value) => (object[key] === value ? object : { ...object, [key]: value });

// After pieces moved out: empty panels go, and those of `lost` close up around
// what's left in them.
export function tidyPanels(doc, lost = []) {
  if (!doc.zones.float) return doc;
  let changed = false;
  const float = [];
  for (const item of doc.zones.float) {
    const next = !item.children.length ? null : fitPanel(item, lost.includes(item.id));
    if (next !== item) changed = true;
    if (next) float.push(next);
  }
  return changed ? { ...doc, zones: { ...doc.zones, float } } : doc;
}

// A grid with more rows (or, a panel, more columns), its cells as large as
// they were. `area`: { w, h }, what a panel floats in: its top left corner
// stays, as long as it fits there.
export function growGrid(doc, kind, zone, { cols, rows, area = null }) {
  const grid = gridIn(doc, kind, zone);
  if (!grid || (rows <= grid.rows && cols <= grid.cols)) return doc;
  if (zone === CANVAS_ZONE) return { ...doc, height: heightOf(kind, rows) };
  return mapPieces(doc, (item) => {
    if (item.id !== inStack(zone)) return item;
    const grown = sizedPanel({ ...item, props: { ...item.props, cols: Math.max(cols, grid.cols), rows: Math.max(rows, grid.rows) } }, item);
    if (!area) return grown;
    const { x, y } = boxOf(item.place, item.w, item.h, area.w, area.h);
    const { w, h } = grown;
    return { ...grown, place: placeOf({ x: Math.max(0, Math.min(x, area.w - w)), y: Math.max(0, Math.min(y, area.h - h)), w, h }, area.w, area.h) };
  });
}

// The grid a zone is: { cols, rows, gap, pad, kind }, or null for a list.
// `kind`: what `doc` is ('layout', 'component' or 'window').
export function gridIn(doc, kind, zone) {
  if (zone === CANVAS_ZONE) return { ...gridOf(doc, kind), kind };
  const holder = inStack(zone) && find(doc, inStack(zone))?.piece;
  return holder?.type === 'panel' ? { ...panelGrid(holder), kind: 'panel' } : null;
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
  if (kind === 'component') {
    const without = mapEverywhere(next, (item) => (usesComponent(id)(item) ? null : item));
    return { ...without, layouts: without.layouts.map((layout) => tidyPanels(layout)) };
  }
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
  const read = { version: Number.isFinite(file.version) ? file.version : 1, componentSize: componentSizes([...(Array.isArray(file.components) ? file.components : []), ...(file.component ? [file.component] : [])]) };
  const take = (type, value) => {
    const doc = normalize[type](value, read);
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
    next = addDoc(next, type, { ...tidyPanels(linked), name: freeName(next, type, doc.name) });
  }
  // A file could describe a component that holds itself.
  for (const component of next.components) {
    if (!ids.component.size || ![...ids.component.values()].includes(component.id)) continue;
    const loops = [...walk(component)].some(({ piece: item }) => item.type === 'custom' && wouldLoop(next, component.id, item.props.component));
    if (loops) return null;
  }
  return { iface: next, kind, id: main.id, code };
}
