// Free placement: where a piece sits in a floating layer or a canvas, and how
// it follows when that area changes size. Pure, so Node can test it.
//
// A place is { h, v, x, y, x2, y2 }: `h` says which side the piece keeps its
// distance from ('left', 'right', 'center', or 'both' to stretch), x that
// distance (from the middle for 'center'), x2 the distance to the right when
// it stretches. `v`, y and y2 are the same for top and bottom.

const H = ['left', 'right', 'center', 'both'];
const V = ['top', 'bottom', 'center', 'both'];
const LIMIT = 10000;

const offset = (value) => (Number.isFinite(value) ? Math.round(Math.max(-LIMIT, Math.min(LIMIT, value)) * 100) / 100 : 0);

export function normalizePlace(place) {
  const h = H.includes(place?.h) ? place.h : 'left';
  const v = V.includes(place?.v) ? place.v : 'top';
  return {
    h,
    v,
    x: offset(place?.x),
    y: offset(place?.y),
    ...(h === 'both' ? { x2: offset(place?.x2) } : {}),
    ...(v === 'both' ? { y2: offset(place?.y2) } : {})
  };
}

const START = { left: 'start', top: 'start', right: 'end', bottom: 'end', center: 'center', both: 'both' };

function axisBox(mode, a, b, size, room) {
  if (mode === 'both') return [a, Math.max(8, room - a - b)];
  if (mode === 'end') return [room - a - size, size];
  if (mode === 'center') return [room / 2 + a - size / 2, size];
  return [a, size];
}

// The box a piece of size w × h takes in an area of W × H.
export function boxOf(place, w, h, W, H_) {
  const [x, width] = axisBox(START[place.h], place.x, place.x2 || 0, w, W);
  const [y, height] = axisBox(START[place.v], place.y, place.y2 || 0, h, H_);
  return { x, y, w: width, h: height };
}

function axisPlace(mode, at, size, room) {
  if (mode === 'both') return [at, room - at - size];
  if (mode === 'end') return [room - at - size];
  if (mode === 'center') return [at + size / 2 - room / 2];
  return [at];
}

// Which side a box belongs to: the middle when it's centered, else the nearer
// side; most of the area's width stretches along (when `stretch` is on).
function autoMode(at, size, room, stretch) {
  if (stretch && size >= room * 0.7) return 'both';
  if (Math.abs(at + size / 2 - room / 2) <= room * 0.04) return 'center';
  return at + size / 2 > room / 2 ? 'end' : 'start';
}

// The place for a box in an area of W × H. `pins`: { h, v } chosen by the
// user, else worked out from where the box is.
export function placeOf(box, W, H_, { pins = {}, stretch = false } = {}) {
  const modeH = pins.h ? START[pins.h] : autoMode(box.x, box.w, W, stretch);
  const modeV = pins.v ? START[pins.v] : autoMode(box.y, box.h, H_, stretch);
  const [x, x2] = axisPlace(modeH, box.x, box.w, W);
  const [y, y2] = axisPlace(modeV, box.y, box.h, H_);
  return normalizePlace({
    h: { start: 'left', end: 'right' }[modeH] || modeH,
    v: { start: 'top', end: 'bottom' }[modeV] || modeV,
    x,
    y,
    x2,
    y2
  });
}

// The place as CSS. `w` and `h` may be null: the content's own size.
export function placeStyle(place, w, h) {
  const style = {};
  const shift = [];
  if (place.h === 'right') style.right = place.x;
  else if (place.h === 'center') {
    style.left = `calc(50% + ${place.x}px)`;
    shift.push('-50%');
  } else style.left = place.x;
  if (place.h === 'both') style.right = place.x2 || 0;
  else if (w != null) style.width = w;
  if (!shift.length) shift.push('0');
  if (place.v === 'bottom') style.bottom = place.y;
  else if (place.v === 'center') {
    style.top = `calc(50% + ${place.y}px)`;
    shift.push('-50%');
  } else style.top = place.y;
  if (place.v === 'both') style.bottom = place.y2 || 0;
  else if (h != null) style.height = h;
  // `translate`, so a transform (the glide while dragging) can go on top.
  if (shift.join() !== '0') style.translate = shift.join(' ');
  return style;
}

