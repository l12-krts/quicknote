// Dragging a piece in Customize mode. While the button is down the piece is
// the pointer: a copy of it (the ghost) sits exactly under it, an outline
// shows where it would go, and the others make room. Only once it's let go
// does a spring take it there, from the speed it had; pressing again at any
// time just carries on from there.
//
// On a grid and over the notes nothing is rendered while it moves: the others
// move over with transforms (aim). Only a list is, when the piece gets another
// place in it.
import { boxOfCell, cellsAcross, pitchOf } from '../lib/grid.js';
import { placeOf, snapFloat } from '../lib/placing.js';
import { BOTTOM_ZONES, columnShownIn, find, gridIn, growGrid, insertPiece, needsBar, piece as makePiece, piecesIn, removePiece, SHELL_ZONES } from '../lib/interface.js';
import { createSpring, SNAPPY, SOFT } from '../lib/spring.js';
import { fits, leastOf } from './catalog.js';
import { dropped, gridTarget, indexIn, shellZoneAt, stackAt } from './drop.js';
import { screenRect } from './stage.js';

const LIST_W = 220; // the ghost's size over a list, at most
const LIST_H = 140;
const MAX_STACKS = 6;
const BESIDE = 14; // this close to a panel's side, a piece goes beside what's in it
const AROUND = 22;

const isInside = (zone) => zone.startsWith('in:');
export function kindOfZone(doc, zone) {
  if (zone === 'canvas') return 'grid';
  if (!isInside(zone)) return SHELL_ZONES.find((item) => item.id === zone)?.kind;
  return find(doc, zone.slice(3))?.piece.type === 'panel' ? 'panel' : 'stack';
}
export const isGridZone = (doc, zone) => ['grid', 'panel'].includes(kindOfZone(doc, zone));
const stacksIn = (piece) => (piece.children ? 1 + Math.max(0, ...piece.children.map(stacksIn)) : 0);

export function accepts(doc, zone, piece) {
  const kind = kindOfZone(doc, zone);
  if (kind === 'float') return piece.type === 'panel' || fits(piece.type, 'panel');
  if (!fits(piece.type, kind)) return false;
  if (kind !== 'stack' || !piece.children) return true;
  const outer = find(doc, zone.slice(3));
  return Boolean(outer) && outer.parents.length + 1 + stacksIn(piece) <= MAX_STACKS;
}

// Whether a list of the shell is on screen now. One that isn't opens when
// something is dropped there, not before: the notes would be laid out again
// under the pointer.
function isOpen(doc, zone) {
  if (zone === 'left' || zone === 'right') return columnShownIn(doc, zone);
  if (zone === 'center') return needsBar(doc);
  return !BOTTOM_ZONES.includes(zone) || BOTTOM_ZONES.some((id) => doc.zones[id].length);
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
    delete node.dataset.lift;
  }
  Object.assign(copy.style, { position: 'relative', inset: 'auto', translate: 'none', transform: 'none', gridArea: 'auto', margin: '0', width: '100%', height: '100%', maxWidth: 'none', maxHeight: 'none', flex: 'none', visibility: 'visible' });
  const zone = document.createElement('div');
  zone.className = el.parentElement.className;
  Object.assign(zone.style, { position: 'relative', display: 'block', inset: 'auto', width: '100%', height: '100%', minHeight: '0', overflow: 'visible', padding: '0', background: 'none', border: '0' });
  zone.append(copy);
  return zone;
}

