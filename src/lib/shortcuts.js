// Keyboard shortcuts: one list, used to handle keys, to show hints in the
// command palette and menus, and for the settings page's reference.

const isMac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);
export const MOD = isMac ? '⌘' : 'Ctrl';
const ALT = isMac ? '⌥' : 'Alt';
const SHIFT = isMac ? '⇧' : 'Shift';

// 'Mod-Shift-p' → ['Ctrl', 'Shift', 'P']
export function keyParts(spec) {
  return spec.split('-').map((part) => {
    if (part === 'Mod') return MOD;
    if (part === 'Alt') return ALT;
    if (part === 'Shift') return SHIFT;
    if (part === 'ArrowLeft') return '←';
    if (part === 'ArrowRight') return '→';
    if (part === 'ArrowUp') return '↑';
    if (part === 'ArrowDown') return '↓';
    if (part === 'Escape') return 'Esc';
    if (part === 'Backslash') return '\\';
    if (part === 'Comma') return ',';
    if (part === 'PageDown') return 'PgDn';
    if (part === 'PageUp') return 'PgUp';
    return part.length === 1 ? part.toUpperCase() : part;
  });
}

export function keyLabel(spec) {
  return keyParts(spec).join(isMac ? '' : '+');
}

// Does a keydown event match 'Mod-Shift-p'?
export function matches(event, spec) {
  const parts = spec.split('-');
  const key = parts.pop();
  const want = new Set(parts);
  const mod = isMac ? event.metaKey : event.ctrlKey;
  if (want.has('Mod') !== mod) return false;
  if (want.has('Shift') !== event.shiftKey) return false;
  if (want.has('Alt') !== event.altKey) return false;
  if (!isMac && event.metaKey) return false;
  const named = { Backslash: '\\', Comma: ',', BracketLeft: '[', BracketRight: ']', Slash: '/' };
  const wanted = (named[key] ?? key).toLowerCase();
  const pressed = event.key.toLowerCase();
  if (pressed === wanted) return true;
  // Layouts where Shift changes the key (Shift-/ → ?): compare the code.
  const code = event.code?.replace(/^Key|^Digit/, '').toLowerCase();
  return code === wanted || (key in named && event.code === key);
}

// The app's own shortcuts (the editor's are in editor/interactions.js; the
// reference in Settings lists both).
export const SHORTCUTS = {
  palette: 'Mod-p',
  commands: 'Mod-Shift-p',
  newNote: 'Mod-n',
  newFolder: 'Mod-Shift-n',
  search: 'Mod-Shift-f',
  toggleSidebar: 'Mod-Backslash',
  graph: 'Mod-g',
  settings: 'Mod-Comma',
  back: 'Alt-ArrowLeft',
  forward: 'Alt-ArrowRight',
  rename: 'F2',
  pin: 'Mod-Shift-s',
  find: 'Mod-f',
  newTab: 'Mod-t',
  closeTab: 'Mod-w',
  splitRight: 'Mod-Shift-Backslash',
  nextTab: 'Mod-PageDown',
  previousTab: 'Mod-PageUp',
  outline: 'Mod-Shift-o'
};

// Stands for the block menu key, which is a setting (`:` or `/`).
export const BLOCK_TRIGGER_KEY = 'BlockTrigger';

export const SHORTCUT_REFERENCE = [
  {
    group: 'General',
    items: [
      ['Search notes and commands', SHORTCUTS.palette],
      ['Commands', SHORTCUTS.commands],
      ['New note', SHORTCUTS.newNote],
      ['New folder', SHORTCUTS.newFolder],
      ['Search in all notes', SHORTCUTS.search],
      ['Show or hide files', SHORTCUTS.toggleSidebar],
      ['Graph', SHORTCUTS.graph],
      ['Outline', SHORTCUTS.outline],
      ['Settings', SHORTCUTS.settings]
    ]
  },
  {
    group: 'Tabs And Panels',
    items: [
      ['New note in a new tab', SHORTCUTS.newTab],
      ['Close tab', SHORTCUTS.closeTab],
      ['Split right', SHORTCUTS.splitRight],
      ['Next tab', SHORTCUTS.nextTab],
      ['Previous tab', SHORTCUTS.previousTab],
      ['Open a note in a new tab', 'Mod-Click']
    ]
  },
  {
    group: 'Navigation',
    items: [
      ['Back', SHORTCUTS.back],
      ['Forward', SHORTCUTS.forward],
      ['Back (or to the sidebar)', 'Escape'],
      ['Follow link / toggle task', 'Mod-Enter'],
      ['Rename note', SHORTCUTS.rename],
      ['Pin note', SHORTCUTS.pin]
    ]
  },
  {
    group: 'Formatting',
    items: [
      ['Bold', 'Mod-b'],
      ['Italic', 'Mod-i'],
      ['Inline code', 'Mod-e'],
      ['Strikethrough', 'Mod-Shift-x'],
      ['Highlight', 'Mod-Shift-h'],
      ['Link', 'Mod-k'],
      ['Heading 1–3', 'Mod-Alt-1'],
      ['Plain text', 'Mod-Alt-0'],
      ['Indent list item', 'Tab'],
      ['Outdent list item', 'Shift-Tab']
    ]
  },
  {
    group: 'Editing',
    items: [
      ['Insert a block', BLOCK_TRIGGER_KEY],
      ['Link to a note', '[['],
      ['Find in note', SHORTCUTS.find],
      ['Undo', 'Mod-z'],
      ['Redo', 'Mod-Shift-z']
    ]
  }
];
