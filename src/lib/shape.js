// Shape and density: corner radius, spacing, line strength and shadows for
// the whole interface, over any theme (Settings → Appearance, and Customize).
// Theme files can carry one too. Pure, so Node can test it.

export const DEFAULT_SHAPE = { radius: 100, density: 100, lines: 100, shadows: 100 };

// In percent of the standard look: [least, most].
export const SHAPE_LIMITS = { radius: [0, 250], density: [80, 130], lines: [0, 250], shadows: [0, 200] };

export function normalizeShape(shape) {
  const out = { ...DEFAULT_SHAPE };
  if (!shape || typeof shape !== 'object') return out;
  for (const [key, [min, max]] of Object.entries(SHAPE_LIMITS)) {
    if (Number.isFinite(shape[key])) out[key] = Math.round(Math.min(max, Math.max(min, shape[key])));
  }
  return out;
}

export const isDefaultShape = (shape) => Object.entries(DEFAULT_SHAPE).every(([key, value]) => shape[key] === value);

const SPACES = { '--sp-1': 4, '--sp-2': 8, '--sp-3': 12, '--sp-4': 16, '--sp-5': 20, '--sp-6': 24, '--sp-8': 32, '--sp-10': 40, '--sp-12': 48, '--sp-16': 64 };
const RADII = { '--r-sm': 4, '--r-md': 6, '--r-lg': 8, '--r-xl': 12 };
const px = (value) => `${Math.round(value * 2) / 2}px`;

// The CSS variables of a shape (null: the stylesheet's own value).
export function shapeVars(shape) {
  const { radius, density, lines, shadows } = normalizeShape(shape);
  const out = {};
  for (const [name, value] of Object.entries(RADII)) out[name] = radius === 100 ? null : px((value * radius) / 100);
  for (const [name, value] of Object.entries(SPACES)) out[name] = density === 100 ? null : px((value * density) / 100);
  out['--titlebar-h'] = density === 100 ? null : `${Math.round((40 * density) / 100)}px`;
  out['--row-h'] = density === 100 ? null : `${Math.round((28 * density) / 100)}px`;
  // Hairlines are 70% of the border color; past 100% they turn to the text.
  const strength = (70 * lines) / 100;
  out['--line'] = lines === 100 ? null : strength <= 100
    ? `color-mix(in srgb, var(--border) ${Math.round(strength)}%, transparent)`
    : `color-mix(in srgb, var(--border), var(--muted) ${Math.round(Math.min(100, strength - 100))}%)`;
  out['--shadow-strength'] = shadows === 100 ? null : String(shadows / 100);
  return out;
}
