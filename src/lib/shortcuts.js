// Keyboard shortcuts: one list, used to handle keys, to show hints in the
// command palette, menus and tooltips, and for the settings page, where the
// app's own shortcuts can be changed.
//
// A shortcut is written as a spec: modifiers then a key, joined by '-':
// 'Mod-Shift-p', 'Alt-ArrowLeft', 'F2'. `Mod` is ⌘ on a Mac and Ctrl
// elsewhere. Keys that are punctuation are named ('Comma', 'Backslash'…) so
// '-' can stay the separator.
//
// SHORTCUTS holds the bindings in effect: the defaults with the user's
// changes on top (setShortcutOverrides). Code reads it when it needs a
// binding, so a change shows up everywhere on the next render.

const isMac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent || '');
export const MOD = isMac ? '⌘' : 'Ctrl';
const ALT = isMac ? '⌥' : 'Alt';
const SHIFT = isMac ? '⇧' : 'Shift';
const CTRL = isMac ? '⌃' : 'Ctrl';

const MODIFIERS = ['Mod', 'Ctrl', 'Alt', 'Shift'];

// Named keys: spec name → the character `event.key` gives.
const NAMED = {
  Backslash: '\\',
  Comma: ',',
  Period: '.',
  Slash: '/',
  Semicolon: ';',
  Quote: "'",
  Backquote: '`',
  BracketLeft: '[',
  BracketRight: ']',
  Minus: '-',
  Equal: '=',
  Space: ' '
};
const CHAR_NAMES = Object.fromEntries(Object.entries(NAMED).map(([name, char]) => [char, name]));

// How a key is shown.
const LABELS = {
  ArrowLeft: '←',
  ArrowRight: '→',
  ArrowUp: '↑',
  ArrowDown: '↓',
  Escape: 'Esc',
  PageDown: 'PgDn',
  PageUp: 'PgUp',
  Delete: 'Del',
  Backspace: '⌫',
  Enter: '↵',
  Space: 'Space',
  Click: 'Click'
};

// Keys a shortcut can't be made of alone (they're for moving and typing).
const BARE_OK = /^(F\d{1,2}|Insert|Pause|PrintScreen|ScrollLock)$/;

function partLabel(part) {
  if (part === 'Mod') return MOD;
  if (part === 'Ctrl') return CTRL;
  if (part === 'Alt') return ALT;
  if (part === 'Shift') return SHIFT;
  if (part in LABELS) return LABELS[part];
  if (part in NAMED) return NAMED[part];
  return part.length === 1 ? part.toUpperCase() : part;
}

// 'Mod-Shift-p' → ['Ctrl', 'Shift', 'P']; nothing for an unbound command.
export function keyParts(spec) {
  if (!spec) return [];
  return spec.split('-').map(partLabel);
}

export function keyLabel(spec) {
  return keyParts(spec).join(isMac ? '' : '+');
}

// The caps to show for a spec ('Mod-Shift-p') or a label someone already
// made ('Ctrl+Shift+F', '⌘⇧F', 'Del').
export function shortcutParts(value) {
  if (!value) return [];
  const text = String(value);
  if (/[+⌘⌥⇧⌃]/.test(text) && text.length > 1) {
    if (/[⌘⌥⇧⌃]/.test(text)) {
      const mods = text.match(/^[⌘⌥⇧⌃]*/)[0];
      return [...mods, text.slice(mods.length)].filter(Boolean);
    }
    const parts = text.split('+');
    // 'Ctrl++' → ['Ctrl', '+']
    return parts.map((part, index) => (part === '' && index === parts.length - 1 ? '+' : part)).filter(Boolean);
  }
  return keyParts(text);
}

// Modifiers in one order, so equal shortcuts are equal strings.
export function normalizeSpec(spec) {
  if (!spec || typeof spec !== 'string') return null;
  const parts = spec.split('-');
  const key = parts.pop();
  if (!key) return null;
  const mods = new Set(parts);
  for (const mod of mods) if (!MODIFIERS.includes(mod)) return null;
  const normalKey = key.length === 1 ? (CHAR_NAMES[key] || key.toLowerCase()) : key;
  return [...MODIFIERS.filter((mod) => mods.has(mod)), normalKey].join('-');
}

// The spec for a keydown, for recording a shortcut. null while only
// modifiers are held.
export function eventToSpec(event) {
  const { key, code = '' } = event;
  if (!key || ['Control', 'Shift', 'Alt', 'Meta', 'AltGraph', 'OS', 'Super', 'Hyper', 'CapsLock', 'Dead', 'Unidentified', 'Process'].includes(key)) return null;
  let name;
  if (/^Key[A-Z]$/.test(code) && !/^[a-z]$/i.test(key)) name = code.slice(3).toLowerCase(); // Alt/Shift changed the character
  else if (/^Digit\d$/.test(code)) name = code.slice(5);
  else if (/^[a-z]$/i.test(key)) name = key.toLowerCase();
  else if (code in NAMED) name = code;
  else if (key in CHAR_NAMES) name = CHAR_NAMES[key];
  else if (key.length === 1) name = key.toLowerCase();
  else name = key; // F2, ArrowLeft, PageDown, Enter, Tab…
  const mods = [];
  if (isMac ? event.metaKey : event.ctrlKey) mods.push('Mod');
  if (isMac && event.ctrlKey) mods.push('Ctrl');
  if (event.altKey) mods.push('Alt');
  if (event.shiftKey) mods.push('Shift');
  return normalizeSpec([...mods, name].join('-'));
}

