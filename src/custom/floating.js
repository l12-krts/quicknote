// Moving and resizing what floats over the notes, by hand: the element
// follows the pointer directly, and springs onto its step when it's let go.
import { placeStyle } from '../lib/placing.js';
import { createSpring, SNAPPY } from '../lib/spring.js';
import { leastOf } from './catalog.js';

const BOX = ['left', 'top', 'right', 'bottom', 'width', 'height', 'translate'];
const css = (value) => (typeof value === 'number' ? `${value}px` : value);

// An element out of its layout for a while: `set({ x, y, w, h })` puts it
// there (in its area's pixels), `release` gives it the place React has for it.
export function holdBox(el) {
  let spring = null;
  const set = ({ x, y, w, h }) => Object.assign(el.style, { left: `${x}px`, top: `${y}px`, right: 'auto', bottom: 'auto', width: `${w}px`, height: `${h}px`, translate: 'none' });
  const release = ({ place, w, h }) => {
    spring?.stop();
    const style = placeStyle(place, w, h);
    for (const name of BOX) el.style[name] = style[name] === undefined ? '' : css(style[name]);
  };
  return {
    set,
    release,
    // From one box to another, then back to its layout.
    settle(from, to, panel, { velocity = null, onRest = null } = {}) {
      set(from);
      spring = createSpring(from, set, { spring: SNAPPY });
      spring.animate(to, {
        velocity,
        onRest: () => {
          release(panel);
          onRest?.();
        }
      });
    }
  };
}

// Calls `onMove({ dx, dy })` at most once a frame, `onEnd({ dx, dy, velocity,
// kept })` when the pointer is let go (`kept` is false when it was taken away).
export function trackPointer(event, onMove, onEnd) {
  const node = event.currentTarget;
  node.setPointerCapture(event.pointerId);
  const start = { x: event.clientX, y: event.clientY };
  const samples = [];
  let latest = { dx: 0, dy: 0 };
  let frame = 0;
  const run = () => {
    frame = 0;
    onMove(latest);
  };
  const move = (e) => {
    latest = { dx: e.clientX - start.x, dy: e.clientY - start.y };
    samples.push({ ...latest, t: performance.now() });
    if (samples.length > 10) samples.shift();
    if (!frame) frame = requestAnimationFrame(run);
  };
  const end = (e) => {
    cancelAnimationFrame(frame);
    node.removeEventListener('pointermove', move);
    node.removeEventListener('pointerup', end);
    node.removeEventListener('pointercancel', end);
    onEnd({ ...latest, velocity: speedOf(samples), kept: e.type === 'pointerup' });
  };
  node.addEventListener('pointermove', move);
  node.addEventListener('pointerup', end);
  node.addEventListener('pointercancel', end);
}

function speedOf(samples) {
  const now = performance.now();
  const recent = samples.filter((sample) => now - sample.t < 90);
  if (recent.length < 2) return { x: 0, y: 0 };
  const [a, b] = [recent[0], recent[recent.length - 1]];
  const dt = Math.max(0.008, (b.t - a.t) / 1000);
  const limit = (value) => Math.max(-2500, Math.min(2500, value));
  return { x: limit((b.dx - a.dx) / dt), y: limit((b.dy - a.dy) / dt) };
}

// The box after dragging some of its edges.
export function stretched(box, edges, dx, dy) {
  const next = { ...box };
  if (edges.includes('e')) next.w += dx;
  if (edges.includes('s')) next.h += dy;
  if (edges.includes('w')) {
    next.x += dx;
    next.w -= dx;
  }
  if (edges.includes('n')) {
    next.y += dy;
    next.h -= dy;
  }
  return next;
}
// The same, never smaller than `least`: the edge stops there.
export function stretchedTo(box, edges, dx, dy, least) {
  const next = stretched(box, edges, dx, dy);
  if (next.w < least.w) {
    if (edges.includes('w')) next.x = box.x + box.w - least.w;
    next.w = least.w;
  }
  if (next.h < least.h) {
    if (edges.includes('n')) next.y = box.y + box.h - least.h;
    next.h = least.h;
  }
  return next;
}

// The least size of a panel: every piece in it still fits.
export function panelLeast(panel) {
  if (panel.children.length === 1) return leastOf(panel.children[0]);
  const { cols, rows } = panel.props;
  const share = (key, all) => Math.max(...panel.children.map((piece) => (leastOf(piece)[key] / piece.cell[key]) * all));
  return { w: Math.min(640, Math.round(share('w', cols))), h: Math.min(480, Math.round(share('h', rows))) };
}
