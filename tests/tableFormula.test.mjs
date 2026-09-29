import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  activeArgument,
  columnIndexFromLabel,
  columnLabel,
  createTableEvaluator,
  formulaCompletion,
  formulaFunction,
  formulaReferences,
  formulaSignatureAt,
  highlightFormula,
  parseClipboardGrid,
  shiftFormulaReferences
} from '../src/lib/tableFormula.js';

// The value a formula shows, in a table whose other cells are `rows`.
const show = (formula, rows = []) => {
  const grid = [...rows.map((row) => [...row])];
  grid.push([formula]);
  return createTableEvaluator(grid).displayAt(grid.length - 1, 0);
};

const DATA = [
  ['Item', 'Price', 'Qty'],
  ['Tea', '3.5', '2'],
  ['Cake', '4', '1'],
  ['Milk', '', '3'],
  ['Jam', 'n/a', '5']
];

test('column labels', () => {
  assert.equal(columnLabel(0), 'A');
  assert.equal(columnLabel(25), 'Z');
  assert.equal(columnLabel(26), 'AA');
  assert.equal(columnIndexFromLabel('AA'), 26);
  assert.equal(columnIndexFromLabel('b'), 1);
});

test('arithmetic, precedence and percent', () => {
  assert.equal(show('=1+2*3'), '7');
  assert.equal(show('=(1+2)*3'), '9');
  assert.equal(show('=2^3^2'), '64');
  assert.equal(show('=-2^2'), '4');
  assert.equal(show('=50%'), '0.5');
  assert.equal(show('=200*10%'), '20');
  assert.equal(show('=7 % 3'), '1');
  assert.equal(show('=0.1+0.2'), '0.3');
  assert.equal(show('=1/0'), '#DIV/0!');
});

test('references, ranges and absolute references', () => {
  assert.equal(show('=B2*C2', DATA), '7');
  assert.equal(show('=$B$2+b3', DATA), '7.5');
  assert.equal(show('=SUM(B2:B5)', DATA), '7.5');
  assert.equal(show('=SUM(C2:C5)*2', DATA), '22');
  assert.equal(show('=B4+1', DATA), '1');
  assert.equal(show('=B5+1', DATA), '#VALUE!');
});

test('text, & and comparisons', () => {
  assert.equal(show('="Total: "&SUM(C2:C5)', DATA), 'Total: 11');
  assert.equal(show('=A2="tea"', DATA), 'TRUE');
  assert.equal(show('=B2>B3', DATA), 'FALSE');
  assert.equal(show('="say ""hi"""'), 'say "hi"');
  assert.equal(show('=1<"a"'), 'TRUE');
});

test('aggregates skip text and empty cells', () => {
  assert.equal(show('=AVERAGE(B2:B5)', DATA), '3.75');
  assert.equal(show('=COUNT(B2:B5)', DATA), '2');
  assert.equal(show('=COUNTA(B2:B5)', DATA), '3');
  assert.equal(show('=COUNTBLANK(B2:B5)', DATA), '1');
  assert.equal(show('=MIN(B2:B5)', DATA), '3.5');
  assert.equal(show('=MAX(A1:A5)', DATA), '0');
  assert.equal(show('=MEDIAN(C2:C5)', DATA), '2.5');
  assert.equal(show('=PRODUCT(C2:C5)', DATA), '30');
  assert.equal(show('=AVERAGE(A2:A3)', DATA), '#DIV/0!');
});

test('conditional functions', () => {
  assert.equal(show('=COUNTIF(C2:C5,">1")', DATA), '3');
  assert.equal(show('=COUNTIF(A2:A5,"t*")', DATA), '1');
  assert.equal(show('=COUNTIF(B2:B5,"")', DATA), '1');
  assert.equal(show('=SUMIF(C2:C5,">=2",C2:C5)', DATA), '10');
  assert.equal(show('=SUMIF(A2:A5,"Cake",B2:B5)', DATA), '4');
  assert.equal(show('=AVERAGEIF(C2:C5,"<>1")', DATA), '3.3333333333');
});

