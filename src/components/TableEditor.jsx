import React, { useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  activeArgument,
  cellName,
  columnLabel,
  createTableEvaluator,
  formulaCompletion,
  formulaReferences,
  formulaSignatureAt,
  highlightFormula,
  parseClipboardGrid
} from '../lib/tableFormula';
import {
  deleteColumn,
  deleteRow,
  insertColumn,
  insertRow,
  parseTableData,
  pasteGrid,
  rectangularRows,
  serializeTableData,
  sortByColumn
} from '../lib/tableData';

const isFormula = (text) => String(text ?? '').trimStart().startsWith('=');

// ---- Formula field ----------------------------------------------------------------
// A text field that colors a formula as it's typed — functions, each reference
// in its own color (the same as its cells' outline in the grid), text, numbers —
// and offers the functions while a name is typed, Excel-style: ↑ / ↓ (or
// Ctrl+J / Ctrl+K) choose, Tab or Enter insert, Esc closes the list. The colors
// are a copy of the text laid under the field, whose own text is transparent,
// kept scrolled with it. `onAssist` hears which function call the caret is in.
function FormulaField({ value, onChange, inputRef, highlight = true, onKeyDown, onAssist, onFocus, onBlur, className = '', ...props }) {
  const ownRef = useRef(null);
  const ref = inputRef || ownRef;
  const [focused, setFocused] = useState(false);
  const [scrollLeft, setScrollLeft] = useState(0);
  const [completion, setCompletion] = useState(null);
  const [popup, setPopup] = useState(null);
  // The text the list was closed on with Esc: it stays closed until the text changes.
  const dismissedRef = useRef(null);
  // Where the caret goes once a picked function is in.
  const pendingCaretRef = useRef(null);

  const colored = highlight && focused && isFormula(value);
  const tokens = useMemo(() => (colored ? highlightFormula(value) : null), [colored, value]);

  // The list and the argument hint follow the caret.
  const inspect = () => {
    const input = ref.current;
    if (!input || document.activeElement !== input) return;
    setScrollLeft(input.scrollLeft);
    const caret = input.selectionStart ?? input.value.length;
    const collapsed = input.selectionStart === input.selectionEnd;
    const found = collapsed && dismissedRef.current !== input.value ? formulaCompletion(input.value, caret) : null;
    setCompletion((current) => (found
      ? { ...found, selected: current && current.prefix === found.prefix ? Math.min(current.selected, found.items.length - 1) : 0 }
      : null));
    onAssist?.(isFormula(input.value) ? formulaSignatureAt(input.value, caret) : null);
  };

  // A picked function's caret; and a fresh look whenever the text changes or
  // the field gets the focus (the text it shows can change as it does).
  useLayoutEffect(() => {
    const input = ref.current;
    if (!input) return;
    if (pendingCaretRef.current != null) {
      const caret = pendingCaretRef.current;
      pendingCaretRef.current = null;
      input.setSelectionRange(caret, caret);
    }
    if (focused) inspect();
  }, [value, focused]);

  // The list sits under the field, or over it when there's no room below.
  useLayoutEffect(() => {
    const input = ref.current;
    if (!completion || !input) {
      setPopup(null);
      return;
    }
    const rect = input.getBoundingClientRect();
    const below = window.innerHeight - rect.bottom > 220;
    setPopup(below ? { left: rect.left, top: rect.bottom + 4 } : { left: rect.left, bottom: window.innerHeight - rect.top + 4 });
  }, [completion]);

  const accept = (fn) => {
    const input = ref.current;
    if (!completion || !input || !fn) return;
    const text = input.value;
    const called = text[completion.end] === '(';
    pendingCaretRef.current = completion.start + fn.name.length + 1;
    setCompletion(null);
    onChange(`${text.slice(0, completion.start)}${fn.name}${called ? '' : '('}${text.slice(completion.end)}`);
  };

  const handleKeyDown = (e) => {
    if (completion && !e.nativeEvent.isComposing) {
      const count = completion.items.length;
      const ctrl = (e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey;
      const plain = !e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey;
      let step = 0;
      if ((plain && e.key === 'ArrowDown') || (ctrl && e.code === 'KeyJ')) step = 1;
      else if ((plain && e.key === 'ArrowUp') || (ctrl && e.code === 'KeyK')) step = -1;
      if (step) {
        e.preventDefault();
        setCompletion({ ...completion, selected: (completion.selected + step + count) % count });
        return;
      }
      if (plain && (e.key === 'Tab' || e.key === 'Enter')) {
        e.preventDefault();
        accept(completion.items[completion.selected]);
        return;
      }
      if (e.key === 'Escape') {
        e.preventDefault();
        dismissedRef.current = ref.current?.value ?? null;
        setCompletion(null);
        return;
      }
    }
    onKeyDown?.(e);
  };

  return (
    <span className={`qn-fx-field${colored ? ' is-colored' : ''} ${className}`}>
      {colored && (
        <span className="qn-fx-mirror" aria-hidden="true">
          <span style={{ transform: `translateX(${-scrollLeft}px)` }}>
            {tokens.map((token, index) => (
              <span key={index} className={`qn-fx-${token.kind}`} data-color={token.color}>{token.text}</span>
            ))}
          </span>
        </span>
      )}
      <input
        ref={ref}
        value={value}
        spellCheck={false}
        autoComplete="off"
        onChange={(e) => {
          onChange(e.target.value);
          inspect();
        }}
        onSelect={inspect}
        onScroll={(e) => setScrollLeft(e.currentTarget.scrollLeft)}
        onKeyDown={handleKeyDown}
        onFocus={(e) => {
          setFocused(true);
          onFocus?.(e);
        }}
        onBlur={(e) => {
          setFocused(false);
          setCompletion(null);
          onBlur?.(e);
        }}
        {...props}
      />
      {completion && popup && (
        // A press on the list keeps the focus (and caret) in the field.
        <span className="qn-fx-menu" role="listbox" aria-label="Functions" style={popup} onMouseDown={(e) => e.preventDefault()}>
          {completion.items.map((fn, index) => (
            <span
              key={fn.name}
              role="option"
              aria-selected={index === completion.selected}
              className="qn-fx-item"
              onMouseDown={(e) => {
                e.preventDefault();
                if (e.button === 0) accept(fn);
              }}
              onMouseMove={() => {
                if (index !== completion.selected) setCompletion({ ...completion, selected: index });
              }}
            >
              <span className="qn-fx-item-name">{fn.name}</span>
              <span className="qn-fx-item-args">({fn.args.join(', ')})</span>
            </span>
          ))}
          <span className="qn-fx-item-desc">{completion.items[completion.selected]?.description}</span>
        </span>
      )}
    </span>
  );
}

// The argument hint: the function, its arguments with the one being typed
// picked out, what it does.
function SignatureHint({ signature }) {
  const { fn, argIndex } = signature;
  const current = activeArgument(fn, argIndex);
  return (
    <span className="qn-sheet-signature">
      <span className="qn-fx-function">{fn.name}</span>
      (
      {fn.args.map((arg, index) => (
        <React.Fragment key={index}>
          {index > 0 && ', '}
          <span className={index === current ? 'is-current' : undefined}>{arg}</span>
        </React.Fragment>
      ))}
      )
      <span className="qn-sheet-signature-desc">{fn.description}</span>
    </span>
  );
}

// ---- Cell menu ---------------------------------------------------------------------
// Right-click, Ctrl+. or Shift+F10 on a cell: rows, columns, sorting and the
// header row. ↑ / ↓ or j / k move, Enter or Space runs, Esc closes.
function SheetMenu({ at, items, onPick, onClose }) {
  const menuRef = useRef(null);
  const enabled = items.map((item, index) => (item.separator ? -1 : index)).filter((index) => index >= 0);
  const [active, setActive] = useState(enabled[0]);
  const [place, setPlace] = useState({ left: at.x, top: at.y });

  useLayoutEffect(() => {
    const menu = menuRef.current;
    if (!menu) return;
    menu.focus();
    const rect = menu.getBoundingClientRect();
    setPlace({
      left: Math.max(8, Math.min(at.x, window.innerWidth - rect.width - 8)),
      top: Math.max(8, Math.min(at.y, window.innerHeight - rect.height - 8))
    });
  }, []);

  const handleKeyDown = (e) => {
    const move = (step) => {
      const position = enabled.indexOf(active);
      setActive(enabled[(position + step + enabled.length) % enabled.length]);
    };
    if (e.key === 'ArrowDown' || e.key === 'j') {
      e.preventDefault();
      move(1);
    } else if (e.key === 'ArrowUp' || e.key === 'k') {
      e.preventDefault();
      move(-1);
    } else if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      onPick(items[active].id);
    } else if (e.key === 'Escape' || e.key === 'Tab') {
      e.preventDefault();
      onClose();
    }
  };

  return (
    <>
      <span className="qn-sheet-backdrop" onMouseDown={(e) => { e.preventDefault(); onClose(); }} />
      <span ref={menuRef} className="qn-sheet-menu" role="menu" tabIndex={-1} style={place} onKeyDown={handleKeyDown}>
        {items.map((item, index) => (item.separator ? (
          <span key={`separator-${index}`} className="qn-sheet-menu-separator" role="separator" />
        ) : (
          <span
            key={item.id}
            role="menuitem"
            aria-checked={item.checked}
            data-active={index === active || undefined}
            className="qn-sheet-menu-item"
            onMouseMove={() => setActive(index)}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => onPick(item.id)}
          >
            <span>{item.label}</span>
            {item.hint && <span className="qn-sheet-menu-hint">{item.hint}</span>}
          </span>
        )))}
      </span>
    </>
  );
}