// Can this be a shortcut? Returns null if so, else why not.
export function bindingProblem(spec) {
  const normal = normalizeSpec(spec);
  if (!normal) return 'That isn’t a key.';
  const parts = normal.split('-');
  const key = parts.pop();
  const hasCommand = parts.includes('Mod') || parts.includes('Ctrl') || parts.includes('Alt');
  if (!hasCommand && !BARE_OK.test(key)) {
    return `Add ${MOD}${isMac ? ' or ⌥' : ' or Alt'} — on its own, that key is for typing.`;
  }
  if (key === 'Escape') return 'Esc closes things; pick another key.';
  return null;
}

// Does a keydown event match 'Mod-Shift-p'?
export function matches(event, spec) {
  if (!spec) return false;
  const parts = spec.split('-');
  const key = parts.pop();
  const want = new Set(parts);
  const mod = isMac ? event.metaKey : event.ctrlKey;
  if (want.has('Mod') !== mod) return false;
  if (isMac && want.has('Ctrl') !== event.ctrlKey) return false;
  if (want.has('Shift') !== event.shiftKey) return false;
  if (want.has('Alt') !== event.altKey) return false;
  if (!isMac && event.metaKey) return false;
  const wanted = (NAMED[key] ?? key).toLowerCase();
  const pressed = (event.key || '').toLowerCase();
  if (pressed === wanted) return true;
  // Layouts where Shift or Alt changes the key (Shift-/ → ?): compare the code.
  const code = event.code?.replace(/^Key|^Digit/, '').toLowerCase();
  return code === wanted || (key in NAMED && event.code === key);
}

// ---- The app's shortcuts -------------------------------------------------------------

// The commands whose keys can be changed in Settings, in the order shown.
export const COMMANDS = [
  { id: 'palette', label: 'Search notes and commands', group: 'General', key: 'Mod-p' },
  { id: 'commands', label: 'Commands', group: 'General', key: 'Mod-Shift-p' },
  { id: 'newNote', label: 'New note', group: 'General', key: 'Mod-n' },
  { id: 'newFolder', label: 'New folder', group: 'General', key: 'Mod-Shift-n' },
  { id: 'search', label: 'Search in all notes', group: 'General', key: 'Mod-Shift-f' },
  { id: 'toggleSidebar', label: 'Show or hide files', group: 'General', key: 'Mod-Backslash' },
  { id: 'graph', label: 'Graph', group: 'General', key: 'Mod-g' },
  { id: 'outline', label: 'Outline', group: 'General', key: 'Mod-Shift-o' },
  { id: 'settings', label: 'Settings', group: 'General', key: 'Mod-Comma' },
  { id: 'customize', label: 'Customize', group: 'General', key: 'Mod-Shift-Comma' },
  { id: 'newTab', label: 'New note in a new tab', group: 'Tabs And Panels', key: 'Mod-t' },
  { id: 'closeTab', label: 'Close tab', group: 'Tabs And Panels', key: 'Mod-w' },
  { id: 'splitRight', label: 'Split right', group: 'Tabs And Panels', key: 'Mod-Shift-Backslash' },
  { id: 'nextTab', label: 'Next tab', group: 'Tabs And Panels', key: 'Mod-PageDown' },
  { id: 'previousTab', label: 'Previous tab', group: 'Tabs And Panels', key: 'Mod-PageUp' },
  { id: 'back', label: 'Back', group: 'Navigation', key: 'Alt-ArrowLeft' },
  { id: 'forward', label: 'Forward', group: 'Navigation', key: 'Alt-ArrowRight' },
  { id: 'rename', label: 'Rename note', group: 'Navigation', key: 'F2' },
  { id: 'pin', label: 'Pin note', group: 'Navigation', key: 'Mod-Shift-s' },
  // Run by the editor while a note has focus (editor: true).
  { id: 'followLink', label: 'Follow link / toggle task', group: 'Navigation', key: 'Mod-Enter', editor: true },
  { id: 'bold', label: 'Bold', group: 'Formatting', key: 'Mod-b', editor: true },
  { id: 'italic', label: 'Italic', group: 'Formatting', key: 'Mod-i', editor: true },
  { id: 'inlineCode', label: 'Inline code', group: 'Formatting', key: 'Mod-e', editor: true },
  { id: 'strikethrough', label: 'Strikethrough', group: 'Formatting', key: 'Mod-Shift-x', editor: true },
  { id: 'highlight', label: 'Highlight', group: 'Formatting', key: 'Mod-Shift-h', editor: true },
  { id: 'link', label: 'Link', group: 'Formatting', key: 'Mod-k', editor: true },
  { id: 'heading1', label: 'Heading 1', group: 'Formatting', key: 'Mod-Alt-1', editor: true },
  { id: 'heading2', label: 'Heading 2', group: 'Formatting', key: 'Mod-Alt-2', editor: true },
  { id: 'heading3', label: 'Heading 3', group: 'Formatting', key: 'Mod-Alt-3', editor: true },
  { id: 'plainText', label: 'Plain text', group: 'Formatting', key: 'Mod-Alt-0', editor: true }
];