test('logic', () => {
  assert.equal(show('=IF(C2>1,"many","one")', DATA), 'many');
  assert.equal(show('=IF(C3>1,"many")', DATA), 'FALSE');
  assert.equal(show('=IF(TRUE,1,1/0)'), '1');
  assert.equal(show('=IFERROR(1/0,"none")'), 'none');
  assert.equal(show('=AND(1,TRUE)'), 'TRUE');
  assert.equal(show('=OR(0,FALSE)'), 'FALSE');
  assert.equal(show('=NOT(0)'), 'TRUE');
  assert.equal(show('=1 && 0 || 1'), 'TRUE');
});

test('math and text functions', () => {
  assert.equal(show('=ROUND(2.345,2)'), '2.35');
  assert.equal(show('=ROUND(-2.5)'), '-3');
  assert.equal(show('=ROUNDUP(1.21,1)'), '1.3');
  assert.equal(show('=ROUNDDOWN(1.29,1)'), '1.2');
  assert.equal(show('=INT(-1.5)'), '-2');
  assert.equal(show('=TRUNC(-1.5)'), '-1');
  assert.equal(show('=FLOOR(7,5)'), '5');
  assert.equal(show('=CEILING(7,5)'), '10');
  assert.equal(show('=MOD(-3,4)'), '1');
  assert.equal(show('=POWER(2,10)'), '1024');
  assert.equal(show('=SQRT(-1)'), '#NUM!');
  assert.equal(show('=LOG(1000)'), '3');
  assert.equal(show('=ROUND(PI(),4)'), '3.1416');
  assert.equal(show('=LEN("hello")'), '5');
  assert.equal(show('=UPPER(LEFT("hello",2))&RIGHT("world")'), 'HEd');
  assert.equal(show('=MID("spreadsheet",7,5)'), 'sheet');
  assert.equal(show('=TRIM("  a   b ")'), 'a b');
  assert.equal(show('=CONCAT(A2:A3,"!")', DATA), 'TeaCake!');
  assert.equal(show('=VALUE("12")+1'), '13');
});

test('old names still work', () => {
  assert.equal(show('=AVG(1,3)'), '2');
  assert.equal(show('=POW(2,3)'), '8');
  assert.equal(show('=CEIL(1.2)'), '2');
  assert.equal(show('=CONCATENATE("a","b")'), 'ab');
});

test('errors', () => {
  assert.equal(show('=NOPE(1)'), '#NAME?');
  assert.equal(show('=1+'), '#ERR!');
  assert.equal(show('=SUM(1'), '#ERR!');
  assert.equal(show('=#REF!+1'), '#REF!');
  const circular = createTableEvaluator([['=B1', '=A1']]);
  assert.equal(circular.displayAt(0, 0), '#CIRC!');
  assert.equal(circular.errorAt(0, 1), '#CIRC!');
  // Text that starts with # is text, not an error.
  const hashtags = createTableEvaluator([['#1 priority', '=COUNTA(A1)']]);
  assert.equal(hashtags.displayAt(0, 1), '1');
});

test('cells report what they hold', () => {
  const table = createTableEvaluator([['5', 'x', '', '=1/0', 'true', '=2*3']]);
  assert.deepEqual([0, 1, 2, 3, 4, 5].map((c) => table.kindAt(0, c)), ['number', 'text', 'empty', 'error', 'boolean', 'number']);
  assert.equal(table.displayAt(0, 1), 'x');
  assert.equal(table.isFormulaAt(0, 5), true);
});

test('highlighting: kinds, and one color per reference', () => {
  const tokens = highlightFormula('=SUM(A1:B2, C3) + a1 * FOO(1) + "t" + TRUE');
  const kinds = tokens.filter((t) => t.kind !== 'space').map((t) => `${t.kind}:${t.text}`);
  assert.deepEqual(kinds, [
    'op:=', 'function:SUM', 'lp:(', 'ref:A1', 'ref::', 'ref:B2', 'comma:,', 'ref:C3', 'rp:)', 'op:+', 'ref:a1',
    'op:*', 'unknown:FOO', 'lp:(', 'number:1', 'rp:)', 'op:+', 'string:"t"', 'op:+', 'bool:TRUE'
  ]);
  const colors = tokens.filter((t) => t.kind === 'ref').map((t) => t.color);
  assert.deepEqual(colors, [0, 0, 0, 1, 2]);
  assert.deepEqual(formulaReferences('=A1+A1+B2:A1'), [
    { r1: 0, c1: 0, r2: 0, c2: 0, color: 0 },
    { r1: 0, c1: 0, r2: 1, c2: 1, color: 1 }
  ]);
});

