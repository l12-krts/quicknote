import React, { useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  CHART_COLORS,
  createPieDonutSvg,
  formatShare,
  parsePieItems,
  pieSlices,
  serializePieItems
} from '../lib/charts';

const blank = () => ({ label: '', amount: '' });

// The pie editor: the chart as it will look (the slice you're on picked out in
// its middle) beside the list of slices — a name, an amount (any number; the
// shares are worked out) and its share. Enter goes name → amount → next slice
// (a new one at the end), ↑ / ↓ (Ctrl+J / Ctrl+K, j / k in an empty field)
// move between slices, ← / → at a field's edge between name and amount.
// Backspace on an empty slice, or Alt+Backspace anywhere, removes it.
export default function PieEditor({ value, onChange, onCommit, onCancel }) {
  const [items, setItems] = useState(() => {
    const parsed = parsePieItems(value);
    return parsed.length ? parsed : [blank()];
  });
  const [current, setCurrent] = useState(0);
  const [, setRenderTick] = useState(0);
  const rootRef = useRef(null);
  // Where the focus goes after the next render: { index, field, caret }.
  const pendingFocusRef = useRef({ index: 0, field: 'label' });

  useLayoutEffect(() => {
    const pending = pendingFocusRef.current;
    if (!pending) return;
    pendingFocusRef.current = null;
    const input = rootRef.current?.querySelector(`input[data-slice="${pending.index}"][data-field="${pending.field}"]`);
    if (!input) return;
    input.focus();
    const caret = pending.caret ?? input.value.length;
    input.setSelectionRange(caret, caret);
  });

  const focus = (index, field, caret) => {
    pendingFocusRef.current = { index, field, caret };
    setRenderTick((tick) => tick + 1);
  };

  const push = (next) => {
    setItems(next);
    onChange(serializePieItems(next));
  };

  const update = (index, field, text) => push(items.map((item, i) => (i === index ? { ...item, [field]: text } : item)));

  const add = (at) => {
    const next = [...items];
    next.splice(at, 0, blank());
    push(next);
    focus(at, 'label');
  };

  const remove = (index) => {
    if (items.length === 1) {
      push([blank()]);
      focus(0, 'label');
      return;
    }
    push(items.filter((_, i) => i !== index));
    if (index === 0) focus(0, 'label', 0);
    else focus(index - 1, 'amount');
  };

  const slices = useMemo(() => pieSlices(items), [items]);
  const shares = useMemo(() => new Map(slices.map((slice) => [slice.index, slice.share])), [slices]);
  const total = slices.reduce((sum, slice) => sum + slice.amount, 0);
  const preview = useMemo(() => createPieDonutSvg(items, { focus: current }), [items, current]);

  const handleKeyDown = (e, index, field) => {
    if (e.nativeEvent.isComposing) return;
    const input = e.currentTarget;
    const ctrl = (e.ctrlKey || e.metaKey) && !e.altKey;
    const plain = !e.ctrlKey && !e.metaKey && !e.altKey;
    const vim = plain && !e.shiftKey && !input.value;
    const atStart = input.selectionStart === 0 && input.selectionEnd === 0;
    const atEnd = input.selectionStart === input.value.length && input.selectionEnd === input.value.length;
    const other = field === 'label' ? 'amount' : 'label';

    if (e.key === 'Tab') {
      e.preventDefault();
      onCommit();
    } else if (e.key === 'Escape') {
      e.preventDefault();
      onCancel?.();
    } else if (e.altKey && !ctrl && (e.key === 'Backspace' || e.key === 'Delete')) {
      e.preventDefault();
      remove(index);
    } else if (plain && e.key === 'Enter') {
      e.preventDefault();
      if (e.shiftKey) {
        if (index > 0) focus(index - 1, field);
      } else if (field === 'label') {
        focus(index, 'amount');
      } else if (index + 1 < items.length) {
        focus(index + 1, 'label');
      } else {
        add(items.length);
      }
    } else if ((plain && e.key === 'ArrowDown') || (ctrl && e.code === 'KeyJ') || (vim && e.key === 'j')) {
      e.preventDefault();
      if (index + 1 < items.length) focus(index + 1, field);
      else add(items.length);
    } else if ((plain && e.key === 'ArrowUp') || (ctrl && e.code === 'KeyK') || (vim && e.key === 'k')) {
      e.preventDefault();
      if (index > 0) focus(index - 1, field);
    } else if (plain && !e.shiftKey && ((e.key === 'ArrowRight' && atEnd && field === 'label') || (e.key === 'ArrowLeft' && atStart && field === 'amount'))) {
      e.preventDefault();
      focus(index, other, field === 'label' ? 0 : undefined);
    } else if (plain && e.key === 'Backspace' && field === 'label' && atStart && !items[index].label && !items[index].amount && items.length > 1) {
      e.preventDefault();
      remove(index);
    }
  };

  return (
    <div ref={rootRef} className="qn-pie-editor">
      <div className="qn-pie-preview" aria-hidden="true" dangerouslySetInnerHTML={{ __html: preview }} />
      <div className="qn-pie-side">
        <div className="qn-pie-list subtle-scrollbar" role="list" aria-label="Slices">
          {items.map((item, index) => (
            <div key={index} role="listitem" className={`qn-pie-slice${index === current ? ' is-current' : ''}`}>
              <span className={`qn-pie-swatch qn-chart-swatch-${index % CHART_COLORS}`} aria-hidden="true" />
              <input
                data-slice={index}
                data-field="label"
                className="qn-pie-input qn-pie-name"
                placeholder={`Slice ${index + 1}`}
                aria-label={`Slice ${index + 1} name`}
                value={item.label}
                spellCheck={false}
                autoComplete="off"
                onChange={(e) => update(index, 'label', e.target.value)}
                onKeyDown={(e) => handleKeyDown(e, index, 'label')}
                onFocus={() => setCurrent(index)}
              />
              <input
                data-slice={index}
                data-field="amount"
                className="qn-pie-input qn-pie-amount"
                placeholder="0"
                aria-label={`Slice ${index + 1} amount`}
                inputMode="decimal"
                value={item.amount}
                autoComplete="off"
                onChange={(e) => update(index, 'amount', e.target.value)}
                onKeyDown={(e) => handleKeyDown(e, index, 'amount')}
                onFocus={() => setCurrent(index)}
              />
              <span className="qn-pie-share">{shares.has(index) ? formatShare(shares.get(index)) : ''}</span>
              {/* For the mouse; from the keyboard, Alt+Backspace. */}
              <button
                type="button"
                tabIndex={-1}
                className="qn-pie-remove"
                aria-label={`Remove ${item.label || `slice ${index + 1}`}`}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => remove(index)}
              >
                ×
              </button>
            </div>
          ))}
        </div>
        <div className="qn-pie-footer">
          <button
            type="button"
            tabIndex={-1}
            className="qn-pie-add"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => add(items.length)}
          >
            + Slice
          </button>
          <span className="qn-pie-total">
            {slices.length ? `${slices.length} ${slices.length === 1 ? 'slice' : 'slices'} · total ${Math.round(total * 100) / 100}` : 'Add amounts to see the chart'}
          </span>
        </div>
        <span className="qn-pie-hint">Enter next · ↑ ↓ move · Backspace on an empty slice or Alt+Backspace removes it</span>
      </div>
    </div>
  );
}