// ---- Snapping -------------------------------------------------------------------------

const near = (value, lines, reach) => {
  let best = null;
  for (const line of lines) {
    const distance = Math.abs(line - value);
    if (distance <= reach && (!best || distance < best.distance)) best = { line, distance };
  }
  return best;
};

function snapAxis(points, lines, reach) {
  let best = null;
  for (const point of points) {
    const hit = near(point, lines, reach);
    if (hit && (!best || hit.distance < best.distance - 0.01)) best = { shift: hit.line - point, line: hit.line, distance: hit.distance };
  }
  return best;
}

const linesOf = (others, room, margin, x, w) => {
  const lines = [0, room / 2, room];
  if (margin) lines.push(margin, room - margin);
  for (const box of others) lines.push(box[x], box[x] + box[w] / 2, box[x] + box[w]);
  return lines;
};

// Moves a dragged box onto a line it's close to: another piece's edges or
// middle, the area's edges, middle or margin; otherwise onto the grid.
// Returns { x, y, guides: { x: line|null, y: line|null } }.
export function snapMove(box, others, W, H_, { reach = 6, grid = 0, margin = 16 } = {}) {
  const hitX = snapAxis([box.x, box.x + box.w / 2, box.x + box.w], linesOf(others, W, margin, 'x', 'w'), reach);
  const hitY = snapAxis([box.y, box.y + box.h / 2, box.y + box.h], linesOf(others, H_, margin, 'y', 'h'), reach);
  const onGrid = (value) => (grid ? Math.round(value / grid) * grid : Math.round(value));
  return {
    x: hitX ? box.x + hitX.shift : onGrid(box.x),
    y: hitY ? box.y + hitY.shift : onGrid(box.y),
    guides: { x: hitX ? hitX.line : null, y: hitY ? hitY.line : null }
  };
}

// The same for a resize: only the edges being dragged move. `edges`: a string
// of n, s, e, w.
export function snapResize(box, edges, others, W, H_, { reach = 6, grid = 0, margin = 16, min = 16 } = {}) {
  let { x, y, w, h } = box;
  const guides = { x: null, y: null };
  const settle = (value, lines) => {
    const hit = near(value, lines, reach);
    return hit ? [hit.line, hit.line] : [grid ? Math.round(value / grid) * grid : Math.round(value), null];
  };
  const linesX = linesOf(others, W, margin, 'x', 'w');
  const linesY = linesOf(others, H_, margin, 'y', 'h');
  if (edges.includes('e')) {
    const [to, line] = settle(x + w, linesX);
    w = Math.max(min, to - x);
    guides.x = line;
  } else if (edges.includes('w')) {
    const [to, line] = settle(x, linesX);
    const right = x + w;
    x = Math.min(to, right - min);
    w = right - x;
    guides.x = line;
  }
  if (edges.includes('s')) {
    const [to, line] = settle(y + h, linesY);
    h = Math.max(min, to - y);
    guides.y = line;
  } else if (edges.includes('n')) {
    const [to, line] = settle(y, linesY);
    const bottom = y + h;
    y = Math.min(to, bottom - min);
    h = bottom - y;
    guides.y = line;
  }
  return { x, y, w, h, guides };
}

// ---- Lists --------------------------------------------------------------------------------

// Where in a list a dragged piece goes: before the first box whose middle is
// past the pointer. `boxes`: { start, size } along the list, in order,
// without the dragged one.
export function slotFor(boxes, pointer) {
  const index = boxes.findIndex((box) => pointer < box.start + box.size / 2);
  return index === -1 ? boxes.length : index;
}