test('function autocomplete where a value can start', () => {
  const at = (text) => formulaCompletion(text, text.length);
  assert.deepEqual(at('=SU').items.map((fn) => fn.name), ['SUM', 'SUMIF']);
  assert.equal(at('=SU').start, 1);
  assert.deepEqual(at('=A1+co').items.map((fn) => fn.name), ['COUNT', 'COUNTA', 'COUNTBLANK', 'COUNTIF', 'CONCAT']);
  assert.equal(at('=A1'), null);
  assert.equal(at('SU'), null);
  assert.equal(at('="SU'), null);
  assert.equal(at('=SUM(A1, ro').items[0].name, 'ROUND');
  // Mid-word: the whole word is replaced.
  assert.deepEqual(formulaCompletion('=SUx+1', 3), { start: 1, end: 4, prefix: 'SU', items: formulaCompletion('=SUx+1', 3).items });
  assert.equal(formulaCompletion('=SUM(1)', 4), null);
});

test('argument hint follows the caret', () => {
  const at = (text) => formulaSignatureAt(text, text.length);
  assert.equal(at('=SUM(A1,').fn.name, 'SUM');
  assert.equal(at('=SUM(A1,').argIndex, 1);
  assert.equal(at('=IF(A1>1, ROUND(B2,').fn.name, 'ROUND');
  assert.equal(at('=IF(A1>1, ROUND(B2,2), ').fn.name, 'IF');
  assert.equal(at('=IF(A1>1, ROUND(B2,2), ').argIndex, 2);
  assert.equal(at('=SUM(1)'), null);
  assert.equal(activeArgument(formulaFunction('SUM'), 5), 1);
  assert.equal(activeArgument(formulaFunction('IF'), 2), 2);
  assert.equal(activeArgument(formulaFunction('ABS'), 3), -1);
  assert.equal(formulaFunction('avg').name, 'AVG');
});

test('references move with inserted and deleted rows and columns', () => {
  assert.equal(shiftFormulaReferences('=A1+A3', 'row', 1, 1), '=A1+A4');
  assert.equal(shiftFormulaReferences('=SUM(A1:A5)', 'row', 2, 1), '=SUM(A1:A6)');
  assert.equal(shiftFormulaReferences('=SUM(A1:A5)', 'row', 2, -1), '=SUM(A1:A4)');
  assert.equal(shiftFormulaReferences('=A3*2', 'row', 2, -1), '=#REF!*2');
  assert.equal(shiftFormulaReferences('=SUM(A3:A3)', 'row', 2, -1), '=SUM(#REF!)');
  assert.equal(shiftFormulaReferences('=$B$2+C2', 'col', 1, 1), '=$C$2+D2');
  assert.equal(shiftFormulaReferences('=B2+C2', 'col', 0, -1), '=A2+B2');
  assert.equal(shiftFormulaReferences('=SUM(B2:D2)', 'col', 1, -1), '=SUM(B2:C2)');
  assert.equal(shiftFormulaReferences('plain A1 text', 'row', 0, 1), 'plain A1 text');
  assert.equal(shiftFormulaReferences('=a1 + "A1"', 'row', 0, 1), '=A2 + "A1"');
});

test('pasted spreadsheet cells', () => {
  assert.equal(parseClipboardGrid('just text'), null);
  assert.deepEqual(parseClipboardGrid('a\tb\n1\t2\n'), [['a', 'b'], ['1', '2']]);
  assert.deepEqual(parseClipboardGrid('"line\nbreak"\t"say ""hi"""\r\nx\t'), [['line\nbreak', 'say "hi"'], ['x', '']]);
});
