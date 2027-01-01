// GFM tables, edited where they are: the table reads like a document table
// (no card), a click puts a text field in the cell, and every change is
// written back to the note's Markdown as an aligned pipe table. Cells starting
// with `=` are spreadsheet formulas (lib/tableFormula.js), shown as their
// result; the cell being edited shows the formula and outlines what it uses.
import { WidgetType } from '@codemirror/view';
import { undo, redo } from '@codemirror/commands';
import { contextOf } from './context.js';
import { ICONS } from './icons.js';
import { parseTable, serializeTable } from '../lib/markdownTable.js';
import {
  cellName,
  createTableEvaluator,
  formulaReferences,
  parseClipboardGrid
} from '../lib/tableFormula.js';
import { deleteColumn, deleteRow, insertColumn, insertRow, pasteGrid, sortByColumn } from '../lib/tableData.js';

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text != null) node.textContent = text;
  return node;
}

function escapeHtml(text) {
  return String(text).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

// A cell's text with light inline Markdown: bold, italic, code, strike, links.
function inlineHtml(text) {
  let html = escapeHtml(text);
  html = html
    .replace(/`([^`]+)`/g, '<code>$1</code>')
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
    .replace(/(^|[^*])\*([^*\s][^*]*)\*/g, '$1<em>$2</em>')
    .replace(/~~([^~]+)~~/g, '<s>$1</s>')
    .replace(/\[\[([^\]|]+)\|([^\]]+)\]\]/g, '<span class="cm-cell-link" data-target="$1">$2</span>')
    .replace(/\[\[([^\]]+)\]\]/g, '<span class="cm-cell-link" data-target="$1">$1</span>')
    .replace(/\[([^\]]+)\]\((https?:[^)\s]+)\)/g, '<span class="cm-cell-link" data-href="$2">$1</span>');
  return html;
}

const TOOL_ICONS = ICONS;

const ALIGN_CYCLE = [null, 'center', 'right', 'left'];

// The tables with a cell being written.
const writing = new Set();

// Hands what is being typed in a table's cell to its note now, in `view` or
// everywhere: a cell writes only a moment after typing stops.
export function commitCells(view) {
  for (const table of [...writing]) if (table.view === view) table.commit({ keepEditing: true });
}
export function commitOpenCells() {
  for (const table of [...writing]) table.commit({ keepEditing: true });
}

class TableController {
  constructor(view, source) {
    this.view = view;
    this.source = source;
    this.table = parseTable(source);
    this.active = null; // { r, c } of the cell being edited
    this.focus = { r: 0, c: 0 }; // the cell the tools act on
    this.input = null;
    this.commitTimer = null;

    this.dom = el('div', 'cm-table-wrap');
    this.dom.qnTable = this;
    this.tools = el('div', 'cm-table-tools');
    this.scroller = el('div', 'cm-table-scroll');
    this.tableEl = el('table', 'cm-table');
    this.scroller.append(this.tableEl);
    this.addRow = el('button', 'cm-table-add cm-table-add-row');
    this.addRow.type = 'button';
    this.addRow.title = 'Add row';
    this.addRow.innerHTML = TOOL_ICONS.plus;
    this.addCol = el('button', 'cm-table-add cm-table-add-col');
    this.addCol.type = 'button';
    this.addCol.title = 'Add column';
    this.addCol.innerHTML = TOOL_ICONS.plus;
    this.status = el('div', 'cm-table-status');
    this.dom.append(this.tools, this.scroller, this.addRow, this.addCol, this.status);
    this.buildTools();

    this.addRow.addEventListener('mousedown', (event) => {
      event.preventDefault();
      this.edit((t) => insertRowAt(t, t.rows.length), { r: this.table.rows.length, c: 0 });
    });
    this.addCol.addEventListener('mousedown', (event) => {
      event.preventDefault();
      const c = this.table.rows[0].length;
      this.edit((t) => insertColAt(t, c), { r: 0, c });
    });
    this.tableEl.addEventListener('mousedown', (event) => {
      const cell = event.target.closest('td, th');
      if (!cell || event.target === this.input) return;
      const link = event.target.closest('.cm-cell-link');
      if (link && !this.active) {
        const ctx = contextOf(this.view);
        event.preventDefault();
        if (link.dataset.href) ctx.openUrl?.(link.dataset.href);
        else if (link.dataset.target) ctx.openLink?.(link.dataset.target);
        return;
      }
      event.preventDefault();
      const r = Number(cell.dataset.r);
      const c = Number(cell.dataset.c);
      if (this.active && this.input && this.isFormulaInput() && (this.active.r !== r || this.active.c !== c)) {
        // Clicking another cell while writing a formula puts its name in.
        this.insertReference(r, c, event.shiftKey);
        return;
      }
      this.startEdit(r, c, { caret: 'end' });
    });
    this.render();
  }

  buildTools() {
    const tool = (icon, label, action) => {
      const button = el('button', 'cm-table-tool');
      button.type = 'button';
      button.title = label;
      button.setAttribute('aria-label', label);
      button.innerHTML = TOOL_ICONS[icon];
      button.addEventListener('mousedown', (event) => {
        event.preventDefault();
        action();
      });
      return button;
    };
    const at = () => this.active || this.focus;
    this.tools.append(
      tool('rowBelow', 'Insert row below (Alt+↓)', () => {
        const { r, c } = at();
        this.edit((t) => insertRowAt(t, r + 1), { r: r + 1, c });
      }),
      tool('colRight', 'Insert column right (Alt+→)', () => {
        const { r, c } = at();
        this.edit((t) => insertColAt(t, c + 1), { r, c: c + 1 });
      }),
      tool('delRow', 'Delete row (Alt+Delete)', () => {
        const { r, c } = at();
        if (r === 0 && this.table.rows.length > 1) return;
        this.edit((t) => removeRow(t, r), { r: Math.max(0, Math.min(r, this.table.rows.length - 2)), c });
      }),
      tool('delCol', 'Delete column (Alt+Shift+Delete)', () => {
        const { r, c } = at();
        this.edit((t) => removeCol(t, c), { r, c: Math.max(0, Math.min(c, this.table.rows[0].length - 2)) });
      }),
      el('span', 'cm-table-tools-sep'),
      tool('align', 'Align column', () => {
        const { c } = at();
        this.edit((t) => {
          const align = [...t.align];
          align[c] = ALIGN_CYCLE[(ALIGN_CYCLE.indexOf(align[c] ?? null) + 1) % ALIGN_CYCLE.length];
          return { ...t, align };
        }, this.active);
      }),
      tool('sort', 'Sort by column', () => {
        const { c } = at();
        this.sortDescending = !this.sortDescending;
        this.edit((t) => {
          const sorted = sortByColumn({ header: true, rows: t.rows }, c, !this.sortDescending);
          return { ...t, rows: sorted.rows };
        }, this.active);
      }),
      tool('source', 'Edit as Markdown', () => {
        this.commit();
        const from = this.position();
        if (from == null) return;
        contextOf(this.view).showTableSource?.(this.view, from);
      })
    );
  }

  // Where the table starts in the document, or null if it's gone.
  position() {
    try {
      const pos = this.view.posAtDOM(this.dom);
      return this.view.state.doc.sliceString(pos, pos + this.source.length) === this.source ? pos : this.findSource(pos);
    } catch {
      return null;
    }
  }

  findSource(near) {
    const text = this.view.state.doc.toString();
    let best = null;
    for (let at = text.indexOf(this.source); at !== -1; at = text.indexOf(this.source, at + 1)) {
      if (best == null || Math.abs(at - near) < Math.abs(best - near)) best = at;
    }
    return best;
  }

  update(source) {
    if (source === this.source) return;
    this.source = source;
    const before = this.active && this.table.rows[this.active.r]?.[this.active.c];
    this.table = parseTable(source);
    const active = this.active;
    const input = this.input && document.activeElement === this.input ? this.input : null;
    const caret = input && [input.selectionStart, input.selectionEnd];
    this.render();
    if (!active || !input) return;
    const r = Math.min(active.r, this.table.rows.length - 1);
    const c = Math.min(active.c, this.table.rows[0].length - 1);
    const isSame = r === active.r && c === active.c;
    this.startEdit(r, c);
    if (!isSame) return;
    // What's typed and not in the note yet stays, and so does the space before
    // the next word.
    const typed = input.value;
    if (typed.trim() !== before || typed.trim() === this.table.rows[r][c]) {
      this.input.value = typed;
      this.sizeTo(this.cellEl(r, c), typed);
      if (typed.trim() !== this.table.rows[r][c]) this.commitSoon();
    }
    this.input.setSelectionRange(...caret);
  }

  isFormulaInput() {
    return this.input?.value.trim().startsWith('=');
  }

  render() {
    const { rows, align } = this.table;
    const evaluator = createTableEvaluator(rows);
    this.tableEl.replaceChildren();
    const thead = el('thead');
    const tbody = el('tbody');
    rows.forEach((row, r) => {
      const tr = el('tr');
      row.forEach((raw, c) => {
        const cell = el(r === 0 ? 'th' : 'td');
        cell.dataset.r = String(r);
        cell.dataset.c = String(c);
        if (align[c]) cell.style.textAlign = align[c];
        const content = el('div', 'cm-cell-text');
        if (evaluator.isFormulaAt(r, c)) {
          const error = evaluator.errorAt(r, c);
          content.textContent = evaluator.displayAt(r, c);
          cell.classList.add('is-formula');
          if (error) cell.classList.add('is-error');
          cell.title = raw;
        } else {
          content.innerHTML = inlineHtml(raw) || '';
        }
        if (!align[c] && r > 0 && evaluator.kindAt(r, c) === 'number') cell.classList.add('is-number');
        if (!raw.trim()) content.innerHTML = '&#8203;';
        cell.append(content);
        tr.append(cell);
      });
      (r === 0 ? thead : tbody).append(tr);
    });
    this.tableEl.append(thead, tbody);
    this.input = null;
  }

  cellEl(r, c) {
    return this.tableEl.querySelector(`[data-r="${r}"][data-c="${c}"]`);
  }

  startEdit(r, c, { caret = 'end' } = {}) {
    if (this.active && (this.active.r !== r || this.active.c !== c)) this.commit();
    const cell = this.cellEl(r, c);
    if (!cell) return;
    this.tableEl.querySelectorAll('.is-editing').forEach((node) => {
      node.classList.remove('is-editing');
      node.querySelector('.cm-cell-input')?.remove();
    });
    this.active = { r, c };
    this.focus = { r, c };
    writing.add(this);
    const raw = this.table.rows[r][c];
    const input = el('input', 'cm-cell-input');
    input.value = raw;
    input.spellcheck = false;
    input.setAttribute('aria-label', `Cell ${cellName(r, c)}`);
    cell.classList.add('is-editing');
    cell.append(input);
    this.input = input;
    input.addEventListener('keydown', (event) => this.onKey(event));
    input.addEventListener('input', () => {
      this.sizeTo(cell, input.value);
      this.showReferences();
      this.commitSoon();
    });
    input.addEventListener('blur', () => {
      setTimeout(() => {
        if (this.active && this.input === input && document.activeElement !== input) this.stopEdit();
      }, 0);
    });
    input.addEventListener('paste', (event) => this.onPaste(event));
    this.sizeTo(cell, raw);
    input.focus({ preventScroll: true });
    if (caret === 'start') input.setSelectionRange(0, 0);
    else if (caret === 'all') input.select();
    else input.setSelectionRange(raw.length, raw.length);
    this.showReferences();
    cell.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
    this.dom.classList.add('is-active');
  }

  // The cell's text follows what's typed, so the column grows as it does.
  sizeTo(cell, value) {
    const text = cell.querySelector('.cm-cell-text');
    if (text) text.textContent = value || '​';
  }

  showReferences() {
    this.tableEl.querySelectorAll('[data-ref]').forEach((node) => node.removeAttribute('data-ref'));
    if (!this.input || !this.isFormulaInput()) {
      this.status.textContent = '';
      this.status.classList.remove('is-visible');
      return;
    }
    for (const ref of formulaReferences(this.input.value)) {
      for (let r = ref.r1; r <= ref.r2; r += 1) {
        for (let c = ref.c1; c <= ref.c2; c += 1) this.cellEl(r, c)?.setAttribute('data-ref', String(ref.color));
      }
    }
    const { r, c } = this.active;
    this.status.textContent = `${cellName(r, c)} · click a cell to reference it`;
    this.status.classList.add('is-visible');
  }

  insertReference(r, c, extend) {
    const input = this.input;
    const name = cellName(r, c);
    const start = input.selectionStart;
    const end = input.selectionEnd;
    const before = input.value.slice(0, start);
    const insert = extend && /[A-Z]+\d+$/.test(before) ? `:${name}` : name;
    input.value = before + insert + input.value.slice(end);
    input.setSelectionRange(start + insert.length, start + insert.length);
    input.focus();
    input.dispatchEvent(new Event('input'));
  }

  stopEdit() {
    clearTimeout(this.commitTimer);
    this.commit();
    this.active = null;
    writing.delete(this);
    this.dom.classList.remove('is-active');
    this.render();
    this.status.classList.remove('is-visible');
  }

  commitSoon() {
    clearTimeout(this.commitTimer);
    this.commitTimer = setTimeout(() => this.commit({ keepEditing: true }), 700);
  }

  // Write the cell being edited into the document.
  commit({ keepEditing = false } = {}) {
    clearTimeout(this.commitTimer);
    if (!this.active || !this.input) return;
    const { r, c } = this.active;
    const value = this.input.value;
    // A space at its end isn't kept in a table.
    if (this.table.rows[r]?.[c] === value.trim()) return;
    const rows = this.table.rows.map((row) => [...row]);
    rows[r][c] = value;
    this.write({ ...this.table, rows }, keepEditing);
  }

  write(table, keepEditing = false) {
    const from = this.position();
    if (from == null) return;
    const text = serializeTable(table);
    const to = from + this.source.length;
    this.source = text;
    this.table = parseTable(text);
    this.view.dispatch({ changes: { from, to, insert: text }, userEvent: 'input.table' });
    if (!keepEditing) return;
    // Keep the field as it is; only refresh the other cells' results.
    const evaluator = createTableEvaluator(this.table.rows);
    this.tableEl.querySelectorAll('td.is-formula, th.is-formula').forEach((cell) => {
      if (cell.classList.contains('is-editing')) return;
      const content = cell.querySelector('.cm-cell-text');
      if (content) content.textContent = evaluator.displayAt(Number(cell.dataset.r), Number(cell.dataset.c));
    });
  }

  // Apply a change to the table and go on editing `next` (or stop).
  edit(change, next) {
    if (this.active) this.commit();
    const table = change({ ...this.table, rows: this.table.rows.map((row) => [...row]), align: [...this.table.align] });
    this.write(table);
    this.render();
    if (next) this.startEdit(Math.min(next.r, this.table.rows.length - 1), Math.min(next.c, this.table.rows[0].length - 1), { caret: 'end' });
  }

  move(dr, dc, caret = 'end') {
    const { r, c } = this.active;
    const rows = this.table.rows.length;
    const cols = this.table.rows[0].length;
    let nr = r + dr;
    let nc = c + dc;
    if (nc >= cols) {
      nc = 0;
      nr += 1;
    } else if (nc < 0) {
      nc = cols - 1;
      nr -= 1;
    }
    if (nr < 0) {
      this.leave(-1);
      return;
    }
    if (nr >= rows) {
      if (dc !== 0 || dr > 0) {
        // Past the last row: a new one (Tab / Enter), like a spreadsheet.
        this.edit((t) => insertRowAt(t, t.rows.length), { r: rows, c: dc !== 0 ? 0 : c });
        return;
      }
      this.leave(1);
      return;
    }
    this.startEdit(nr, nc, { caret });
  }

  // Back to the text above (-1) or below (1) the table.
  leave(direction) {
    this.stopEdit();
    const from = this.position();
    if (from == null) return;
    const { state } = this.view;
    const to = from + this.source.length;
    let anchor;
    if (direction < 0) {
      anchor = from > 0 ? from - 1 : 0;
      if (from === 0) {
        this.view.dispatch({ changes: { from: 0, insert: '\n' }, selection: { anchor: 0 } });
        this.view.focus();
        return;
      }
    } else if (to >= state.doc.length) {
      this.view.dispatch({ changes: { from: to, insert: '\n' }, selection: { anchor: to + 1 } });
      this.view.focus();
      return;
    } else {
      anchor = to + 1;
    }
    this.view.dispatch({ selection: { anchor }, scrollIntoView: true });
    this.view.focus();
  }

  onKey(event) {
    // Keys that pick a character (Japanese, Chinese…) aren't for the table.
    if (event.isComposing) return;
    const input = event.target;
    const atStart = input.selectionStart === 0 && input.selectionEnd === 0;
    const atEnd = input.selectionStart === input.value.length && input.selectionEnd === input.value.length;
    const mod = event.ctrlKey || event.metaKey;
    const { r, c } = this.active;

    if (event.altKey && !mod) {
      const actions = {
        ArrowUp: () => this.edit((t) => insertRowAt(t, Math.max(1, r)), { r: Math.max(1, r), c }),
        ArrowDown: () => this.edit((t) => insertRowAt(t, r + 1), { r: r + 1, c }),
        ArrowLeft: () => this.edit((t) => insertColAt(t, c), { r, c }),
        ArrowRight: () => this.edit((t) => insertColAt(t, c + 1), { r, c: c + 1 }),
        Delete: () => (event.shiftKey
          ? this.edit((t) => removeCol(t, c), { r, c: Math.max(0, c - 1) })
          : r > 0 && this.edit((t) => removeRow(t, r), { r: r - 1, c })),
        Backspace: () => r > 0 && this.edit((t) => removeRow(t, r), { r: r - 1, c })
      };
      if (actions[event.key]) {
        event.preventDefault();
        actions[event.key]();
        return;
      }
    }
    if (mod && (event.key === 'z' || event.key === 'Z' || event.key === 'y')) {
      event.preventDefault();
      this.commit();
      const isRedo = event.key === 'y' || event.shiftKey;
      (isRedo ? redo : undo)(this.view);
      return;
    }
    switch (event.key) {
      case 'Enter':
        event.preventDefault();
        if (mod) this.leave(1);
        else this.move(event.shiftKey ? -1 : 1, 0, 'all');
        return;
      case 'Tab':
        event.preventDefault();
        this.move(0, event.shiftKey ? -1 : 1, 'all');
        return;
      case 'Escape':
        event.preventDefault();
        event.stopPropagation();
        this.leave(1);
        return;
      case 'ArrowUp':
        event.preventDefault();
        this.move(-1, 0);
        return;
      case 'ArrowDown':
        event.preventDefault();
        if (r === this.table.rows.length - 1) this.leave(1);
        else this.move(1, 0);
        return;
      case 'ArrowLeft':
        if (atStart && (c > 0 || r > 0)) {
          event.preventDefault();
          this.move(0, -1, 'end');
        }
        return;
      case 'ArrowRight':
        if (atEnd && (c < this.table.rows[0].length - 1 || r < this.table.rows.length - 1)) {
          event.preventDefault();
          this.move(0, 1, 'start');
        }
        return;
      case 'Backspace':
        if (!input.value && atStart && r > 0 && this.table.rows[r].every((cell, i) => i === c || !cell)) {
          // Backspace in an empty row removes it.
          event.preventDefault();
          this.edit((t) => removeRow(t, r), { r: r - 1, c });
        }
        return;
      default:
    }
  }

  onPaste(event) {
    const text = event.clipboardData?.getData('text/plain') || '';
    if (!/[\t\n]/.test(text.trim())) return;
    event.preventDefault();
    const grid = parseClipboardGrid(text);
    const { r, c } = this.active;
    this.edit((t) => {
      const pasted = pasteGrid({ header: true, rows: t.rows }, r, c, grid);
      return { ...t, rows: pasted.rows, align: Array.from({ length: pasted.rows[0].length }, (_, i) => t.align[i] ?? null) };
    }, { r, c });
  }

  // Put the caret into a cell (arrowing into the table from the text).
  enter(fromBelow) {
    const r = fromBelow ? this.table.rows.length - 1 : 0;
    this.startEdit(r, 0, { caret: 'end' });
  }

  // The view may show another note from now on: nothing more is written.
  destroy() {
    clearTimeout(this.commitTimer);
    this.active = null;
    this.input = null;
    writing.delete(this);
  }
}

function withAlign(t, align) {
  return { ...t, align };
}

function insertRowAt(t, at) {
  const result = insertRow({ header: true, rows: t.rows }, Math.max(1, at));
  return { ...t, rows: result.rows };
}

function insertColAt(t, at) {
  const result = insertColumn({ header: true, rows: t.rows }, at);
  const align = [...t.align];
  align.splice(at, 0, null);
  return withAlign({ ...t, rows: result.rows }, align);
}

function removeRow(t, at) {
  if (t.rows.length <= 1) return t;
  const result = deleteRow({ header: true, rows: t.rows }, at);
  return { ...t, rows: result.rows };
}

function removeCol(t, at) {
  if (t.rows[0].length <= 1) return t;
  const result = deleteColumn({ header: true, rows: t.rows }, at);
  const align = [...t.align];
  align.splice(at, 1);
  return withAlign({ ...t, rows: result.rows }, align);
}

export class TableWidget extends WidgetType {
  constructor(source) {
    super();
    this.source = source;
  }
  eq(other) {
    return other.source === this.source;
  }
  get estimatedHeight() {
    return (this.source.split('\n').length - 1) * 37 + 8;
  }
  toDOM(view) {
    return new TableController(view, this.source).dom;
  }
  updateDOM(dom) {
    if (!dom.qnTable) return false;
    dom.qnTable.update(this.source);
    return true;
  }
  destroy(dom) {
    dom.qnTable?.destroy();
  }
  ignoreEvent() {
    return true;
  }
}

// The table widget right after (or before) line `lineNumber`, if any.
export function tableControllerNear(view, pos) {
  for (const node of view.contentDOM.querySelectorAll('.cm-table-wrap')) {
    try {
      if (view.posAtDOM(node) === pos) return node.qnTable;
    } catch {
      // Detached.
    }
  }
  return null;
}

