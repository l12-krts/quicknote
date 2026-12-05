// Small shared controls: switches, segmented controls with a sliding pill,
// a select that opens the app's own menu, and key caps for shortcut hints.
import React, { useLayoutEffect, useRef, useState } from 'react';
import { showMenu } from './Menu.jsx';
import { IconChevronDown } from './icons.js';

export { default as Keys } from './Keys.jsx';

export function Switch({ checked, onChange, label, disabled = false }) {
  return (
    <button
      type="button"
      role="switch"
      aria-label={label}
      aria-checked={checked}
      disabled={disabled}
      className="switch"
      onClick={() => onChange(!checked)}
    />
  );
}

// Options side by side; a pill slides to the chosen one.
export function Segmented({ value, options, onChange, label, className = '' }) {
  const ref = useRef(null);
  const [pill, setPill] = useState(null); // { x, width, instant }
  const index = options.findIndex((option) => option.value === value);
  const signature = options.map((option) => `${option.value}:${option.label}`).join('|');

  // A new choice slides there; the first measure, and re-measures when the
  // buttons change size (fonts loading), jump.
  const indexRef = useRef(index);
  indexRef.current = index;
  const place = useRef(null);
  useLayoutEffect(() => {
    const root = ref.current;
    if (!root) return undefined;
    place.current = (instant) => {
      const button = root.querySelectorAll(':scope > button')[indexRef.current];
      if (!button) {
        setPill(null);
        return;
      }
      const x = button.offsetLeft;
      const width = button.offsetWidth;
      setPill((current) => (current && current.x === x && current.width === width ? current : { x, width, instant: instant || !current }));
    };
    // The observer reports once right away (after layout, so measuring then
    // forces no extra layout while the panel opens), then on resizes. Until
    // then the chosen button lights itself (.segmented without .has-pill).
    const observer = new ResizeObserver(() => place.current(true));
    for (const button of root.querySelectorAll(':scope > button')) observer.observe(button);
    return () => observer.disconnect();
  }, [signature]);

  const mounted = useRef(false);
  useLayoutEffect(() => {
    if (mounted.current) place.current?.(false);
    mounted.current = true;
  }, [index]);

  return (
    <div ref={ref} className={`segmented${pill ? ' has-pill' : ''}${className ? ` ${className}` : ''}`} role="group" aria-label={label}>
      {options.map((option) => (
        <button
          key={String(option.value)}
          type="button"
          aria-pressed={value === option.value}
          disabled={option.disabled}
          onClick={() => onChange(option.value)}
        >
          {option.label}
        </button>
      ))}
      {pill && (
        <span
          className={`segmented-pill${pill.instant ? ' is-instant' : ''}`}
          style={{ width: pill.width, transform: `translateX(${pill.x}px)` }}
          aria-hidden="true"
        />
      )}
    </div>
  );
}

// A dropdown that opens the app's menu under it. options: [{ value, label, style? }]
export function Select({ value, options, onChange, label, disabled = false, className = '' }) {
  const ref = useRef(null);
  const current = options.find((option) => option.value === value) || options[0];
  const open = (keyboard) => {
    const rect = ref.current.getBoundingClientRect();
    showMenu(rect, options.map((option) => ({
      label: option.label,
      labelStyle: option.style,
      checked: option.value === value,
      run: () => option.value !== value && onChange(option.value)
    })), { keyboard, minWidth: rect.width, trigger: ref.current });
  };
  return (
    <button
      ref={ref}
      type="button"
      className={`select-button${className ? ` ${className}` : ''}`}
      aria-haspopup="menu"
      aria-label={label}
      disabled={disabled}
      onClick={(event) => open(event.detail === 0)}
      onKeyDown={(event) => {
        if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
          event.preventDefault();
          open(true);
        }
      }}
    >
      <span className="select-button-label" style={current?.style}>{current?.label}</span>
      <IconChevronDown className="select-button-chevron" aria-hidden="true" />
    </button>
  );
}
