// Spreadsheet-style formula engine for :table blocks.
//
// A cell whose trimmed text starts with "=" is a formula. Formulas support:
//   - cell references (A1, B2, ...) and ranges (A1:B3)
//   - numbers and parentheses
//   - operators: + - * / % ^  comparisons (= <> < > <= >=)  logical && || !
//   - functions: SUM, AVG/AVERAGE, MIN, MAX, COUNT, PRODUCT, MEDIAN, MOD,
//     ABS, ROUND, FLOOR, CEIL, INT, SQRT, POW, IF, AND, OR, NOT
//
// Empty/non-numeric cells count as 0 in arithmetic and are skipped by the
// aggregate functions (SUM, AVG, ...), matching spreadsheet behavior.

const ERRORS = {
  CIRC: '#CIRC!',
  REF: '#REF!',
  NAME: '#NAME?',
  NUM: '#NUM!',
  DIV: '#DIV/0!',
  PARSE: '#ERR!'
};

function fail(code) {
  const error = new Error(code);
  error.qnErr = code;
  return error;
}

export function columnLabel(index) {
  let n = index;
  let label = '';
  do {
    label = String.fromCharCode(65 + (n % 26)) + label;
    n = Math.floor(n / 26) - 1;
  } while (n >= 0);
  return label;
}

export function columnIndexFromLabel(label) {
  let n = 0;
  for (const ch of String(label).toUpperCase()) {
    n = n * 26 + (ch.charCodeAt(0) - 64);
  }
  return n - 1;
}

function formatNumber(value) {
  if (typeof value === 'string') return value;
  if (!Number.isFinite(value)) return ERRORS.NUM;
  const rounded = Math.round(value * 1e10) / 1e10;
  return String(rounded === 0 ? 0 : rounded);
}

function tokenize(input) {
  const tokens = [];
  const isDigit = (c) => c >= '0' && c <= '9';
  const isAlpha = (c) => (c >= 'A' && c <= 'Z') || (c >= 'a' && c <= 'z') || c === '_';
  let i = 0;

  while (i < input.length) {
    const c = input[i];
    if (c === ' ' || c === '\t' || c === '\n' || c === '\r') { i += 1; continue; }

    const two = input.slice(i, i + 2);
    if (['<=', '>=', '<>', '==', '!=', '&&', '||'].includes(two)) {
      const op = two === '==' ? '=' : two === '!=' ? '<>' : two;
      tokens.push({ t: 'op', v: op });
      i += 2;
      continue;
    }

    if (c === '(') { tokens.push({ t: 'lp' }); i += 1; continue; }
    if (c === ')') { tokens.push({ t: 'rp' }); i += 1; continue; }
    if (c === ',') { tokens.push({ t: 'comma' }); i += 1; continue; }
    if (c === ':') { tokens.push({ t: 'colon' }); i += 1; continue; }
    if ('+-*/^%=<>!'.includes(c)) { tokens.push({ t: 'op', v: c }); i += 1; continue; }

    if (isDigit(c) || (c === '.' && isDigit(input[i + 1]))) {
      let j = i + 1;
      while (j < input.length && (isDigit(input[j]) || input[j] === '.')) j += 1;
      tokens.push({ t: 'num', v: parseFloat(input.slice(i, j)) });
      i = j;
      continue;
    }

    if (isAlpha(c)) {
      let j = i + 1;
      while (j < input.length && (isAlpha(input[j]) || isDigit(input[j]))) j += 1;
      const word = input.slice(i, j);
      const ref = word.match(/^([A-Za-z]+)(\d+)$/);
      if (ref) tokens.push({ t: 'ref', col: ref[1], row: ref[2] });
      else tokens.push({ t: 'name', v: word });
      i = j;
      continue;
    }

    throw fail(ERRORS.PARSE);
  }

  return tokens;
}