// `node`: its element. It hangs from the pointer at `gx`, `gy` (0…1 of its
// size); its size and scale spring.
function createGhost(node, scale, { w, h, gx, gy }) {
  let point = { x: 0, y: 0 };
  let flight = null;
  let last = { x: 0, y: 0, s: scale };
  let size = { w, h };
  const write = (x, y, s) => {
    last = { x, y, s };
    node.style.transform = `translate3d(${x}px, ${y}px, 0) scale(${s})`;
  };
  const resize = (next) => {
    if (Math.abs(next.w - size.w) < 0.25 && Math.abs(next.h - size.h) < 0.25 && node.style.width) return;
    size = next;
    node.style.width = `${next.w}px`;
    node.style.height = `${next.h}px`;
  };
  const hang = ({ k }) => {
    const s = (scale * k) / 1000;
    write(point.x - gx * size.w * s, point.y - gy * size.h * s, s);
  };
  const spring = createSpring({ k: 1000, w, h }, (values) => {
    if (flight) return;
    resize({ w: values.w, h: values.h });
    hang(values);
  }, { spring: SNAPPY });
  resize(size);
  return {
    node,
    get size() {
      return size;
    },
    get last() {
      return last;
    },
    follow(next) {
      point = next;
      hang(spring.values);
    },
    // `k`: how much of its size, in thousandths.
    shape: (to) => spring.animate(to),
    // The rest of the way: to a box on the screen.
    fly({ x, y, s, w: toW = size.w, h: toH = size.h }, velocity, done) {
      spring.stop();
      flight = createSpring({ x: last.x, y: last.y, s: last.s * 1000, w: size.w, h: size.h }, (v) => {
        resize({ w: v.w, h: v.h });
        write(v.x, v.y, v.s / 1000);
      }, { spring: SOFT });
      flight.animate({ x, y, s: s * 1000, w: toW, h: toH }, { velocity, onRest: done });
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
//   aim(offsets), spot(box | null), show(target | null), lift(id, mode | null)
//   overBin(point), overPanel(point), sizeOf(piece)
// `from`: the element it starts from (the piece, or its entry in the library).
export function startDrag(ed, { piece, isNew, from: pressed, point: started, press }) {
  const { surface, kind } = ed;
  const before = ed.doc();
  const found = isNew ? null : find(before, piece.id);
  // The panel that moves along: the piece itself, or the one it's alone in.
  const holder = found?.parents[found.parents.length - 1];
  const panel = piece.type === 'panel' ? piece : holder?.type === 'panel' && holder.children.length === 1 ? holder : null;
  const lifted = panel?.id || piece.id;
  const from = panel ? surface.elementOf(panel.id) : pressed;
  const homeZone = found && (panel ? 'float' : found.zone);
  const fromList = Boolean(found) && !panel && !isGridZone(before, found.zone);

  const scale = surface.view().scale;
  const origin = screenRect(from);
  const box = isNew ? null : surface.boxOf(from);
  const own = box && !fromList ? { w: box.w, h: box.h } : ed.sizeOf(piece); // with room around it
  const start = box ? { w: box.w, h: box.h } : own;
  ed.fillGhost(isNew ? piece : from);
  // Where in the piece the pointer holds it: 0…1.
  const part = (at, size) => (isNew || !size ? 0.5 : Math.min(1, Math.max(0, at / size)));
  const grab = { gx: part(press.x - origin.x, origin.width), gy: part(press.y - origin.y, origin.height) };
  const ghost = createGhost(ed.ghostNode, scale, { ...start, ...grab });
  ghost.node.classList.toggle('is-bare', fromList);

  let point = started;
  let keys = { shift: false };
  let frame = 0;
  let key = null;
  let shownKey = null;
  let target = null; // see dropped() in drop.js, or { bin }, or null
  let ended = false;
  let landed = false;
  const samples = [];
  const area = kind === 'layout' ? surface.floatArea() : null;
  const shell = kind === 'layout' ? surface.shell() : null;

  // ---- What's under the pointer

  // A grid as it was when the pointer first came to it (what's being dragged
  // can make it larger).
  const grids = new Map();
  const gridAt = (zone) => {
    if (!grids.has(zone)) {
      const at = surface.boxOf(surface.zoneElement(zone));
      const grid = gridIn(before, kind, zone);
      grids.set(zone, { grid, box: at, pitch: pitchOf(grid, at.w, at.h) });
    }
    return grids.get(zone);
  };
  const cellsOf = (zone) => {
    if (found?.zone === zone) return found.piece.cell;
    const { grid, pitch } = gridAt(zone);
    const least = leastOf(piece);
    const across = (axis, size) => Math.max(cellsAcross(own[size], pitch[axis], grid.gap), Math.ceil((least[size] + grid.gap) / pitch[axis] - 0.05));
    return { w: Math.min(grid.cols, across('x', 'w')), h: across('y', 'h') };
  };
  const onGrid = (zone, at, side = null) => {
    const { grid, box: around, pitch } = gridAt(zone);
    const { w, h } = cellsOf(zone);
    const x = Math.round((at.x - grab.gx * (w * pitch.x - grid.gap) - around.x - grid.pad) / pitch.x);
    const y = Math.round((at.y - grab.gy * (h * pitch.y - grid.gap) - around.y - grid.pad) / pitch.y);
    return { ...gridTarget(before, kind, zone, piece, { x, y, w, h }, side), area, index: found?.zone === zone ? found.index : piece.type === 'box' ? 0 : Infinity };
  };
  // The panel there, and whether the piece would go beside what's in it. As
  // the panels were before: one makes itself wider to show that, and must not
  // take it for another answer.
  const panels = kind === 'layout' ? surface.panels(panel?.id) : [];
  const panelAt = (at) => {
    let hit = null;
    for (const other of panels) {
      const { x, y, w, h } = other.box;
      const { pitch } = gridAt(other.zone);
      const wider = cellsOf(other.zone).w * pitch.x;
      const beside = target?.zone === other.zone ? target.side : null;
      const reach = (side) => (beside === side ? wider : 0) + AROUND;
      if (at.x < x - AROUND || at.x > x + w + Math.max(reach('right'), reach('left')) || at.y < y - 6 || at.y > y + h + AROUND) continue;
      const room = w + wider <= area.w - 16 && found?.zone !== other.zone;
      hit = { zone: other.zone, side: !room ? null : at.x < x + BESIDE ? 'left' : at.x > x + w - BESIDE ? 'right' : null };
    }
    return hit;
  };
  const inFloat = (at) => {
    const raw = { x: at.x - grab.gx * own.w - area.x, y: at.y - grab.gy * own.h - area.y, ...own };
    const snapped = snapFloat({ ...raw, w: Math.min(own.w, area.w - 32), h: Math.min(own.h, area.h - 32) }, area.w, area.h);
    return { zone: 'float', panel: panel?.id, box: snapped, w: snapped.w, h: snapped.h, place: placeOf(snapped, area.w, area.h) };
  };
  const inList = (zone, at) => ({ zone, index: indexIn(surface.boxesIn(zone, piece.id), at, surface.isRow(zone)), open: isInside(zone) || isOpen(before, zone) });

  const aim = () => {
    if (ed.overBin(point)) return isNew ? null : { bin: true };
    if (ed.overPanel(point)) return null;
    const at = surface.toLocal(point);
    const stack = keys.shift ? null : stackAt(at, surface.stacks(piece.id));
    if (stack && accepts(before, stack.zone, piece)) return inList(stack.zone, at);
    if (kind !== 'layout') {
      const { W, H } = surface.size();
      const edge = 40 / scale;
      const over = at.x > -edge && at.y > -edge && at.x < W + edge && at.y < H + edge;
      return over && accepts(before, 'canvas', piece) ? onGrid('canvas', at) : null;
    }
    const zone = shellZoneAt(at, shell);
    if (!zone) return null;
    if (zone !== 'float' && !keys.shift && accepts(before, zone, piece)) return inList(zone, at);
    const over = !keys.shift && panelAt(at);
    if (over && accepts(before, over.zone, piece)) return onGrid(over.zone, at, over.side);
    return accepts(before, 'float', piece) ? inFloat(at) : null;
  };

  // ---- What the page shows meanwhile

  // Without the piece in the list it comes from. An emptied column stays open
  // until it's let go.
  const taken = () => {
    if (!fromList) return before;
    const next = removePiece(before, piece.id);
    return piecesIn(next, found.zone).length ? next : insertPiece(next, HOLE, { zone: found.zone });
  };
  const without = taken();
  const shownFor = (next) => {
    if (!next) return ['home', before];
    if (next.bin) return ['away', without];
    if (next.zone === 'float') return ['away', without];
    if (next.cells) {
      const grid = gridIn(before, kind, next.zone);
      return next.rows > grid.rows || next.cols > grid.cols ? [`${next.zone} ${next.cols} ${next.rows}`, growGrid(without, kind, next.zone, next)] : ['away', without];
    }
    if (!next.open) return ['away', without];
    let doc = dropped(before, kind, piece, isNew, next);
    if (fromList && next.zone !== found.zone && !piecesIn(doc, found.zone).length) doc = insertPiece(doc, HOLE, { zone: found.zone });
    return [`${next.zone}:${next.index}`, doc];
  };
  // How far the others on its grid move over.
  const offsetsFor = (next) => {
    const offsets = new Map();
    if (!next?.cells) return offsets;
    const { pitch } = gridAt(next.zone);
    for (const { id, cell } of piecesIn(before, next.zone)) {
      const to = next.cells.get(id);
      if (id !== piece.id && to && (to.x !== cell.x || to.y !== cell.y)) offsets.set(id, { x: (to.x - cell.x) * pitch.x, y: (to.y - cell.y) * pitch.y });
    }
    return offsets;
  };
  const spotFor = (next) => {
    if (next?.zone === 'float') return { ...next.box, x: next.box.x + area.x, y: next.box.y + area.y };
    if (!next?.cells) return null;
    const now = surface.boxOf(surface.zoneElement(next.zone));
    const { grid } = gridAt(next.zone);
    const cell = boxOfCell(next.cell, { ...grid, cols: next.cols, rows: next.rows }, now.w, now.h);
    return { ...cell, x: cell.x + now.x, y: cell.y + now.y };
  };

  const scroll = () => {
    const el = target?.index !== undefined && target.open ? surface.zoneElement(target.zone)?.closest('[data-kind="column"]') : null;
    if (!el || el.scrollHeight <= el.clientHeight + 1) return false;
    const around = screenRect(el);
    const by = point.y < around.top + 36 ? -6 : point.y > around.bottom - 36 ? 6 : 0;
    const was = el.scrollTop;
    el.scrollTop += by;
    return el.scrollTop !== was;
  };

  const keyOf = (next) => {
    if (!next) return 'none';
    if (next.bin) return 'bin';
    if (next.zone === 'float') return `float ${next.box.x} ${next.box.y}`;
    return next.cells ? `${next.zone} ${next.cell.x} ${next.cell.y} ${next.side}` : `${next.zone} ${next.index}`;
  };
  const update = () => {
    frame = 0;
    if (ended) return;
    const next = aim();
    const nextKey = keyOf(next);
    target = next;
    if (nextKey !== key) {
      key = nextKey;
      const [shown, doc] = shownFor(next);
      if (shown !== shownKey) {
        shownKey = shown;
        ed.preview(doc, piece.id);
      }
      const spot = spotFor(next);
      ed.aim(offsetsFor(next));
      ed.spot(spot);
      ed.lift(lifted, spot || next?.bin || (next && !next.open) ? 'gone' : 'slot');
      ed.show(next);
      const size = spot || (fromList ? start : own);
      ghost.shape({ k: spot ? 1000 : 1000 * Math.min(1, LIST_W / (size.w * scale), LIST_H / (size.h * scale)), w: size.w, h: size.h });
    }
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
    ed.aim(new Map());
    ed.preview(null, lifted);
    ghost.node.classList.add('is-flying');
    const home = isNew ? null : surface.elementOf(lifted);
    if (home) {
      const to = surface.toScreen(surface.boxOf(home));
      ghost.fly({ x: to.x, y: to.y, s: scale, ...start }, speed(), done);
    } else {
      ghost.node.classList.add('is-fading');
      ghost.fly({ x: origin.x, y: origin.y, s: Math.min(scale, origin.width / ghost.size.w) }, speed(), done);
    }
  };
  // Where it was already.
  const isHome = () => {
    if (!target) return true;
    if (isNew || target.zone !== homeZone) return false;
    if (target.zone === 'float') return Math.abs(target.box.x + area.x - box.x) < 1 && Math.abs(target.box.y + area.y - box.y) < 1;
    if (target.cells) return !target.side && target.cell.x === piece.cell.x && target.cell.y === piece.cell.y;
    return target.index === found.index;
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
      ed.spot(null);
      ed.show(null);
      goBack();
    },
    drop() {
      if (ended) return;
      cancelAnimationFrame(frame);
      update();
      cancelAnimationFrame(frame);
      ended = true;
      ed.spot(null);
      ed.show(null);
      if (target?.bin) {
        ed.remove(lifted);
        ghost.node.classList.add('is-flying', 'is-fading');
        ghost.fly({ x: ghost.last.x, y: ghost.last.y, s: ghost.last.s * 0.7 }, null, done);
        return;
      }
      if (isHome()) {
        goBack();
        return;
      }
      ed.commit(dropped(before, kind, piece, isNew, target), piece.id);
      const el = surface.elementOf(piece.id);
      if (!el || !surface.isShown(el)) {
        done();
        return;
      }
      const roomy = target.cells || target.zone === 'float';
      const holding = target.zone === 'float' ? el.closest('.piece.is-panel') : el;
      const to = surface.toScreen(surface.boxOf(holding));
      ghost.node.classList.add('is-flying');
      if (roomy && !fromList && !isNew) {
        ed.lift(holding.dataset.piece, 'gone');
        ghost.fly({ x: to.x, y: to.y, s: scale, w: to.w / scale, h: to.h / scale }, speed(), done);
      } else {
        // The piece in its new shape fades in where the ghost is heading.
        ghost.node.classList.add('is-fading');
        ed.lift(holding.dataset.piece, 'landing');
        ghost.fly({ x: to.x, y: to.y, s: Math.max(0.1, Math.min(scale * 1.4, to.w / ghost.size.w)) }, speed(), done);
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
  api.move(started, keys);
  update();
  if (isNew) {
    // It grows out of the library.
    ghost.node.animate?.([{ opacity: 0 }, { opacity: 1 }], { duration: 140, easing: 'ease-out' });
  }
  return api;
}

// Holds an emptied list open while its last piece is being dragged.
const HOLE = { ...makePiece('spacer', { fill: false }), id: 'drag-hole' };
