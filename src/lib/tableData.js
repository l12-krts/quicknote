// A :table block's data and the edits the table editor makes to it. Stored as
// JSON { header: bool, rows: string[][] }. Pure, so Node can test it.
import { createTableEvaluator, shiftFormulaReferences } from './tableFormula.js';

export function parseTableData(value) {
  const raw = String(value || '').trim();
  if (raw) {
    try {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed?.rows) && parsed.rows.length) {
        return {
          header: parsed.header !== false,
          rows: parsed.rows.map((row) => (Array.isArray(row) ? row.map((cell) => String(cell ?? '')) : ['']))
        };
      }
    } catch {
      // Fall back to a markdown-pipe table if it isn't JSON.
      const lines = raw.split('\n').map((line) => line.trim()).filter(Boolean);
      const rows = lines
        .filter((line) => !/^\|?\s*:?-{2,}/.test(line)) // drop separator row
        .map((line) => line.replace(/^\||\|$/g, '').split('|').map((cell) => cell.trim()));
      if (rows.length) return { header: true, rows };
    }
  }
  return { header: true, rows: [['', '', ''], ['', '', ''], ['', '', '']] };
}

export function serializeTableData(data) {
  const rows = (data?.rows || []).map((row) => row.map((cell) => String(cell ?? '')));
  return JSON.stringify({ header: data?.header !== false, rows });
}

// Pad every row to the same width so the grid is never ragged.
export function rectangularRows(rows) {
  const width = rows.reduce((max, row) => Math.max(max, row.length), 1);
  return rows.map((row) => {
    const next = row.map((cell) => String(cell ?? ''));
    while (next.length < width) next.push('');
    return next;
  });
}

const widthOf = (rows) => rows.reduce((max, row) => Math.max(max, row.length), 0);

// Every formula's references moved for an insert / delete (see
// shiftFormulaReferences).
function shiftAll(rows, axis, at, count) {
  return rows.map((row) => row.map((cell) => shiftFormulaReferences(cell, axis, at, count)));
}

// A blank row inserted at `at` (0 = the top).
export function insertRow(table, at) {
  const rows = shiftAll(table.rows, 'row', at, 1);
  rows.splice(at, 0, Array.from({ length: Math.max(1, widthOf(rows)) }, () => ''));
  return { ...table, rows };
}

// Row `at` removed; the last row can't go (it's emptied instead).
export function deleteRow(table, at) {
  if (table.rows.length <= 1) return { ...table, rows: [table.rows[0].map(() => '')] };
  const rows = table.rows.filter((_, index) => index !== at);
  return { ...table, rows: shiftAll(rows, 'row', at, -1) };
}

export function insertColumn(table, at) {
  const rows = shiftAll(table.rows, 'col', at, 1).map((row) => {
    const next = [...row];
    next.splice(at, 0, '');
    return next;
  });
  return { ...table, rows };
}

export function deleteColumn(table, at) {
  if (widthOf(table.rows) <= 1) return { ...table, rows: table.rows.map(() => ['']) };
  const rows = table.rows.map((row) => row.filter((_, index) => index !== at));
  return { ...table, rows: shiftAll(rows, 'col', at, -1) };
}

// The rows below the header sorted by column `col` — by what the cells show:
// numbers, then text (A→Z, ignoring case), then TRUE / FALSE; empty cells
// always last. Stable. (Formulas keep the text they have.)
export function sortByColumn(table, col, descending = false) {
  const first = table.header ? 1 : 0;
  const evaluator = createTableEvaluator(table.rows);
  const rank = { number: 0, text: 1, boolean: 2, error: 3 };
  const keyed = table.rows.slice(first).map((row, offset) => {
    const r = first + offset;
    const kind = evaluator.kindAt(r, col);
    const shown = evaluator.displayAt(r, col);
    return { row, kind, shown, index: offset };
  });
  const direction = descending ? -1 : 1;
  keyed.sort((a, b) => {
    if (a.kind === 'empty' || b.kind === 'empty') {
      if (a.kind === b.kind) return a.index - b.index;
      return a.kind === 'empty' ? 1 : -1;
    }
    if (a.kind !== b.kind) return direction * (rank[a.kind] - rank[b.kind]);
    let order;
    if (a.kind === 'number') order = Number(a.shown) - Number(b.shown);
    else order = a.shown.toLowerCase().localeCompare(b.shown.toLowerCase());
    return order === 0 ? a.index - b.index : direction * order;
  });
  return { ...table, rows: [...table.rows.slice(0, first), ...keyed.map((item) => item.row)] };
}

// `grid` (rows of cells, pasted) written into the table from (r, c) on, the
// table growing to fit it.
export function pasteGrid(table, r, c, grid) {
  const rows = table.rows.map((row) => [...row]);
  const width = Math.max(widthOf(rows), c + widthOf(grid));
  while (rows.length < r + grid.length) rows.push([]);
  grid.forEach((line, dr) => {
    line.forEach((cell, dc) => {
      rows[r + dr][c + dc] = cell;
    });
  });
  return { ...table, rows: rectangularRows(rows.map((row) => {
    const next = [...row];
    while (next.length < width) next.push('');
    return next.map((cell) => cell ?? '');
  })) };
}
