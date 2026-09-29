// Spreadsheet formulas for :table blocks, Excel-style. Pure — no DOM — so Node
// can test it, and so the table chip and the table editor (its highlighting,
// function autocomplete, argument hints and references that move with
// inserted / deleted rows and columns) all read formulas the same way.
//
// A cell whose text starts with "=" is a formula:
//   - cell references A1 / $A$1 and ranges A1:B3
//   - numbers, "text" (write "" for a quote inside), TRUE / FALSE
//   - + - * / ^, 50% (0.5) — and A1 % 3 for the remainder —, & joins text,
//     comparisons = <> < > <= >= (also == !=), && || ! (as AND / OR / NOT)
//   - the functions in FORMULA_FUNCTIONS
// As in Excel: aggregates (SUM, AVERAGE, …) skip text and empty cells in
// ranges, an empty cell is 0 in arithmetic, text in arithmetic is #VALUE!.

export const ERRORS = {
  REF: '#REF!',
  NAME: '#NAME?',
  VALUE: '#VALUE!',
  DIV: '#DIV/0!',
  NUM: '#NUM!',
  NA: '#N/A',
  CIRC: '#CIRC!',
  PARSE: '#ERR!'
};

class FormulaError extends Error {
  constructor(code) {
    super(code);
    this.code = code;
  }
}

const fail = (code) => new FormulaError(code);

// ---- Columns -------------------------------------------------------------------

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

export function cellName(r, c) {
  return `${columnLabel(c)}${r + 1}`;
}

// ---- Functions -----------------------------------------------------------------

// What the autocomplete offers and the argument hint shows: name, arguments
// ([optional], … for "and more") and what it does.
export const FORMULA_FUNCTIONS = [
  ['SUM', 'number1, [number2], …', 'Adds numbers'],
  ['AVERAGE', 'number1, [number2], …', 'The average of numbers'],
  ['MIN', 'number1, [number2], …', 'The smallest number'],
  ['MAX', 'number1, [number2], …', 'The largest number'],
  ['COUNT', 'value1, [value2], …', 'How many numbers there are'],
  ['COUNTA', 'value1, [value2], …', 'How many cells are not empty'],
  ['COUNTBLANK', 'range', 'How many cells are empty'],
  ['COUNTIF', 'range, criteria', 'How many cells meet a condition, like ">10" or "tea"'],
  ['SUMIF', 'range, criteria, [sum_range]', 'Adds the cells that meet a condition'],
  ['AVERAGEIF', 'range, criteria, [average_range]', 'The average of the cells that meet a condition'],
  ['PRODUCT', 'number1, [number2], …', 'Multiplies numbers'],
  ['MEDIAN', 'number1, [number2], …', 'The middle number'],
  ['ROUND', 'number, [digits]', 'Rounds to a number of digits'],
  ['ROUNDUP', 'number, [digits]', 'Rounds away from zero'],
  ['ROUNDDOWN', 'number, [digits]', 'Rounds toward zero'],
  ['INT', 'number', 'Rounds down to a whole number'],
  ['TRUNC', 'number, [digits]', 'Cuts off the decimals'],
  ['FLOOR', 'number, [significance]', 'Rounds down to a multiple of significance'],
  ['CEILING', 'number, [significance]', 'Rounds up to a multiple of significance'],
  ['ABS', 'number', 'The number without its sign'],
  ['SIGN', 'number', '1, 0 or -1 by the sign of the number'],
  ['MOD', 'number, divisor', 'The remainder of a division'],
  ['POWER', 'number, power', 'A number raised to a power'],
  ['SQRT', 'number', 'The square root'],
  ['EXP', 'number', 'e raised to a power'],
  ['LN', 'number', 'The natural logarithm'],
  ['LOG', 'number, [base]', 'The logarithm (base 10 unless given)'],
  ['LOG10', 'number', 'The base-10 logarithm'],
  ['PI', '', 'The number π'],
  ['IF', 'condition, value_if_true, [value_if_false]', 'One value if a condition holds, another if not'],
  ['IFERROR', 'value, value_if_error', 'A value, or another one if it is an error'],
  ['AND', 'logical1, [logical2], …', 'TRUE if all are true'],
  ['OR', 'logical1, [logical2], …', 'TRUE if any is true'],
  ['NOT', 'logical', 'The opposite of a logical value'],
  ['CONCAT', 'text1, [text2], …', 'Joins text'],
  ['LEN', 'text', 'The number of characters'],
  ['LEFT', 'text, [count]', 'The first characters'],
  ['RIGHT', 'text, [count]', 'The last characters'],
  ['MID', 'text, start, count', 'Characters from the middle'],
  ['UPPER', 'text', 'Text in capitals'],
  ['LOWER', 'text', 'Text in lower case'],
  ['TRIM', 'text', 'Text without extra spaces'],
  ['VALUE', 'text', 'The number written in text']
].map(([name, args, description]) => ({ name, args: args ? args.split(', ') : [], description }));

