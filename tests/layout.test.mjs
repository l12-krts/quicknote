import { test } from 'node:test';
import assert from 'node:assert/strict';
import { canStep, forgetInHistory, notePanelId, outlineOf, pushHistory, startHistory, stepHistory } from '../src/lib/layout.js';

const all = () => true;

test('pushing a note moves forward and drops the forward entries', () => {
  let h = startHistory('a');
  h = pushHistory(h, 'b');
  h = pushHistory(h, 'c');
  assert.deepEqual(h, { stack: ['a', 'b', 'c'], index: 2 });
  h = stepHistory(h, -1, all);
  h = pushHistory(h, 'd');
  assert.deepEqual(h, { stack: ['a', 'b', 'd'], index: 2 });
});

test('pushing the note already shown changes nothing', () => {
  const h = pushHistory(startHistory('a'), 'a');
  assert.deepEqual(h, { stack: ['a'], index: 0 });
});

test('a missing or broken history starts over', () => {
  assert.deepEqual(pushHistory(undefined, 'a'), { stack: ['a'], index: 0 });
  assert.deepEqual(pushHistory({ stack: 'nope' }, 'a'), { stack: ['a'], index: 0 });
  assert.equal(stepHistory(undefined, -1, all), null);
});

test('history keeps the last hundred notes', () => {
  let h = startHistory('n0');
  for (let i = 1; i < 150; i += 1) h = pushHistory(h, `n${i}`);
  assert.equal(h.stack.length, 100);
  assert.equal(h.stack[0], 'n50');
  assert.equal(h.index, 99);
});

test('stepping skips notes that no longer exist', () => {
  const h = { stack: ['a', 'b', 'c'], index: 2 };
  const exists = (id) => id !== 'b';
  assert.deepEqual(stepHistory(h, -1, exists), { stack: ['a', 'b', 'c'], index: 0 });
  assert.equal(stepHistory(h, 1, exists), null);
  assert.equal(canStep(h, -1, (id) => id === 'c'), false);
  assert.equal(canStep({ stack: ['a', 'b'], index: 0 }, 1, all), true);
});

test('forgetting a note keeps the place', () => {
  assert.deepEqual(forgetInHistory({ stack: ['a', 'b', 'c', 'd'], index: 2 }, 'b'), { stack: ['a', 'c', 'd'], index: 1 });
  assert.deepEqual(forgetInHistory({ stack: ['a', 'b', 'c'], index: 1 }, 'b'), { stack: ['a', 'c'], index: 0 });
  assert.deepEqual(forgetInHistory({ stack: ['a', 'b'], index: 0 }, 'a'), { stack: ['b'], index: 0 });
});

test('note panel ids are unique and recognisable', () => {
  const ids = new Set(Array.from({ length: 50 }, notePanelId));
  assert.equal(ids.size, 50);
  for (const id of ids) assert.match(id, /^note-/);
});

test('the outline lists headings with their lines', () => {
  const text = ['# Title', 'text', '## Part **one**', '### [[Target|Shown]] and [link](x)', '#not a heading'].join('\n');
  assert.deepEqual(outlineOf(text), [
    { level: 1, text: 'Title', line: 1 },
    { level: 2, text: 'Part one', line: 3 },
    { level: 3, text: 'Shown and link', line: 4 }
  ]);
});

test('the outline skips front matter and fenced code', () => {
  const text = ['---', 'title: x', '# not this', '---', '# Real', '```', '# in code', '~~~', '# still code', '```', '## After ##'].join('\n');
  assert.deepEqual(outlineOf(text), [
    { level: 1, text: 'Real', line: 5 },
    { level: 2, text: 'After', line: 11 }
  ]);
});

test('the outline of nothing is empty', () => {
  assert.deepEqual(outlineOf(''), []);
  assert.deepEqual(outlineOf(undefined), []);
});
