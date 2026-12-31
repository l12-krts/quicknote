// Themes: ten colors each (the same keys custom theme files use, see
// docs/custom-themes.md; made in the app by ui/ThemeEditor.jsx). Everything else the interface needs (hover, active,
// selection, subtle borders, shadows) is mixed from these in CSS.

import { isDefaultShape, normalizeShape } from './shape.js';

export const THEME_KEYS = ['bg', 'surface', 'surface2', 'text', 'textSoft', 'muted', 'border', 'accent', 'accentSoft', 'danger'];
const REQUIRED = ['bg', 'surface', 'text', 'accent'];

export const BUILTIN_THEMES = {
  dark: {
    name: 'Dark',
    scheme: 'dark',
    bg: '#151517',
    surface: '#1c1c1f',
    surface2: '#27272b',
    text: '#ececef',
    textSoft: '#c9c9cf',
    muted: '#8c8c95',
    border: '#2d2d32',
    accent: '#7c9cff',
    accentSoft: '#a3b8ff',
    danger: '#f87171'
  },
  light: {
    name: 'Light',
    scheme: 'light',
    bg: '#ffffff',
    surface: '#f7f7f8',
    surface2: '#ececef',
    text: '#1c1c1f',
    textSoft: '#3b3b41',
    muted: '#6f6f78',
    border: '#e3e3e7',
    accent: '#3364e0',
    accentSoft: '#4f7cf0',
    danger: '#d92d2d'
  },
  nightsky: {
    name: 'Night sky',
    scheme: 'dark',
    bg: '#111827',
    surface: '#162033',
    surface2: '#1f2b42',
    text: '#dfe8fb',
    textSoft: '#b8c7e6',
    muted: '#8699bd',
    border: '#26334d',
    accent: '#5ea8f5',
    accentSoft: '#8cc1f7',
    danger: '#f7768e'
  },
  soulless: {
    name: 'Soulless',
    scheme: 'dark',
    bg: '#1b2027',
    surface: '#20262e',
    surface2: '#2b333e',
    text: '#dce2ea',
    textSoft: '#c5cdd8',
    muted: '#8d99ab',
    border: '#333c48',
    accent: '#7f9cc2',
    accentSoft: '#9fb5d3',
    danger: '#d08770'
  },
  hacker: {
    name: 'Hacker',
    scheme: 'dark',
    bg: '#030803',
    surface: '#061006',
    surface2: '#0c1c0c',
    text: '#b4ffb4',
    textSoft: '#8af08a',
    muted: '#4fae4f',
    border: '#123412',
    accent: '#39ff14',
    accentSoft: '#7dff63',
    danger: '#ff5f56'
  }
};

export const THEME_CHOICES = [
  { id: 'system', label: 'System' },
  ...Object.entries(BUILTIN_THEMES).map(([id, theme]) => ({ id, label: theme.name }))
];

