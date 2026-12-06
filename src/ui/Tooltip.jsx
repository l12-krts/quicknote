// One tooltip for the whole app, for anything with a `data-tip` attribute
// (and optional `data-tip-key` for its shortcut). It waits before the first
// one shows; moving to a neighbour while one is open shows it at once, with
// no animation, so a toolbar reads quickly once you've started reading it.
// Hints that only say something (`data-tip-focus`, like Settings' (i)) also
// show while focused, at once, from the keyboard or a click.
//
// It also hosts the app's other pointer-hover affordance: scrollbar thumbs
// that widen under the pointer (ui/scrollbars.js).
import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import Keys from './Keys.jsx';
import { installScrollbarHover } from './scrollbars.js';

const DELAY = 550;
const WARM_MS = 400;
const EDGE = 8; // the least room it keeps from the window's sides

export default function Tooltip() {
  const [tip, setTip] = useState(null);
  const timer = useRef(null);
  const lastHidden = useRef(0);
  const current = useRef(null);
  const tipRef = useRef(null);

  useEffect(() => installScrollbarHover(), []);

  useEffect(() => {
    const show = (target, instant) => {
      const rect = target.getBoundingClientRect();
      const below = rect.top < 48 || target.dataset.tipSide === 'bottom';
      const side = target.dataset.tipSide === 'right' ? 'right' : below ? 'bottom' : 'top';
      setTip({
        text: target.dataset.tip,
        keys: target.dataset.tipKey || '',
        side,
        x: side === 'right' ? rect.right + 8 : rect.left + rect.width / 2,
        y: side === 'right' ? rect.top + rect.height / 2 : below ? rect.bottom + 8 : rect.top - 8,
        instant
      });
    };
    const hide = () => {
      clearTimeout(timer.current);
      if (current.current) lastHidden.current = Date.now();
      current.current = null;
      setTip(null);
    };
    const onOver = (event) => {
      const target = event.target.closest?.('[data-tip]');
      if (target === current.current) return;
      if (!target) {
        if (current.current) hide();
        return;
      }
      const warm = current.current || Date.now() - lastHidden.current < WARM_MS;
      clearTimeout(timer.current);
      current.current = target;
      if (warm) show(target, true);
      else {
        setTip(null);
        timer.current = setTimeout(() => current.current === target && show(target, false), DELAY);
      }
    };
    const onDown = () => hide();
    const onFocusIn = (event) => {
      const target = event.target.closest?.('[data-tip-focus]');
      if (!target) return;
      clearTimeout(timer.current);
      current.current = target;
      show(target, false);
    };
    const onFocusOut = (event) => {
      if (event.target === current.current && event.target.matches('[data-tip-focus]')) hide();
    };
    document.addEventListener('pointerover', onOver);
    document.addEventListener('pointerdown', onDown, true);
    document.addEventListener('keydown', onDown, true);
    // A drag sends no pointer events until it ends: nothing would hide it.
    document.addEventListener('dragstart', onDown, true);
    document.addEventListener('focusin', onFocusIn);
    document.addEventListener('focusout', onFocusOut);
    window.addEventListener('blur', hide);
    return () => {
      document.removeEventListener('pointerover', onOver);
      document.removeEventListener('pointerdown', onDown, true);
      document.removeEventListener('keydown', onDown, true);
      document.removeEventListener('dragstart', onDown, true);
      document.removeEventListener('focusin', onFocusIn);
      document.removeEventListener('focusout', onFocusOut);
      window.removeEventListener('blur', hide);
    };
  }, []);

  // Centered under a control at the window's edge, it would run off it:
  // nudged back in before it's painted.
  useLayoutEffect(() => {
    const el = tipRef.current;
    if (!el || tip.side === 'right') return;
    const box = el.getBoundingClientRect();
    const shift = Math.max(0, EDGE - box.left) - Math.max(0, box.right - (window.innerWidth - EDGE));
    if (shift) el.style.left = `${tip.x + shift}px`;
  }, [tip]);

  if (!tip) return null;
  return (
    <div
      ref={tipRef}
      className={`tooltip tooltip-${tip.side} ${tip.instant ? 'is-instant' : ''}`}
      style={{ left: tip.x, top: tip.y }}
      role="tooltip"
    >
      {tip.text}
      {tip.keys && <Keys spec={tip.keys} small className="tooltip-keys" />}
    </div>
  );
}
