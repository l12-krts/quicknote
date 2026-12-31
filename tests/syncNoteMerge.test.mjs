import test from 'node:test';
import assert from 'node:assert/strict';
import { mergeMeta, mergeNoteText, noteIdOf } from '../src/lib/sync/noteMerge.js';
import { encodeNoteFile, parseNoteFile } from '../src/lib/noteFile.js';
import { MARKERS } from '../src/lib/merge3.js';

const note = (meta, content) => encodeNoteFile({ id: 'n-1', createdAt: '2026-01-01T00:00:00.000Z', ...meta }, content);

test('two edits never conflict over updatedAt alone', () => {
  const base = note({ updatedAt: '2026-01-01T00:00:00.000Z' }, 'one\ntwo\nthree\n');
  const ours = note({ updatedAt: '2026-02-01T10:00:00.000Z' }, 'ONE\ntwo\nthree\n');
  const theirs = note({ updatedAt: '2026-02-01T11:00:00.000Z' }, 'one\ntwo\nTHREE\n');
  const result = mergeNoteText(base, ours, theirs);
  assert.equal(result.clean, true);
  const { meta, content } = parseNoteFile(result.text);
  assert.equal(content, 'ONE\ntwo\nTHREE\n');
  assert.equal(meta.id, 'n-1');
  assert.equal(meta.createdAt, '2026-01-01T00:00:00.000Z');
  assert.equal(meta.updatedAt, '2026-02-01T11:00:00.000Z');
});

test('pinned comes from the side that changed it', () => {
  const base = note({ updatedAt: '2026-01-01T00:00:00.000Z' }, 'a\n');
  const pinnedHere = note({ updatedAt: '2026-01-02T00:00:00.000Z', pinned: true }, 'a\n');
  const editedThere = note({ updatedAt: '2026-01-03T00:00:00.000Z' }, 'a\nb\n');
  const result = parseNoteFile(mergeNoteText(base, pinnedHere, editedThere).text);
  assert.equal(result.meta.pinned, true);
  assert.equal(result.content, 'a\nb\n');
  // Unpinned there, untouched here.
  const basePinned = note({ pinned: true }, 'a\n');
  assert.equal(parseNoteFile(mergeNoteText(basePinned, basePinned.replace('a\n', 'a!\n'), note({}, 'a\n')).text).meta.pinned, undefined);
  assert.deepEqual(mergeMeta({ pinned: true }, { pinned: true }, {}), {});
});

test('the id and creation time stay', () => {
  assert.deepEqual(
    mergeMeta({ id: 'x', createdAt: '2026-01-01T00:00:00.000Z' }, { id: 'x', createdAt: '2026-01-01T00:00:00.000Z' }, { id: 'x', createdAt: '2026-01-05T00:00:00.000Z' }),
    { id: 'x', createdAt: '2026-01-01T00:00:00.000Z' }
  );
  // No base: the earliest creation time.
  assert.equal(mergeMeta({}, { createdAt: '2026-03-01T00:00:00.000Z' }, { createdAt: '2026-02-01T00:00:00.000Z' }).createdAt, '2026-02-01T00:00:00.000Z');
});

test('overlapping text edits conflict, and the header stays clean', () => {
  const base = note({}, 'shared line\n');
  const result = mergeNoteText(base, note({ updatedAt: '2026-01-02T00:00:00.000Z' }, 'mine\n'), note({ updatedAt: '2026-01-03T00:00:00.000Z' }, 'theirs\n'));
  assert.equal(result.clean, false);
  const { meta, content, hasHeader } = parseNoteFile(result.text);
  assert.equal(hasHeader, true);
  assert.equal(meta.id, 'n-1');
  assert.equal(content, `${MARKERS.ours}\nmine\n${MARKERS.sep}\ntheirs\n${MARKERS.theirs}\n`);
});

test('notes without a header merge as plain text, CRLF kept', () => {
  const result = mergeNoteText('a\r\nb\r\nc\r\n', 'A\r\nb\r\nc\r\n', 'a\r\nb\r\nC\r\n');
  assert.equal(result.clean, true);
  assert.equal(result.text, 'A\r\nb\r\nC\r\n');
});

test('a header gained on one side is kept', () => {
  const theirs = note({ updatedAt: '2026-01-02T00:00:00.000Z' }, 'a\nb\n');
  const result = mergeNoteText('a\n', 'a\nmine\n', theirs);
  // Base "a", ours added "mine", theirs added "b": two insertions at the end, both kept.
  assert.equal(result.clean, true);
  assert.equal(parseNoteFile(result.text).content, 'a\nb\nmine\n');
  assert.equal(parseNoteFile(result.text).meta.id, 'n-1');
  const clean = mergeNoteText('a\nz\n', 'A\nz\n', note({}, 'a\nz\nb\n'));
  assert.equal(clean.clean, true);
  assert.equal(parseNoteFile(clean.text).content, 'A\nz\nb\n');
});

test('identical versions are returned as they are', () => {
  const text = note({}, 'x\n');
  assert.deepEqual(mergeNoteText('', text, text), { clean: true, text, conflicts: 0 });
});

test('noteIdOf reads the header', () => {
  assert.equal(noteIdOf(note({}, 'x')), 'n-1');
  assert.equal(noteIdOf('no header'), null);
  assert.equal(noteIdOf('<!-- quicknote: {broken -->\nx'), null);
});
