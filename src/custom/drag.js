// Dragging a piece in Customize mode. While the button is down the piece is
// the pointer: a copy of it (the ghost) sits exactly under it, and the page
// shows, live, what the layout would be if it were let go. Only then a spring
// takes the ghost the rest of the way, from the speed it had; pressing again
// at any time just carries on from there.
import { placeOf, snapMove } from '../lib/placing.js';
import { find, piecesIn, removePiece, SHELL_ZONES } from '../lib/interface.js';
import { createSpring, SNAPPY, SOFT } from '../lib/spring.js';
import { fits } from './catalog.js';
import { dropped, indexIn, shellZoneAt, stackAt } from './drop.js';
import { screenRect } from './stage.js';

export const GRID = 8;
const LIST_W = 220; // the ghost's size over a list, at most
const LIST_H = 140;
const MAX_STACKS = 6;

const isStack = (zone) => zone.startsWith('in:');
export const isFree = (zone) => zone === 'float' || zone === 'canvas';
const kindOf = (zone) => (isStack(zone) ? 'stack' : zone === 'canvas' ? 'canvas' : SHELL_ZONES.find((item) => item.id === zone)?.kind);
const stacksIn = (piece) => (piece.children ? 1 + Math.max(0, ...piece.children.map(stacksIn)) : 0);

export function accepts(doc, zone, piece) {
  if (!fits(piece.type, kindOf(zone))) return false;
  if (!isStack(zone) || !piece.children) return true;
  const outer = find(doc, zone.slice(3));
  return Boolean(outer) && outer.parents.length + 1 + stacksIn(piece) <= MAX_STACKS;
}

// ---- The ghost ------------------------------------------------------------------------

// A picture of a piece: its elements again, without what can't be copied.
export function pictureOf(el) {
  const copy = el.cloneNode(true);
  const canvases = el.querySelectorAll('canvas');
  copy.querySelectorAll('canvas').forEach((canvas, index) => {
    try {
      canvas.getContext('2d')?.drawImage(canvases[index], 0, 0);
    } catch {
      // An empty one will do.
    }
  });
  for (const frame of copy.querySelectorAll('iframe')) frame.replaceWith(Object.assign(document.createElement('div'), { className: 'ghost-frame' }));
  for (const node of [copy, ...copy.querySelectorAll('[data-piece], [data-zone], [id]')]) {
    node.removeAttribute('id');
    delete node.dataset.piece;
    delete node.dataset.zone;
  }
  Object.assign(copy.style, { position: 'relative', inset: 'auto', translate: 'none', transform: 'none', width: '100%', height: '100%', maxWidth: 'none', flex: 'none', visibility: 'visible' });
  const zone = document.createElement('div');
  zone.className = el.parentElement.className;
  Object.assign(zone.style, { position: 'relative', inset: 'auto', width: '100%', height: '100%', overflow: 'visible', padding: '0' });
  zone.append(copy);
  return zone;
}

// `node`: its element; `fill()` puts the piece into it. Drawn from the
// pointer, the size, and three values that spring: how much it shrinks for a
// list (k), and the last pixels to a line it snaps to (sx, sy).
function createGhost(node, scale, { w, h, gx, gy }) {
  let size = { w, h };
  let point = { x: 0, y: 0 };
  let flight = null;
  let last = { x: 0, y: 0, s: scale };
  const write = (x, y, s) => {
    last = { x, y, s };
    node.style.transform = `translate3d(${x}px, ${y}px, 0) scale(${s})`;
  };
  const at = ({ k, sx, sy }) => {
    const s = (scale * k) / 1000;
    return [point.x - gx * size.w * s + sx, point.y - gy * size.h * s + sy, s];
  };
  const spring = createSpring({ k: 1000, sx: 0, sy: 0 }, (values) => !flight && write(...at(values)), { spring: SNAPPY });
  const setSize = (next) => {
    size = next;
    node.style.width = `${next.w}px`;
    node.style.height = `${next.h}px`;
  };
  setSize(size);
  return {
    node,
    get size() {
      return size;
    },
    setSize,
    get last() {
      return last;
    },
    follow(next) {
      point = next;
      write(...at(spring.values));
    },
    shape: (to) => spring.animate(to),
    // The rest of the way: to a place on the screen.
    fly({ x, y, s }, velocity, done) {
      spring.stop();
      flight = createSpring({ x: last.x, y: last.y, s: last.s * 1000 }, (v) => write(v.x, v.y, v.s / 1000), { spring: SOFT });
      flight.animate({ x, y, s: s * 1000 }, { velocity, onRest: done });
    },
    stop() {
      spring.stop();
      flight?.stop();
    }
  };
}

// ---- The drag -----------------------------------------------------------------------------

const clampSpeed = (value) => Math.max(-3000, Math.min(3000, value));

