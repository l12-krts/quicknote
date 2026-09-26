import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  SCRATCH_TITLE,
  createScratchNote,
  createScratchRequests,
  isBlankNote,
  keepScratchNote,
  shouldPersistNote,
  splitNotesForSave,
  withScratchNote
} from '../src/lib/scratchNotes.js';

const NOW = Date.parse('2024-05-01T10:00:00.000Z');
const LATER = Date.parse('2024-05-01T11:00:00.000Z');
const T0 = '2024-01-01T00:00:00.000Z';
const IMAGE = 'image+block{{"src":"x","relativePath":"vault/notes/Scratchpad.assets/1-a.png"\\}}';

function note(id, title, content, extra = {}) {
  return { id, title, folder: '', content, manuallyRenamed: false, createdAt: T0, updatedAt: T0, ...extra };
}

test('createScratchNote builds an empty, pre-titled scratch note', () => {
  assert.equal(SCRATCH_TITLE, 'Scratchpad');
  assert.deepEqual(createScratchNote(NOW), {
    id: `scratch-${NOW}`,
    title: 'Scratchpad',
    folder: '',
    content: '',
    manuallyRenamed: true,
    scratch: true,
    createdAt: '2024-05-01T10:00:00.000Z',
    updatedAt: '2024-05-01T10:00:00.000Z'
  });
});

test('createScratchNote defaults to the current time', () => {
  const before = Date.now();
  const scratch = createScratchNote();
  const stamp = Number(scratch.id.replace('scratch-', ''));
  assert.ok(stamp >= before && stamp <= Date.now());
  assert.equal(scratch.createdAt, new Date(stamp).toISOString());
});

test('shouldPersistNote: a regular note is saved once it has content or its own title', () => {
  assert.equal(shouldPersistNote(note('a', 'Untitled Note', '')), false);
  assert.equal(shouldPersistNote(note('a', 'Untitled Note', '  \n ')), false);
  assert.equal(shouldPersistNote(note('a', 'Untitled Note', '<br><div></div>')), false);
  assert.equal(shouldPersistNote(note('a', '', '')), false);
  assert.equal(shouldPersistNote(note('a', 'Untitled Note', 'hello')), true);
  assert.equal(shouldPersistNote(note('a', 'Untitled Note', IMAGE)), true);
  assert.equal(shouldPersistNote(note('a', 'Groceries', '')), true);
  assert.equal(shouldPersistNote(null), false);
});

test('isBlankNote: an empty scratch note is blank despite its title', () => {
  assert.equal(isBlankNote(createScratchNote(NOW)), true);
  assert.equal(isBlankNote({ ...createScratchNote(NOW), content: '<br>' }), true);
  assert.equal(isBlankNote({ ...createScratchNote(NOW), content: 'draft' }), false);
  assert.equal(isBlankNote({ ...createScratchNote(NOW), title: 'Renamed' }), true);
});

test('isBlankNote: a regular note follows shouldPersistNote', () => {
  assert.equal(isBlankNote(note('a', 'Untitled Note', '')), true);
  assert.equal(isBlankNote(note('a', 'Untitled Note', 'text')), false);
  assert.equal(isBlankNote(note('a', 'Named', '')), false);
});

test('splitNotesForSave never persists scratch notes but keeps their assets referenced', () => {
  const regular = note('note-1', 'Alpha', 'Alpha');
  const emptyRegular = note('note-2', 'Untitled Note', '');
  const scratchWithAsset = { ...createScratchNote(NOW), content: `draft\n${IMAGE}` };
  const emptyScratch = createScratchNote(LATER);

  const result = splitNotesForSave([scratchWithAsset, regular, emptyRegular, emptyScratch]);
  assert.deepEqual(result.notes, [regular]);
  assert.deepEqual(result.referencedContent, [`draft\n${IMAGE}`, '']);
});

test('splitNotesForSave keeps note objects as-is and tolerates a missing list', () => {
  const regular = note('note-1', 'Alpha', 'Alpha');
  assert.equal(splitNotesForSave([regular]).notes[0], regular);
  assert.deepEqual(splitNotesForSave(undefined), { notes: [], referencedContent: [] });
  assert.deepEqual(splitNotesForSave([{ ...createScratchNote(NOW), content: undefined }]).referencedContent, ['']);
});

test('splitNotesForSave decides again for an edited note (a new object)', () => {
  const empty = note('note-1', 'Untitled Note', '');
  assert.deepEqual(splitNotesForSave([empty]).notes, []);
  assert.deepEqual(splitNotesForSave([empty]).notes, []);
  const typed = { ...empty, content: 'now with text' };
  assert.deepEqual(splitNotesForSave([typed]).notes, [typed]);
  const cleared = { ...typed, content: ' ' };
  assert.deepEqual(splitNotesForSave([cleared, typed]).notes, [typed]);
});

