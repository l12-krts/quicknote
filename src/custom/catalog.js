// Every kind of piece: what the library calls it, where it fits, what the
// inspector lets you change. How each one looks is in pieces.jsx.
//
// `fits`: the kinds of zone it goes in. A bar is one row high, a column is
// narrow, 'panel' floats over the notes, 'grid' is a component or window.
// `one`: a layout holds it once. `fill`: takes the rest of a column. `min`:
// its least size on a grid. `popular`: at the top of the library. `parts`: an
// arranging aid rather than a piece. `old`: from earlier versions, no longer
// offered.
//
// What everything can be given: `shows` (icon, text, both, or no header; the
// first is what it does by itself), a look, a size and corners. `icons`:
// 'fixed' when the icon says something. `card`: stands on its own ground.
import { FALLBACK_SIZE, PIECE_SIZES } from '../lib/pieceSizes.js';
import {
  IconBars, IconBox, IconButton, IconCalendar, IconCapture, IconClock, IconCode, IconComponent, IconDivider, IconFolder, IconForward, IconGlobe,
  IconGoal, IconGraph, IconImage, IconInput, IconLink, IconList, IconNote, IconOutline, IconSaved, IconSearch, IconSidebar, IconSpacer, IconStack,
  IconSync, IconTask, IconText, IconTimer, IconValue, IconVault, IconWindow
} from '../ui/icons.js';

const ANYWHERE = ['bar', 'column', 'panel', 'grid'];
const ROOMY = ['column', 'panel', 'grid'];
const SHELL = ['bar', 'column', 'panel'];

const ROOM = [140, 96]; // the least a list needs
const HEADER = ['text', 'both', 'icon', 'none'];
const NO_HEADER = ['none', 'text', 'both', 'icon'];
const SMALL = ['text', 'both', 'icon'];

const TITLE = { key: 'title', label: 'Title', type: 'text', placeholder: 'None' };
const ACTION = { key: 'action', label: 'When clicked', type: 'action' };