export const DEFAULT_SHORTCUTS = Object.freeze(Object.fromEntries(COMMANDS.map((command) => [command.id, command.key])));

// Fixed keys: standard editing keys, and what the editor does with typing.
export const FIXED_SHORTCUTS = [
  { group: 'Tabs And Panels', label: 'Open a note in a new tab', key: 'Mod-Click' },
  { group: 'Navigation', label: 'Back (or to the sidebar)', key: 'Escape' },
  { group: 'Formatting', label: 'Indent list item', key: 'Tab', editor: true },
  { group: 'Formatting', label: 'Outdent list item', key: 'Shift-Tab', editor: true },
  { group: 'Editing', label: 'Insert a block', key: 'BlockTrigger', editor: true },
  { group: 'Editing', label: 'Link to a note', key: '[[', editor: true },
  { group: 'Editing', label: 'Find in note', key: 'Mod-f', editor: true },
  { group: 'Editing', label: 'Undo', key: 'Mod-z', editor: true },
  { group: 'Editing', label: 'Redo', key: 'Mod-Shift-z', editor: true }
];

export const SHORTCUT_GROUPS = ['General', 'Tabs And Panels', 'Navigation', 'Formatting', 'Editing'];

// Stands for the block menu key, which is a setting (`:` or `/`).
export const BLOCK_TRIGGER_KEY = 'BlockTrigger';

// Keep only changes to known commands that are real keys (or null: no key).
export function sanitizeOverrides(overrides) {
  const out = {};
  if (!overrides || typeof overrides !== 'object' || Array.isArray(overrides)) return out;
  for (const [id, spec] of Object.entries(overrides)) {
    if (!(id in DEFAULT_SHORTCUTS)) continue;
    if (spec === null) out[id] = null;
    else if (typeof spec === 'string' && !bindingProblem(spec)) {
      const normal = normalizeSpec(spec);
      if (normal !== normalizeSpec(DEFAULT_SHORTCUTS[id])) out[id] = normal;
    }
  }
  return out;
}

// The bindings in effect: defaults, then the user's changes.
export function effectiveShortcuts(overrides) {
  const clean = sanitizeOverrides(overrides);
  const out = { ...DEFAULT_SHORTCUTS };
  for (const [id, spec] of Object.entries(clean)) out[id] = spec;
  return out;
}

// Which commands share a key: Map(spec → [ids]) of the ones that do.
export function findConflicts(bindings) {
  const byKey = new Map();
  for (const [id, spec] of Object.entries(bindings)) {
    const normal = normalizeSpec(spec);
    if (!normal) continue;
    if (!byKey.has(normal)) byKey.set(normal, []);
    byKey.get(normal).push(id);
  }
  return new Map([...byKey].filter(([, ids]) => ids.length > 1));
}

// What else a key does: other commands (ids) and editor shortcuts (labels).
export function usesOf(spec, bindings, exceptId = null) {
  const normal = normalizeSpec(spec);
  if (!normal) return { commands: [], editor: [] };
  const commands = Object.entries(bindings)
    .filter(([id, other]) => id !== exceptId && normalizeSpec(other) === normal)
    .map(([id]) => id);
  const editor = FIXED_SHORTCUTS
    .filter((item) => item.editor && [item.key, ...(item.also || [])].some((key) => normalizeSpec(key) === normal))
    .map((item) => item.label);
  return { commands, editor };
}

// The live bindings. Mutated in place so every reader sees changes.
export const SHORTCUTS = { ...DEFAULT_SHORTCUTS, find: 'Mod-f' };

let currentOverrides = {};
export function setShortcutOverrides(overrides) {
  const clean = sanitizeOverrides(overrides);
  if (JSON.stringify(clean) === JSON.stringify(currentOverrides)) return;
  currentOverrides = clean;
  Object.assign(SHORTCUTS, effectiveShortcuts(clean));
}

// Is this key taken by one of the app's commands?
export function isBound(spec) {
  const normal = normalizeSpec(spec);
  return COMMANDS.some((command) => normalizeSpec(SHORTCUTS[command.id]) === normal);
}

export const commandLabel = (id) => COMMANDS.find((command) => command.id === id)?.label || id;