test('withScratchNote puts the scratch note first and drops the note being left if blank', () => {
  const scratch = createScratchNote(NOW);
  const blank = note('note-blank', 'Untitled Note', '');
  const kept = note('note-kept', 'Kept', 'body');
  assert.deepEqual(withScratchNote([blank, kept], 'note-blank', scratch), [scratch, kept]);
});

test('withScratchNote keeps a note being left that has content, and other blank notes', () => {
  const scratch = createScratchNote(LATER);
  const active = note('note-a', 'Untitled Note', 'typing');
  const otherBlank = note('note-b', 'Untitled Note', '');
  assert.deepEqual(withScratchNote([active, otherBlank], 'note-a', scratch), [scratch, active, otherBlank]);
});

test('withScratchNote drops a blank scratch note being left, keeps a written one', () => {
  const blankScratch = createScratchNote(NOW);
  const writtenScratch = { ...createScratchNote(NOW), content: 'draft' };
  const next = createScratchNote(LATER);
  assert.deepEqual(withScratchNote([blankScratch], blankScratch.id, next), [next]);
  assert.deepEqual(withScratchNote([writtenScratch], writtenScratch.id, next), [next, writtenScratch]);
});

test('withScratchNote works with no active note', () => {
  const scratch = createScratchNote(NOW);
  const kept = note('note-kept', 'Kept', 'body');
  assert.deepEqual(withScratchNote([kept], null, scratch), [scratch, kept]);
  assert.deepEqual(withScratchNote([], null, scratch), [scratch]);
});

test('keepScratchNote turns a scratch note into a regular note titled from its content', () => {
  const scratch = { ...createScratchNote(NOW), content: `# Meeting notes\nagenda\n${IMAGE}` };
  const kept = keepScratchNote(scratch, LATER);
  assert.deepEqual(kept, {
    id: `note-${LATER}`,
    title: 'Meeting notes',
    folder: '',
    content: `# Meeting notes\nagenda\n${IMAGE}`,
    manuallyRenamed: false,
    createdAt: '2024-05-01T10:00:00.000Z',
    updatedAt: '2024-05-01T11:00:00.000Z'
  });
  assert.equal('scratch' in kept, false);
  assert.equal(shouldPersistNote(kept), true);
  assert.deepEqual(splitNotesForSave([kept]).notes, [kept]);
});

test('keepScratchNote on an empty scratch note gives an untitled note that is not saved yet', () => {
  const kept = keepScratchNote(createScratchNote(NOW), LATER);
  assert.equal(kept.title, 'Untitled Note');
  assert.equal(kept.manuallyRenamed, false);
  assert.equal(shouldPersistNote(kept), false);
});

test('keepScratchNote keeps a title (and folder) the user gave the scratch note', () => {
  const renamed = { ...createScratchNote(NOW), title: 'Ideas', folder: 'Work', content: 'first line' };
  const kept = keepScratchNote(renamed, LATER);
  assert.equal(kept.title, 'Ideas');
  assert.equal(kept.folder, 'Work');
  assert.equal(kept.manuallyRenamed, true);

  const movedOnly = { ...createScratchNote(NOW), folder: 'Work', content: 'first line' };
  assert.equal(keepScratchNote(movedOnly, LATER).title, 'Scratchpad');
  assert.equal(keepScratchNote(movedOnly, LATER).manuallyRenamed, true);
});

test('keepScratchNote leaves a regular note untouched', () => {
  const regular = note('note-1', 'Alpha', 'Alpha');
  assert.equal(keepScratchNote(regular, LATER), regular);
  assert.equal(keepScratchNote(null, LATER), null);
});

test('scratch requests: a plain launch with no relaunch opens on a regular note', () => {
  const requests = createScratchRequests();
  assert.equal(requests.place(false), false);
});

test('scratch requests: launched with --scratchpad (or a relaunch the flag reported) opens on one', () => {
  const requests = createScratchRequests();
  assert.equal(requests.place(true), true);
});

test('scratch requests: a relaunch event before the notes are placed waits for init', () => {
  const requests = createScratchRequests();
  assert.equal(requests.request(), false);
  assert.equal(requests.place(false), true);
});

test('scratch requests: one relaunch seen as both event and flag still means one scratch note', () => {
  const requests = createScratchRequests();
  assert.equal(requests.request(), false); // the event
  assert.equal(requests.place(true), true); // the flag, via launch_options: init opens a single one
});

test('scratch requests: after the notes are placed every event opens a scratch note now', () => {
  const requests = createScratchRequests();
  requests.place(false);
  assert.equal(requests.request(), true);
  assert.equal(requests.request(), true);
});

test('scratch requests: placing again (StrictMode runs init twice) gives the same answer', () => {
  const quiet = createScratchRequests();
  assert.equal(quiet.place(false), false);
  quiet.request(); // after placing: opened directly, not folded into init's note
  assert.equal(quiet.place(false), false);

  const early = createScratchRequests();
  early.request();
  assert.equal(early.place(false), true);
  assert.equal(early.place(false), true);
});