export const CATALOG = {
  // ---- Shell
  files: { shows: ['both', 'icon', 'text', 'none'], icons: 'fixed', min: [180, 160], group: 'Shell', label: 'Files', icon: IconFolder, fits: ['column', 'panel'], one: true, fill: true },
  sideToggle: {
    shows: ['icon', 'text', 'both'], group: 'Shell', label: 'Column toggle', icon: IconSidebar, fits: SHELL, props: { side: 'left' },
    fields: [{ key: 'side', label: 'Column', type: 'segmented', options: [{ value: 'left', label: 'Left' }, { value: 'right', label: 'Right' }] }]
  },
  nav: { shows: ['icon', 'text', 'both'], icons: 'fixed', group: 'Shell', label: 'Back and forward', icon: IconForward, fits: SHELL },
  search: { shows: ['both', 'icon', 'text'], look: 'secondary', popular: true, group: 'Shell', label: 'Search', icon: IconSearch, fits: ANYWHERE, fields: [] },
  outline: { card: true, shows: HEADER, min: ROOM, group: 'Shell', label: 'Outline', icon: IconOutline, fits: ROOMY, fill: true, fields: [TITLE], props: { title: 'Outline' } },
  mentions: { card: true, shows: HEADER, min: ROOM, group: 'Shell', label: 'Linked mentions', icon: IconLink, fits: ROOMY, fill: true, fields: [TITLE], props: { title: 'Linked mentions' } },
  vault: { shows: ['both', 'icon', 'text'], group: 'Shell', label: 'Vault', icon: IconVault, fits: SHELL },
  saved: { shows: SMALL, group: 'Shell', label: 'Save state', icon: IconSaved, fits: ANYWHERE },
  sync: { shows: ['icon', 'text', 'both'], icons: 'fixed', group: 'Shell', label: 'Sync state', icon: IconSync, fits: ANYWHERE },

  // ---- Notes
  notes: {
    card: true, shows: HEADER, min: ROOM, popular: true, group: 'Notes', label: 'Note list', icon: IconList, fits: ROOMY, props: { title: 'Recent notes', source: 'recent', limit: 8 },
    fields: [
      TITLE,
      { key: 'source', label: 'Shows', type: 'select', options: [{ value: 'recent', label: 'Last edited' }, { value: 'pinned', label: 'Pinned' }, { value: 'folder', label: 'A folder' }, { value: 'search', label: 'A search' }] },
      { key: 'folder', label: 'Folder', type: 'folder', when: (props) => props.source === 'folder' },
      { key: 'query', label: 'Search for', type: 'text', placeholder: '#tag or words', when: (props) => props.source === 'search' },
      { key: 'limit', label: 'At most', type: 'number', min: 1, max: 100 },
      { key: 'preview', label: 'First words', type: 'switch' }
    ]
  },
  note: {
    card: true, shows: NO_HEADER, min: ROOM, group: 'Notes', label: 'Note', icon: IconNote, fits: ROOMY, fill: true,
    fields: [{ key: 'note', label: 'Note', type: 'note' }, { key: 'hideTitle', label: 'Title', type: 'switch', invert: true }]
  },
  capture: {
    card: true, shows: HEADER, min: [160, 108], popular: true, group: 'Notes', label: 'Quick capture', icon: IconCapture, fits: ROOMY, props: { title: 'Quick capture', target: 'daily' },
    fields: [
      TITLE,
      { key: 'target', label: 'Adds to', type: 'select', options: [{ value: 'daily', label: 'Today’s note' }, { value: 'note', label: 'A note' }, { value: 'new', label: 'A new note' }] },
      { key: 'note', label: 'Note', type: 'note', when: (props) => props.target === 'note' },
      { key: 'as', label: 'As', type: 'segmented', options: [{ value: 'text', label: 'Text' }, { value: 'item', label: 'List' }, { value: 'task', label: 'Task' }], when: (props) => props.target !== 'new' }
    ]
  },

  // ---- Tasks and calendar
  tasks: {
    card: true, shows: HEADER, min: ROOM, popular: true, group: 'Tasks and calendar', label: 'Tasks', icon: IconTask, fits: ROOMY, fill: true, props: { title: 'Tasks', source: 'all' },
    fields: [
      TITLE,
      { key: 'source', label: 'From', type: 'select', options: [{ value: 'all', label: 'All notes' }, { value: 'open', label: 'The open note' }, { value: 'folder', label: 'A folder' }, { value: 'note', label: 'A note' }] },
      { key: 'folder', label: 'Folder', type: 'folder', when: (props) => props.source === 'folder' },
      { key: 'note', label: 'Note', type: 'note', when: (props) => props.source === 'note' },
      { key: 'query', label: 'With the words', type: 'text', placeholder: 'Any' },
      { key: 'done', label: 'Show done tasks', type: 'switch' }
    ]
  },
  calendar: {
    card: true, shows: NO_HEADER, min: [190, 210], popular: true, group: 'Tasks and calendar', label: 'Calendar', icon: IconCalendar, fits: ROOMY,
    fields: [{ key: 'week', label: 'Week starts', type: 'segmented', options: [{ value: '', label: 'Auto' }, { value: '1', label: 'Mon' }, { value: '0', label: 'Sun' }] }]
  },

  // ---- Info and focus
  clock: {
    card: true, shows: NO_HEADER, min: [80, 40], popular: true, group: 'Info and focus', label: 'Clock', icon: IconClock, fits: ANYWHERE,
    fields: [
      { key: 'date', label: 'Date', type: 'switch' },
      { key: 'seconds', label: 'Seconds', type: 'switch' },
      { key: 'hours', label: 'Hours', type: 'segmented', options: [{ value: '', label: 'Auto' }, { value: '24', label: '24' }, { value: '12', label: '12' }] }
    ]
  },
  words: { shows: SMALL, group: 'Info and focus', label: 'Word count', icon: IconText, fits: ANYWHERE, fields: [{ key: 'chars', label: 'Characters too', type: 'switch' }] },
  goal: {
    card: true, shows: NO_HEADER, min: [100, 76], group: 'Info and focus', label: 'Writing goal', icon: IconGoal, fits: ANYWHERE, props: { goal: 500 },
    fields: [{ key: 'goal', label: 'Words', type: 'number', min: 1, max: 1000000 }]
  },
  timer: {
    card: true, shows: NO_HEADER, min: [150, 130], group: 'Info and focus', label: 'Focus timer', icon: IconTimer, fits: ANYWHERE, props: { work: 25, rest: 5 },
    fields: [{ key: 'work', label: 'Focus, minutes', type: 'number', min: 1, max: 240 }, { key: 'rest', label: 'Break, minutes', type: 'number', min: 1, max: 120 }]
  },

  // ---- Charts and web
  chart: {
    card: true, shows: HEADER, min: [160, 120], group: 'Charts and web', label: 'Chart', icon: IconBars, fits: ROOMY, props: { as: 'bars' },
    fields: [
      TITLE,
      { key: 'note', label: 'Note', type: 'note' },
      { key: 'table', label: 'Table', type: 'table' },
      { key: 'labels', label: 'Names from', type: 'column', fallback: 0 },
      { key: 'values', label: 'Numbers from', type: 'column', fallback: null },
      { key: 'as', label: 'As', type: 'segmented', options: [{ value: 'bars', label: 'Bars' }, { value: 'line', label: 'Line' }, { value: 'pie', label: 'Pie' }] }
    ]
  },
  value: {
    card: true, shows: SMALL, min: [64, 40], group: 'Charts and web', label: 'Value from a table', icon: IconValue, fits: ANYWHERE,
    fields: [
      { key: 'title', label: 'Label', type: 'text', placeholder: 'None' },
      { key: 'note', label: 'Note', type: 'note' },
      { key: 'table', label: 'Table', type: 'table' },
      { key: 'cell', label: 'Cell', type: 'text', placeholder: 'B2' }
    ]
  },
  graph: { card: true, shows: NO_HEADER, min: ROOM, sizes: false, group: 'Charts and web', label: 'Graph', icon: IconGraph, fits: ROOMY, fields: [] },
  web: {
    shows: NO_HEADER, min: ROOM, sizes: false, group: 'Charts and web', label: 'Web page', icon: IconGlobe, fits: ROOMY, fill: true,
    fields: [{ key: 'url', label: 'Address', type: 'text', placeholder: 'https://' }]
  },

  // ---- Basic parts
  text: {
    shows: SMALL, popular: true, group: 'Basic parts', label: 'Text', icon: IconText, fits: ANYWHERE, styled: true, props: { text: 'Text' },
    fields: [{ key: 'text', label: 'Text', type: 'template' }, { key: 'as', label: 'As', type: 'segmented', options: [{ value: '', label: 'Text' }, { value: 'heading', label: 'Heading' }] }, ACTION]
  },
  button: {
    shows: ['both', 'icon', 'text'], look: 'secondary', popular: true, group: 'Basic parts', label: 'Button', icon: IconButton, fits: ANYWHERE, styled: true, props: { text: 'New note', icon: 'newNote', action: { do: 'newNote' } },
    fields: [
      { key: 'text', label: 'Label', type: 'template' },
      ACTION
    ]
  },
  input: {
    shows: ['text', 'both'], look: 'secondary', group: 'Basic parts', label: 'Input', icon: IconInput, fits: ANYWHERE, styled: true, props: { does: 'search', placeholder: '' },
    fields: [
      { key: 'does', label: 'On Enter', type: 'select', options: [{ value: 'search', label: 'Search notes' }, { value: 'new', label: 'Create a note' }, { value: 'daily', label: 'Add to today’s note' }, { value: 'note', label: 'Add to a note' }] },
      { key: 'note', label: 'Note', type: 'note', when: (props) => props.does === 'note' },
      { key: 'task', label: 'Add as a task', type: 'switch', when: (props) => props.does === 'note' || props.does === 'daily' },
      { key: 'placeholder', label: 'Hint', type: 'text' }
    ]
  },
  image: {
    looks: false, sizes: false, group: 'Basic parts', label: 'Image', icon: IconImage, fits: ANYWHERE, styled: true, props: { fit: 'cover' },
    fields: [
      { key: 'file', label: 'Image', type: 'image' },
      { key: 'fit', label: 'Fit', type: 'segmented', options: [{ value: 'cover', label: 'Fill' }, { value: 'contain', label: 'Whole' }] },
      ACTION
    ]
  },
  stack: {
    old: true, sizes: false, group: 'Basic parts', label: 'Stack', icon: IconStack, fits: ANYWHERE, styled: true, props: { direction: 'column' },
    fields: [
      { key: 'direction', label: 'Direction', type: 'segmented', options: [{ value: 'column', label: 'Down' }, { value: 'row', label: 'Across' }] },
      { key: 'across', label: 'Line up', type: 'segmented', options: [{ value: '', label: 'Stretch' }, { value: 'start', label: 'Start' }, { value: 'center', label: 'Middle' }, { value: 'end', label: 'End' }] }
    ]
  },
  box: { old: true, looks: false, sizes: false, group: 'Basic parts', label: 'Box', icon: IconBox, fits: ['panel', 'grid'], styled: true, style: { background: 'surface', borderColor: 'border', borderWidth: 1, radius: 10 } },
  divider: { parts: true, looks: false, sizes: false, group: 'Basic parts', label: 'Divider', icon: IconDivider, fits: ANYWHERE },
  spacer: { parts: true, looks: false, sizes: false, group: 'Basic parts', label: 'Space', icon: IconSpacer, fits: ['bar', 'column'], props: { fill: false },
    fields: [{ key: 'fill', label: 'Space', type: 'segmented', options: [{ value: false, label: 'Small' }, { value: true, label: 'Flexible' }] }]
  },
  code: {
    shows: NO_HEADER, sizes: false, min: [48, 32], group: 'Basic parts', label: 'Code', icon: IconCode, fits: ROOMY, props: { html: '', css: '', js: '' },
    fields: [{ key: 'code', label: 'Code', type: 'code' }]
  },

  // A component of the user's (the library lists those by themselves).
  custom: { label: 'Component', icon: IconComponent, fits: ANYWHERE, sizes: false },
  // What floats over the notes, with pieces in it.
  panel: { label: 'Floating panel', icon: IconWindow, fits: ['float'], sizes: false }
};

