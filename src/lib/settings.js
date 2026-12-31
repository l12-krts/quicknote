// App settings (one set for all vaults) and the per-vault workspace (open note,
// expanded folders, recents), stored as JSON in the app's config folder.
import { backend } from './backend.js';
import {
  A_STYLES,
  DEFAULT_MONO_FONT,
  DEFAULT_NOTE_FONT,
  DEFAULT_UI_FONT,
  MONO_FONTS,
  NOTE_FONTS,
  UI_FONTS,
  fontFeatures,
  fontOption,
  monoFontStack,
  noteFontStack,
  uiFontStack
} from './fonts.js';
import { sanitizeOverrides, setShortcutOverrides } from './shortcuts.js';

export const UI_FONT = uiFontStack(DEFAULT_UI_FONT);
export const MONO_FONT = monoFontStack(DEFAULT_MONO_FONT);

export const BLOCK_TRIGGERS = [':', '/'];

export const DEFAULT_SETTINGS = {
  onboarded: false,
  // Appearance
  theme: 'dark',
  accent: null,
  customThemes: [],
  uiFont: DEFAULT_UI_FONT, // an id from lib/fonts.js
  editorFont: DEFAULT_NOTE_FONT,
  monoFont: DEFAULT_MONO_FONT,
  monospaceNotes: false,
  aStyle: 'single', // 'single' (ɑ) or 'double' (a with the curve on top)
  fontSize: 16,
  lineHeight: 1.7,
  readableWidth: true,
  reducedMotion: false,
  // Editor
  livePreview: true,
  spellcheck: false,
  autoPair: true,
  convertPaste: true,
  vimKeys: false,
  vaultIcons: {}, // vault id -> { kind: 'generated' | 'letter' | 'custom', file?, rev? }
  blockTrigger: ':', // the character that opens the block menu: ':' or '/'
  newNoteLocation: 'current', // 'current' folder or 'root'
  shortcuts: {}, // command id -> key spec (or null for none), over lib/shortcuts.js's defaults
  // Layout
  sidebarOpen: true,
  sidebarWidth: 264,
  sort: 'modified' // 'modified' | 'created' | 'title'
};

// Stored settings (any version) → a complete, valid settings object.
export function normalizeSettings(parsed) {
  const saved = parsed?.settings && typeof parsed.settings === 'object' ? parsed.settings : {};
  const settings = { ...DEFAULT_SETTINGS };
  for (const key of Object.keys(DEFAULT_SETTINGS)) {
    if (key in saved && typeof saved[key] === typeof DEFAULT_SETTINGS[key]) settings[key] = saved[key];
    else if (key in saved && DEFAULT_SETTINGS[key] === null) settings[key] = saved[key];
  }
  // Pre-3.1 settings: { theme, reducedMotion, … } with Mulish / JetBrains fonts.
  if (parsed && parsed.version !== 2) {
    settings.uiFont = DEFAULT_UI_FONT;
    settings.editorFont = DEFAULT_NOTE_FONT;
    settings.monospaceNotes = Boolean(saved.useMonospaceNotes);
    settings.onboarded = false;
    if (!['dark', 'light', 'nightsky', 'soulless', 'hacker'].includes(settings.theme)) settings.theme = 'dark';
  }
  // Fonts were free text before: a name on the list is kept, anything else
  // goes back to the default.
  settings.uiFont = fontOption(UI_FONTS, settings.uiFont, DEFAULT_UI_FONT);
  settings.editorFont = fontOption(NOTE_FONTS, settings.editorFont, DEFAULT_NOTE_FONT);
  settings.monoFont = fontOption(MONO_FONTS, settings.monoFont, DEFAULT_MONO_FONT);
  if (!A_STYLES.includes(settings.aStyle)) settings.aStyle = DEFAULT_SETTINGS.aStyle;
  settings.shortcuts = sanitizeOverrides(settings.shortcuts);
  if (!Array.isArray(settings.customThemes)) settings.customThemes = [];
  if (!settings.vaultIcons || typeof settings.vaultIcons !== 'object' || Array.isArray(settings.vaultIcons)) settings.vaultIcons = {};
  if (!BLOCK_TRIGGERS.includes(settings.blockTrigger)) settings.blockTrigger = DEFAULT_SETTINGS.blockTrigger;
  return settings;
}

export async function loadSettings() {
  let settings;
  try {
    const raw = await backend.configRead('settings.json');
    settings = normalizeSettings(raw ? JSON.parse(raw) : null);
  } catch (error) {
    console.error('[Settings] Could not read settings:', error);
    settings = { ...DEFAULT_SETTINGS };
  }
  setShortcutOverrides(settings.shortcuts);
  return settings;
}

let saveTimer = null;
export function saveSettings(settings) {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    backend.configWrite('settings.json', JSON.stringify({ version: 2, settings }, null, 2))
      .catch((error) => console.error('[Settings] Could not save settings:', error));
  }, 250);
}

// ---- Workspace -------------------------------------------------------------------

let workspaceCache = null;

export async function loadWorkspace(vaultId) {
  if (!workspaceCache) {
    try {
      workspaceCache = JSON.parse((await backend.configRead('workspace.json')) || '{}') || {};
    } catch {
      workspaceCache = {};
    }
  }
  return { openNote: null, expanded: [], recent: [], ...(workspaceCache[vaultId] || {}) };
}

let workspaceTimer = null;
export function saveWorkspace(vaultId, workspace) {
  if (!vaultId) return;
  workspaceCache = { ...(workspaceCache || {}), [vaultId]: workspace };
  clearTimeout(workspaceTimer);
  workspaceTimer = setTimeout(() => {
    backend.configWrite('workspace.json', JSON.stringify(workspaceCache))
      .catch((error) => console.error('[Settings] Could not save the workspace:', error));
  }, 400);
}

export function editorFontFor(settings) {
  return noteFontStack(settings);
}

// Only what changed is written: each write to the root's style restyles the
// whole window, so rewriting unchanged values on every settings change made
// Settings feel slow (most of all in WebKitGTK).
const applied = new Map();
function setRootVar(root, name, value) {
  if (applied.get(name) === value && root.style.getPropertyValue(name) === value) return;
  applied.set(name, value);
  root.style.setProperty(name, value);
}
function setRootData(root, key, value) {
  if (root.dataset[key] !== value) root.dataset[key] = value;
}

// What only notes use is written on their pages instead (`.note-column`, one
// for each open note), so changing it restyles the notes and not the window.
const notePages = new Set();
let noteVars = {};
export function styleNotePage(element) {
  notePages.add(element);
  for (const [name, value] of Object.entries(noteVars)) element.style.setProperty(name, value);
  return () => notePages.delete(element);
}
function setNoteVars(vars) {
  const changed = Object.entries(vars).filter(([name, value]) => noteVars[name] !== value);
  noteVars = vars;
  for (const page of notePages) {
    for (const [name, value] of changed) page.style.setProperty(name, value);
  }
}

export function applySettings(settings) {
  const root = document.documentElement;
  setShortcutOverrides(settings.shortcuts);
  setRootVar(root, '--font-ui', uiFontStack(settings.uiFont));
  setRootVar(root, '--font-mono', monoFontStack(settings.monoFont));
  setRootVar(root, '--font-features', fontFeatures(settings.aStyle));
  setNoteVars({
    '--font-editor': editorFontFor(settings),
    '--editor-size': `${settings.fontSize}px`,
    '--editor-leading': String(settings.lineHeight),
    '--editor-width': settings.readableWidth ? '46rem' : '100%'
  });
  setRootData(root, 'motion', settings.reducedMotion ? 'reduced' : 'full');
}
