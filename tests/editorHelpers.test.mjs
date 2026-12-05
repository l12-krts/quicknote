import { test } from 'node:test';
import assert from 'node:assert/strict';
import { SYMBOLS, symbolTagBefore } from '../src/lib/symbols.js';
import { taskPrefix, taskPrefixToDelete } from '../src/lib/taskLine.js';
import { cubicBezier, easeOut, tween, tweenDone, tweenValue } from '../src/lib/motion.js';

test('symbol table has the arrows and the v3 set', () => {
  assert.equal(SYMBOLS.uparrow, '↑');
  assert.equal(SYMBOLS.downarrow, '↓');
  assert.equal(SYMBOLS.leftarrow, '←');
  assert.equal(SYMBOLS.rightarrow, '→');
  const expected = {
    leftrightarrow: '↔', implies: '⇒', check: '✓', cross: '✗', deg: '°', pm: '±', times: '×', div: '÷',
    neq: '≠', leq: '≤', geq: '≥', approx: '≈', inf: '∞', copy: '©', reg: '®', tm: '™', ellipsis: '…',
    mdash: '—', ndash: '–', bullet: '•', section: '§'
  };
  for (const [name, symbol] of Object.entries(expected)) assert.equal(SYMBOLS[name], symbol, name);
  assert.equal(Object.keys(SYMBOLS).length, 25);
});

test('a symbol tag at the end of the text before the caret', () => {
  assert.deepEqual(symbolTagBefore(':rightarrow'), { from: 0, name: 'rightarrow', symbol: '→' });
  assert.deepEqual(symbolTagBefore('go :rightarrow'), { from: 3, name: 'rightarrow', symbol: '→' });
  assert.deepEqual(symbolTagBefore('(:check'), { from: 1, name: 'check', symbol: '✓' });
  assert.deepEqual(symbolTagBefore('20 :deg'), { from: 3, name: 'deg', symbol: '°' });
});

test('words, URLs and unknown names are left alone', () => {
  assert.equal(symbolTagBefore('a:check'), null);
  assert.equal(symbolTagBefore('http://host:check'), null);
  assert.equal(symbolTagBefore('::check'), null);
  assert.equal(symbolTagBefore(':nothing'), null);
  assert.equal(symbolTagBefore(':Check'), null);
  assert.equal(symbolTagBefore(':check '), null);
  assert.equal(symbolTagBefore(''), null);
  assert.equal(symbolTagBefore(':'), null);
  // Inherited object keys are not symbols.
  assert.equal(symbolTagBefore(':constructor'), null);
});

test('task token at the start of a line', () => {
  assert.deepEqual(taskPrefix('- [ ] Buy milk'), { from: 0, to: 6 });
  assert.deepEqual(taskPrefix('- [x] Done'), { from: 0, to: 6 });
  assert.deepEqual(taskPrefix('\t* [X] Nested'), { from: 1, to: 7 });
  assert.deepEqual(taskPrefix('1. [ ] First'), { from: 0, to: 7 });
  assert.deepEqual(taskPrefix('- [ ]'), { from: 0, to: 5 });
  assert.equal(taskPrefix('- item'), null);
  assert.equal(taskPrefix('[ ] not a task'), null);
});

test('Backspace removes the task token only right after it', () => {
  assert.deepEqual(taskPrefixToDelete('- [ ] task', 6), { from: 0, to: 6 });
  assert.deepEqual(taskPrefixToDelete('  - [ ] task', 8), { from: 2, to: 8 });
  assert.equal(taskPrefixToDelete('- [ ] task', 7), null);
  assert.equal(taskPrefixToDelete('- [ ] task', 3), null);
  assert.equal(taskPrefixToDelete('- task', 2), null);
});

test('easing matches the CSS curve end points and is monotonic', () => {
  assert.equal(easeOut(0), 0);
  assert.equal(easeOut(1), 1);
  let last = 0;
  for (let i = 1; i <= 100; i += 1) {
    const value = easeOut(i / 100);
    assert.ok(value >= last - 1e-9);
    last = value;
  }
  // ease-out: most of the way there by halfway.
  assert.ok(easeOut(0.5) > 0.85);
  const linear = cubicBezier(0, 0, 1, 1);
  assert.ok(Math.abs(linear(0.3) - 0.3) < 1e-4);
});

test('tweens run from their value and scale their duration by distance', () => {
  const full = tween(0, 1, 1000, 200);
  assert.equal(full.duration, 200);
  assert.equal(tweenValue(full, 1000), 0);
  assert.equal(tweenValue(full, 1200), 1);
  assert.ok(tweenDone(full, 1200));
  assert.ok(!tweenDone(full, 1100));
  const back = tween(0.5, 0, 0, 200);
  assert.equal(back.duration, 100);
  assert.equal(tweenValue(back, 100), 0);
  const none = tween(1, 1, 0, 200);
  assert.equal(tweenValue(none, 0), 1);
  assert.ok(tweenDone(none, 0));
});
