import { test } from 'node:test';
import assert from 'node:assert/strict';
import { formatBlockToken } from '../src/lib/blockTokens.js';
import {
  disambiguateRelativePath,
  encodeNoteFile,
  extractAssetsFromContent,
  noteTimestamp,
  parseNoteFile,
  pathKey,
  safePathSegment,
  splitNoteLocation,
  withoutLegacyJunkFolder
} from '../src/lib/vaultFormat.js';

const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;

test('a title containing / or \\ stays a single path segment', () => {
  const location = splitNoteLocation({ title: 'math+block{\\sqrt{5+10x\\}} a/b' });
  assert.equal(location.folder, '');
  assert.equal(location.relativePath.includes('/'), false);
  assert.equal(location.title, 'math+block{-sqrt{5+10x-}} a-b');
  assert.equal(location.relativePath, 'math+block{-sqrt{5+10x-}} a-b.md');
});

test('folders come only from note.folder, dropping empty, . and .. segments', () => {
  const location = splitNoteLocation({ title: 'Plan', folder: '../work/./ sub \\..//x:y' });
  assert.equal(location.folder, 'work/sub/xy');
  assert.equal(location.relativePath, 'work/sub/xy/Plan.md');
  assert.equal(location.title, 'Plan');
});

test('missing title and folder fall back to Untitled Note at the vault root', () => {
  assert.deepEqual(splitNoteLocation({}), {
    title: 'Untitled Note',
    folder: '',
    relativePath: 'Untitled Note.md'
  });
});

test('Windows reserved device names get an underscore', () => {
  assert.equal(safePathSegment('CON'), 'CON_');
  assert.equal(safePathSegment('com1'), 'com1_');
  assert.equal(safePathSegment('Lpt9'), 'Lpt9_');
  // The name before the first dot is what Windows reserves ("nul.txt" is NUL),
  // so the underscore goes on that stem.
  assert.equal(safePathSegment('nul.txt'), 'nul_.txt');
  assert.equal(safePathSegment('aux.tar.gz'), 'aux_.tar.gz');
  assert.equal(splitNoteLocation({ title: 'prn' }).relativePath, 'prn_.md');
  assert.equal(splitNoteLocation({ title: 'Notes', folder: 'con' }).relativePath, 'con_/Notes.md');
  // Only exact device names are reserved.
  assert.equal(safePathSegment('Console'), 'Console');
  assert.equal(safePathSegment('com10'), 'com10');
});

test('illegal characters are removed and trailing dots/spaces stripped', () => {
  assert.equal(safePathSegment('Hello... '), 'Hello');
  assert.equal(safePathSegment('  a:b?c*"d"<e>|f  '), 'abcdef');
  assert.equal(safePathSegment('tab\there'), 'tabhere');
  assert.equal(safePathSegment('...'), 'Untitled Note');
  assert.equal(safePathSegment('   ', 'Folder'), 'Folder');
  assert.equal(safePathSegment(null), 'Untitled Note');
});

test('segments are capped at 120 characters without splitting a surrogate pair', () => {
  assert.equal(safePathSegment('x'.repeat(200)).length, 120);
  const segment = safePathSegment(`${'a'.repeat(119)}😀😀`);
  assert.equal(Array.from(segment).length, 120);
  assert.equal(LONE_SURROGATE.test(segment), false);
  // A cut that lands before trailing dots/spaces still strips them.
  assert.equal(safePathSegment(`${'b'.repeat(118)}. tail`), 'b'.repeat(118));
});

test('pathKey normalizes separators and case', () => {
  assert.equal(pathKey('Work\\Sub/Foo.MD'), 'work/sub/foo.md');
});

const sampleNote = {
  id: 'note-1700000000000',
  title: 'a:b?',
  folder: 'Projects',
  manuallyRenamed: true,
  createdAt: '2024-01-02T03:04:05.000Z',
  updatedAt: '2024-02-03T04:05:06.000Z',
  content: '# a:b?\nSome body\nimage+block{{"relativePath":"vault/notes/x.assets/1-y.png"\\}}'
};