// `ed`: what the drag asks of the editor (Customize.jsx):
//   surface, doc(), kind ('layout' | 'component' | 'window')
//   ghostNode, fillGhost(piece | element), emptyGhost()
//   preview(doc | null, id), commit(doc, id), remove(id)
//   show({ zone, bin }) , guides({ x, y } | null), lift(id, mode | null)
//   overBin(point), overPanel(point), sizeOf(piece)
// `from`: the element it starts from (the piece, or its entry in the library).
export function startDrag(ed, { piece, isNew, from, point: started, press }) {
  const { surface } = ed;
  const before = ed.doc();
  const found = isNew ? null : find(before, piece.id);
  const scale = surface.view().scale;
  const origin = screenRect(from);
  const own = ed.sizeOf(piece); // placed freely
  let fromList = null; // its size in the list it comes from
  if (isNew) ed.fillGhost(piece);
  else {
    const box = surface.boxOf(from);
    ed.fillGhost(from);
    if (!isFree(found.zone)) fromList = { w: box.w, h: box.h };
    else Object.assign(own, { w: box.w, h: box.h });
  }
  // The small ones are as large as what's in them.
  if (isNew) {
    const real = ed.ghostNode.querySelector('.piece');
    if (real && real.offsetWidth) Object.assign(own, { w: real.offsetWidth, h: real.offsetHeight });
  }
  const start = fromList || own;
  // Where in the piece the pointer holds it: 0…1.
  const part = (at, size) => (isNew || !size ? 0.5 : Math.min(1, Math.max(0, at / size)));
  const grab = { gx: part(press.x - origin.x, origin.width), gy: part(press.y - origin.y, origin.height) };
  const ghost = createGhost(ed.ghostNode, scale, { ...start, ...grab });
  ghost.node.classList.toggle('is-bare', Boolean(fromList));

  let point = started;
  let keys = { shift: false, alt: false };
  let frame = 0;
  let key = null;
  let target = null; // { zone, index } | { zone, box } | { bin } | null
  let ended = false;
  let landed = false;
  const samples = [];

  const shrunk = (size) => 1000 * Math.min(1, LIST_W / (size.w * scale), LIST_H / (size.h * scale));

  const aim = () => {
    if (ed.overBin(point)) return isNew ? null : { bin: true };
    if (ed.overPanel(point)) return null;
    const at = surface.toLocal(point);
    let zone;
    if (ed.kind === 'layout') zone = shellZoneAt(at, surface.shell());
    else {
      const { W, H } = surface.size();
      const edge = 40 / scale;
      zone = at.x > -edge && at.y > -edge && at.x < W + edge && at.y < H + edge ? 'canvas' : null;
    }
    if (!zone) return null;
    const free = ed.kind === 'layout' ? 'float' : 'canvas';
    if (keys.shift) zone = free;
    else {
      const stack = stackAt(at, surface.stacks(piece.id));
      if (stack && accepts(before, stack.zone, piece)) zone = stack.zone;
    }
    if (!accepts(before, zone, piece)) zone = accepts(before, free, piece) ? free : null;
    if (!zone) return null;
    if (!isFree(zone)) return { zone, index: indexIn(surface.boxesIn(zone, piece.id), at, surface.isRow(zone)) };
    return { zone, at };
  };

  const pinsFor = (zone) => {
    const place = found?.zone === zone ? found.piece.place : null;
    return { ...(place?.h === 'both' ? { h: 'both' } : {}), ...(place?.v === 'both' ? { v: 'both' } : {}) };
  };
  // Freely placed: its box, drawn to the lines near it.
  const settle = ({ zone, at }) => {
    const { W, H } = surface.size();
    const raw = { x: at.x - grab.gx * own.w, y: at.y - grab.gy * own.h, w: own.w, h: own.h };
    if (keys.alt) return { raw, box: { ...raw, x: Math.round(raw.x), y: Math.round(raw.y) }, guides: null };
    const others = surface.boxesIn(zone, piece.id);
    const snap = snapMove(raw, others, W, H, { reach: 7 / scale, grid: ed.kind === 'layout' ? 0 : GRID });
    // A new one stays inside; one that's moved may hang over the edge, within reach.
    const over = isNew ? { w: own.w, h: own.h } : { w: 16, h: 16 };
    const x = Math.max(over.w - own.w, Math.min(Math.max(0, W - over.w), snap.x));
    const y = Math.max(over.h - own.h, Math.min(Math.max(0, H - over.h), snap.y));
    return { raw, box: { ...raw, x, y }, guides: { x: x === snap.x ? snap.guides.x : null, y: y === snap.y ? snap.guides.y : null } };
  };

  // In its own area a piece keeps its turn (what covers what); a new box goes
  // under what's there.
  const indexFor = (zone) => (found?.zone === zone ? found.index : piece.type === 'box' && isNew ? 0 : piecesIn(before, zone).length);
  const docFor = (next) => {
    if (!next || next.bin) return isNew ? before : next?.bin ? removePiece(before, piece.id) : before;
    if (!isFree(next.zone)) return dropped(before, piece, isNew, next);
    const { W, H } = surface.size();
    return dropped(before, piece, isNew, { zone: next.zone, index: indexFor(next.zone), place: placeOf(next.box, W, H, { pins: pinsFor(next.zone) }) });
  };

  const scroll = () => {
    const el = target?.zone && !isFree(target.zone) ? surface.zoneElement(target.zone)?.closest('[data-kind="column"]') : null;
    if (!el || el.scrollHeight <= el.clientHeight + 1) return false;
    const box = screenRect(el);
    const by = point.y < box.top + 36 ? -6 : point.y > box.bottom - 36 ? 6 : 0;
    const was = el.scrollTop;
    el.scrollTop += by;
    return el.scrollTop !== was;
  };

  const update = () => {
    frame = 0;
    if (ended) return;
    const next = aim();
    let settled = null;
    if (next?.at) {
      settled = settle(next);
      next.box = settled.box;
    }
    const nextKey = !next ? 'none' : next.bin ? 'bin' : next.box ? next.zone : `${next.zone}:${next.index}`;
    target = next;
    if (nextKey !== key) {
      key = nextKey;
      const free = Boolean(next?.box);
      const size = free ? own : fromList || own;
      ghost.setSize(size);
      ghost.follow(point);
      if (!free) ghost.shape({ k: shrunk(size), sx: 0, sy: 0 });
      ed.lift(piece.id, free ? 'gone' : 'slot');
      ed.preview(docFor(next), piece.id);
      ed.show(next);
    }
    if (settled) {
      ghost.shape({ k: 1000, sx: (settled.box.x - settled.raw.x) * scale, sy: (settled.box.y - settled.raw.y) * scale });
      ed.guides(settled.guides);
    } else ed.guides(null);
    if (scroll()) schedule();
  };
  const schedule = () => {
    if (!frame) frame = requestAnimationFrame(update);
  };

  const speed = () => {
    const now = performance.now();
    const recent = samples.filter((sample) => now - sample.t < 90);
    if (recent.length < 2) return { x: 0, y: 0 };
    const [a, b] = [recent[0], recent[recent.length - 1]];
    const dt = Math.max(0.008, (b.t - a.t) / 1000);
    return { x: clampSpeed((b.x - a.x) / dt), y: clampSpeed((b.y - a.y) / dt) };
  };

  const done = () => {
    if (landed) return;
    landed = true;
    ghost.stop();
    ghost.node.classList.remove('is-flying', 'is-fading', 'is-bare');
    ed.lift(null);
    ed.emptyGhost();
  };
  const goBack = () => {
    ed.preview(null, piece.id);
    ghost.node.classList.add('is-flying');
    const home = isNew ? null : surface.elementOf(piece.id);
    if (home) {
      const box = surface.toScreen(surface.boxOf(home));
      ghost.setSize(start);
      ghost.fly({ x: box.x, y: box.y, s: scale }, speed(), done);
    } else {
      ghost.node.classList.add('is-fading');
      ghost.fly({ x: origin.x, y: origin.y, s: Math.min(scale, origin.width / ghost.size.w) }, speed(), done);
    }
  };

  const api = {
    move(next, modifiers) {
      point = next;
      keys = modifiers;
      samples.push({ ...next, t: performance.now() });
      if (samples.length > 12) samples.shift();
      ghost.follow(point);
      schedule();
    },
    keys(modifiers) {
      keys = modifiers;
      schedule();
    },
    cancel() {
      if (ended) return;
      ended = true;
      cancelAnimationFrame(frame);
      ed.guides(null);
      ed.show(null);
      goBack();
    },
    drop() {
      if (ended) return;
      cancelAnimationFrame(frame);
      update();
      ended = true;
      ed.guides(null);
      ed.show(null);
      if (target?.bin) {
        ed.remove(piece.id);
        ghost.node.classList.add('is-flying', 'is-fading');
        ghost.fly({ x: ghost.last.x, y: ghost.last.y, s: ghost.last.s * 0.7 }, null, done);
        return;
      }
      const same = !target || (found && target.zone === found.zone && (target.box ? Math.abs(target.box.x - home.x) < 0.5 && Math.abs(target.box.y - home.y) < 0.5 : target.index === found.index));
      if (same) {
        goBack();
        return;
      }
      ed.commit(docFor(target), piece.id);
      const el = surface.elementOf(piece.id);
      if (!el || !surface.isShown(el)) {
        done();
        return;
      }
      const box = surface.toScreen(surface.boxOf(el));
      ghost.node.classList.add('is-flying');
      if (target.box) ghost.fly({ x: box.x, y: box.y, s: scale }, null, done);
      else {
        // The piece in its new shape fades in where the ghost is heading.
        ghost.node.classList.add('is-fading');
        ed.lift(piece.id, 'landing');
        ghost.fly({ x: box.x, y: box.y, s: Math.max(0.1, Math.min(scale * 1.4, box.w / ghost.size.w)) }, speed(), done);
      }
    },
    // Something else begins: finish at once.
    get landed() {
      return landed;
    },
    finish() {
      if (!ended) api.cancel();
      done();
    }
  };
  const home = found && isFree(found.zone) ? surface.boxOf(from) : { x: 0, y: 0 };
  api.move(started, keys);
  update();
  if (isNew) {
    // It grows out of the library.
    ghost.node.animate?.([{ opacity: 0 }, { opacity: 1 }], { duration: 140, easing: 'ease-out' });
  }
  return api;
}
