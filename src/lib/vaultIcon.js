// A vault's icon: generated from its id (the default), its name's first
// letter, or an image kept in the vault's root (see ui/VaultIcon.jsx).
//
// The generated one is quiet on purpose: one to three simple shapes in the
// text color, at a few strengths, on a faint tile. No hues, so it sits with
// any theme. The same id always draws the same icon. Pure, no DOM, so Node
// can test it.

function hash(text) {
  let h = 2166136261;
  for (const char of String(text)) {
    h ^= char.codePointAt(0);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function random(seed) {
  let a = seed || 1;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export const SHAPES = ['circle', 'half', 'quarter', 'triangle', 'square', 'ring'];
// Opacities of the text color, strongest first.
export const TONES = [0.9, 0.55, 0.3];

// Cells of the 20×20 tile: one centered shape, or two/three on a 2×2 grid.
const CELL = 6.5;
const GRID = [[3.5, 3.5], [10, 3.5], [3.5, 10], [10, 10]];

// { shapes: [{ shape, x, y, size, turn, tone }] }, 1–3 shapes.
export function vaultIconSpec(seed) {
  const next = random(hash(seed));
  const pick = (list) => list[Math.floor(next() * list.length)];
  const roll = next();
  const count = roll < 0.3 ? 1 : roll < 0.7 ? 2 : 3;
  if (count === 1) {
    return { shapes: [{ shape: pick(SHAPES), x: 4, y: 4, size: 12, turn: Math.floor(next() * 4), tone: 0 }] };
  }
  const cells = [0, 1, 2, 3];
  // Two shapes sit on a diagonal half the time, side by side otherwise.
  const chosen = [];
  if (count === 2 && next() < 0.5) chosen.push(...(next() < 0.5 ? [0, 3] : [1, 2]));
  while (chosen.length < count) {
    const index = cells.filter((cell) => !chosen.includes(cell))[Math.floor(next() * (4 - chosen.length))];
    chosen.push(index);
  }
  chosen.sort((a, b) => a - b);
  return {
    shapes: chosen.map((cell, i) => ({
      shape: pick(SHAPES),
      x: GRID[cell][0],
      y: GRID[cell][1],
      size: CELL,
      turn: Math.floor(next() * 4),
      tone: i === 0 ? 0 : Math.min(TONES.length - 1, 1 + Math.floor(next() * 2))
    }))
  };
}

// SVG path for a shape in a 0..10 box (scaled to its size when drawn).
export function shapePath(shape) {
  switch (shape) {
    case 'circle':
      return 'M5 0A5 5 0 1 1 4.99 0Z';
    case 'half':
      return 'M0 7.5A5 5 0 0 1 10 7.5Z';
    case 'quarter':
      return 'M0 0H10A10 10 0 0 1 0 10Z';
    case 'triangle':
      return 'M5 0.5L10 9.5H0Z';
    case 'square':
      return 'M1.5 0H8.5A1.5 1.5 0 0 1 10 1.5V8.5A1.5 1.5 0 0 1 8.5 10H1.5A1.5 1.5 0 0 1 0 8.5V1.5A1.5 1.5 0 0 1 1.5 0Z';
    default: // ring
      return 'M5 0A5 5 0 1 1 4.99 0ZM5 3A2 2 0 1 0 5.01 3Z';
  }
}

// The letter for a letter icon: the name's first letter or digit.
export function vaultLetter(name) {
  const match = String(name || '').match(/[\p{L}\p{N}]/u);
  return match ? match[0].toLocaleUpperCase() : '·';
}

// Image files usable as a custom icon.
export const ICON_EXTENSIONS = ['png', 'jpg', 'jpeg', 'webp', 'gif', 'svg', 'ico'];
export const isIconFile = (path) => !path.includes('/') && ICON_EXTENSIONS.includes(path.split('.').pop().toLowerCase());

// A vault's icon choice from settings: { kind: 'generated' | 'letter' | 'custom', file?, rev? }
// (`rev` changes when the image is replaced under the same name).
export function iconChoice(choices, id) {
  const choice = choices?.[id];
  if (choice?.kind === 'letter') return { kind: 'letter' };
  if (choice?.kind === 'custom' && typeof choice.file === 'string' && isIconFile(choice.file)) return { kind: 'custom', file: choice.file, rev: Number(choice.rev) || 0 };
  return { kind: 'generated' };
}