test('encodeNoteFile is deterministic and keeps the stored timestamps', () => {
  const first = encodeNoteFile(sampleNote, 'Projects');
  const second = encodeNoteFile({ ...sampleNote }, 'Projects');
  assert.equal(first, second);
  assert.ok(first.startsWith('<!-- quicknote: {'));
  assert.ok(first.includes('"updatedAt":"2024-02-03T04:05:06.000Z"'));
  assert.ok(first.includes('"title":"a:b?"'));
  assert.ok(first.endsWith(`-->\n${sampleNote.content}`));
});

test('updatedAt falls back to createdAt, then null', () => {
  const text = encodeNoteFile({ id: 'n', title: 't', createdAt: '2024-01-01T00:00:00.000Z' }, '');
  assert.ok(text.includes('"updatedAt":"2024-01-01T00:00:00.000Z"'));
  const bare = parseNoteFile(encodeNoteFile({ id: 'n', title: 't' }, ''), 't.md');
  assert.equal(bare.createdAt, null);
  assert.equal(bare.updatedAt, null);
  assert.equal(bare.manuallyRenamed, false);
});

test('encoded notes round-trip through parseNoteFile with the raw title', () => {
  const { folder, relativePath } = splitNoteLocation(sampleNote);
  assert.equal(relativePath, 'Projects/ab.md');
  const parsed = parseNoteFile(encodeNoteFile(sampleNote, folder), relativePath);
  assert.equal(parsed.id, sampleNote.id);
  assert.equal(parsed.title, 'a:b?');
  assert.equal(parsed.folder, 'Projects');
  assert.equal(parsed.manuallyRenamed, true);
  assert.equal(parsed.createdAt, sampleNote.createdAt);
  assert.equal(parsed.updatedAt, sampleNote.updatedAt);
  assert.equal(parsed.content, sampleNote.content);
  assert.equal(parsed.path, relativePath);
});

test('content with leading blank lines or indentation round-trips exactly', () => {
  const note = { ...sampleNote, content: '\n\n   indented first line\nnext' };
  const parsed = parseNoteFile(encodeNoteFile(note, ''), 'ab.md');
  assert.equal(parsed.content, note.content);
});

test('a title containing --> cannot close the metadata comment', () => {
  const note = { ...sampleNote, title: 'arrows --> here -->', content: 'body text' };
  const text = encodeNoteFile(note, '');
  assert.equal(text.indexOf('-->'), text.lastIndexOf('-->'));
  const parsed = parseNoteFile(text, 'arrows -- here --.md');
  assert.equal(parsed.title, 'arrows --> here -->');
  assert.equal(parsed.content, 'body text');
});

test('a file with a UTF-8 BOM and CRLF line endings parses', () => {
  const raw = '\uFEFF<!-- quicknote: {"id":"note-9","title":"Win","folder":"","manuallyRenamed":false,'
    + '"createdAt":"2024-05-05T00:00:00.000Z","updatedAt":"2024-05-06T00:00:00.000Z"} -->\r\nline one\r\nline two\r\n';
  const parsed = parseNoteFile(raw, 'Win.md');
  assert.equal(parsed.id, 'note-9');
  assert.equal(parsed.title, 'Win');
  assert.equal(parsed.updatedAt, '2024-05-06T00:00:00.000Z');
  assert.equal(parsed.content, 'line one\nline two\n');
});

test('a file without metadata takes its title and folder from the path', () => {
  const parsed = parseNoteFile('just text', 'Work\\Ideas/Plan.md');
  assert.equal(parsed.id, 'note-Work\\Ideas/Plan.md');
  assert.equal(parsed.title, 'Plan');
  assert.equal(parsed.folder, 'Work/Ideas');
  assert.equal(parsed.content, 'just text');
});