// Other names the same functions answer to.
const FUNCTION_ALIASES = { AVG: 'AVERAGE', POW: 'POWER', CEIL: 'CEILING', CONCATENATE: 'CONCAT' };

const FUNCTION_INFO = new Map(FORMULA_FUNCTIONS.map((fn) => [fn.name, fn]));
Object.entries(FUNCTION_ALIASES).forEach(([alias, name]) => FUNCTION_INFO.set(alias, { ...FUNCTION_INFO.get(name), name: alias }));

export function formulaFunction(name) {
  return FUNCTION_INFO.get(String(name ?? '').toUpperCase()) || null;
}

// ---- Lexing ----------------------------------------------------------------------
// Lenient — it never throws — so it serves the parser, the highlighting and
// the reference moves, even for a formula still being typed.
// { kind, start, end, text, … }: space, number, string (value, closed), error,
// op (value), lp, rp, comma, colon, ref (r, c, absRow, absCol), name (value —
// upper-cased — and call: an opening parenthesis follows), unknown.

const REF_PATTERN = /^(\$?)([A-Za-z]{1,3})(\$?)(\d{1,7})(?![A-Za-z0-9_.])/;
const NUMBER_PATTERN = /^(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][-+]?\d+)?/;
const NAME_PATTERN = /^[A-Za-z_][A-Za-z0-9_.]*/;
const ERROR_PATTERN = /^#(?:REF!|NAME\?|VALUE!|DIV\/0!|NUM!|N\/A|CIRC!|ERR!)/i;

export function lexFormula(text) {
  const source = String(text ?? '');
  const tokens = [];
  const push = (kind, start, end, extra = {}) => tokens.push({ kind, start, end, text: source.slice(start, end), ...extra });
  let i = 0;

  while (i < source.length) {
    const rest = source.slice(i);
    const c = source[i];

    if (/\s/.test(c)) {
      const length = rest.match(/^\s+/)[0].length;
      push('space', i, i + length);
      i += length;
      continue;
    }

    if (c === '"') {
      let j = i + 1;
      let value = '';
      let closed = false;
      while (j < source.length) {
        if (source[j] === '"') {
          if (source[j + 1] === '"') {
            value += '"';
            j += 2;
            continue;
          }
          closed = true;
          j += 1;
          break;
        }
        value += source[j];
        j += 1;
      }
      push('string', i, j, { value, closed });
      i = j;
      continue;
    }

    const error = rest.match(ERROR_PATTERN);
    if (error) {
      push('error', i, i + error[0].length, { value: error[0].toUpperCase() });
      i += error[0].length;
      continue;
    }

    const two = rest.slice(0, 2);
    if (['<=', '>=', '<>', '==', '!=', '&&', '||'].includes(two)) {
      push('op', i, i + 2, { value: two === '==' ? '=' : two === '!=' ? '<>' : two });
      i += 2;
      continue;
    }
    if ('+-*/^%&=<>!'.includes(c)) {
      push('op', i, i + 1, { value: c });
      i += 1;
      continue;
    }
    if (c === '(') { push('lp', i, i + 1); i += 1; continue; }
    if (c === ')') { push('rp', i, i + 1); i += 1; continue; }
    if (c === ',' || c === ';') { push('comma', i, i + 1); i += 1; continue; }
    if (c === ':') { push('colon', i, i + 1); i += 1; continue; }

    const number = rest.match(NUMBER_PATTERN);
    if (number) {
      push('number', i, i + number[0].length, { value: parseFloat(number[0]) });
      i += number[0].length;
      continue;
    }

    // A reference, unless it's a function name followed by "(" (LOG10(…)).
    const ref = rest.match(REF_PATTERN);
    if (ref && !/^\s*\(/.test(rest.slice(ref[0].length))) {
      push('ref', i, i + ref[0].length, {
        absCol: ref[1] === '$',
        absRow: ref[3] === '$',
        c: columnIndexFromLabel(ref[2]),
        r: Number(ref[4]) - 1
      });
      i += ref[0].length;
      continue;
    }

    const name = rest.match(NAME_PATTERN);
    if (name) {
      const end = i + name[0].length;
      push('name', i, end, { value: name[0].toUpperCase(), call: /^\s*\(/.test(source.slice(end)) });
      i = end;
      continue;
    }

    push('unknown', i, i + 1);
    i += 1;
  }

  return tokens;
}

// ---- Parsing -------------------------------------------------------------------

const OPERAND_START = new Set(['number', 'string', 'ref', 'name', 'lp', 'error']);

function parseFormula(source) {
  const list = lexFormula(source).filter((token) => token.kind !== 'space');
  let pos = 0;
  const peek = (offset = 0) => list[pos + offset];
  const next = () => list[pos++];
  const isOp = (token, ...ops) => token?.kind === 'op' && ops.includes(token.value);
  const expect = (kind) => {
    const token = next();
    if (!token || token.kind !== kind) throw fail(ERRORS.PARSE);
    return token;
  };
  const binary = (op, left, right) => ({ type: 'binary', op, left, right });

  function expression() {
    let left = comparison();
    while (isOp(peek(), '&&', '||')) left = binary(next().value, left, comparison());
    return left;
  }
  function comparison() {
    let left = concatenation();
    while (isOp(peek(), '=', '<>', '<', '>', '<=', '>=')) left = binary(next().value, left, concatenation());
    return left;
  }
  function concatenation() {
    let left = additive();
    while (isOp(peek(), '&')) left = binary(next().value, left, additive());
    return left;
  }
  function additive() {
    let left = multiplicative();
    while (isOp(peek(), '+', '-')) left = binary(next().value, left, multiplicative());
    return left;
  }
  function multiplicative() {
    let left = power();
    for (;;) {
      if (isOp(peek(), '*', '/')) left = binary(next().value, left, power());
      // `A1 % 3`: the remainder; a `%` with no value after it is a percent.
      else if (isOp(peek(), '%') && OPERAND_START.has(peek(1)?.kind)) left = binary(next().value, left, power());
      else return left;
    }
  }
  function power() {
    let left = unary();
    while (isOp(peek(), '^')) left = binary(next().value, left, unary());
    return left;
  }
  function unary() {
    if (isOp(peek(), '-', '+', '!')) return { type: 'unary', op: next().value, arg: unary() };
    return percent();
  }
  function percent() {
    let node = primary();
    while (isOp(peek(), '%') && !OPERAND_START.has(peek(1)?.kind)) {
      next();
      node = { type: 'percent', arg: node };
    }
    return node;
  }
  function argument() {
    // An argument left out (`IF(A1,,2)`).
    if (peek()?.kind === 'comma' || peek()?.kind === 'rp') return { type: 'empty' };
    return expression();
  }
  function primary() {
    const token = next();
    if (!token) throw fail(ERRORS.PARSE);
    switch (token.kind) {
      case 'number':
        return { type: 'value', value: token.value };
      case 'string':
        if (!token.closed) throw fail(ERRORS.PARSE);
        return { type: 'value', value: token.value };
      case 'error':
        return { type: 'error', code: token.value };
      case 'ref':
        if (peek()?.kind === 'colon') {
          next();
          const end = expect('ref');
          return {
            type: 'range',
            r1: Math.min(token.r, end.r),
            c1: Math.min(token.c, end.c),
            r2: Math.max(token.r, end.r),
            c2: Math.max(token.c, end.c)
          };
        }
        return { type: 'range', r1: token.r, c1: token.c, r2: token.r, c2: token.c };
      case 'name': {
        if (peek()?.kind === 'lp') {
          next();
          const args = [];
          if (peek()?.kind !== 'rp') {
            args.push(argument());
            while (peek()?.kind === 'comma') {
              next();
              args.push(argument());
            }
          }
          expect('rp');
          return { type: 'call', name: token.value, args };
        }
        if (token.value === 'TRUE' || token.value === 'FALSE') return { type: 'value', value: token.value === 'TRUE' };
        throw fail(ERRORS.NAME);
      }
      case 'lp': {
        const node = expression();
        expect('rp');
        return node;
      }
      default:
        throw fail(ERRORS.PARSE);
    }
  }

  const node = expression();
  if (pos !== list.length) throw fail(ERRORS.PARSE);
  return node;
}

// ---- Values ----------------------------------------------------------------------
// A value is a number, a string, a boolean, '' (empty) or — before it's been
// resolved — a range { range: true, r1, c1, r2, c2 }.

const NUMERIC_TEXT = /^[-+]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][-+]?\d+)?%?$/;

