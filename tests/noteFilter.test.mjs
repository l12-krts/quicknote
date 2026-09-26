import { test } from 'node:test';
import assert from 'node:assert/strict';
import { SEARCH_PREVIEW_CHARS, filterNotes } from '../src/lib/noteFilter.js';

const notes = [
  { id: '1', title: 'Grocery List', folder: '', content: '# Grocery List\nMilk, eggs, bread' },
  { id: '2', title: 'Roadmap', folder: 'Work', content: '# Roadmap\nShip the filter feature' },
  { id: '3', title: 'Untitled Note', folder: '', content: '' }
];

test('a blank query returns the list unchanged', () => {
  assert.deepEqual(filterNotes(notes, ''), notes);
  assert.deepEqual(filterNotes(notes, '   '), notes);
  assert.deepEqual(filterNotes(notes, undefined), notes);
});

test('matches case-insensitively against the title', () => {
  assert.deepEqual(filterNotes(notes, 'grocery'), [notes[0]]);
  assert.deepEqual(filterNotes(notes, 'GROCERY'), [notes[0]]);
});

test('matches against folder/title, not just title', () => {
  assert.deepEqual(filterNotes(notes, 'work/roadmap'), [notes[1]]);
  assert.deepEqual(filterNotes(notes, 'work'), [notes[1]]);
});

test('matches against the note preview text, not just the title', () => {
  assert.deepEqual(filterNotes(notes, 'filter feature'), [notes[1]]);
  assert.deepEqual(filterNotes(notes, 'milk'), [notes[0]]);
});

test('a note with no content only matches its title', () => {
  assert.deepEqual(filterNotes(notes, 'untitled'), [notes[2]]);
});

test('no matches returns an empty array', () => {
  assert.deepEqual(filterNotes(notes, 'nonexistent'), []);
});

test('the start of a long note is searched, not all of it', () => {
  const long = { id: '4', title: 'Journal', folder: '', content: `# Journal\nearly entry\n${'filler text\n'.repeat(500)}buried needle` };
  assert.ok(SEARCH_PREVIEW_CHARS >= 400);
  assert.deepEqual(filterNotes([long], 'early entry'), [long]);
  assert.deepEqual(filterNotes([long], 'buried needle'), []);
  assert.deepEqual(filterNotes([long], 'journal'), [long]);
});

test('an edited note (a new object) is searched with its new text', () => {
  const before = { id: '5', title: 'Plan', folder: '', content: '# Plan\nold words' };
  assert.deepEqual(filterNotes([before], 'old words'), [before]);
  const after = { ...before, content: '# Plan\nnew words' };
  assert.deepEqual(filterNotes([after], 'old words'), []);
  assert.deepEqual(filterNotes([after], 'new words'), [after]);
});
