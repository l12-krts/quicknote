// Picking a color: a swatch that opens a small panel beside it, with a
// saturation and brightness field, a hue slider and a hex field (and, where
// they fit, the theme's own colors, which follow the theme).
import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { cleanHex, hexToHsv, hsvToHex } from '../lib/color.js';
import { colorCss } from '../custom/style.js';

const THEME_COLORS = [
  ['bg', 'Page'], ['surface', 'Surface'], ['surface2', 'Raised'], ['border', 'Border'], ['muted', 'Muted'],
  ['textSoft', 'Soft text'], ['text', 'Text'], ['accent', 'Accent'], ['accentSoft', 'Soft accent'], ['danger', 'Danger']
];

// Any CSS color as hex (a theme file may name one, or write rgb()).
export function cssToHex(value) {
  const clean = cleanHex(value);
  if (clean) return clean;
  const context = document.createElement('canvas').getContext('2d');
  const named = /^var\((--[\w-]+)\)$/.exec(value || '');
  context.fillStyle = named ? getComputedStyle(document.documentElement).getPropertyValue(named[1]) : value || '#000000';
  return cleanHex(context.fillStyle) || '#000000';
}

// Follows the pointer from the first press: (x, y) from 0 to 1.
function useField(onMove) {
  const latest = useRef(onMove);
  latest.current = onMove;
  return (event) => {
    if (event.button !== 0) return;
    const el = event.currentTarget;
    const box = el.getBoundingClientRect();
    el.setPointerCapture(event.pointerId);
    const move = (e) => latest.current(Math.min(1, Math.max(0, (e.clientX - box.left) / box.width)), Math.min(1, Math.max(0, (e.clientY - box.top) / box.height)), true);
    const up = () => {
      el.removeEventListener('pointermove', move);
      el.removeEventListener('pointerup', up);
      el.removeEventListener('pointercancel', up);
      latest.current(null);
    };
    el.addEventListener('pointermove', move);
    el.addEventListener('pointerup', up);
    el.addEventListener('pointercancel', up);
    move(event);
  };
}

const ARROWS = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, 1], ArrowDown: [0, -1] };