// What a cell's plain text stands for: a number, TRUE / FALSE, '' or the text.
function literalValue(raw) {
  const trimmed = raw.trim();
  if (!trimmed) return '';
  if (NUMERIC_TEXT.test(trimmed)) {
    return trimmed.endsWith('%') ? parseFloat(trimmed) / 100 : parseFloat(trimmed);
  }
  if (/^(true|false)$/i.test(trimmed)) return trimmed.toUpperCase() === 'TRUE';
  return raw;
}

function toNumber(value) {
  if (typeof value === 'number') return value;
  if (typeof value === 'boolean') return value ? 1 : 0;
  if (value === '') return 0;
  const trimmed = String(value).trim();
  if (NUMERIC_TEXT.test(trimmed)) return trimmed.endsWith('%') ? parseFloat(trimmed) / 100 : parseFloat(trimmed);
  throw fail(ERRORS.VALUE);
}

function formatNumber(value) {
  const rounded = Math.round(value * 1e10) / 1e10;
  return String(Object.is(rounded, -0) ? 0 : rounded);
}

function toText(value) {
  if (typeof value === 'number') return formatNumber(value);
  if (typeof value === 'boolean') return value ? 'TRUE' : 'FALSE';
  return String(value ?? '');
}

function toBoolean(value) {
  if (typeof value === 'boolean') return value;
  if (typeof value === 'number') return value !== 0;
  if (value === '') return false;
  const upper = String(value).trim().toUpperCase();
  if (upper === 'TRUE') return true;
  if (upper === 'FALSE') return false;
  throw fail(ERRORS.VALUE);
}

