// Controls that stay out of sight until the pointer comes near them: the
// note's copy and drag handles, a tab bar's panel actions. Each watched
// element gets `is-near` while the pointer is within `radius` px of its box
// (CSS fades it in; focus inside shows it too). One pointer listener serves
// them all, checked once a frame.
import { useEffect } from 'react';

const watched = new Map(); // element -> radius
let pointer = null; // { x, y } in the window, or null when it's outside
let frame = 0;

function update() {
  frame = 0;
  const changed = [];
  for (const [element, radius] of watched) {
    let near = false;
    if (pointer) {
      const box = element.getBoundingClientRect();
      near = box.width > 0
        && pointer.x >= box.left - radius && pointer.x <= box.right + radius
        && pointer.y >= box.top - radius && pointer.y <= box.bottom + radius;
    }
    if (element.classList.contains('is-near') !== near) changed.push([element, near]);
  }
  // Written once all are measured: one layout, not one for each.
  for (const [element, near] of changed) element.classList.toggle('is-near', near);
}

function schedule() {
  if (!frame) frame = requestAnimationFrame(update);
}

function onMove(event) {
  if (event.pointerType === 'touch') return;
  pointer = { x: event.clientX, y: event.clientY };
  schedule();
}

function onOut(event) {
  if (event.relatedTarget) return;
  pointer = null;
  schedule();
}

function onBlur() {
  pointer = null;
  schedule();
}

function watch(element, radius) {
  if (!watched.size) {
    window.addEventListener('pointermove', onMove, { passive: true });
    document.addEventListener('pointerout', onOut);
    window.addEventListener('blur', onBlur);
  }
  watched.set(element, radius);
  schedule();
  return () => {
    watched.delete(element);
    element.classList.remove('is-near');
    if (watched.size) return;
    window.removeEventListener('pointermove', onMove);
    document.removeEventListener('pointerout', onOut);
    window.removeEventListener('blur', onBlur);
    cancelAnimationFrame(frame);
    frame = 0;
  };
}

export function useProximity(ref, radius) {
  useEffect(() => {
    const element = ref.current;
    return element ? watch(element, radius) : undefined;
  }, [ref, radius]);
}