const COLOR = /^(#[0-9a-f]{3,8}|rgba?\([^)]*\)|hsla?\([^)]*\)|[a-z]+)$/i;

function luminance(hex) {
  const match = String(hex).match(/^#([0-9a-f]{6})/i);
  if (!match) return 0;
  const value = parseInt(match[1], 16);
  const channel = (shift) => {
    const c = ((value >> shift) & 255) / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(16) + 0.7152 * channel(8) + 0.0722 * channel(0);
}

// A theme from a custom theme file's object, or null if it lacks a color.
export function themeFromObject(value, fallbackName = 'Custom') {
  if (!value || typeof value !== 'object') return null;
  const source = value.colors && typeof value.colors === 'object' ? { ...value, ...value.colors } : value;
  if (!REQUIRED.every((key) => typeof source[key] === 'string' && COLOR.test(source[key].trim()))) return null;
  const base = luminance(source.bg) > 0.4 ? BUILTIN_THEMES.light : BUILTIN_THEMES.dark;
  const theme = { name: String(source.name || fallbackName).slice(0, 40), scheme: base.scheme };
  for (const key of THEME_KEYS) {
    const color = typeof source[key] === 'string' ? source[key].trim() : '';
    theme[key] = COLOR.test(color) ? color : null;
  }
  theme.surface2 ||= base === BUILTIN_THEMES.light ? theme.surface : theme.surface;
  theme.textSoft ||= theme.text;
  theme.muted ||= base.muted;
  theme.border ||= base.border;
  theme.accentSoft ||= theme.accent;
  theme.danger ||= base.danger;
  // A file can carry the shape it was made with (corners, density…).
  if (value.shape && typeof value.shape === 'object') theme.shape = normalizeShape(value.shape);
  return theme;
}

// A theme as such a file's text.
export function themeFile(theme, shape = null) {
  const colors = Object.fromEntries(THEME_KEYS.map((key) => [key, theme[key]]));
  return `${JSON.stringify({ name: theme.name, ...colors, ...(shape && !isDefaultShape(shape) ? { shape } : {}) }, null, 2)}\n`;
}

// A custom theme file (.json, or .md with a JSON object, fenced or not).
export function parseThemeFile(text, fileName = 'Custom') {
  const raw = String(text ?? '');
  const candidates = [raw];
  const fence = raw.match(/```(?:json)?\s*\n([\s\S]*?)```/);
  if (fence) candidates.unshift(fence[1]);
  const braces = raw.match(/\{[\s\S]*\}/);
  if (braces) candidates.push(braces[0]);
  for (const candidate of candidates) {
    try {
      const theme = themeFromObject(JSON.parse(candidate), fileName.replace(/\.(json|md)$/i, ''));
      if (theme) return theme;
    } catch {
      // Try the next reading.
    }
  }
  return null;
}

const VAR_NAMES = {
  bg: '--bg',
  surface: '--surface',
  surface2: '--surface-2',
  text: '--text',
  textSoft: '--text-soft',
  muted: '--muted',
  border: '--border',
  accent: '--accent',
  accentSoft: '--accent-soft',
  danger: '--danger'
};

export function resolveTheme(id, customThemes = [], systemDark = true) {
  if (id === 'system') return systemDark ? BUILTIN_THEMES.dark : BUILTIN_THEMES.light;
  if (BUILTIN_THEMES[id]) return BUILTIN_THEMES[id];
  const custom = customThemes.find((theme) => `custom:${theme.name}` === id);
  return custom || BUILTIN_THEMES.dark;
}

// Runs on every settings change, so it writes only what differs: each write
// to the root's style restyles the whole window.
export function applyTheme(theme, accentOverride = null) {
  const root = document.documentElement;
  const values = {};
  for (const [key, name] of Object.entries(VAR_NAMES)) values[name] = theme[key];
  if (accentOverride) {
    values['--accent'] = accentOverride;
    values['--accent-soft'] = accentOverride;
  }
  const changed = Object.entries(values).filter(([name, value]) => root.style.getPropertyValue(name) !== String(value));
  if (!changed.length && root.dataset.scheme === (theme.scheme || 'dark')) return;
  // The colors change in one frame, without each element's own fade.
  root.dataset.theming = '';
  requestAnimationFrame(() => requestAnimationFrame(() => delete root.dataset.theming));
  for (const [name, value] of changed) root.style.setProperty(name, value);
  const scheme = theme.scheme || 'dark';
  if (root.dataset.scheme !== scheme) root.dataset.scheme = scheme;
  if (root.style.colorScheme !== scheme) root.style.colorScheme = scheme;
  // A phone's status bar and browser bars.
  for (const meta of document.querySelectorAll('meta[name="theme-color"]')) meta.content = theme.bg;
}

export const ACCENTS = [
  { id: null, label: 'Theme' },
  { id: '#7c9cff', label: 'Blue' },
  { id: '#a78bfa', label: 'Violet' },
  { id: '#f472b6', label: 'Pink' },
  { id: '#fb923c', label: 'Orange' },
  { id: '#facc15', label: 'Yellow' },
  { id: '#4ade80', label: 'Green' },
  { id: '#2dd4bf', label: 'Teal' }
];
