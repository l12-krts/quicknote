// Scrollbar thumbs widen while the pointer is over the scrollbar. The
// ::-webkit-scrollbar parts can't transition, so this watches the pointer,
// and when it enters a scrollbar animates that element's --sb-inset (the
// thumb's transparent border, see base.css) from thin to wide; leaving
// animates it back from wherever it got to, so it's interruptible.

const THIN = 3; // px of transparent border around the thumb
const WIDE = 1;
const DURATION = 160;
const EASE = 'cubic-bezier(0.23, 1, 0.32, 1)';

const reduced = () =>
  document.documentElement.dataset.motion === 'reduced' || window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

const hasBars = (element) =>
  element instanceof HTMLElement && element !== document.body
  && (element.offsetWidth - element.clientWidth - element.clientLeft * 2 > 0 || element.offsetHeight - element.clientHeight - element.clientTop * 2 > 0);

function onScrollbar(element, event) {
  if (!hasBars(element)) return false;
  const barX = element.offsetWidth - element.clientWidth - element.clientLeft * 2;
  const barY = element.offsetHeight - element.clientHeight - element.clientTop * 2;
  const rect = element.getBoundingClientRect();
  const x = event.clientX - rect.left - element.clientLeft;
  const y = event.clientY - rect.top - element.clientTop;
  return (barX > 0 && x >= element.clientWidth) || (barY > 0 && y >= element.clientHeight);
}

function animate(element, to) {
  const current = parseFloat(getComputedStyle(element).getPropertyValue('--sb-inset')) || THIN;
  element._sbAnimation?.cancel();
  if (to === THIN) element.removeAttribute('data-scrollbar-hover');
  else element.setAttribute('data-scrollbar-hover', '');
  if (reduced() || typeof element.animate !== 'function') {
    element.style.setProperty('--sb-inset', `${to}px`);
    return;
  }
  element.style.setProperty('--sb-inset', `${to}px`);
  try {
    element._sbAnimation = element.animate(
      [{ '--sb-inset': `${current}px` }, { '--sb-inset': `${to}px` }],
      { duration: DURATION * (Math.abs(to - current) / (THIN - WIDE)), easing: EASE }
    );
  } catch {
    // Custom properties not animatable here: the change is instant.
  }
}

export function installScrollbarHover() {
  let hovered = null;
  let plain = null; // the last element under the pointer, if it has no scrollbar
  const leave = () => {
    if (!hovered) return;
    const element = hovered;
    hovered = null;
    if (element.isConnected) animate(element, THIN);
  };
  const onMove = (event) => {
    if (event.buttons && hovered) return; // dragging the thumb: stay wide
    const target = event.target;
    if (target === hovered) {
      if (!onScrollbar(target, event)) leave();
      return;
    }
    leave();
    if (target === plain) return; // moving within something without scrollbars: no layout reads
    plain = hasBars(target) ? null : target;
    if (!plain && onScrollbar(target, event)) {
      hovered = target;
      animate(target, WIDE);
    }
  };
  document.addEventListener('pointermove', onMove, { passive: true });
  document.addEventListener('pointerleave', leave);
  window.addEventListener('blur', leave);
  return () => {
    document.removeEventListener('pointermove', onMove);
    document.removeEventListener('pointerleave', leave);
    window.removeEventListener('blur', leave);
  };
}
