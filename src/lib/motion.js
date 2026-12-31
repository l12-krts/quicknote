// Motion helpers for animations driven from script (the editor's marker
// animations follow the caret frame by frame, so they can't be CSS
// transitions). The curves match the CSS tokens in base.css.

// A CSS cubic-bezier(x1, y1, x2, y2) timing function: progress (0…1) in,
// eased progress out.
export function cubicBezier(x1, y1, x2, y2) {
  const cx = 3 * x1;
  const bx = 3 * (x2 - x1) - cx;
  const ax = 1 - cx - bx;
  const cy = 3 * y1;
  const by = 3 * (y2 - y1) - cy;
  const ay = 1 - cy - by;
  const sampleX = (t) => ((ax * t + bx) * t + cx) * t;
  const sampleY = (t) => ((ay * t + by) * t + cy) * t;
  const slopeX = (t) => (3 * ax * t + 2 * bx) * t + cx;
  const solveT = (x) => {
    // Newton's method, then bisection if it didn't converge.
    let t = x;
    for (let i = 0; i < 8; i += 1) {
      const error = sampleX(t) - x;
      if (Math.abs(error) < 1e-6) return t;
      const slope = slopeX(t);
      if (Math.abs(slope) < 1e-6) break;
      t -= error / slope;
    }
    let lo = 0;
    let hi = 1;
    t = x;
    for (let i = 0; i < 40; i += 1) {
      const value = sampleX(t);
      if (Math.abs(value - x) < 1e-6) break;
      if (value < x) lo = t;
      else hi = t;
      t = (lo + hi) / 2;
    }
    return t;
  };
  return (progress) => {
    if (progress <= 0) return 0;
    if (progress >= 1) return 1;
    return sampleY(solveT(progress));
  };
}

// --ease-out: cubic-bezier(0.23, 1, 0.32, 1)
export const easeOut = cubicBezier(0.23, 1, 0.32, 1);

// --dur (ms)
export const DURATION = 180;

// A value moving from `from` to `to` (0…1, how visible something is) that
// started at `start` (ms). Its duration scales with the distance, so an
// animation reversed halfway takes half as long to go back.
export function tween(from, to, start, duration = DURATION) {
  return { from, to, start, duration: duration * Math.abs(to - from) };
}

export function tweenValue(tw, now) {
  if (!tw.duration) return tw.to;
  const progress = (now - tw.start) / tw.duration;
  return tw.from + (tw.to - tw.from) * easeOut(Math.min(1, Math.max(0, progress)));
}

export function tweenDone(tw, now) {
  return now >= tw.start + tw.duration;
}

// Whether the CPU draws the window (Linux without a GPU WebKit can use, see
// src-tauri/src/renderer.rs). Every frame of an effect the size of the window
// then paints all of it: those are left out.
export function drawsInSoftware() {
  return typeof document !== 'undefined' && document.documentElement.dataset.render === 'software';
}

export function prefersReducedMotion() {
  if (typeof document === 'undefined') return false;
  if (document.documentElement.dataset.motion === 'reduced') return true;
  return Boolean(typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches);
}