function Panel({ anchor, value, themed, onChange, onClose }) {
  const ref = useRef(null);
  const [hsv, setHsv] = useState(() => hexToHsv(cssToHex(colorCss(value))));
  const [text, setText] = useState(() => cssToHex(colorCss(value)));
  const [place, setPlace] = useState(null);
  const current = useRef(hsv);

  useLayoutEffect(() => {
    const el = ref.current;
    const box = anchor.getBoundingClientRect();
    const x = Math.max(8, Math.min(window.innerWidth - el.offsetWidth - 8, box.left));
    const below = box.bottom + 6;
    const y = below + el.offsetHeight > window.innerHeight - 8 ? Math.max(8, box.top - el.offsetHeight - 6) : below;
    setPlace({ left: x, top: y });
    el.focus({ preventScroll: true });
  }, []);

  useEffect(() => {
    const onPointer = (event) => {
      if (!ref.current?.contains(event.target) && !anchor.contains(event.target)) onClose();
    };
    const close = () => onClose();
    document.addEventListener('pointerdown', onPointer, true);
    window.addEventListener('resize', close);
    return () => {
      document.removeEventListener('pointerdown', onPointer, true);
      window.removeEventListener('resize', close);
    };
  }, []);

  const choose = (patch, dragging) => {
    const next = { ...current.current, ...patch };
    current.current = next;
    setHsv(next);
    const hex = hsvToHex(next);
    setText(hex);
    onChange(hex, { dragging });
  };
  const field = useField((x, y, dragging) => choose(x === null ? {} : { s: x, v: 1 - y }, Boolean(dragging)));
  const hue = useField((x, y, dragging) => choose(x === null ? {} : { h: Math.min(359.9, x * 360) }, Boolean(dragging)));
  const nudge = (keys) => (event) => {
    const step = ARROWS[event.key];
    if (!step) return;
    event.preventDefault();
    choose(keys(step, event.shiftKey ? 10 : 1), false);
  };

  return createPortal(
    <div
      ref={ref}
      className="color-panel"
      role="dialog"
      aria-label="Color"
      tabIndex={-1}
      style={place || { left: -9999, top: -9999 }}
      onKeyDown={(event) => {
        event.stopPropagation();
        if (event.key !== 'Escape' && !(event.key === 'Enter' && event.target.tagName === 'INPUT')) return;
        event.preventDefault();
        onClose();
        anchor.focus();
      }}
    >
      <div
        className="color-field"
        role="slider"
        tabIndex={0}
        aria-label="Saturation and brightness"
        aria-valuetext={`${Math.round(hsv.s * 100)}% saturated, ${Math.round(hsv.v * 100)}% bright`}
        aria-valuenow={Math.round(hsv.s * 100)}
        style={{ '--hue': `hsl(${hsv.h} 100% 50%)` }}
        onPointerDown={field}
        onKeyDown={nudge(([dx, dy], n) => ({ s: Math.min(1, Math.max(0, current.current.s + (dx * n) / 100)), v: Math.min(1, Math.max(0, current.current.v + (dy * n) / 100)) }))}
      >
        <span className="color-dot" style={{ left: `${hsv.s * 100}%`, top: `${(1 - hsv.v) * 100}%`, background: hsvToHex(hsv) }} />
      </div>
      <div
        className="color-hue"
        role="slider"
        tabIndex={0}
        aria-label="Hue"
        aria-valuemin={0}
        aria-valuemax={360}
        aria-valuenow={Math.round(hsv.h)}
        onPointerDown={hue}
        onKeyDown={nudge(([dx, dy], n) => ({ h: (current.current.h + (dx || dy) * n + 360) % 360 }))}
      >
        <span className="color-dot" style={{ left: `${(hsv.h / 360) * 100}%`, top: '50%', background: `hsl(${hsv.h} 100% 50%)` }} />
      </div>
      <input
        className="input color-hex"
        value={text}
        spellCheck={false}
        aria-label="Hex color"
        onChange={(event) => {
          setText(event.target.value);
          const hex = cleanHex(event.target.value);
          if (!hex) return;
          current.current = hexToHsv(hex);
          setHsv(current.current);
          onChange(hex, { dragging: false });
        }}
        onBlur={() => setText(hsvToHex(current.current))}
      />
      {themed && (
        <div className="color-themed" role="group" aria-label="The theme’s colors">
          {THEME_COLORS.map(([id, label]) => (
            <button
              key={id}
              type="button"
              className="color-swatch"
              aria-label={label}
              aria-pressed={value === id}
              data-tip={label}
              style={{ background: colorCss(id) }}
              onClick={() => {
                current.current = hexToHsv(cssToHex(colorCss(id)));
                setHsv(current.current);
                setText(hsvToHex(current.current));
                onChange(id, { dragging: false });
              }}
            />
          ))}
        </div>
      )}
    </div>,
    document.body
  );
}

// `value`: a hex color, or with `themed` a theme color's name. `onChange`
// gets the color and { dragging } (more of the same is coming).
export default function ColorPicker({ value, onChange, label, themed = false, empty = false }) {
  const ref = useRef(null);
  const [open, setOpen] = useState(false);
  return (
    <>
      <button
        ref={ref}
        type="button"
        className={`color-button${empty ? ' is-empty' : ''}`}
        aria-label={`${label}: ${empty ? 'none' : value}`}
        aria-haspopup="dialog"
        aria-expanded={open}
        style={empty ? undefined : { background: colorCss(value) }}
        onClick={() => setOpen(!open)}
      />
      {open && <Panel anchor={ref.current} value={empty ? 'accent' : value} themed={themed} onChange={onChange} onClose={() => setOpen(false)} />}
    </>
  );
}
