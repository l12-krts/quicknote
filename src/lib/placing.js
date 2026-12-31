// Where a panel floats over the notes, and how it follows when that area
// changes size. Pure, so Node can test it.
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

// ---- The grid under it -------------------------------------------------------------------

// Panels move in steps, `pad` away from the area's edges. The steps stretch a
// little, so that they end exactly at both edges.
export const FLOAT = { step: 24, pad: 16 };
const roomIn = (size) => Math.max(FLOAT.step, size - FLOAT.pad * 2);
export const floatStep = (size) => roomIn(size) / Math.max(1, Math.round(roomIn(size) / FLOAT.step));

const onStep = (value, room) => FLOAT.pad + Math.round((value - FLOAT.pad) / floatStep(room)) * floatStep(room);

// A moved panel: by the nearer one of its two edges, and always in the area.
function settleMove(at, size, room) {
  const start = onStep(at, room);
  const end = onStep(at + size, room) - size;
  const best = Math.abs(end - at) < Math.abs(start - at) - 0.01 ? end : start;
  return Math.max(FLOAT.pad, Math.min(room - FLOAT.pad - size, best));
}
export function snapFloat(box, W, H_) {
  return { ...box, x: settleMove(box.x, box.w, W), y: settleMove(box.y, box.h, H_) };
}

// One that's resized: only the edges being dragged move. `edges`: a string of
// n, s, e, w; `least`: { w, h }.
export function snapFloatSize(box, edges, W, H_, least) {
  const axis = (at, size, room, first, second, min) => {
    if (edges.includes(second)) return [at, Math.max(min, Math.min(room - FLOAT.pad, onStep(at + size, room)) - at)];
    if (!edges.includes(first)) return [at, size];
    const end = at + size;
    const start = Math.min(end - min, Math.max(FLOAT.pad, onStep(at, room)));
    return [start, end - start];
  };
  const [x, w] = axis(box.x, box.w, W, 'w', 'e', least.w);
  const [y, h] = axis(box.y, box.h, H_, 'n', 's', least.h);
  return { x, y, w, h };
}

// ---- Lists --------------------------------------------------------------------------------

// Where in a list a dragged piece goes: before the first box whose middle is
// past the pointer. `boxes`: { start, size } along the list, in order,
// without the dragged one.
export function slotFor(boxes, pointer) {
  const index = boxes.findIndex((box) => pointer < box.start + box.size / 2);
  return index === -1 ? boxes.length : index;
}
