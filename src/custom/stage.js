// The app while Customize mode shows it smaller. The page itself keeps its
// size: only a transform on the app's element (`.app`) scales it, so nothing
// in it is laid out again.
//
// The dock and the editor measure themselves with getBoundingClientRect and
// write the result back as pixels of their own, which a scaled page would
// skew. So while the app is on the stage, whatever is inside it measures as
// if it weren't scaled; Customize mode uses `screenRect` for the real place.
import { CALM, createSpring } from '../lib/spring.js';

const measure = typeof Element === 'undefined' ? null : Element.prototype.getBoundingClientRect;

let element = null;
let view = { x: 0, y: 0, scale: 1 };
let spring = null;
const listeners = new Set(); // told of every frame: { x, y, scale }

export const screenRect = (el) => measure.call(el);
export const stageView = () => view;
export const onStage = () => Boolean(element);

function unscaledRect() {
  const box = measure.call(this);
  if (!element || (view.scale === 1 && !view.x && !view.y) || !element.contains(this)) return box;
  return new DOMRect((box.x - view.x) / view.scale, (box.y - view.y) / view.scale, box.width / view.scale, box.height / view.scale);
}

const same = (a, b) => a.x === b.x && a.y === b.y && a.scale === b.scale;

function draw(next) {
  view = next;
  if (element) element.style.transform = same(view, { x: 0, y: 0, scale: 1 }) ? '' : `translate(${view.x}px, ${view.y}px) scale(${view.scale})`;
  for (const listener of listeners) listener(view);
}

export function watchStage(listener) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

// Puts the app on the stage (again, when it was on its way out).
export function enterStage(app) {
  if (element && element !== app) clearStage();
  element = app;
  Element.prototype.getBoundingClientRect = unscaledRect;
  app.dataset.staged = ''; // not a class: React writes those
  // Scale 0…1 moves in thousandths: finer than the springs' usual rest.
  if (!spring) spring = createSpring({ x: 0, y: 0, scale: 1000 }, ({ x, y, scale }) => draw({ x, y, scale: scale / 1000 }), { spring: CALM });
}

export function moveStage({ x, y, scale }, { jump = false, onRest = null } = {}) {
  if (!spring) return;
  if (jump) {
    spring.jump({ x, y, scale: scale * 1000 });
    onRest?.();
    return;
  }
  // Drawn as a picture while it moves, sharp again once it's there.
  if (element) element.dataset.moving = '';
  spring.animate({ x, y, scale: scale * 1000 }, {
    onRest: () => {
      delete element?.dataset.moving;
      onRest?.();
    }
  });
}

function clearStage() {
  spring?.stop();
  spring = null;
  if (element) {
    delete element.dataset.staged;
    delete element.dataset.moving;
    element.style.transform = '';
  }
  element = null;
  view = { x: 0, y: 0, scale: 1 };
  if (measure) Element.prototype.getBoundingClientRect = measure;
}

// Back to the whole window, then off the stage.
export function leaveStage(done, { jump = false } = {}) {
  if (!element) {
    done?.();
    return;
  }
  moveStage({ x: 0, y: 0, scale: 1 }, {
    jump,
    onRest: () => {
      clearStage();
      done?.();
    }
  });
}

export { clearStage };
