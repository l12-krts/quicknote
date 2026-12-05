import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isDelimiterRow, parseTable, serializeTable, splitRow } from '../src/lib/markdownTable.js';

test('splitRow handles edge pipes and escaped pipes', () => {
  assert.deepEqual(splitRow('| a | b \\| c | d |'), ['a', 'b | c', 'd']);
  assert.deepEqual(splitRow('a|b'), ['a', 'b']);
});

test('parseTable reads header, alignment and pads ragged rows', () => {
  const table = parseTable('| Name | Cost |\n| :--- | ---: |\n| Tea | 3 |\n| Cake |');
  assert.deepEqual(table.rows, [['Name', 'Cost'], ['Tea', '3'], ['Cake', '']]);
  assert.deepEqual(table.align, ['left', 'right']);
});

test('serializeTable aligns columns and round-trips', () => {
  const text = serializeTable({ rows: [['Item', 'Total'], ['Tea', '=SUM(B2:B3)'], ['a|b', '1']], align: [null, 'right'] });
  assert.equal(text, [
    '| Item | Total       |',
    '| ---- | ----------: |',
    '| Tea  | =SUM(B2:B3) |',
    '| a\\|b |           1 |'
  ].join('\n').replace('| Item | Total       |', '| Item |       Total |'));
  assert.deepEqual(parseTable(text).rows, [['Item', 'Total'], ['Tea', '=SUM(B2:B3)'], ['a|b', '1']]);
});

test('isDelimiterRow', () => {
  assert.equal(isDelimiterRow('| --- | :-: |'), true);
  assert.equal(isDelimiterRow('| a | b |'), false);
});