// Excel's order: numbers < text < booleans; text case-insensitively; an empty
// cell counts as 0, "" or FALSE, whichever it's compared with.
function compareValues(a, b) {
  const blank = (value, other) => {
    if (value !== '') return value;
    if (typeof other === 'number') return 0;
    if (typeof other === 'boolean') return false;
    return '';
  };
  const left = blank(a, b);
  const right = blank(b, a);
  const rank = (value) => (typeof value === 'number' ? 0 : typeof value === 'string' ? 1 : 2);
  if (rank(left) !== rank(right)) return rank(left) - rank(right);
  if (typeof left === 'string') {
    const l = left.toLowerCase();
    const r = right.toLowerCase();
    return l < r ? -1 : l > r ? 1 : 0;
  }
  return Number(left) - Number(right);
}

// A COUNTIF / SUMIF condition: 5, "tea", ">10", "<>done", "t*" (wildcards
// * and ?, text only).
function criteriaMatcher(criteria) {
  if (typeof criteria !== 'string') return (value) => value !== '' && compareValues(value, criteria) === 0;
  const match = criteria.match(/^(<=|>=|<>|<|>|=)?([\s\S]*)$/);
  const op = match[1] || '=';
  const operandText = match[2];
  if (operandText === '') return op === '<>' ? (value) => value !== '' : (value) => value === '';
  const operand = NUMERIC_TEXT.test(operandText.trim()) ? toNumber(operandText) : literalValue(operandText);
  if (typeof operand === 'string' && (op === '=' || op === '<>')) {
    const pattern = new RegExp(`^${operand.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.')}$`, 'i');
    return op === '=' ? (value) => pattern.test(toText(value)) : (value) => !pattern.test(toText(value));
  }
  return (value) => {
    if (value === '' || typeof value !== typeof operand) return op === '<>';
    const order = compareValues(value, operand);
    return op === '=' ? order === 0
      : op === '<>' ? order !== 0
        : op === '<' ? order < 0
          : op === '>' ? order > 0
            : op === '<=' ? order <= 0
              : order >= 0;
  };
}

function roundTo(value, digits, mode) {
  const factor = 10 ** Math.trunc(digits);
  const scaled = Number((Math.abs(value) * factor).toPrecision(15));
  const whole = mode === 'up' ? Math.ceil(scaled) : mode === 'down' ? Math.floor(scaled) : Math.round(scaled);
  return (Math.sign(value) * whole) / factor;
}

// ---- Evaluating ------------------------------------------------------------------

