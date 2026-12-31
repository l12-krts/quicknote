// The grid that windows, components and floating panels are arranged on. A
// piece takes whole cells: { x, y, w, h }, counted from the top left. Nothing
// overlaps: a piece put where others are makes them move over. Pure, so Node
// can test it.

// `cols`: across (a panel has its own number), `pitch`: a row's height with
// its gap, `gap` between pieces, `pad` around them.
export const GRIDS = {
  window: { cols: 12, pitch: 44, gap: 12, pad: 16 },
  component: { cols: 12, pitch: 20, gap: 4, pad: 0 },
  panel: { pitch: 40, gap: 8, pad: 8 }
};
export const MAX_COLS = 48;
export const MAX_ROWS = 200;

const clamp = (value, min, max) => Math.min(max, Math.max(min, value));
const whole = (value, fallback) => (Number.isFinite(value) ? Math.round(value) : fallback);

export const heightOf = (kind, rows) => rows * GRIDS[kind].pitch - GRIDS[kind].gap + GRIDS[kind].pad * 2;
export const rowsIn = (kind, height) => {
  const { pitch, gap, pad } = GRIDS[kind];
  return Math.max(1, Math.round((height - pad * 2 + gap) / pitch));
};

// The grid of a window or a component: { cols, rows, gap, pad }.
export function gridOf(doc, kind) {
  const { cols, gap, pad } = GRIDS[kind];
  return { cols, rows: rowsIn(kind, doc.height), gap, pad };
}
// A panel's. With one piece in it, that piece is all of it.
export function panelGrid(panel) {
  const alone = (panel.children?.length || 0) < 2;
  return { cols: panel.props.cols, rows: panel.props.rows, gap: GRIDS.panel.gap, pad: alone ? 0 : GRIDS.panel.pad };
}

// How far apart its cells are when the grid is W × H: { x, y }.
export const pitchOf = ({ cols, rows, gap, pad }, W, H) => ({ x: (W - pad * 2 + gap) / cols, y: (H - pad * 2 + gap) / rows });

export function boxOfCell(cell, grid, W, H) {
  const pitch = pitchOf(grid, W, H);
  return { x: grid.pad + cell.x * pitch.x, y: grid.pad + cell.y * pitch.y, w: cell.w * pitch.x - grid.gap, h: cell.h * pitch.y - grid.gap };
}

export const cellsAcross = (size, pitch, gap) => Math.max(1, Math.round((size + gap) / pitch));

export function normalizeCell(cell, cols = MAX_COLS) {
  if (!cell || typeof cell !== 'object') return null;
  const w = clamp(whole(cell.w, 1), 1, cols);
  return { x: clamp(whole(cell.x, 0), 0, cols - w), y: clamp(whole(cell.y, 0), 0, MAX_ROWS), w, h: clamp(whole(cell.h, 1), 1, MAX_ROWS) };
}

export const overlap = (a, b) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
const hitsAny = (cell, cells) => cells.some((other) => overlap(cell, other));
export const bottomOf = (cells) => cells.reduce((most, cell) => Math.max(most, cell.y + cell.h), 0);

const inOrder = (a, b) => a.cell.y - b.cell.y || a.cell.x - b.cell.x;

// The free place nearest to `cell`, no further than `reach` cells, or null.
function nearestFree(cell, taken, cols, rows, reach) {
  let best = null;
  for (let y = 0; y + cell.h <= rows; y += 1) {
    const down = Math.abs(y - cell.y);
    if (down > reach) continue;
    for (let x = 0; x + cell.w <= cols; x += 1) {
      const far = down + Math.abs(x - cell.x);
      if (far > reach || (best && far >= best.far)) continue;
      const at = { ...cell, x, y };
      if (!hitsAny(at, taken)) best = { at, far };
    }
  }
  return best?.at || null;
}

