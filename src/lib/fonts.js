// The fonts Settings offers. All are bundled (src/styles/base.css imports
// them), so they work offline and look the same on every computer.

const SANS_FALLBACK = 'system-ui, -apple-system, "Segoe UI", sans-serif';
const MONO_FALLBACK = 'ui-monospace, SFMono-Regular, Consolas, monospace';

export const UI_FONTS = [
  { id: 'allo', label: 'Allo', family: '"Allo"' },
  { id: 'inter', label: 'Inter', family: '"Inter Variable", "Inter"' },
  { id: 'system', label: 'System UI', family: SANS_FALLBACK }
];

// Proportional fonts for notes.
export const NOTE_FONTS = [
  { id: 'allo', label: 'Allo', family: '"Allo"' },
  { id: 'inter', label: 'Inter', family: '"Inter Variable", "Inter"' },
  { id: 'literata', label: 'Literata', family: '"Literata Variable", "Literata", Georgia, serif' }
];

// For "Monospace notes" (and code).
export const MONO_FONTS = [
  { id: 'jetbrains', label: 'JetBrains Mono', family: '"JetBrains Mono Variable", "JetBrains Mono"' },
  { id: 'plex', label: 'IBM Plex Mono', family: '"IBM Plex Mono"' },
  { id: 'commit', label: 'Commit Mono', family: '"Commit Mono"' }
];

export const DEFAULT_UI_FONT = 'allo';
export const DEFAULT_NOTE_FONT = 'allo';
export const DEFAULT_MONO_FONT = 'jetbrains';

// A stored value → one of `list`'s ids. Older versions stored free text (a
// font name, or '' for the default); a name in the list is kept, anything
// else goes back to the default.
export function fontOption(list, value, fallback) {
  const text = typeof value === 'string' ? value.trim().replace(/^["']|["']$/g, '').toLowerCase() : '';
  if (!text) return fallback;
  const found = list.find((font) => font.id === text || font.label.toLowerCase() === text);
  return found ? found.id : fallback;
}

const familyOf = (list, id, fallback) => (list.find((font) => font.id === id) || list.find((font) => font.id === fallback)).family;

export function uiFontStack(id) {
  const family = familyOf(UI_FONTS, id, DEFAULT_UI_FONT);
  return family === SANS_FALLBACK ? SANS_FALLBACK : `${family}, ${SANS_FALLBACK}`;
}

export function monoFontStack(id) {
  return `${familyOf(MONO_FONTS, id, DEFAULT_MONO_FONT)}, ${MONO_FALLBACK}`;
}

export function noteFontStack({ editorFont, monoFont, monospaceNotes }) {
  if (monospaceNotes) return monoFontStack(monoFont);
  return `${familyOf(NOTE_FONTS, editorFont, DEFAULT_NOTE_FONT)}, "Allo", ${SANS_FALLBACK}`;
}

// Allo draws `a` with its top curve by default; its ss01 feature gives the
// single-storey ɑ (cv11 does the same in Inter builds that have it). The
// bundled Inter, Literata, JetBrains Mono and Plex have neither feature.
export const A_STYLES = ['single', 'double'];
export function fontFeatures(aStyle) {
  return aStyle === 'double' ? 'normal' : '"ss01", "cv11"';
}
