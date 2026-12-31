// The tables in a note with their formulas worked out, for the chart and
// value components. Pure, so Node can test it.
import { isDelimiterRow, parseTable } from './markdownTable.js';
import { columnIndexFromLabel, createTableEvaluator } from './tableFormula.js';

// [{ name, rows: string[][] }]: `rows` as the note shows them, the header
// first; `name` is the heading above the table (numbered when shared).
export function tablesIn(content) {
  const lines = String(content || '').split('\n');
  const tables = [];
  const names = new Map();
  let heading = '';
  let fence = null;
  for (let i = 0; i < lines.length; i += 1) {
    const marker = /^\s{0,3}(`{3,}|~{3,})/.exec(lines[i]);
    if (marker) {
      if (!fence) fence = marker[1][0];
      else if (marker[1][0] === fence) fence = null;
      continue;
    }
    if (fence) continue;
    const title = /^\s{0,3}#{1,6}\s+(.*?)\s*#*\s*$/.exec(lines[i]);
    if (title) heading = title[1];
    if (!lines[i].includes('|') || !isDelimiterRow(lines[i + 1] || '')) continue;
    let end = i + 2;
    while (end < lines.length && lines[end].includes('|') && lines[end].trim()) end += 1;
    const { rows } = parseTable(lines.slice(i, end).join('\n'));
    const evaluator = createTableEvaluator(rows);
    const base = heading || 'Table';
    const count = (names.get(base) || 0) + 1;
    names.set(base, count);
    tables.push({
      name: count > 1 ? `${base} (${count})` : base,
      rows: rows.map((row, r) => row.map((cell, c) => plainCell(evaluator.isFormulaAt(r, c) ? evaluator.displayAt(r, c) : cell)))
    });
    i = end - 1;
  }
  return tables;
}

const plainCell = (cell) => String(cell ?? '').replace(/\*\*|__|~~|==|`/g, '').replace(/\[\[([^\]|]+\|)?([^\]]+)\]\]/g, '$2').trim();

// '1,234.5 €' → 1234.5; null when there's no number in it.
export function cellNumber(cell) {
  const match = String(cell ?? '').replace(/(\d)[,\s](?=\d{3}(\D|$))/g, '$1').match(/-?\d+(?:[.,]\d+)?/);
  if (!match) return null;
  const value = Number(match[0].replace(',', '.'));
  return Number.isFinite(value) ? value : null;
}

// A table's rows as [{ label, value }]. Without a chosen value column, the
// first with a number in most rows. Total rows (bold in the note, so named)
// would dwarf the rest and are left out.
export function seriesOf(table, { labels = 0, values = null } = {}) {
  const body = (table?.rows || []).slice(1).filter((row) => !/^(total|sum|totals)$/i.test(row[labels] || ''));
  const width = table?.rows?.[0]?.length || 0;
  let column = Number.isInteger(values) && values < width ? values : null;
  if (column === null) {
    for (let c = 0; c < width && column === null; c += 1) {
      if (c === labels) continue;
      const filled = body.filter((row) => cellNumber(row[c]) !== null).length;
      if (filled && filled >= body.length / 2) column = c;
    }
  }
  if (column === null) return [];
  return body.map((row) => ({ label: row[labels] || '—', value: cellNumber(row[column]) })).filter((item) => item.value !== null);
}

// The text of a cell named like in a formula: 'D4'.
export function cellAt(table, name) {
  const match = /^\s*\$?([a-z]{1,3})\$?(\d{1,5})\s*$/i.exec(String(name ?? ''));
  if (!match || !table) return null;
  return table.rows[Number(match[2]) - 1]?.[columnIndexFromLabel(match[1])] ?? null;
}
