// App settings (one set for all vaults) and the per-vault workspace (open note,
// expanded folders, recents), stored as JSON in the app's config folder.
import { backend } from './backend.js';

export const UI_FONT = '"Allo", system-ui, -apple-system, "Segoe UI", sans-serif';
export const MONO_FONT = '"JetBrains Mono Variable", "JetBrains Mono", ui-monospace, SFMono-Regular, Consolas, monospace';

export const BLOCK_TRIGGERS = [':', '/'];

export const DEFAULT_SETTINGS = {
  onboarded: false,
  // Appearance
  theme: 'dark',
  accent: null,
  customThemes: [],
  uiFont: '',
  editorFont: '',
  monospaceNotes: false,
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
  // Layout
  sidebarOpen: true,
  sidebarWidth: 264,
  sort: 'modified' // 'modified' | 'created' | 'title'
};

export async function loadSettings() {
  try {
    const raw = await backend.configRead('settings.json');
    const parsed = raw ? JSON.parse(raw) : null;
    const saved = parsed?.settings && typeof parsed.settings === 'object' ? parsed.settings : {};
    const settings = { ...DEFAULT_SETTINGS };
    for (const key of Object.keys(DEFAULT_SETTINGS)) {
      if (key in saved && typeof saved[key] === typeof DEFAULT_SETTINGS[key]) settings[key] = saved[key];
      else if (key in saved && DEFAULT_SETTINGS[key] === null) settings[key] = saved[key];
    }
    // Pre-3.1 settings: { theme, reducedMotion, … } with Mulish / JetBrains fonts.
    if (parsed && parsed.version !== 2) {
      settings.uiFont = '';
      settings.editorFont = '';
      settings.monospaceNotes = Boolean(saved.useMonospaceNotes);
      settings.onboarded = false;
      if (!['dark', 'light', 'nightsky', 'soulless', 'hacker'].includes(settings.theme)) settings.theme = 'dark';
    }
    if (!Array.isArray(settings.customThemes)) settings.customThemes = [];
    if (!settings.vaultIcons || typeof settings.vaultIcons !== 'object' || Array.isArray(settings.vaultIcons)) settings.vaultIcons = {};
    if (!BLOCK_TRIGGERS.includes(settings.blockTrigger)) settings.blockTrigger = DEFAULT_SETTINGS.blockTrigger;
    return settings;
  } catch (error) {
    console.error('[Settings] Could not read settings:', error);
    return { ...DEFAULT_SETTINGS };
  }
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
  if (settings.monospaceNotes) return MONO_FONT;
  return settings.editorFont?.trim() ? `${settings.editorFont.trim()}, ${UI_FONT}` : UI_FONT;
}

export function applySettings(settings) {
  const root = document.documentElement;
  root.style.setProperty('--font-ui', settings.uiFont?.trim() ? `${settings.uiFont.trim()}, ${UI_FONT}` : UI_FONT);
  root.style.setProperty('--font-editor', editorFontFor(settings));
  root.style.setProperty('--editor-size', `${settings.fontSize}px`);
  root.style.setProperty('--editor-leading', String(settings.lineHeight));
  root.style.setProperty('--editor-width', settings.readableWidth ? '46rem' : '100%');
  root.dataset.motion = settings.reducedMotion ? 'reduced' : 'full';
}