export function createTableEvaluator(rows) {
  const grid = Array.isArray(rows) ? rows : [];
  const results = new Map();
  const visiting = new Set();

  const rawAt = (r, c) => String(grid[r]?.[c] ?? '');
  const isFormula = (raw) => raw.trim().startsWith('=');

  // { value } or { error } for a cell.
  function resultAt(r, c) {
    const key = `${r},${c}`;
    if (results.has(key)) return results.get(key);
    const raw = rawAt(r, c);
    if (!isFormula(raw)) {
      const result = { value: literalValue(raw) };
      results.set(key, result);
      return result;
    }
    if (visiting.has(key)) throw fail(ERRORS.CIRC);
    visiting.add(key);
    let result;
    try {
      const value = scalar(evaluate(parseFormula(raw.trim().slice(1))));
      if (typeof value === 'number' && !Number.isFinite(value)) throw fail(ERRORS.NUM);
      result = { value };
    } catch (error) {
      result = { error: error instanceof FormulaError ? error.code : ERRORS.PARSE };
    }
    visiting.delete(key);
    results.set(key, result);
    return result;
  }

  // A cell's value; its error, thrown.
  function cell(r, c) {
    if (r < 0 || c < 0) throw fail(ERRORS.REF);
    const result = resultAt(r, c);
    if (result.error) throw fail(result.error);
    return result.value;
  }

  function* cellsOf(range) {
    for (let r = range.r1; r <= range.r2; r += 1) {
      for (let c = range.c1; c <= range.c2; c += 1) yield { r, c };
    }
  }

  function scalar(value) {
    if (value && value.range) {
      if (value.r1 !== value.r2 || value.c1 !== value.c2) throw fail(ERRORS.VALUE);
      return cell(value.r1, value.c1);
    }
    return value;
  }

  // Every argument as numbers: a range gives its numbers (text, TRUE / FALSE and
  // empty cells skipped), a value is converted.
  function numbers(args) {
    const out = [];
    for (const node of args) {
      const value = evaluate(node);
      if (value && value.range) {
        for (const { r, c } of cellsOf(value)) {
          const item = cell(r, c);
          if (typeof item === 'number') out.push(item);
        }
      } else if (node.type !== 'empty') {
        out.push(toNumber(value));
      }
    }
    return out;
  }

  // Every argument as values, ranges spread out.
  function spread(args, { keepErrors = false } = {}) {
    const out = [];
    for (const node of args) {
      let value;
      try {
        value = evaluate(node);
      } catch (error) {
        if (keepErrors && error instanceof FormulaError) {
          out.push({ error: error.code });
          continue;
        }
        throw error;
      }
      if (value && value.range) {
        for (const { r, c } of cellsOf(value)) {
          if (!keepErrors) {
            out.push(cell(r, c));
            continue;
          }
          const result = r < 0 || c < 0 ? { error: ERRORS.REF } : resultAt(r, c);
          out.push(result.error ? { error: result.error } : result.value);
        }
      } else if (node.type !== 'empty') {
        out.push(value);
      }
    }
    return out;
  }

  const rangeArg = (node) => {
    const value = evaluate(node);
    if (!value || !value.range) throw fail(ERRORS.VALUE);
    return value;
  };
  const numberArg = (args, index, fallback) => {
    if (index >= args.length || args[index].type === 'empty') {
      if (fallback === undefined) throw fail(ERRORS.VALUE);
      return fallback;
    }
    return toNumber(scalar(evaluate(args[index])));
  };
  const textArg = (args, index) => toText(scalar(evaluate(args[index] ?? { type: 'empty' })));
  const needs = (args, min, max = min) => {
    if (args.length < min || args.length > max) throw fail(ERRORS.VALUE);
  };

  function conditional(args, reduce) {
    needs(args, 2, 3);
    const range = rangeArg(args[0]);
    const matches = criteriaMatcher(scalar(evaluate(args[1])));
    const target = args[2] ? rangeArg(args[2]) : range;
    const picked = [];
    for (const { r, c } of cellsOf(range)) {
      if (!matches(cell(r, c))) continue;
      const value = cell(target.r1 + (r - range.r1), target.c1 + (c - range.c1));
      if (typeof value === 'number') picked.push(value);
    }
    return reduce(picked);
  }

  const sum = (list) => list.reduce((total, n) => total + n, 0);
  const average = (list) => {
    if (list.length === 0) throw fail(ERRORS.DIV);
    return sum(list) / list.length;
  };
  const logical = (args) => {
    const values = spread(args).filter((value) => typeof value !== 'string' || /^(true|false)$/i.test(value.trim()));
    if (values.length === 0) throw fail(ERRORS.VALUE);
    return values.map((value) => (value === '' ? false : toBoolean(value)));
  };

  const FUNCTIONS = {
    SUM: (a) => sum(numbers(a)),
    AVERAGE: (a) => average(numbers(a)),
    MIN: (a) => {
      const list = numbers(a);
      return list.length ? Math.min(...list) : 0;
    },
    MAX: (a) => {
      const list = numbers(a);
      return list.length ? Math.max(...list) : 0;
    },
    COUNT: (a) => spread(a, { keepErrors: true }).filter((value) => typeof value === 'number').length,
    COUNTA: (a) => spread(a, { keepErrors: true }).filter((value) => value !== '').length,
    COUNTBLANK: (a) => {
      needs(a, 1);
      return [...cellsOf(rangeArg(a[0]))].filter(({ r, c }) => {
        const result = resultAt(r, c);
        return !result.error && result.value === '';
      }).length;
    },
    COUNTIF: (a) => {
      needs(a, 2);
      const matches = criteriaMatcher(scalar(evaluate(a[1])));
      return [...cellsOf(rangeArg(a[0]))].filter(({ r, c }) => matches(cell(r, c))).length;
    },
    SUMIF: (a) => conditional(a, sum),
    AVERAGEIF: (a) => conditional(a, average),
    PRODUCT: (a) => numbers(a).reduce((total, n) => total * n, 1),
    MEDIAN: (a) => {
      const sorted = numbers(a).sort((x, y) => x - y);
      if (sorted.length === 0) throw fail(ERRORS.NUM);
      const mid = Math.floor(sorted.length / 2);
      return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
    },
    ROUND: (a) => roundTo(numberArg(a, 0), numberArg(a, 1, 0), 'half'),
    ROUNDUP: (a) => roundTo(numberArg(a, 0), numberArg(a, 1, 0), 'up'),
    ROUNDDOWN: (a) => roundTo(numberArg(a, 0), numberArg(a, 1, 0), 'down'),
    INT: (a) => Math.floor(numberArg(a, 0)),
    TRUNC: (a) => roundTo(numberArg(a, 0), numberArg(a, 1, 0), 'down'),
    FLOOR: (a) => {
      const significance = numberArg(a, 1, 1);
      if (significance === 0) throw fail(ERRORS.DIV);
      return Math.floor(numberArg(a, 0) / significance) * significance;
    },
    CEILING: (a) => {
      const significance = numberArg(a, 1, 1);
      if (significance === 0) throw fail(ERRORS.DIV);
      return Math.ceil(numberArg(a, 0) / significance) * significance;
    },
    ABS: (a) => Math.abs(numberArg(a, 0)),
    SIGN: (a) => Math.sign(numberArg(a, 0)),
    MOD: (a) => {
      const n = numberArg(a, 0);
      const d = numberArg(a, 1);
      if (d === 0) throw fail(ERRORS.DIV);
      return n - d * Math.floor(n / d);
    },
    POWER: (a) => numberArg(a, 0) ** numberArg(a, 1),
    SQRT: (a) => {
      const n = numberArg(a, 0);
      if (n < 0) throw fail(ERRORS.NUM);
      return Math.sqrt(n);
    },
    EXP: (a) => Math.exp(numberArg(a, 0)),
    LN: (a) => {
      const n = numberArg(a, 0);
      if (n <= 0) throw fail(ERRORS.NUM);
      return Math.log(n);
    },
    LOG: (a) => {
      const n = numberArg(a, 0);
      const base = numberArg(a, 1, 10);
      if (n <= 0 || base <= 0 || base === 1) throw fail(ERRORS.NUM);
      return Math.log(n) / Math.log(base);
    },
    LOG10: (a) => {
      const n = numberArg(a, 0);
      if (n <= 0) throw fail(ERRORS.NUM);
      return Math.log10(n);
    },
    PI: () => Math.PI,
    IF: (a) => {
      needs(a, 1, 3);
      if (toBoolean(scalar(evaluate(a[0])))) return a.length > 1 ? valueOf(a[1]) : true;
      return a.length > 2 ? valueOf(a[2]) : false;
    },
    IFERROR: (a) => {
      needs(a, 2);
      try {
        return valueOf(a[0]);
      } catch (error) {
        if (error instanceof FormulaError) return valueOf(a[1]);
        throw error;
      }
    },
    AND: (a) => logical(a).every(Boolean),
    OR: (a) => logical(a).some(Boolean),
    NOT: (a) => {
      needs(a, 1);
      return !toBoolean(scalar(evaluate(a[0])));
    },
    CONCAT: (a) => spread(a).map(toText).join(''),
    LEN: (a) => textArg(a, 0).length,
    LEFT: (a) => textArg(a, 0).slice(0, Math.max(0, numberArg(a, 1, 1))),
    RIGHT: (a) => {
      const text = textArg(a, 0);
      const count = Math.max(0, numberArg(a, 1, 1));
      return count === 0 ? '' : text.slice(-count);
    },
    MID: (a) => {
      const start = numberArg(a, 1);
      const count = numberArg(a, 2);
      if (start < 1 || count < 0) throw fail(ERRORS.VALUE);
      return textArg(a, 0).slice(start - 1, start - 1 + count);
    },
    UPPER: (a) => textArg(a, 0).toUpperCase(),
    LOWER: (a) => textArg(a, 0).toLowerCase(),
    TRIM: (a) => textArg(a, 0).trim().replace(/ {2,}/g, ' '),
    VALUE: (a) => toNumber(textArg(a, 0))
  };
  Object.entries(FUNCTION_ALIASES).forEach(([alias, name]) => {
    FUNCTIONS[alias] = FUNCTIONS[name];
  });

  // A node's value, a single cell's range resolved.
  function valueOf(node) {
    return node.type === 'empty' ? '' : scalar(evaluate(node));
  }

  function arithmetic(op, left, right) {
    const l = toNumber(left);
    const r = toNumber(right);
    switch (op) {
      case '+': return l + r;
      case '-': return l - r;
      case '*': return l * r;
      case '/':
        if (r === 0) throw fail(ERRORS.DIV);
        return l / r;
      case '%':
        if (r === 0) throw fail(ERRORS.DIV);
        return l % r;
      default: return l ** r;
    }
  }

  function evaluate(node) {
    switch (node.type) {
      case 'value':
        return node.value;
      case 'empty':
        return '';
      case 'error':
        throw fail(node.code);
      case 'range':
        if (node.r1 < 0 || node.c1 < 0) throw fail(ERRORS.REF);
        return { range: true, r1: node.r1, c1: node.c1, r2: node.r2, c2: node.c2 };
      case 'unary': {
        const value = scalar(evaluate(node.arg));
        if (node.op === '!') return !toBoolean(value);
        return node.op === '-' ? -toNumber(value) : toNumber(value);
      }
      case 'percent':
        return toNumber(scalar(evaluate(node.arg))) / 100;
      case 'binary': {
        const left = scalar(evaluate(node.left));
        const right = scalar(evaluate(node.right));
        switch (node.op) {
          case '&&': return toBoolean(left) && toBoolean(right);
          case '||': return toBoolean(left) || toBoolean(right);
          case '&': return toText(left) + toText(right);
          case '=': return compareValues(left, right) === 0;
          case '<>': return compareValues(left, right) !== 0;
          case '<': return compareValues(left, right) < 0;
          case '>': return compareValues(left, right) > 0;
          case '<=': return compareValues(left, right) <= 0;
          case '>=': return compareValues(left, right) >= 0;
          default: return arithmetic(node.op, left, right);
        }
      }
      case 'call': {
        const fn = FUNCTIONS[node.name];
        if (!fn) throw fail(ERRORS.NAME);
        return fn(node.args);
      }
      default:
        throw fail(ERRORS.PARSE);
    }
  }

  // What a cell shows: a formula's result (or its error), any other text as written.
  function displayAt(r, c) {
    const raw = rawAt(r, c);
    if (!isFormula(raw)) return raw;
    const result = resultAt(r, c);
    return result.error || toText(result.value);
  }

  function errorAt(r, c) {
    return isFormula(rawAt(r, c)) ? resultAt(r, c).error || null : null;
  }

  // 'empty' | 'number' | 'text' | 'boolean' | 'error' — to line cells up
  // (numbers to the right).
  function kindAt(r, c) {
    const result = resultAt(r, c);
    if (result.error) return 'error';
    const { value } = result;
    if (value === '') return 'empty';
    if (typeof value === 'number') return 'number';
    if (typeof value === 'boolean') return 'boolean';
    return 'text';
  }

  return { displayAt, errorAt, kindAt, isFormulaAt: (r, c) => isFormula(rawAt(r, c)) };
}

