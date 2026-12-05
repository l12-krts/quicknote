// GFM pipe tables: read one into rows of cell text and write rows back as a
// neatly aligned table. Cells may hold `=formulas` (lib/tableFormula.js); they
// are stored as their text. Pure, no Tauri or DOM imports, so Node can test it.

// One table row's cells: split on `|` not escaped by `\`, edge pipes dropped,
// `\|` read as `|`.
export function splitRow(line) {
  let text = String(line ?? '').trim();
  if (text.startsWith('|')) text = text.slice(1);
  if (text.endsWith('|') && !text.endsWith('\\|')) text = text.slice(0, -1);
  const cells = [];
  let current = '';
  for (let i = 0; i < text.length; i += 1) {
    const c = text[i];
    if (c === '\\' && text[i + 1] === '|') {
      current += '|';
      i += 1;
    } else if (c === '|') {
      cells.push(current.trim());
      current = '';
    } else {
      current += c;
    }
  }
  cells.push(current.trim());
  return cells;
}

const DELIMITER_CELL = /^:?-+:?$/;

export function isDelimiterRow(line) {
  const cells = splitRow(line);
  return cells.length > 0 && cells.every((cell) => DELIMITER_CELL.test(cell.replace(/\s/g, '')));
}

function alignOf(cell) {
  const value = cell.replace(/\s/g, '');
  const left = value.startsWith(':');
  const right = value.endsWith(':');
  if (left && right) return 'center';
  if (right) return 'right';
  if (left) return 'left';
  return null;
}

// { rows: string[][] (the header row first), align: (null|'left'|'right'|'center')[] }
// Every row has the same number of cells.
export function parseTable(text) {
  const lines = String(text ?? '').split('\n').filter((line) => line.trim());
  const rows = [];
  let align = [];
  lines.forEach((line, index) => {
    if (index === 1 && isDelimiterRow(line)) {
      align = splitRow(line).map(alignOf);
      return;
    }
    rows.push(splitRow(line));
  });
  if (!rows.length) rows.push(['']);
  const width = Math.max(1, ...rows.map((row) => row.length));
  return {
    rows: rows.map((row) => Array.from({ length: width }, (_, i) => row[i] ?? '')),
    align: Array.from({ length: width }, (_, i) => align[i] ?? null)
  };
}

function cellText(value) {
  return String(value ?? '').replace(/\r?\n/g, ' ').replace(/\|/g, '\\|').trim();
}

// Display width of a cell, so columns line up in a monospace view: wide
// (CJK, emoji) characters count as two.
function displayWidth(text) {
  let width = 0;
  for (const char of text) {
    const code = char.codePointAt(0);
    width += (code >= 0x1100 && (code <= 0x115f || (code >= 0x2e80 && code <= 0xa4cf)
      || (code >= 0xac00 && code <= 0xd7a3) || (code >= 0xf900 && code <= 0xfaff)
      || (code >= 0xfe30 && code <= 0xfe4f) || (code >= 0xff00 && code <= 0xff60)
      || (code >= 0xffe0 && code <= 0xffe6) || code >= 0x1f300)) ? 2 : 1;
  }
  return width;
}

function pad(text, width, align) {
  const gap = Math.max(0, width - displayWidth(text));
  if (align === 'right') return ' '.repeat(gap) + text;
  if (align === 'center') return ' '.repeat(Math.floor(gap / 2)) + text + ' '.repeat(Math.ceil(gap / 2));
  return text + ' '.repeat(gap);
}

// The table as Markdown, columns padded to line up.
export function serializeTable({ rows, align = [] }) {
  const source = rows?.length ? rows : [['']];
  const width = Math.max(1, ...source.map((row) => row.length));
  const cells = source.map((row) => Array.from({ length: width }, (_, i) => cellText(row[i])));
  const widths = Array.from({ length: width }, (_, i) => Math.max(3, ...cells.map((row) => displayWidth(row[i]))));
  const line = (row) => `| ${row.map((cell, i) => pad(cell, widths[i], align[i])).join(' | ')} |`;
  const delimiter = `| ${widths.map((w, i) => {
    const a = align[i];
    if (a === 'center') return `:${'-'.repeat(w - 2)}:`;
    if (a === 'right') return `${'-'.repeat(w - 1)}:`;
    if (a === 'left') return `:${'-'.repeat(w - 1)}`;
    return '-'.repeat(w);
  }).join(' | ')} |`;
  return [line(cells[0]), delimiter, ...cells.slice(1).map(line)].join('\n');
}
