import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  createLinkResolver,
  findLinkedNote,
  linkTextFor,
  noteFromLinkTarget,
  noteLinkSuggestions
} from '../src/lib/noteLinks.js';

const note = (id, title, folder = '', extra = {}) => ({ id, title, folder, content: 'x', ...extra });

test('a link finds its note by title, case-insensitively', () => {
  const notes = [note('a', 'Plans'), note('b', 'Groceries')];
  assert.equal(findLinkedNote(notes, 'plans')?.id, 'a');
  assert.equal(findLinkedNote(notes, '  Groceries ')?.id, 'b');
  assert.equal(findLinkedNote(notes, 'Nothing'), null);
  assert.equal(findLinkedNote(notes, '   '), null);
});

test('a folder path picks the note in that folder over a same-titled one', () => {
  const notes = [note('a', 'Plans'), note('b', 'Plans', 'work')];
  assert.equal(findLinkedNote(notes, 'work/Plans')?.id, 'b');
  assert.equal(findLinkedNote(notes, 'work\\plans')?.id, 'b');
  assert.equal(findLinkedNote(notes, 'Plans')?.id, 'a');
});

test('a #heading or ^block part is ignored, unless the title has it', () => {
  const notes = [note('a', 'Plans'), note('b', 'C# tips')];
  assert.equal(findLinkedNote(notes, 'Plans#Next week')?.id, 'a');
  assert.equal(findLinkedNote(notes, 'Plans^abc')?.id, 'a');
  assert.equal(findLinkedNote(notes, 'C# tips')?.id, 'b');
});

test('scratch notes are never link targets', () => {
  const notes = [note('s', 'Scratchpad', '', { scratch: true })];
  assert.equal(findLinkedNote(notes, 'Scratchpad'), null);
});

test('the resolver answers the same as findLinkedNote', () => {
  const notes = [note('a', 'One'), note('b', 'Two', 'f')];
  const resolve = createLinkResolver(notes);
  for (const target of ['one', 'f/two', 'two', 'three']) {
    assert.equal(resolve(target), findLinkedNote(notes, target));
  }
});

test('link text is the title, or folder/title when the title is shared', () => {
  const a = note('a', 'Plans');
  const b = note('b', 'Plans', 'work');
  const c = note('c', 'Solo', 'deep');
  const notes = [a, b, c];
  assert.equal(linkTextFor(a, notes), 'Plans');
  assert.equal(linkTextFor(b, notes), 'work/Plans');
  assert.equal(linkTextFor(c, notes), 'Solo');
  assert.equal(linkTextFor(note('d', 'a [b] c'), notes), '');
  assert.equal(linkTextFor(note('e', 'x|y'), notes), '');
});

test('suggestions rank title starts, then word starts, then anywhere', () => {
  const notes = [
    note('1', 'Weekly review'),
    note('2', 'Review template'),
    note('3', 'Art preview'),
    note('4', 'Groceries')
  ];
  assert.deepEqual(noteLinkSuggestions(notes, 'rev').map((item) => item.id), ['2', '1', '3']);
  assert.deepEqual(noteLinkSuggestions(notes, 'REVIEW TEMPLATE').map((item) => item.id), ['2']);
  assert.deepEqual(noteLinkSuggestions(notes, 'zzz'), []);
});

test('an empty query lists notes in the order given, without the open one', () => {
  const notes = [note('1', 'A'), note('2', 'B'), note('3', 'C')];
  assert.deepEqual(noteLinkSuggestions(notes, '', { excludeId: '2' }).map((item) => item.id), ['1', '3']);
  assert.equal(noteLinkSuggestions(notes, '', { limit: 2 }).length, 2);
});

test('suggestions skip scratch, untitled and unlinkable notes', () => {
  const notes = [
    note('s', 'Scratchpad', '', { scratch: true }),
    note('u', 'Untitled Note'),
    note('x', 'odd ] title'),
    note('ok', 'Fine')
  ];
  assert.deepEqual(noteLinkSuggestions(notes, '').map((item) => item.id), ['ok']);
});

test('suggestions carry what to write between the brackets', () => {
  const notes = [note('a', 'Plans'), note('b', 'Plans', 'work')];
  assert.deepEqual(noteLinkSuggestions(notes, 'work'), [{ id: 'b', title: 'Plans', folder: 'work', link: 'work/Plans' }]);
});

test('a missing link creates a note titled and filed after its target', () => {
  const created = noteFromLinkTarget(' ideas / Big plan#Goals ', { id: 'n1', now: 'T' });
  assert.deepEqual(created, {
    id: 'n1',
    title: 'Big plan',
    folder: 'ideas',
    content: '',
    manuallyRenamed: true,
    createdAt: 'T',
    updatedAt: 'T'
  });
  assert.equal(noteFromLinkTarget('../../x', { id: 'n2' }).folder, '');
  assert.equal(noteFromLinkTarget('  ', { id: 'n3' }), null);
});

test('suggestions name the folder of notes that share a title', () => {
  const notes = [
    { id: '1', title: 'Plan', folder: 'Work' },
    { id: '2', title: 'plan ', folder: 'Home' },
    { id: '3', title: 'Ideas', folder: 'Work' }
  ];
  assert.deepEqual(noteLinkSuggestions(notes, '').map((item) => item.link), ['Work/Plan', 'Home/plan', 'Ideas']);
});
