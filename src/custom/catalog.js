// Every kind of piece: what the library calls it, where it fits, what the
// inspector lets you change. How each one looks is in pieces.jsx.
//
// `fits`: the kinds of zone it goes in. A bar is one row high, a column is
// narrow, 'free' floats over the notes, 'canvas' is a component or window.
// `one`: a layout holds it once. `fill`: takes the rest of a column. `w`/`h`:
// its size when placed freely. `styled`: has a look of its own (only what
// the user builds does; the rest follows the theme).
import {
  IconBars, IconBox, IconButton, IconCalendar, IconCapture, IconClock, IconCode, IconComponent, IconDivider, IconFolder, IconForward, IconGlobe,
  IconGoal, IconGraph, IconImage, IconInput, IconLink, IconList, IconNote, IconOutline, IconSaved, IconSearch, IconSidebar, IconSpacer, IconStack,
  IconSync, IconTask, IconText, IconTimer, IconValue, IconVault
} from '../ui/icons.js';

const ANYWHERE = ['bar', 'column', 'free', 'canvas'];
const ROOMY = ['column', 'free', 'canvas'];
const SHELL = ['bar', 'column', 'free'];

const TITLE = { key: 'title', label: 'Title', type: 'text', placeholder: 'None' };
const CARD = { key: 'plain', label: 'Card', type: 'switch', invert: true, info: 'A background and border around it', when: (props, kind) => kind === 'free' || kind === 'canvas' };
const ACTION = { key: 'action', label: 'When clicked', type: 'action' };

export const GROUPS = ['Shell', 'Notes', 'Tasks and calendar', 'Info and focus', 'Charts and web', 'Basic parts'];