// ---- Table editor ------------------------------------------------------------------
// A spreadsheet grid. Every cell is a field; the one you're in shows what you
// wrote (a formula colored as you type), the others what they come to. The
// formula bar above edits the same cell with room to spare. While a formula is
// being written, a click on a cell puts its reference in (Shift+click makes a
// range from the last one); the cells it refers to are outlined in their
// reference's color. Rows and columns come and go from the cell menu or
// Alt+arrows, and references move with them. Pasting cells from a spreadsheet
// fills the grid from the cell you're in.
export default function TableEditor({ value, onChange, onCommit, onCancel }) {
  const [table, setTable] = useState(() => {
    const parsed = parseTableData(value);
    return { ...parsed, rows: rectangularRows(parsed.rows) };
  });
  const [active, setActive] = useState({ r: 0, c: 0 });
  // Which field has the focus: the active cell ('cell'), the formula bar ('bar') or neither.
  const [focusTarget, setFocusTarget] = useState(null);
  const [signature, setSignature] = useState(null);
  const [menu, setMenu] = useState(null);
  const [, setRenderTick] = useState(0);
  const rootRef = useRef(null);
  const barRef = useRef(null);
  // Where the focus goes after the next render: { r, c } / { bar: true }, with `caret`.
  const pendingFocusRef = useRef({ r: 0, c: 0 });
  // The reference a click last put into a formula, so the next click replaces
  // it (or Shift+click turns it into a range).
  const lastInsertRef = useRef(null);

  const { rows } = table;
  const colCount = rows[0]?.length || 1;
  const evaluator = useMemo(() => createTableEvaluator(rows), [rows]);
  const rawAt = (r, c) => rows[r]?.[c] ?? '';
  const activeRaw = rawAt(active.r, active.c);

  const push = (next) => {
    const normalized = { ...next, rows: rectangularRows(next.rows) };
    setTable(normalized);
    onChange(serializeTableData(normalized));
  };

  const updateCell = (r, c, text) => {
    push({ ...table, rows: rows.map((row, index) => (index === r ? row.map((cell, col) => (col === c ? text : cell)) : row)) });
  };

  const cellInput = (r, c) => rootRef.current?.querySelector(`input[data-cell="${r}:${c}"]`);

  useLayoutEffect(() => {
    const pending = pendingFocusRef.current;
    if (!pending) return;
    pendingFocusRef.current = null;
    const input = pending.bar ? barRef.current : cellInput(pending.r, pending.c);
    if (!input) return;
    input.focus();
    const caret = pending.caret ?? input.value.length;
    input.setSelectionRange(caret, caret);
  });

  const focusCell = (r, c, caret) => {
    setActive({ r, c });
    pendingFocusRef.current = { r, c, caret };
    setRenderTick((tick) => tick + 1);
  };

  const moveDown = (r, c) => {
    if (r + 1 < rows.length) {
      focusCell(r + 1, c);
    } else {
      push(insertRow(table, rows.length));
      focusCell(r + 1, c);
    }
  };

  const edits = {
    'row-above': (r, c) => [insertRow(table, r), r, c],
    'row-below': (r, c) => [insertRow(table, r + 1), r + 1, c],
    'col-left': (r, c) => [insertColumn(table, c), r, c],
    'col-right': (r, c) => [insertColumn(table, c + 1), r, c + 1],
    'delete-row': (r, c) => [deleteRow(table, r), Math.min(r, Math.max(0, rows.length - 2)), c],
    'delete-col': (r, c) => [deleteColumn(table, c), r, Math.min(c, Math.max(0, colCount - 2))],
    'sort-asc': (r, c) => [sortByColumn(table, c), r, c],
    'sort-desc': (r, c) => [sortByColumn(table, c, true), r, c],
    header: (r, c) => [{ ...table, header: !table.header }, r, c]
  };

  const runEdit = (id, r, c) => {
    const [next, nextR, nextC] = edits[id](r, c);
    push(next);
    focusCell(nextR, nextC);
  };

  const openMenu = (r, c, at) => {
    const input = cellInput(r, c);
    const rect = input?.getBoundingClientRect();
    setActive({ r, c });
    setMenu({ r, c, at: at || { x: rect ? rect.left : 0, y: rect ? rect.bottom + 2 : 0 } });
  };

  const closeMenu = () => {
    const { r, c } = menu;
    setMenu(null);
    focusCell(r, c);
  };

  // Keys every field shares: Tab inserts the table, Esc cancels, Alt+arrows
  // add rows and columns, Alt+Delete removes them, the menu keys.
  const handleSharedKeys = (e, r, c) => {
    if (e.key === 'Tab') {
      e.preventDefault();
      onCommit();
      return true;
    }
    if (e.key === 'Escape') {
      e.preventDefault();
      onCancel?.();
      return true;
    }
    const ctrl = e.ctrlKey || e.metaKey;
    if (e.altKey && !ctrl) {
      const id = e.key === 'ArrowUp' ? 'row-above'
        : e.key === 'ArrowDown' ? 'row-below'
          : e.key === 'ArrowLeft' ? 'col-left'
            : e.key === 'ArrowRight' ? 'col-right'
              : (e.key === 'Delete' || e.key === 'Backspace') ? (e.shiftKey ? 'delete-col' : 'delete-row')
                : null;
      if (id) {
        e.preventDefault();
        runEdit(id, r, c);
        return true;
      }
    }
    if ((ctrl && e.key === '.') || (e.shiftKey && e.key === 'F10') || e.key === 'ContextMenu') {
      e.preventDefault();
      openMenu(r, c);
      return true;
    }
    return false;
  };

  const handleCellKeyDown = (e, r, c) => {
    if (e.nativeEvent.isComposing || handleSharedKeys(e, r, c)) return;
    const input = e.currentTarget;
    const ctrl = (e.ctrlKey || e.metaKey) && !e.altKey;
    const plain = !e.ctrlKey && !e.metaKey && !e.altKey;
    // j / k move only from an empty cell (anywhere else they're letters).
    const vim = plain && !e.shiftKey && !input.value;
    const atStart = input.selectionStart === 0 && input.selectionEnd === 0;
    const atEnd = input.selectionStart === input.value.length && input.selectionEnd === input.value.length;

    if ((plain && e.key === 'ArrowDown') || (ctrl && e.code === 'KeyJ') || (vim && e.key === 'j') || (plain && !e.shiftKey && e.key === 'Enter')) {
      e.preventDefault();
      moveDown(r, c);
    } else if ((plain && e.key === 'ArrowUp') || (ctrl && e.code === 'KeyK') || (vim && e.key === 'k') || (plain && e.shiftKey && e.key === 'Enter')) {
      e.preventDefault();
      if (r > 0) focusCell(r - 1, c);
    } else if (plain && !e.shiftKey && e.key === 'ArrowRight' && atEnd) {
      if (c + 1 < colCount) {
        e.preventDefault();
        focusCell(r, c + 1);
      }
    } else if (plain && !e.shiftKey && e.key === 'ArrowLeft' && atStart) {
      if (c > 0) {
        e.preventDefault();
        focusCell(r, c - 1, 0);
      }
    } else if (plain && e.key === 'Backspace' && !input.value && rows.length > 1 && rows[r].every((cell) => !cell)) {
      // Backspace in an empty row takes the row away.
      e.preventDefault();
      push(deleteRow(table, r));
      focusCell(Math.max(0, r - 1), c);
    }
  };

  // The formula bar: Enter moves down (Shift+Enter up) like a cell, Esc goes back
  // to the cell (it doesn't cancel the table).
  const handleBarKeyDown = (e) => {
    if (e.nativeEvent.isComposing) return;
    if (e.key === 'Escape') {
      e.preventDefault();
      focusCell(active.r, active.c);
      return;
    }
    if (handleSharedKeys(e, active.r, active.c)) return;
    if (e.key === 'Enter' && !e.ctrlKey && !e.metaKey && !e.altKey) {
      e.preventDefault();
      if (e.shiftKey) focusCell(Math.max(0, active.r - 1), active.c);
      else moveDown(active.r, active.c);
    }
  };

  // While a formula is being written (in the active cell or the bar), a click
  // on another cell puts its reference in at the caret — where a value can go —
  // or replaces the one the last click put in; Shift+click makes a range from it.
  const handleCellMouseDown = (e, r, c) => {
    if (e.button !== 0 || !focusTarget) return;
    const field = focusTarget === 'bar' ? barRef.current : cellInput(active.r, active.c);
    if (!field || document.activeElement !== field || !isFormula(field.value)) return;
    if (focusTarget === 'cell' && r === active.r && c === active.c) return;
    const text = field.value;
    const caret = field.selectionStart ?? text.length;
    const last = lastInsertRef.current;
    const continuing = last && last.target === focusTarget && last.value === text && last.end === caret;
    if (!continuing && !/[=(,;+\-*/^&<>:]$/.test(text.slice(0, caret).replace(/\s+$/, ''))) return;
    e.preventDefault();
    const range = e.shiftKey && continuing;
    const ref = range ? `${cellName(last.anchor.r, last.anchor.c)}:${cellName(r, c)}` : cellName(r, c);
    const start = continuing ? last.start : caret;
    const end = continuing ? last.end : (field.selectionEnd ?? caret);
    const next = text.slice(0, start) + ref + text.slice(end);
    lastInsertRef.current = { target: focusTarget, start, end: start + ref.length, anchor: range ? last.anchor : { r, c }, value: next };
    updateCell(active.r, active.c, next);
    pendingFocusRef.current = focusTarget === 'bar' ? { bar: true, caret: start + ref.length } : { r: active.r, c: active.c, caret: start + ref.length };
  };

  // The cells the formula being written refers to, outlined in the color of
  // their reference (only a range's outer edges).
  const editingFormula = Boolean(focusTarget) && isFormula(activeRaw);
  const referenced = useMemo(() => {
    const map = new Map();
    if (!editingFormula) return map;
    formulaReferences(activeRaw).forEach(({ r1, c1, r2, c2, color }) => {
      for (let r = r1; r <= Math.min(r2, rows.length - 1); r += 1) {
        for (let c = c1; c <= Math.min(c2, colCount - 1); c += 1) {
          map.set(`${r},${c}`, { color, top: r === r1, bottom: r === r2, left: c === c1, right: c === c2 });
        }
      }
    });
    return map;
  }, [editingFormula, activeRaw, rows.length, colCount]);

  const referenceStyle = (mark) => {
    if (!mark) return undefined;
    const color = `var(--qn-ref-${mark.color})`;
    const edges = [
      mark.top && `inset 0 2px 0 ${color}`,
      mark.bottom && `inset 0 -2px 0 ${color}`,
      mark.left && `inset 2px 0 0 ${color}`,
      mark.right && `inset -2px 0 0 ${color}`
    ].filter(Boolean);
    return { boxShadow: edges.join(', '), background: `color-mix(in srgb, ${color} 9%, transparent)` };
  };

  const editingCell = (r, c) => focusTarget === 'cell' && active.r === r && active.c === c;

  // Columns as wide as what their cells show (between 4 and 36 characters) — a
  // long formula being written scrolls in its cell instead of widening the
  // column; the formula bar shows all of it.
  const widths = useMemo(() => Array.from({ length: colCount }, (_, c) => {
    let longest = 4;
    rows.forEach((row, r) => {
      longest = Math.max(longest, [...String(evaluator.displayAt(r, c) ?? '')].length);
    });
    return Math.min(longest, 36);
  }), [rows, colCount, evaluator]);

  const menuItems = menu ? [
    { id: 'row-above', label: 'Insert row above', hint: 'Alt+↑' },
    { id: 'row-below', label: 'Insert row below', hint: 'Alt+↓' },
    { id: 'col-left', label: 'Insert column left', hint: 'Alt+←' },
    { id: 'col-right', label: 'Insert column right', hint: 'Alt+→' },
    { separator: true },
    { id: 'delete-row', label: `Delete row ${menu.r + 1}`, hint: 'Alt+Del' },
    { id: 'delete-col', label: `Delete column ${columnLabel(menu.c)}`, hint: 'Alt+Shift+Del' },
    { separator: true },
    { id: 'sort-asc', label: `Sort by ${columnLabel(menu.c)}, A → Z` },
    { id: 'sort-desc', label: `Sort by ${columnLabel(menu.c)}, Z → A` },
    { separator: true },
    { id: 'header', label: 'Header row', hint: table.header ? 'On' : 'Off', checked: table.header }
  ] : [];

  return (
    <div ref={rootRef} className="qn-sheet">
      <div className="qn-sheet-bar">
        <span className="qn-sheet-name">{cellName(active.r, active.c)}</span>
        <FormulaField
          inputRef={barRef}
          className="qn-sheet-formula"
          value={activeRaw}
          highlight
          placeholder="Value, or = for a formula"
          aria-label={`Contents of ${cellName(active.r, active.c)}`}
          onChange={(text) => {
            lastInsertRef.current = null;
            updateCell(active.r, active.c, text);
          }}
          onKeyDown={handleBarKeyDown}
          onAssist={setSignature}
          onFocus={() => setFocusTarget('bar')}
          onBlur={() => setFocusTarget((target) => (target === 'bar' ? null : target))}
        />
      </div>

      <div className="qn-sheet-scroll subtle-scrollbar">
        <table className="qn-sheet-grid">
          <colgroup>
            <col className="qn-sheet-gutter-col" />
            {widths.map((width, c) => <col key={c} style={{ width: `calc(${width}ch + 22px)` }} />)}
          </colgroup>
          <thead>
            <tr>
              <th className="qn-sheet-corner" aria-hidden="true" />
              {Array.from({ length: colCount }, (_, c) => (
                <th key={c} className={`qn-sheet-colhead${c === active.c ? ' is-active' : ''}`}>{columnLabel(c)}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((row, r) => (
              <tr key={r} className={table.header && r === 0 ? 'is-header' : undefined}>
                <th className={`qn-sheet-rowhead${r === active.r ? ' is-active' : ''}`}>{r + 1}</th>
                {row.map((cell, c) => {
                  const editing = editingCell(r, c);
                  const kind = evaluator.kindAt(r, c);
                  const classes = [
                    'qn-sheet-cell',
                    active.r === r && active.c === c ? 'is-active' : '',
                    !editing && kind === 'number' ? 'is-number' : '',
                    !editing && kind === 'boolean' ? 'is-boolean' : '',
                    !editing && kind === 'error' ? 'is-error' : '',
                    !editing && evaluator.isFormulaAt(r, c) ? 'is-result' : ''
                  ].filter(Boolean).join(' ');
                  return (
                    <td
                      key={c}
                      className={classes}
                      style={referenceStyle(referenced.get(`${r},${c}`))}
                      onMouseDown={(e) => handleCellMouseDown(e, r, c)}
                      onContextMenu={(e) => {
                        e.preventDefault();
                        openMenu(r, c, { x: e.clientX, y: e.clientY });
                      }}
                    >
                      <FormulaField
                        value={editing ? cell : evaluator.displayAt(r, c)}
                        highlight={editing}
                        data-cell={`${r}:${c}`}
                        aria-label={cellName(r, c)}
                        onChange={(text) => {
                          lastInsertRef.current = null;
                          updateCell(r, c, text);
                        }}
                        onKeyDown={(e) => handleCellKeyDown(e, r, c)}
                        onAssist={setSignature}
                        onFocus={() => {
                          if (active.r !== r || active.c !== c) lastInsertRef.current = null;
                          setActive({ r, c });
                          setFocusTarget('cell');
                        }}
                        onBlur={() => setFocusTarget((target) => (target === 'cell' ? null : target))}
                        onPaste={(e) => {
                          const grid = parseClipboardGrid(e.clipboardData?.getData('text/plain'));
                          if (!grid) return;
                          e.preventDefault();
                          push(pasteGrid(table, r, c, grid));
                          focusCell(r, c);
                        }}
                      />
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <div className="qn-sheet-status">
        <span className="qn-sheet-hint">
          {signature && editingFormula
            ? <SignatureHint signature={signature} />
            : 'Type = for a formula · right-click or Ctrl+. for rows, columns and sorting'}
        </span>
        <span className="qn-sheet-size">{rows.length} × {colCount}</span>
      </div>

      {menu && (
        <SheetMenu
          at={menu.at}
          items={menuItems}
          onPick={(id) => {
            const { r, c } = menu;
            setMenu(null);
            runEdit(id, r, c);
          }}
          onClose={closeMenu}
        />
      )}
    </div>
  );
}