// ---- For the editor ----------------------------------------------------------------

// How many colors references cycle through (--qn-ref-0 … in styles.css).
export const REFERENCE_COLORS = 6;

// A formula's tokens for highlighting: the lexer's, with `name` split into
// function (known, called), bool and name, and references — a range's two
// ends and its colon together — given a color, the same one each time the same
// reference comes up.
export function highlightFormula(text) {
  const tokens = lexFormula(text);
  const colors = new Map();
  const colorOf = (key) => {
    if (!colors.has(key)) colors.set(key, colors.size % REFERENCE_COLORS);
    return colors.get(key);
  };
  const out = [];
  for (let i = 0; i < tokens.length; i += 1) {
    const token = tokens[i];
    if (token.kind === 'ref') {
      const colon = tokens[i + 1];
      const end = tokens[i + 2];
      if (colon?.kind === 'colon' && end?.kind === 'ref') {
        const range = {
          r1: Math.min(token.r, end.r), c1: Math.min(token.c, end.c), r2: Math.max(token.r, end.r), c2: Math.max(token.c, end.c)
        };
        const color = colorOf(`${range.r1},${range.c1}:${range.r2},${range.c2}`);
        out.push({ ...token, color, range }, { ...colon, kind: 'ref', color, range }, { ...end, color, range });
        i += 2;
        continue;
      }
      out.push({ ...token, color: colorOf(`${token.r},${token.c}:${token.r},${token.c}`), range: { r1: token.r, c1: token.c, r2: token.r, c2: token.c } });
    } else if (token.kind === 'name') {
      const known = FUNCTION_INFO.has(token.value);
      const kind = token.call ? (known ? 'function' : 'unknown') : (token.value === 'TRUE' || token.value === 'FALSE' ? 'bool' : 'unknown');
      out.push({ ...token, kind });
    } else {
      out.push(token);
    }
  }
  return out;
}