export const typeOf = (type) => CATALOG[type] || null;

// A stack takes whatever its own place would; pieces inside it lay out like
// a small column or bar.
export function fits(type, kind) {
  const entry = CATALOG[type];
  if (!entry) return false;
  if (kind === 'stack') return type !== 'files' && type !== 'box';
  return entry.fits.includes(kind);
}

// The size of a piece on a grid, when it's new there.
export function sizeOf(piece, component = null) {
  const [w, h] = PIECE_SIZES[piece.type] || FALLBACK_SIZE;
  return { w: piece.w ?? component?.width ?? w, h: piece.h ?? component?.height ?? h };
}

// The least it takes there.
export const leastOf = (piece) => {
  const [w, h] = CATALOG[piece.type]?.min || [24, 24];
  return { w, h };
};

// ---- How it looks -----------------------------------------------------------------------

export const LOOKS = [{ value: 'ghost', label: 'Ghost' }, { value: 'subtle', label: 'Subtle' }, { value: 'secondary', label: 'Secondary' }, { value: 'accent', label: 'Accent' }];
export const SIZES = [{ value: 's', label: 'S' }, { value: 'm', label: 'M' }, { value: 'l', label: 'L' }];
export const CORNERS = [{ value: 'square', label: 'Square' }, { value: 'soft', label: 'Soft' }, { value: 'round', label: 'Round' }];
const isOneOf = (list, value) => list.some((item) => item.value === value);

// `kind`: the zone's. On a grid, pieces stand out from the page; in a bar, a
// column or a panel they're on ground already.
export function lookOf(piece, kind) {
  const { look } = piece.props;
  if (isOneOf(LOOKS, look)) return look;
  const entry = CATALOG[piece.type];
  if (piece.type === 'panel') return 'secondary';
  if (piece.type === 'search' && showOf(piece, kind) === 'icon') return 'ghost';
  return entry?.look || (entry?.card && kind === 'grid' ? 'secondary' : 'ghost');
}

// 'icon', 'text', 'both' or 'none'. A bar has no headers, just the piece.
export function showOf(piece, kind) {
  const entry = CATALOG[piece.type];
  const shows = entry?.shows;
  if (!shows) return 'text';
  const { show, title, icon, text } = piece.props;
  const inBar = kind === 'bar' || kind === 'row';
  if (shows.includes(show) && !(inBar && show === 'none')) return show;
  if (piece.type === 'button') return icon && text ? 'both' : icon ? 'icon' : 'text';
  if (inBar && shows.includes('none')) return 'text';
  if (shows === HEADER && title === '') return 'none';
  return shows[0];
}
