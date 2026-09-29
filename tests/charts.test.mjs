import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  createGraphSvg,
  createPieDonutSvg,
  createPieSvg,
  formatShare,
  parsePieItems,
  pieAmount,
  pieSlices,
  serializePieItems
} from '../src/lib/charts.js';

test('pie data reads the stored forms', () => {
  assert.deepEqual(parsePieItems('Work:40, Life:35'), [{ label: 'Work', amount: '40' }, { label: 'Life', amount: '35' }]);
  assert.deepEqual(parsePieItems('A:1,5; B:2\nC:3'), [{ label: 'A', amount: '1,5' }, { label: 'B', amount: '2' }, { label: 'C', amount: '3' }]);
  assert.deepEqual(parsePieItems('10,20'), [{ label: '', amount: '10' }, { label: '', amount: '20' }]);
  assert.deepEqual(parsePieItems(''), []);
});

test('amounts accept decimal commas and percent signs', () => {
  assert.equal(pieAmount('1,5'), 1.5);
  assert.equal(pieAmount(' 40% '), 40);
  assert.ok(Number.isNaN(pieAmount('')));
  assert.ok(Number.isNaN(pieAmount('abc')));
});

test('saving drops empty slices and separator characters', () => {
  assert.equal(serializePieItems([{ label: 'Rent, food', amount: '1,5' }, { label: '', amount: '' }, { label: '', amount: '2' }]), 'Rent food:1.5, Slice 3:2');
  assert.equal(serializePieItems([{ label: 'x', amount: '' }]), 'x:0');
});

test('slices: positive amounts, shares and stable colors', () => {
  const slices = pieSlices([{ label: 'a', amount: '1' }, { label: 'b', amount: '0' }, { label: '', amount: '3' }]);
  assert.deepEqual(slices.map((slice) => [slice.label, slice.share, slice.index, slice.color]), [['a', 0.25, 0, 0], ['Slice 3', 0.75, 2, 2]]);
  assert.equal(formatShare(0.25), '25%');
  assert.equal(formatShare(0.0333), '3.3%');
});

test('charts use theme classes, never fixed colors', () => {
  const svgs = [createPieSvg('A:1, B:2, C:<b>'), createPieDonutSvg([{ label: 'x', amount: '2' }], { focus: 0 }), createGraphSvg('x^2')];
  for (const svg of svgs) {
    assert.ok(!/#[0-9a-f]{3,6}\b/i.test(svg), svg);
    assert.ok(svg.includes('class="qn-chart'));
  }
  assert.ok(createPieSvg('A:1, B:2').includes('qn-chart-fill-1'));
  assert.ok(createPieSvg(Array.from({ length: 10 }, (_, i) => `S${i}:1`).join(', ')).includes('+2 more'));
  assert.ok(createPieSvg('A:<script>:1').includes('&lt;script&gt;'));
  assert.ok(createPieDonutSvg([{ label: 'Rent', amount: '3' }, { label: 'Food', amount: '1' }], { focus: 1 }).includes('25%'));
});