// Where everything goes when piece `id` takes `cell`: a Map of id → cell.
// `items`: [{ id, cell, under }] as they are without the change (always work
// from those, and pieces return by themselves when the piece moves on).
// What's in the way goes to the nearest free place, often the one just left;
// when there's none close by it moves down, along with what's under it.
// `under`: a background, which takes no room.
export function makeRoom(items, id, cell, { cols, rows }) {
  const result = new Map(items.map((item) => [item.id, item.cell]));
  result.set(id, cell);
  const moving = items.find((item) => item.id === id);
  if (moving?.under) return result;
  const others = items.filter((item) => item.id !== id && !item.under).sort(inOrder);
  const pushed = others.filter((item) => overlap(item.cell, cell));
  const settled = others.filter((item) => !overlap(item.cell, cell));
  const left = [];
  for (const item of pushed) {
    const reach = Math.max(cell.w + item.cell.w, cell.h + item.cell.h);
    const taken = [cell, ...settled.map((other) => result.get(other.id)), ...pushed.filter((other) => other !== item && !left.includes(other) && result.get(other.id) !== other.cell).map((other) => result.get(other.id))];
    const free = nearestFree(item.cell, taken, cols, rows, reach);
    if (free) result.set(item.id, free);
    else left.push(item);
  }
  // Down, and whatever is there with it.
  const down = (item, y) => {
    const at = { ...result.get(item.id), y };
    result.set(item.id, at);
    for (const other of others) if (other !== item && overlap(result.get(other.id), at)) down(other, y + at.h);
  };
  for (const item of left) if (overlap(result.get(item.id), cell)) down(item, cell.y + cell.h);
  return result;
}

// Whatever overlaps is put right, the first pieces keeping their place.
export function untangle(items) {
  const done = [];
  const result = new Map();
  for (const item of [...items].sort(inOrder)) {
    let { cell } = item;
    if (!item.under) {
      while (hitsAny(cell, done)) cell = { ...cell, y: cell.y + 1 };
      done.push(cell);
    }
    result.set(item.id, cell);
  }
  return result;
}

// The first free place for w × h cells, below everything when there's none.
export function freeCell(cells, w, h, cols, rows) {
  const size = { w: Math.min(w, cols), h };
  for (let y = 0; y + h <= rows; y += 1) {
    for (let x = 0; x + size.w <= cols; x += 1) {
      const cell = { x, y, ...size };
      if (!hitsAny(cell, cells)) return cell;
    }
  }
  return { x: 0, y: bottomOf(cells), ...size };
}

// ---- Narrow windows ------------------------------------------------------------------

// How many columns a window of this width shows: fewer once they'd get too
// narrow for what's in them.
export function colsFor(width, designed) {
  const full = GRIDS.window.cols;
  const least = Math.min(46, (designed / full) * 0.62);
  return [full, full / 2].find((cols) => width / cols >= least) || full / 4;
}

// The same pieces in fewer columns, in the order they're read. What's left
// open beside one is filled up.
export function reflow(items, cols) {
  const placed = [];
  let from = 0;
  for (const item of [...items].filter((one) => !one.under).sort(inOrder)) {
    const w = Math.min(cols, item.cell.w);
    let at = null;
    for (let y = from; !at; y += 1) {
      for (let x = 0; x + w <= cols && !at; x += 1) {
        const cell = { x, y, w, h: item.cell.h };
        if (!hitsAny(cell, placed.map((one) => one.cell))) at = cell;
      }
    }
    from = at.y;
    placed.push({ id: item.id, cell: at });
  }
  for (const item of placed) {
    const wider = { ...item.cell, w: cols - item.cell.x };
    if (!placed.some((other) => other !== item && overlap(other.cell, wider))) item.cell = wider;
  }
  return new Map(placed.map((item) => [item.id, item.cell]));
}

// ---- From boxes ------------------------------------------------------------------------

// Pieces placed freely (how windows used to work) → cells.
// `boxes`: [{ id, box, under }] in pixels, `size`: the area's.
export function cellsFromBoxes(boxes, grid, W, H) {
  const pitch = pitchOf(grid, W, H);
  const across = (at, size, step, most) => {
    const start = clamp(Math.round((at - grid.pad) / step), 0, most - 1);
    const end = Math.round((at + size + grid.gap - grid.pad) / step);
    return [start, Math.max(1, end - start)];
  };
  const items = boxes.map(({ id, box, under }) => {
    const [x, w] = across(box.x, box.w, pitch.x, grid.cols);
    const [y, h] = across(box.y, box.h, pitch.y, MAX_ROWS);
    return { id, under, cell: normalizeCell({ x, y, w, h }, grid.cols) };
  });
  // Close neighbors can end up sharing a line: the first gives it up.
  for (const a of items) {
    for (const b of items) {
      if (a === b || a.under || b.under || !overlap(a.cell, b.cell)) continue;
      if (a.cell.x < b.cell.x && a.cell.x + a.cell.w - b.cell.x === 1 && a.cell.w > 1) a.cell = { ...a.cell, w: a.cell.w - 1 };
      else if (a.cell.y < b.cell.y && a.cell.y + a.cell.h - b.cell.y === 1 && a.cell.h > 1) a.cell = { ...a.cell, h: a.cell.h - 1 };
    }
  }
  return untangle(items);
}
