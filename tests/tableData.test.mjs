import { test } from 'node:test';
import assert from 'node:assert/strict';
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
} from '../src/lib/tableData.js';

const table = (rows, header = true) => ({ header, rows });

test('tables round-trip as JSON; pipe tables and blanks are read', () => {
  const data = table([['a', 'b'], ['1', '=A2*2']]);
  assert.deepEqual(parseTableData(serializeTableData(data)), data);
  assert.deepEqual(parseTableData('| x | y |\n|---|---|\n| 1 | 2 |'), table([['x', 'y'], ['1', '2']]));
  assert.equal(parseTableData('').rows.length, 3);
  assert.deepEqual(rectangularRows([['a'], ['b', 'c']]), [['a', ''], ['b', 'c']]);
});

test('inserting a row moves the references below it', () => {
  const next = insertRow(table([['1'], ['2'], ['=SUM(A1:A2)']]), 1);
  assert.deepEqual(next.rows, [['1'], [''], ['2'], ['=SUM(A1:A3)']]);
});

test('deleting a row shrinks ranges and breaks references to it', () => {
  const next = deleteRow(table([['1'], ['2'], ['=A2*2'], ['=SUM(A1:A3)']]), 1);
  assert.deepEqual(next.rows, [['1'], ['=#REF!*2'], ['=SUM(A1:A2)']]);
  assert.deepEqual(deleteRow(table([['x', 'y']]), 0).rows, [['', '']]);
});

test('columns insert and delete the same way', () => {
  const inserted = insertColumn(table([['1', '2', '=A1+B1']]), 1);
  assert.deepEqual(inserted.rows, [['1', '', '2', '=A1+C1']]);
  const deleted = deleteColumn(table([['1', '2', '=A1+B1', '=C1']]), 0);
  assert.deepEqual(deleted.rows, [['2', '=#REF!+A1', '=B1']]);
});

test('sorting keeps the header and puts empty cells last', () => {
  const data = table([['name', 'n'], ['b', '10'], ['a', ''], ['c', '2'], ['d', '=5*2+1']]);
  assert.deepEqual(sortByColumn(data, 1).rows.map((row) => row[0]), ['name', 'c', 'b', 'd', 'a']);
  assert.deepEqual(sortByColumn(data, 1, true).rows.map((row) => row[0]), ['name', 'd', 'b', 'c', 'a']);
  assert.deepEqual(sortByColumn(data, 0).rows.map((row) => row[0]), ['name', 'a', 'b', 'c', 'd']);
  assert.deepEqual(sortByColumn(table([['b'], ['a']], false), 0).rows, [['a'], ['b']]);
});

test('pasted cells fill the table from a spot and grow it', () => {
  const next = pasteGrid(table([['a', 'b'], ['c', 'd']]), 1, 1, [['1', '2'], ['3', '4']]);
  assert.deepEqual(next.rows, [['a', 'b', ''], ['c', '1', '2'], ['', '3', '4']]);
});