test('a folder cut out of a block token (old title-splitting bug) is dropped on load', () => {
  assert.equal(withoutLegacyJunkFolder('table+block{{"rows":[["Cost '), '');
  assert.equal(withoutLegacyJunkFolder('Work/math+block{\\frac{1'), '');
  assert.equal(withoutLegacyJunkFolder('Work\\x+block{y'), '');
  assert.equal(withoutLegacyJunkFolder('Work/Ideas'), 'Work/Ideas');
  assert.equal(withoutLegacyJunkFolder('block{ fans'), 'block{ fans');
  assert.equal(withoutLegacyJunkFolder(undefined), '');

  const junk = 'table+block{{"rows":[["Cost ';
  const withMetadata = parseNoteFile(encodeNoteFile({ id: 'n1', title: ' unit"]]}}', content: 'x' }, junk), `${junk}/ unit.md`);
  assert.equal(withMetadata.folder, '');
  assert.equal(withMetadata.title, ' unit"]]}}');
  assert.equal(parseNoteFile('plain', `${junk}/ unit.md`).folder, '');
  assert.equal(parseNoteFile(encodeNoteFile({ id: 'n2', title: 'Plan' }, 'Work/Ideas'), 'Work/Ideas/Plan.md').folder, 'Work/Ideas');
});

test('broken metadata JSON leaves the whole file as content', () => {
  const raw = '<!-- quicknote: {not json} -->\nbody';
  const parsed = parseNoteFile(raw, 'Broken.md');
  assert.equal(parsed.title, 'Broken');
  assert.equal(parsed.content, raw);
});

test('disambiguateRelativePath treats case-only duplicates as collisions', () => {
  const note = { id: 'note-1700000123456' };
  const usedKeys = new Set([pathKey('Work/Foo.md')]);
  assert.equal(disambiguateRelativePath('Bar.md', note, usedKeys), 'Bar.md');
  const first = disambiguateRelativePath('work/foo.md', note, usedKeys);
  assert.equal(first, 'work/foo (123456).md');
  usedKeys.add(pathKey(first));
  assert.equal(disambiguateRelativePath('WORK/FOO.md', note, usedKeys), 'WORK/FOO (123456-2).md');
});

test('extractAssetsFromContent finds relativePath in JSON blocks with escaped braces', () => {
  const imageJson = JSON.stringify({ src: 'C:\\x', relativePath: 'vault/notes/A.assets/1-a.png', meta: { w: 1 } });
  const escaped = imageJson.replace(/\n/g, '__QN_BLOCK_NL__').replace(/}/g, '\\}');
  const docJson = JSON.stringify({ relativePath: 'vault/notes/B.assets/2-b.pdf', title: 'line\nbreak' })
    .replace(/}/g, '\\}');
  const content = [
    `intro image+block{${escaped}} middle`,
    `doc+block{${docJson}}`,
    'code+block{const x = {a: 1\\};}',
    'math+block{\\frac{1\\}{2\\}}'
  ].join('\n');
  assert.deepEqual(
    [...extractAssetsFromContent(content)].sort(),
    ['vault/notes/A.assets/1-a.png', 'vault/notes/B.assets/2-b.pdf']
  );
});

test('an asset after a block ending in a backslash is still found', () => {
  const image = formatBlockToken('image', JSON.stringify({ src: 'x', relativePath: 'vault/notes/A.assets/1-a.png' }));
  const content = `${formatBlockToken('code', 'cd C:\\dir\\')}\nsome text }\n${image}`;
  assert.deepEqual([...extractAssetsFromContent(content)], ['vault/notes/A.assets/1-a.png']);
});

test('noteTimestamp prefers updatedAt, then createdAt, then 0', () => {
  assert.equal(noteTimestamp({ updatedAt: '2024-01-02T00:00:00.000Z', createdAt: '2020-01-01T00:00:00.000Z' }), Date.parse('2024-01-02T00:00:00.000Z'));
  assert.equal(noteTimestamp({ updatedAt: 'garbage', createdAt: '2020-01-01T00:00:00.000Z' }), Date.parse('2020-01-01T00:00:00.000Z'));
  assert.equal(noteTimestamp({}), 0);
  assert.equal(noteTimestamp(null), 0);
});