// The cells a formula refers to, each with its color: [{ r1, c1, r2, c2, color }].
export function formulaReferences(text) {
  const seen = new Set();
  const out = [];
  for (const token of highlightFormula(text)) {
    if (token.kind !== 'ref' || !token.range) continue;
    const key = `${token.range.r1},${token.range.c1}:${token.range.r2},${token.range.c2}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ ...token.range, color: token.color });
  }
  return out;
}

// The function name being typed at `caret` in a formula — where a value can
// start (right after the "=", an operator, "(" or ",") — for the
// autocomplete: { start, end, prefix, items } (the word from start to end is
// what a pick replaces), or null.
export function formulaCompletion(text, caret) {
  const source = String(text ?? '');
  if (!source.trimStart().startsWith('=')) return null;
  const before = source.slice(0, caret);
  if ((before.match(/"/g) || []).length % 2 === 1) return null;
  const word = before.match(/[A-Za-z_][A-Za-z0-9_.]*$/);
  if (!word) return null;
  const start = caret - word[0].length;
  const lead = source.slice(0, start).replace(/\s+$/, '');
  if (!/(^\s*=|[-+*/^%&=<>!(,;])$/.test(lead)) return null;
  const after = source.slice(caret).match(/^[A-Za-z0-9_.]*/)[0];
  const prefix = word[0].toUpperCase();
  const items = FORMULA_FUNCTIONS.filter((fn) => fn.name.startsWith(prefix));
  if (items.length === 0) return null;
  // A name already written out and called needs no list.
  if (/^\s*\(/.test(source.slice(caret + after.length)) && items.some((fn) => fn.name === prefix + after.toUpperCase())) return null;
  return { start, end: caret + after.length, prefix, items };
}

// The function call the caret is in, for the argument hint: { fn, argIndex }
// (the innermost known function), or null.
export function formulaSignatureAt(text, caret) {
  const tokens = lexFormula(String(text ?? '').slice(0, caret)).filter((token) => token.kind !== 'space');
  const stack = [];
  tokens.forEach((token, index) => {
    if (token.kind === 'lp') {
      const previous = tokens[index - 1];
      stack.push({ name: previous?.kind === 'name' ? previous.value : null, argIndex: 0 });
    } else if (token.kind === 'rp') {
      stack.pop();
    } else if (token.kind === 'comma' && stack.length) {
      stack[stack.length - 1].argIndex += 1;
    }
  });
  for (let i = stack.length - 1; i >= 0; i -= 1) {
    const fn = stack[i].name && formulaFunction(stack[i].name);
    if (fn) return { fn, argIndex: stack[i].argIndex };
  }
  return null;
}

// Which of `fn`'s arguments the argument number `argIndex` is (the last one
// before a "…" stands for all the rest), or -1.
export function activeArgument(fn, argIndex) {
  if (!fn || fn.args.length === 0) return -1;
  const variadic = fn.args[fn.args.length - 1] === '…';
  const last = variadic ? fn.args.length - 2 : fn.args.length - 1;
  if (argIndex <= last) return argIndex;
  return variadic ? last : -1;
}

function referenceText(token, r, c) {
  return `${token.absCol ? '$' : ''}${columnLabel(c)}${token.absRow ? '$' : ''}${r + 1}`;
}

// `text` (a cell) with its references moved for `count` rows or columns
// (`axis` 'row' | 'col') inserted at index `at` (count > 0) or deleted from
// `at` on (count < 0), as Excel does: references past the spot move, a range
// across it grows or shrinks, a reference to a deleted cell becomes #REF!.
// Anything that isn't a formula is left as it is.
export function shiftFormulaReferences(text, axis, at, count) {
  const source = String(text ?? '');
  if (!source.trimStart().startsWith('=') || !count) return source;
  const deleted = count < 0 ? -count : 0;
  const index = (token) => (axis === 'row' ? token.r : token.c);
  const withIndex = (token, value) => (axis === 'row' ? referenceText(token, value, token.c) : referenceText(token, token.r, value));

  // A single reference's new index, or null when its cell is deleted.
  const single = (value) => {
    if (count > 0) return value >= at ? value + count : value;
    if (value < at) return value;
    return value >= at + deleted ? value - deleted : null;
  };
  // A range's new ends, or null when all of it is deleted.
  const span = (from, to) => {
    if (count > 0) return [from >= at ? from + count : from, to >= at ? to + count : to];
    const last = at + deleted - 1;
    const start = from < at ? from : from > last ? from - deleted : at;
    const end = to < at ? to : to > last ? to - deleted : at - 1;
    return end < start ? null : [start, end];
  };

  const tokens = lexFormula(source);
  let out = '';
  let cursor = 0;
  for (let i = 0; i < tokens.length; i += 1) {
    const token = tokens[i];
    if (token.kind !== 'ref') continue;
    const colon = tokens[i + 1];
    const end = tokens[i + 2];
    const isRange = colon?.kind === 'colon' && end?.kind === 'ref';
    const last = isRange ? end : token;
    let replacement;
    if (isRange) {
      const ascending = index(token) <= index(end);
      const [from, to] = ascending ? [index(token), index(end)] : [index(end), index(token)];
      const moved = span(from, to);
      if (!moved) {
        replacement = ERRORS.REF;
      } else {
        const [first, second] = ascending ? moved : [moved[1], moved[0]];
        replacement = `${withIndex(token, first)}:${withIndex(end, second)}`;
      }
    } else {
      const moved = single(index(token));
      replacement = moved == null ? ERRORS.REF : withIndex(token, moved);
    }
    const original = source.slice(token.start, last.end);
    if (replacement.toUpperCase() !== original.toUpperCase()) {
      out += source.slice(cursor, token.start) + replacement;
      cursor = last.end;
    }
    if (isRange) i += 2;
  }
  return out + source.slice(cursor);
}

// Text copied from a spreadsheet (tab-separated, a row per line, quoted cells
// may hold tabs, line breaks and "" quotes) as rows of cells, or null for
// text that is a single value.
export function parseClipboardGrid(text) {
  const source = String(text ?? '').replace(/\r\n?/g, '\n').replace(/\n$/, '');
  if (!/[\t\n]/.test(source)) return null;
  const rows = [[]];
  let cell = '';
  let i = 0;
  while (i < source.length) {
    const c = source[i];
    if (c === '"' && cell === '') {
      // A quoted cell, up to its closing quote.
      let j = i + 1;
      let value = '';
      let closed = false;
      while (j < source.length) {
        if (source[j] === '"') {
          if (source[j + 1] === '"') {
            value += '"';
            j += 2;
            continue;
          }
          closed = true;
          j += 1;
          break;
        }
        value += source[j];
        j += 1;
      }
      if (closed && (j >= source.length || source[j] === '\t' || source[j] === '\n')) {
        cell = value;
        i = j;
        continue;
      }
    }
    if (c === '\t') {
      rows[rows.length - 1].push(cell);
      cell = '';
    } else if (c === '\n') {
      rows[rows.length - 1].push(cell);
      cell = '';
      rows.push([]);
    } else {
      cell += c;
    }
    i += 1;
  }
  rows[rows.length - 1].push(cell);
  return rows;
}
