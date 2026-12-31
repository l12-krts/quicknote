// Springs for Customize mode: soft, close to no bounce, and interruptible. A
// spring keeps its speed when its target changes, so whatever is moving turns
// toward the new place without a jump. The math is pure (Node tests it); the
// controllers at the end write to elements.
import { drawsInSoftware, prefersReducedMotion } from './motion.js';

// `response`: roughly the seconds it takes; `damping` 1 has no overshoot.
export const SOFT = { response: 0.42, damping: 0.92 };
export const SNAPPY = { response: 0.28, damping: 0.95 };

const STEP = 1 / 240;
const MAX_FRAME = 1 / 15; // after a pause (a hidden window), carry on gently

// One spring after `dt` seconds: { x, v } heading for `target`.
export function stepSpring({ x, v }, target, dt, { response, damping } = SOFT) {
  const stiffness = (2 * Math.PI / response) ** 2;
  const friction = (4 * Math.PI * damping) / response;
  let left = Math.min(dt, MAX_FRAME);
  while (left > 0) {
    const step = Math.min(STEP, left);
    v += (-stiffness * (x - target) - friction * v) * step;
    x += v * step;
    left -= step;
  }
  return { x, v };
}

export const atRest = ({ x, v }, target, tolerance = 0.3) => Math.abs(x - target) < tolerance && Math.abs(v) < tolerance * 10;

const instant = () => prefersReducedMotion() || drawsInSoftware();

// A few named values springing together: animate({ p: 1 }) heads there,
// `onFrame(values)` draws, `onRest()` runs once they've all arrived.
export function createSpring(initial, onFrame, { spring = SOFT, tolerance = 0.3, onRest = null } = {}) {
  const state = Object.fromEntries(Object.entries(initial).map(([key, x]) => [key, { x, v: 0 }]));
  let target = { ...initial };
  let config = spring;
  let rest = onRest;
  let frame = 0;
  let last = 0;
  const values = () => Object.fromEntries(Object.entries(state).map(([key, { x }]) => [key, x]));
  const finish = () => {
    for (const key of Object.keys(state)) state[key] = { x: target[key], v: 0 };
    onFrame(values());
    const done = rest;
    rest = onRest;
    done?.();
  };
  const tick = (now) => {
    const dt = last ? (now - last) / 1000 : 1 / 60;
    last = now;
    let moving = false;
    for (const key of Object.keys(state)) {
      state[key] = stepSpring(state[key], target[key], dt, config);
      if (!atRest(state[key], target[key], tolerance)) moving = true;
    }
    if (moving) {
      frame = requestAnimationFrame(tick);
      onFrame(values());
    } else {
      frame = 0;
      finish();
    }
  };
  return {
    get values() {
      return values();
    },
    get moving() {
      return Boolean(frame);
    },
    // `velocity`: units per second to start from (a flick's speed).
    animate(to, { velocity = null, spring: other = spring, onRest: done = onRest } = {}) {
      target = { ...target, ...to };
      config = other;
      rest = done;
      if (velocity) for (const [key, v] of Object.entries(velocity)) state[key] = { ...state[key], v };
      if (instant()) {
        cancelAnimationFrame(frame);
        frame = 0;
        finish();
      } else if (!frame) {
        last = 0;
        frame = requestAnimationFrame(tick);
      }
    },
    jump(to) {
      target = { ...target, ...to };
      cancelAnimationFrame(frame);
      frame = 0;
      for (const [key, x] of Object.entries(to)) state[key] = { x, v: 0 };
      onFrame(values());
    },
    stop() {
      cancelAnimationFrame(frame);
      frame = 0;
    }
  };
}

// Elements that glide to where a new layout put them: call `before()` ahead
// of the change and `after()` once it's in the page. Every element keeps its
// own offset (and speed), so a change midway carries on from what's on
// screen. `list()`: Map of key → element. `scale()`: how much the page is
// zoomed (offsets are in the element's own pixels). `holderOf(element)`: the
// listed element it sits in, or null: it glides along with that one, so only
// its place inside it counts.
export function createGlide(list, scale = () => 1, holderOf = () => null) {
  const items = new Map(); // key -> { element, x: {x,v}, y: {x,v} }
  let places = new Map();
  let frame = 0;
  let last = 0;

  const offsetOf = (key) => {
    const item = items.get(key);
    return item ? { x: item.x.x, y: item.y.x } : { x: 0, y: 0 };
  };
  // Where the layout has it, without its offset.
  const placeOf = (key, element) => {
    const box = element.getBoundingClientRect();
    const holder = holderOf(element);
    const around = holder?.getBoundingClientRect() || { left: 0, top: 0 };
    const { x, y } = offsetOf(key);
    return { holder, left: (box.left - around.left) / scale() - x, top: (box.top - around.top) / scale() - y };
  };
  const write = (element, x, y) => {
    element.style.transform = x || y ? `translate(${x}px, ${y}px)` : '';
  };
  const tick = (now) => {
    const dt = last ? (now - last) / 1000 : 1 / 60;
    last = now;
    for (const [key, item] of items) {
      item.x = stepSpring(item.x, 0, dt);
      item.y = stepSpring(item.y, 0, dt);
      if (!item.element.isConnected || (atRest(item.x, 0) && atRest(item.y, 0))) {
        write(item.element, 0, 0);
        items.delete(key);
      } else write(item.element, item.x.x, item.y.x);
    }
    frame = items.size ? requestAnimationFrame(tick) : 0;
  };
  return {
    offsetOf,
    before() {
      places = new Map();
      for (const [key, element] of list()) places.set(key, placeOf(key, element));
    },
    after(skip = null) {
      if (instant()) return;
      const now = list();
      // The change may have put a piece into another element.
      for (const [key, item] of items) {
        const element = now.get(key);
        if (!element) items.delete(key);
        else if (element !== item.element) {
          item.element = element;
          write(element, item.x.x, item.y.x);
        }
      }
      for (const [key, element] of now) {
        const from = places.get(key);
        if (!from || key === skip) continue;
        const to = placeOf(key, element);
        if (from.holder !== to.holder) continue;
        const dx = from.left - to.left;
        const dy = from.top - to.top;
        if (Math.abs(dx) < 0.5 && Math.abs(dy) < 0.5) continue;
        const item = items.get(key) || { element, x: { x: 0, v: 0 }, y: { x: 0, v: 0 } };
        item.x = { x: item.x.x + dx, v: item.x.v };
        item.y = { x: item.y.x + dy, v: item.y.v };
        items.set(key, item);
        write(element, item.x.x, item.y.x);
      }
      if (items.size && !frame) {
        last = 0;
        frame = requestAnimationFrame(tick);
      }
    },
    stop() {
      cancelAnimationFrame(frame);
      frame = 0;
      for (const item of items.values()) write(item.element, 0, 0);
      items.clear();
    }
  };
}