export function createTableEvaluator(rows) {
  const grid = Array.isArray(rows) ? rows : [];
  const cache = new Map();
  const visiting = new Set();

  const rawAt = (r, c) => String(grid[r]?.[c] ?? '');
  const isFormula = (raw) => raw.trim().startsWith('=');

  function displayAt(r, c) {
    const key = `${r},${c}`;
    if (cache.has(key)) return cache.get(key);

    const raw = rawAt(r, c);
    if (!isFormula(raw)) {
      cache.set(key, raw);
      return raw;
    }
    if (visiting.has(key)) {
      cache.set(key, ERRORS.CIRC);
      return ERRORS.CIRC;
    }

    visiting.add(key);
    let result;
    try {
      result = formatNumber(evaluate(raw.trim().slice(1)));
    } catch (error) {
      result = error?.qnErr || ERRORS.PARSE;
    }
    visiting.delete(key);
    cache.set(key, result);
    return result;
  }

  // Numeric value of a cell, or null when empty / non-numeric. Propagates errors.
  function cellNumber(r, c) {
    const display = displayAt(r, c);
    if (display === '') return null;
    if (typeof display === 'string' && display.startsWith('#')) throw fail(display);
    const n = Number(display);
    return Number.isFinite(n) ? n : null;
  }

  function evaluate(expression) {
    const tokens = tokenize(expression);
    let pos = 0;

    const peek = () => tokens[pos];
    const next = () => tokens[pos++];
    const expect = (type) => {
      const token = next();
      if (!token || token.t !== type) throw fail(ERRORS.PARSE);
      return token;
    };

    const toScalar = (value) => {
      if (typeof value === 'number') return value;
      if (value && value.cells) {
        if (value.cells.length !== 1) throw fail(ERRORS.NUM);
        const { r, c } = value.cells[0];
        return cellNumber(r, c) ?? 0;
      }
      throw fail(ERRORS.PARSE);
    };

    // Flatten function args to numbers: ranges/refs expand (empties skipped),
    // scalars pass through.
    const toNumbers = (args) => {
      const out = [];
      for (const arg of args) {
        if (arg && arg.cells) {
          for (const { r, c } of arg.cells) {
            const n = cellNumber(r, c);
            if (n != null) out.push(n);
          }
        } else {
          out.push(toScalar(arg));
        }
      }
      return out;
    };

    const arg = (args, index) => {
      if (index >= args.length) throw fail(ERRORS.NUM);
      return toScalar(args[index]);
    };

    const FUNCTIONS = {
      SUM: (a) => toNumbers(a).reduce((s, n) => s + n, 0),
      PRODUCT: (a) => toNumbers(a).reduce((p, n) => p * n, 1),
      AVERAGE: (a) => avg(toNumbers(a)),
      AVG: (a) => avg(toNumbers(a)),
      MIN: (a) => extremum(toNumbers(a), Math.min),
      MAX: (a) => extremum(toNumbers(a), Math.max),
      COUNT: (a) => toNumbers(a).length,
      MEDIAN: (a) => median(toNumbers(a)),
      MOD: (a) => mod(arg(a, 0), arg(a, 1)),
      ABS: (a) => Math.abs(arg(a, 0)),
      ROUND: (a) => round(arg(a, 0), a.length > 1 ? arg(a, 1) : 0),
      FLOOR: (a) => Math.floor(arg(a, 0)),
      CEIL: (a) => Math.ceil(arg(a, 0)),
      INT: (a) => Math.trunc(arg(a, 0)),
      SQRT: (a) => sqrt(arg(a, 0)),
      POW: (a) => Math.pow(arg(a, 0), arg(a, 1)),
      IF: (a) => (arg(a, 0) !== 0 ? arg(a, 1) : (a.length > 2 ? arg(a, 2) : 0)),
      AND: (a) => (toNumbers(a).every((n) => n !== 0) ? 1 : 0),
      OR: (a) => (toNumbers(a).some((n) => n !== 0) ? 1 : 0),
      NOT: (a) => (arg(a, 0) === 0 ? 1 : 0)
    };

    function parsePrimary() {
      const token = peek();
      if (!token) throw fail(ERRORS.PARSE);

      if (token.t === 'num') { next(); return token.v; }

      if (token.t === 'ref') {
        next();
        const start = { r: parseInt(token.row, 10) - 1, c: columnIndexFromLabel(token.col) };
        if (peek()?.t === 'colon') {
          next();
          const endToken = expect('ref');
          const end = { r: parseInt(endToken.row, 10) - 1, c: columnIndexFromLabel(endToken.col) };
          const cells = [];
          for (let r = Math.min(start.r, end.r); r <= Math.max(start.r, end.r); r += 1) {
            for (let c = Math.min(start.c, end.c); c <= Math.max(start.c, end.c); c += 1) {
              cells.push({ r, c });
            }
          }
          return { cells };
        }
        if (start.r < 0 || start.c < 0) throw fail(ERRORS.REF);
        return { cells: [start] };
      }

      if (token.t === 'name') {
        next();
        const fn = FUNCTIONS[token.v.toUpperCase()];
        if (!fn) throw fail(ERRORS.NAME);
        expect('lp');
        const args = [];
        if (peek()?.t !== 'rp') {
          args.push(parseExpression());
          while (peek()?.t === 'comma') { next(); args.push(parseExpression()); }
        }
        expect('rp');
        return fn(args);
      }

      if (token.t === 'lp') {
        next();
        const value = parseExpression();
        expect('rp');
        return value;
      }

      if (token.t === 'op' && (token.v === '-' || token.v === '+' || token.v === '!')) {
        return parseUnary();
      }

      throw fail(ERRORS.PARSE);
    }

    function parseUnary() {
      const token = peek();
      if (token?.t === 'op' && token.v === '-') { next(); return -toScalar(parseUnary()); }
      if (token?.t === 'op' && token.v === '+') { next(); return toScalar(parseUnary()); }
      if (token?.t === 'op' && token.v === '!') { next(); return toScalar(parseUnary()) === 0 ? 1 : 0; }
      return parsePrimary();
    }

    function parsePower() {
      const base = parseUnary();
      if (peek()?.t === 'op' && peek().v === '^') {
        next();
        return Math.pow(toScalar(base), toScalar(parsePower()));
      }
      return base;
    }

    function parseMul() {
      let left = parsePower();
      while (peek()?.t === 'op' && ['*', '/', '%'].includes(peek().v)) {
        const op = next().v;
        const right = toScalar(parsePower());
        const l = toScalar(left);
        if (op === '*') left = l * right;
        else if (op === '/') { if (right === 0) throw fail(ERRORS.DIV); left = l / right; }
        else { if (right === 0) throw fail(ERRORS.DIV); left = l % right; }
      }
      return left;
    }

    function parseAdd() {
      let left = parseMul();
      while (peek()?.t === 'op' && ['+', '-'].includes(peek().v)) {
        const op = next().v;
        const right = toScalar(parseMul());
        left = op === '+' ? toScalar(left) + right : toScalar(left) - right;
      }
      return left;
    }

    function parseCompare() {
      let left = parseAdd();
      while (peek()?.t === 'op' && ['=', '<>', '<', '>', '<=', '>='].includes(peek().v)) {
        const op = next().v;
        const l = toScalar(left);
        const r = toScalar(parseAdd());
        left = (
          op === '=' ? l === r :
          op === '<>' ? l !== r :
          op === '<' ? l < r :
          op === '>' ? l > r :
          op === '<=' ? l <= r :
          l >= r
        ) ? 1 : 0;
      }
      return left;
    }

    function parseExpression() {
      let left = parseCompare();
      while (peek()?.t === 'op' && (peek().v === '&&' || peek().v === '||')) {
        const op = next().v;
        const l = toScalar(left) !== 0;
        const r = toScalar(parseCompare()) !== 0;
        left = (op === '&&' ? (l && r) : (l || r)) ? 1 : 0;
      }
      return left;
    }

    const result = parseExpression();
    if (pos !== tokens.length) throw fail(ERRORS.PARSE);
    return toScalar(result);
  }

  return { displayAt };
}

function avg(numbers) {
  if (numbers.length === 0) throw fail(ERRORS.DIV);
  return numbers.reduce((s, n) => s + n, 0) / numbers.length;
}

function median(numbers) {
  if (numbers.length === 0) throw fail(ERRORS.DIV);
  const sorted = [...numbers].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

function extremum(numbers, pick) {
  if (numbers.length === 0) throw fail(ERRORS.NUM);
  return pick(...numbers);
}

function mod(a, b) {
  if (b === 0) throw fail(ERRORS.DIV);
  return a - b * Math.floor(a / b);
}

function round(value, digits) {
  const factor = 10 ** Math.trunc(digits);
  return Math.round(value * factor) / factor;
}

function sqrt(value) {
  if (value < 0) throw fail(ERRORS.NUM);
  return Math.sqrt(value);
}
