import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createNoteEdits } from '../src/lib/noteEdits.js';

const text = (value) => ({ doc: { toString: () => value } });
const later = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

test('an edit is saved as what it was when made, whatever the editor shows by then', async () => {
  const saved = [];
  const { change } = createNoteEdits((id, content) => saved.push([id, content]), 5);
  const view = { state: text('A, edited') };
  change('a', view.state, view);
  view.state = text('the text of B'); // the tab went on to another note
  await later(20);
  assert.deepEqual(saved, [['a', 'A, edited']]);
  assert.equal(view.qnPending, null);
});

test('typing in another note hands over the first one at once', () => {
  const saved = [];
  const { change, flush } = createNoteEdits((id, content) => saved.push([id, content]), 1000);
  const view = {};
  change('a', text('a1'), view);
  change('a', text('a2'), view);
  change('b', text('b1'), view);
  assert.deepEqual(saved, [['a', 'a2']]);
  assert.equal(view.qnPending, 'b');
  flush();
  flush();
  assert.deepEqual(saved, [['a', 'a2'], ['b', 'b1']]);
});

test('a change from outside is saved only along with typing it was merged into', () => {
  const saved = [];
  const { change, flush } = createNoteEdits((id, content) => saved.push([id, content]), 1000);
  const view = {};
  change('a', text('from sync'), view, true);
  flush();
  assert.deepEqual(saved, []);
  change('a', text('typed'), view);
  change('a', text('typed + from sync'), view, true);
  change('b', text('elsewhere'), {}, true);
  flush();
  assert.deepEqual(saved, [['a', 'typed + from sync']]);
  change(null, text('no note'), view);
  flush();
  assert.equal(saved.length, 1);
});
