// One tooltip for the whole app, for anything with a `data-tip` attribute
// (and optional `data-tip-key` for its shortcut). It waits before the first
// one shows; moving to a neighbour while one is open shows it at once, with
// no animation, so a toolbar reads quickly once you've started reading it.
//
// It also hosts the app's other pointer-hover affordance: scrollbar thumbs
// that widen under the pointer (ui/scrollbars.js).
import React, { useEffect, useRef, useState } from 'react';
import Keys from './Keys.jsx';
import { installScrollbarHover } from './scrollbars.js';

const DELAY = 550;
const WARM_MS = 400;

export default function Tooltip() {
  const [tip, setTip] = useState(null);
  const timer = useRef(null);
  const lastHidden = useRef(0);
  const current = useRef(null);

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
    document.addEventListener('pointerover', onOver);
    document.addEventListener('pointerdown', onDown, true);
    document.addEventListener('keydown', onDown, true);
    window.addEventListener('blur', hide);
    return () => {
      document.removeEventListener('pointerover', onOver);
      document.removeEventListener('pointerdown', onDown, true);
      document.removeEventListener('keydown', onDown, true);
      window.removeEventListener('blur', hide);
    };
  }, []);

  if (!tip) return null;
  return (
    <div
      className={`tooltip tooltip-${tip.side} ${tip.instant ? 'is-instant' : ''}`}
      style={{ left: tip.x, top: tip.y }}
      role="tooltip"
    >
      {tip.text}
      {tip.keys && <Keys spec={tip.keys} small className="tooltip-keys" />}
    </div>
  );
}
