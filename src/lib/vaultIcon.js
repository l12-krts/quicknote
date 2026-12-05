// A vault's default icon: a small abstract composition made from its id, so
// each vault is recognisable at a glance without picking an image. A 2×2
// grid of tiles, each a flat color with one geometric shape (quarter circle,
// half circle, triangle, dot or band) in one of four turns, from a palette
// of three related colors. The same id always draws the same icon. Pure, no
// DOM, so Node can test it.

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

const SHAPES = ['quarter', 'half', 'triangle', 'dot', 'band'];

// Palettes: a hue and how its companions sit around it.
function paletteFor(next) {
  const hue = Math.floor(next() * 360);
  const scheme = Math.floor(next() * 3);
  const shift = [32, 150, 200][scheme];
  return [
    `hsl(${hue} 52% 55%)`,
    `hsl(${(hue + shift) % 360} 58% 74%)`,
    `hsl(${(hue + 345) % 360} 38% 24%)`
  ];
}

// { colors: [a, b, c], tiles: [{ x, y, bg, fg, shape, turn }] } on a 2×2 grid.
export function vaultIconSpec(seed) {
  const next = random(hash(seed));
  const colors = paletteFor(next);
  const tiles = [];
  for (let i = 0; i < 4; i += 1) {
    const bg = Math.floor(next() * 3);
    let fg = Math.floor(next() * 3);
    if (fg === bg) fg = (bg + 1 + Math.floor(next() * 2)) % 3;
    tiles.push({
      x: i % 2,
      y: Math.floor(i / 2),
      bg,
      fg,
      shape: SHAPES[Math.floor(next() * SHAPES.length)],
      turn: Math.floor(next() * 4)
    });
  }
  return { colors, tiles };
}

// SVG path (in a 0..10 tile) for a shape.
export function shapePath(shape) {
  switch (shape) {
    case 'quarter':
      return 'M0 0H10A10 10 0 0 1 0 10Z';
    case 'half':
      return 'M0 10A5 5 0 0 1 10 10Z';
    case 'triangle':
      return 'M0 0L10 10H0Z';
    case 'dot':
      return 'M5 1.5A3.5 3.5 0 1 1 4.99 1.5Z';
    default:
      return 'M0 3.5H10V6.5H0Z';
  }
}
