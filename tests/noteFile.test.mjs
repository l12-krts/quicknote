import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  destinationValue, encodeNoteFile, joinPath, markdownDestination, noteLocation, notePathFor,
  noteTimestamp, parseNoteFile, safePathSegment, uniqueName, pathKey, attachmentName
} from '../src/lib/noteFile.js';
import { isExcluded, pathProblem } from '../src/lib/sync/paths.js';

test('header round-trips and keeps only what a path cannot say', () => {
  const text = encodeNoteFile({ id: 'n-1', title: 'ignored', createdAt: '2024-01-01T00:00:00.000Z', updatedAt: '2024-01-02T00:00:00.000Z', pinned: true }, '# Hi\nthere');
  assert.equal(text, '<!-- quicknote: {"id":"n-1","createdAt":"2024-01-01T00:00:00.000Z","updatedAt":"2024-01-02T00:00:00.000Z","pinned":true} -->\n# Hi\nthere');
  const parsed = parseNoteFile(text);
  assert.equal(parsed.hasHeader, true);
  assert.deepEqual(parsed.meta, { id: 'n-1', createdAt: '2024-01-01T00:00:00.000Z', updatedAt: '2024-01-02T00:00:00.000Z', pinned: true });
  assert.equal(parsed.content, '# Hi\nthere');
});

test('pre-3.1 headers still read (title/folder are ignored, the path wins)', () => {
  const raw = '<!-- quicknote: {"id":"note-123","title":"My note","folder":"","manuallyRenamed":false,"createdAt":"2024-01-01T00:00:00.000Z","updatedAt":null} -->\n# My note\n';
  const parsed = parseNoteFile(raw);
  assert.equal(parsed.meta.id, 'note-123');
  assert.equal(parsed.content, '# My note\n');
});

test('files from other apps have no header; CRLF and BOM are normalized', () => {
  const parsed = parseNoteFile('\uFEFF# Title\r\nline\r\n');
  assert.equal(parsed.hasHeader, false);
  assert.deepEqual(parsed.meta, {});
  assert.equal(parsed.content, '# Title\nline\n');
});

test('a broken header is dropped, not shown', () => {
  const parsed = parseNoteFile('<!-- quicknote: {oops -->\nbody');
  assert.equal(parsed.hasHeader, true);
  assert.deepEqual(parsed.meta, {});
  assert.equal(parsed.content, 'body');
});

test('--> inside a value cannot close the comment', () => {
  const text = encodeNoteFile({ id: 'a-->b' }, 'x');
  assert.equal(text.indexOf('-->'), text.lastIndexOf('-->'));
  assert.equal(parseNoteFile(text).meta.id, 'a-->b');
});

test('paths: title and folder come from the path', () => {
  assert.deepEqual(noteLocation('work/plans/Q3.md'), { folder: 'work/plans', title: 'Q3' });
  assert.deepEqual(noteLocation('Root.md'), { folder: '', title: 'Root' });
  assert.equal(notePathFor('a/b', 'x/y:z'), 'a/b/x-yz.md');
  assert.equal(joinPath('a\\b', '', './c', 'd.md'), 'a/b/c/d.md');
});

test('safePathSegment keeps names valid on every OS', () => {
  assert.equal(safePathSegment('con'), 'con_');
  assert.equal(safePathSegment('nul.txt'), 'nul_.txt');
  assert.equal(safePathSegment('  trailing. '), 'trailing');
  assert.equal(safePathSegment('..hidden'), 'hidden');
  assert.equal(safePathSegment(''), 'Untitled');
  assert.equal(safePathSegment('a<b>c?'), 'abc');
});

test('attachments get names that sync, with their extension whole', () => {
  for (const name of ['pic.PNG', 'My file #1 (2).pdf', 'archive.tar.gz', 'no extension']) assert.equal(attachmentName(name), name);
  assert.equal(attachmentName('con.png'), 'con_.png');
  assert.equal(attachmentName('~$Report.docx'), '_~$Report.docx');
  assert.equal(attachmentName('Thumbs.db'), '_Thumbs.db');
  assert.equal(attachmentName(''), 'attachment');
  assert.equal(attachmentName(`${'x'.repeat(200)}.pdf`), `${'x'.repeat(116)}.pdf`);
  const odd = ['日'.repeat(119) + '.png', '🎉'.repeat(200) + '.jpeg', 'a\u0085b.png', '.hidden.png', '.png', '???.png', 'a.qn-tmp', 'node_modules', 'desktop.ini', 'a. .png', 'x '.repeat(100), 'nul', '...'];
  for (const name of odd) {
    const path = uniqueName('attachments', attachmentName(name), new Set([pathKey(`attachments/${attachmentName(name)}`)]));
    assert.equal(pathProblem(path), null, name);
    assert.equal(isExcluded(`attachments/${attachmentName(name)}`), false, name);
  }
});

test('uniqueName numbers taken names case-insensitively', () => {
  const taken = new Set(['attachments/a.png', 'attachments/a 1.png'].map(pathKey));
  assert.equal(uniqueName('attachments', 'A.png', taken), 'attachments/A 2.png');
  assert.equal(uniqueName('attachments', 'b.png', taken), 'attachments/b.png');
});

test('link destinations with spaces use angle brackets and read back', () => {
  assert.equal(markdownDestination('attachments/a.png'), 'attachments/a.png');
  assert.equal(markdownDestination('attachments/my file (1).png'), '<attachments/my file (1).png>');
  assert.equal(destinationValue('<attachments/my file (1).png>'), 'attachments/my file (1).png');
  assert.equal(destinationValue('x.png "title"'), 'x.png');
});

test('noteTimestamp prefers updated, then created, then mtime', () => {
  assert.equal(noteTimestamp({ updatedAt: '2024-01-02T00:00:00.000Z', createdAt: '2024-01-01T00:00:00.000Z' }), Date.parse('2024-01-02T00:00:00.000Z'));
  assert.equal(noteTimestamp({ createdAt: '2024-01-01T00:00:00.000Z' }), Date.parse('2024-01-01T00:00:00.000Z'));
  assert.equal(noteTimestamp({ mtime: 5 }), 5);
});