export const CATALOG = {
  // ---- Shell
  files: { group: 'Shell', label: 'Files', icon: IconFolder, fits: ['column', 'free'], one: true, fill: true, w: 260, h: 420 },
  sideToggle: {
    group: 'Shell', label: 'Column toggle', icon: IconSidebar, fits: SHELL, props: { side: 'left' },
    fields: [{ key: 'side', label: 'Column', type: 'segmented', options: [{ value: 'left', label: 'Left' }, { value: 'right', label: 'Right' }] }]
  },
  nav: { group: 'Shell', label: 'Back and forward', icon: IconForward, fits: SHELL },
  search: { group: 'Shell', label: 'Search', icon: IconSearch, fits: ANYWHERE, w: 220, h: 28, fields: [{ key: 'icon', label: 'Only an icon', type: 'switch' }] },
  outline: { group: 'Shell', label: 'Outline', icon: IconOutline, fits: ROOMY, fill: true, w: 240, h: 320, fields: [TITLE, CARD], props: { title: 'Outline' } },
  mentions: { group: 'Shell', label: 'Linked mentions', icon: IconLink, fits: ROOMY, fill: true, w: 260, h: 320, fields: [TITLE, CARD], props: { title: 'Linked mentions' } },
  vault: { group: 'Shell', label: 'Vault', icon: IconVault, fits: SHELL, w: 180, h: 32 },
  saved: { group: 'Shell', label: 'Save state', icon: IconSaved, fits: ANYWHERE },
  sync: { group: 'Shell', label: 'Sync state', icon: IconSync, fits: ANYWHERE },

  // ---- Notes
  notes: {
    group: 'Notes', label: 'Note list', icon: IconList, fits: ROOMY, w: 280, h: 260, props: { title: 'Recent notes', source: 'recent', limit: 8 },
    fields: [
      TITLE,
      { key: 'source', label: 'Shows', type: 'select', options: [{ value: 'recent', label: 'Last edited' }, { value: 'pinned', label: 'Pinned' }, { value: 'folder', label: 'A folder' }, { value: 'search', label: 'A search' }] },
      { key: 'folder', label: 'Folder', type: 'folder', when: (props) => props.source === 'folder' },
      { key: 'query', label: 'Search for', type: 'text', placeholder: '#tag or words', when: (props) => props.source === 'search' },
      { key: 'limit', label: 'At most', type: 'number', min: 1, max: 100 },
      { key: 'preview', label: 'First words', type: 'switch' },
      CARD
    ]
  },
  note: {
    group: 'Notes', label: 'Note', icon: IconNote, fits: ROOMY, fill: true, w: 360, h: 320,
    fields: [{ key: 'note', label: 'Note', type: 'note' }, { key: 'hideTitle', label: 'Title', type: 'switch', invert: true }, CARD]
  },
  capture: {
    group: 'Notes', label: 'Quick capture', icon: IconCapture, fits: ROOMY, w: 320, h: 130, props: { title: 'Quick capture', target: 'daily' },
    fields: [
      TITLE,
      { key: 'target', label: 'Adds to', type: 'select', options: [{ value: 'daily', label: 'Today’s note' }, { value: 'note', label: 'A note' }, { value: 'new', label: 'A new note' }] },
      { key: 'note', label: 'Note', type: 'note', when: (props) => props.target === 'note' },
      { key: 'as', label: 'As', type: 'segmented', options: [{ value: 'text', label: 'Text' }, { value: 'item', label: 'List' }, { value: 'task', label: 'Task' }], when: (props) => props.target !== 'new' },
      CARD
    ]
  },

  // ---- Tasks and calendar
  tasks: {
    group: 'Tasks and calendar', label: 'Tasks', icon: IconTask, fits: ROOMY, fill: true, w: 320, h: 320, props: { title: 'Tasks', source: 'all' },
    fields: [
      TITLE,
      { key: 'source', label: 'From', type: 'select', options: [{ value: 'all', label: 'All notes' }, { value: 'open', label: 'The open note' }, { value: 'folder', label: 'A folder' }, { value: 'note', label: 'A note' }] },
      { key: 'folder', label: 'Folder', type: 'folder', when: (props) => props.source === 'folder' },
      { key: 'note', label: 'Note', type: 'note', when: (props) => props.source === 'note' },
      { key: 'query', label: 'With the words', type: 'text', placeholder: 'Any' },
      { key: 'done', label: 'Show done tasks', type: 'switch' },
      CARD
    ]
  },
  calendar: {
    group: 'Tasks and calendar', label: 'Calendar', icon: IconCalendar, fits: ROOMY, w: 252, h: 272,
    fields: [{ key: 'week', label: 'Week starts', type: 'segmented', options: [{ value: '', label: 'Auto' }, { value: '1', label: 'Mon' }, { value: '0', label: 'Sun' }] }, CARD]
  },

  // ---- Info and focus
  clock: {
    group: 'Info and focus', label: 'Clock', icon: IconClock, fits: ANYWHERE, w: 220, h: 96,
    fields: [
      { key: 'date', label: 'Date', type: 'switch' },
      { key: 'seconds', label: 'Seconds', type: 'switch' },
      { key: 'hours', label: 'Hours', type: 'segmented', options: [{ value: '', label: 'Auto' }, { value: '24', label: '24' }, { value: '12', label: '12' }] },
      CARD
    ]
  },
  words: { group: 'Info and focus', label: 'Word count', icon: IconText, fits: ANYWHERE, w: 160, h: 28, fields: [{ key: 'chars', label: 'Characters too', type: 'switch' }] },
  goal: {
    group: 'Info and focus', label: 'Writing goal', icon: IconGoal, fits: ANYWHERE, w: 200, h: 96, props: { goal: 500 },
    fields: [{ key: 'goal', label: 'Words', type: 'number', min: 1, max: 1000000 }, CARD]
  },
  timer: {
    group: 'Info and focus', label: 'Focus timer', icon: IconTimer, fits: ANYWHERE, w: 220, h: 150, props: { work: 25, rest: 5 },
    fields: [{ key: 'work', label: 'Focus, minutes', type: 'number', min: 1, max: 240 }, { key: 'rest', label: 'Break, minutes', type: 'number', min: 1, max: 120 }, CARD]
  },

  // ---- Charts and web
  chart: {
    group: 'Charts and web', label: 'Chart', icon: IconBars, fits: ROOMY, w: 340, h: 240, props: { as: 'bars' },
    fields: [
      TITLE,
      { key: 'note', label: 'Note', type: 'note' },
      { key: 'table', label: 'Table', type: 'table' },
      { key: 'labels', label: 'Names from', type: 'column', fallback: 0 },
      { key: 'values', label: 'Numbers from', type: 'column', fallback: null },
      { key: 'as', label: 'As', type: 'segmented', options: [{ value: 'bars', label: 'Bars' }, { value: 'line', label: 'Line' }, { value: 'pie', label: 'Pie' }] },
      CARD
    ]
  },
  value: {
    group: 'Charts and web', label: 'Value from a table', icon: IconValue, fits: ANYWHERE, w: 160, h: 88,
    fields: [
      { key: 'title', label: 'Label', type: 'text', placeholder: 'None' },
      { key: 'note', label: 'Note', type: 'note' },
      { key: 'table', label: 'Table', type: 'table' },
      { key: 'cell', label: 'Cell', type: 'text', placeholder: 'B2' },
      CARD
    ]
  },
  graph: { group: 'Charts and web', label: 'Graph', icon: IconGraph, fits: ROOMY, w: 420, h: 320, fields: [CARD] },
  web: {
    group: 'Charts and web', label: 'Web page', icon: IconGlobe, fits: ROOMY, fill: true, w: 420, h: 320,
    fields: [{ key: 'url', label: 'Address', type: 'text', placeholder: 'https://' }]
  },

  // ---- Basic parts
  text: {
    group: 'Basic parts', label: 'Text', icon: IconText, fits: ANYWHERE, styled: true, w: 200, h: 28, props: { text: 'Text' },
    fields: [{ key: 'text', label: 'Text', type: 'template' }, ACTION]
  },
  button: {
    group: 'Basic parts', label: 'Button', icon: IconButton, fits: ANYWHERE, styled: true, w: 132, h: 32, props: { text: 'New note', icon: 'newNote', look: 'normal', action: { do: 'newNote' } },
    fields: [
      { key: 'text', label: 'Label', type: 'template' },
      { key: 'icon', label: 'Icon', type: 'icon' },
      { key: 'look', label: 'Look', type: 'segmented', options: [{ value: 'normal', label: 'Normal' }, { value: 'primary', label: 'Accent' }, { value: 'ghost', label: 'Quiet' }] },
      ACTION
    ]
  },
  input: {
    group: 'Basic parts', label: 'Input', icon: IconInput, fits: ANYWHERE, styled: true, w: 240, h: 32, props: { does: 'search', placeholder: '' },
    fields: [
      { key: 'does', label: 'On Enter', type: 'select', options: [{ value: 'search', label: 'Search notes' }, { value: 'new', label: 'Create a note' }, { value: 'daily', label: 'Add to today’s note' }, { value: 'note', label: 'Add to a note' }] },
      { key: 'note', label: 'Note', type: 'note', when: (props) => props.does === 'note' },
      { key: 'task', label: 'Add as a task', type: 'switch', when: (props) => props.does === 'note' || props.does === 'daily' },
      { key: 'placeholder', label: 'Hint', type: 'text' }
    ]
  },
  image: {
    group: 'Basic parts', label: 'Image', icon: IconImage, fits: ANYWHERE, styled: true, w: 200, h: 140, props: { fit: 'cover' },
    fields: [
      { key: 'file', label: 'Image', type: 'image' },
      { key: 'fit', label: 'Fit', type: 'segmented', options: [{ value: 'cover', label: 'Fill' }, { value: 'contain', label: 'Whole' }] },
      ACTION
    ]
  },
  stack: {
    group: 'Basic parts', label: 'Stack', icon: IconStack, fits: ANYWHERE, styled: true, w: 240, h: 120, props: { direction: 'column' },
    fields: [
      { key: 'direction', label: 'Direction', type: 'segmented', options: [{ value: 'column', label: 'Down' }, { value: 'row', label: 'Across' }] },
      { key: 'across', label: 'Line up', type: 'segmented', options: [{ value: '', label: 'Stretch' }, { value: 'start', label: 'Start' }, { value: 'center', label: 'Middle' }, { value: 'end', label: 'End' }] }
    ]
  },
  box: { group: 'Basic parts', label: 'Box', icon: IconBox, fits: ['free', 'canvas'], styled: true, w: 240, h: 160, style: { background: 'surface', borderColor: 'border', borderWidth: 1, radius: 10 } },
  divider: { group: 'Basic parts', label: 'Divider', icon: IconDivider, fits: ANYWHERE, w: 200, h: 9 },
  spacer: { group: 'Basic parts', label: 'Space', icon: IconSpacer, fits: ['bar', 'column'], fields: [] },
  code: {
    group: 'Basic parts', label: 'Code', icon: IconCode, fits: ROOMY, w: 280, h: 180, props: { html: '', css: '', js: '' },
    fields: [{ key: 'code', label: 'Code', type: 'code' }]
  },

  // A component of the user's (the library lists those by themselves).
  custom: { label: 'Component', icon: IconComponent, fits: ANYWHERE }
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

// The size of a piece placed freely, when it has none of its own.
export function sizeOf(piece, component = null) {
  const entry = CATALOG[piece.type];
  return { w: piece.w ?? component?.width ?? entry?.w ?? 160, h: piece.h ?? component?.height ?? entry?.h ?? 32 };
}

