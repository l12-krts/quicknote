import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  EXECUTABLE_EXTENSIONS,
  assetPayload,
  autoPairEdit,
  getBlockOpenTarget,
  headingBreakText,
  isExecutablePath,
  isExternalUrl,
  matchTrailingCommand,
  toExternalUrl
} from '../src/lib/editorHelpers.js';

const BLOCKS = 'code|math|image|img|doc|document|md|markdown';
const SEPARATORS = 'seperator|separator|sep';

// ---- :command triggers ----------------------------------------------------

test('a :command at the start of the text triggers', () => {
  assert.deepEqual(matchTrailingCommand(':code', BLOCKS), { keyword: 'code', start: 0 });
});

test('a :command after whitespace triggers and keeps the whitespace', () => {
  const text = 'see this :image';
  const match = matchTrailingCommand(text, BLOCKS);
  assert.deepEqual(match, { keyword: 'image', start: 9 });
  assert.equal(text.slice(0, match.start), 'see this ');
  assert.equal(matchTrailingCommand('tab\t:md', BLOCKS).start, 4);
  assert.equal(matchTrailingCommand('nbsp\u00a0:md', BLOCKS).start, 5);
});

test('a :command glued to a word does not trigger', () => {
  assert.equal(matchTrailingCommand('http://example.com:code', BLOCKS), null);
  assert.equal(matchTrailingCommand('ratio 1:math', BLOCKS), null);
  assert.equal(matchTrailingCommand('foo:sep', SEPARATORS), null);
});

test('longer keywords that share a prefix resolve to the full keyword', () => {
  assert.equal(matchTrailingCommand('x :document', BLOCKS).keyword, 'document');
  assert.equal(matchTrailingCommand('x :markdown', BLOCKS).keyword, 'markdown');
  assert.equal(matchTrailingCommand(':separator', SEPARATORS).keyword, 'separator');
  assert.equal(matchTrailingCommand(':seperator', SEPARATORS).keyword, 'seperator');
});

test('only a keyword ending exactly at the caret triggers', () => {
  assert.equal(matchTrailingCommand(':codes', BLOCKS), null);
  assert.equal(matchTrailingCommand(':code ', BLOCKS), null);
  assert.equal(matchTrailingCommand('', BLOCKS), null);
});

// ---- block textarea auto-pairing -------------------------------------------

test('an opening bracket inserts its pair with the caret between', () => {
  assert.deepEqual(autoPairEdit('ab', 1, 1, '('), { value: 'a()b', selectionStart: 2, selectionEnd: 2 });
  assert.deepEqual(autoPairEdit('', 0, 0, '{'), { value: '{}', selectionStart: 1, selectionEnd: 1 });
});

test('a selection is wrapped in the pair and stays selected', () => {
  assert.deepEqual(autoPairEdit('say hi', 4, 6, '"'), { value: 'say "hi"', selectionStart: 5, selectionEnd: 7 });
  assert.deepEqual(autoPairEdit('x', 0, 1, '['), { value: '[x]', selectionStart: 1, selectionEnd: 2 });
});

test('typing a closing char in front of the same char steps over it', () => {
  for (const close of [')', ']', '}', '>', '"', "'", '`']) {
    assert.deepEqual(autoPairEdit(`a${close}`, 1, 1, close), { value: `a${close}`, selectionStart: 2, selectionEnd: 2 }, close);
  }
});

test('a closing char with a different next char is typed normally', () => {
  assert.equal(autoPairEdit('a]', 1, 1, ')'), null);
  assert.equal(autoPairEdit('a', 1, 1, ')'), null);
});

test('quotes after a letter or digit are typed normally', () => {
  assert.equal(autoPairEdit('don', 3, 3, "'"), null);
  assert.equal(autoPairEdit('5', 1, 1, '"'), null);
  assert.equal(autoPairEdit('café', 4, 4, '`'), null);
  assert.deepEqual(autoPairEdit('say ', 4, 4, "'"), { value: "say ''", selectionStart: 5, selectionEnd: 5 });
  // Brackets still pair after a word.
  assert.deepEqual(autoPairEdit('f', 1, 1, '('), { value: 'f()', selectionStart: 2, selectionEnd: 2 });
});

test('a closing quote after a word steps over the auto-inserted one', () => {
  assert.deepEqual(autoPairEdit('"abc"', 4, 4, '"'), { value: '"abc"', selectionStart: 5, selectionEnd: 5 });
});

test('backspace inside an empty pair deletes both chars', () => {
  for (const pair of ['()', '[]', '{}', '<>', '""', "''", '``']) {
    assert.deepEqual(autoPairEdit(`x${pair}y`, 2, 2, 'Backspace'), { value: 'xy', selectionStart: 1, selectionEnd: 1 }, pair);
  }
});

test('backspace elsewhere is left to the browser', () => {
  assert.equal(autoPairEdit('(a)', 2, 2, 'Backspace'), null);
  assert.equal(autoPairEdit('()', 0, 0, 'Backspace'), null);
  assert.equal(autoPairEdit('(]', 1, 1, 'Backspace'), null);
  assert.equal(autoPairEdit('()', 0, 2, 'Backspace'), null);
});

test('other keys are left to the browser', () => {
  assert.equal(autoPairEdit('abc', 1, 1, 'a'), null);
  assert.equal(autoPairEdit('abc', 1, 1, 'Enter'), null);
});

// ---- chip open targets ------------------------------------------------------

test('link and embed values open as external URLs', () => {
  assert.deepEqual(getBlockOpenTarget('link', 'example.com/page'), { kind: 'url', value: 'https://example.com/page' });
  assert.deepEqual(getBlockOpenTarget('link', ' http://a.b '), { kind: 'url', value: 'http://a.b' });
  assert.deepEqual(getBlockOpenTarget('link', 'mailto:me@example.com'), { kind: 'url', value: 'mailto:me@example.com' });
  assert.deepEqual(getBlockOpenTarget('embed', 'https://example.com'), { kind: 'url', value: 'https://example.com' });
  assert.equal(getBlockOpenTarget('link', ''), null);
  assert.equal(getBlockOpenTarget('link', 'data:text/html,hi'), null);
});

test('picked asset blocks open their absolute path from the JSON, not the asset URL', () => {
  const windows = JSON.stringify({
    src: 'C:\\Users\\me\\AppData\\Roaming\\app\\vault\\notes\\N.assets\\1-a.pdf',
    relativePath: 'vault/notes/N.assets/1-a.pdf',
    title: 'a.pdf'
  });
  assert.deepEqual(getBlockOpenTarget('doc', windows), {
    kind: 'path',
    value: 'C:\\Users\\me\\AppData\\Roaming\\app\\vault\\notes\\N.assets\\1-a.pdf'
  });
  const unix = JSON.stringify({ src: '/home/me/.local/share/app/vault/notes/N.assets/1-a.png' });
  assert.deepEqual(getBlockOpenTarget('image', unix), { kind: 'path', value: '/home/me/.local/share/app/vault/notes/N.assets/1-a.png' });
  assert.deepEqual(getBlockOpenTarget('file', '/tmp/legacy-plain-path.zip'), { kind: 'path', value: '/tmp/legacy-plain-path.zip' });
});

test('asset protocol URLs are decoded back to the native path', () => {
  const path = 'C:\\notes\\N.assets\\1-a b.mp4';
  assert.deepEqual(getBlockOpenTarget('video', `http://asset.localhost/${encodeURIComponent(path)}`), { kind: 'path', value: path });
  assert.deepEqual(getBlockOpenTarget('file', `asset://localhost/${encodeURIComponent('/x/y.txt')}`), { kind: 'path', value: '/x/y.txt' });
});

test('asset blocks with a web source open the URL', () => {
  assert.deepEqual(getBlockOpenTarget('video', 'https://youtu.be/dQw4w9WgXcQ'), { kind: 'url', value: 'https://youtu.be/dQw4w9WgXcQ' });
  assert.deepEqual(getBlockOpenTarget('image', JSON.stringify({ src: 'https://x.io/a.png' })), { kind: 'url', value: 'https://x.io/a.png' });
});

test('blocks without an openable target return null', () => {
  assert.equal(getBlockOpenTarget('code', 'console.log(1)'), null);
  assert.equal(getBlockOpenTarget('table', '{"rows":[["a"]]}'), null);
  assert.equal(getBlockOpenTarget('image', ''), null);
  assert.equal(getBlockOpenTarget('image', JSON.stringify({ title: 'no src' })), null);
  assert.equal(getBlockOpenTarget('image', 'data:image/png;base64,AAAA'), null);
});

test('only http(s), mailto and tel hrefs count as external', () => {
  assert.equal(isExternalUrl('https://example.com'), true);
  assert.equal(isExternalUrl('mailto:me@example.com'), true);
  assert.equal(isExternalUrl('tel:123'), true);
  assert.equal(isExternalUrl('notes/other.md'), false);
  assert.equal(isExternalUrl('#top'), false);
  assert.equal(isExternalUrl('javascript:alert(1)'), false);
  assert.equal(isExternalUrl(`http://asset.localhost/${encodeURIComponent('C:\\a.png')}`), false);
  assert.equal(isExternalUrl(null), false);
});

test('toExternalUrl mirrors the link chip href rules', () => {
  assert.equal(toExternalUrl('example.com'), 'https://example.com');
  assert.equal(toExternalUrl('localhost:3000'), 'https://localhost:3000');
  assert.equal(toExternalUrl('tel:+30210'), 'tel:+30210');
  assert.equal(toExternalUrl('asset://localhost/x'), null);
  assert.equal(toExternalUrl('   '), null);
});

// ---- executable glyph (display only; open_asset in lib.rs decides what opens) --

const RULED_EXTENSIONS = [
  'exe', 'msi', 'bat', 'cmd', 'com', 'scr', 'ps1', 'vbs', 'vbe', 'js', 'jse', 'wsf', 'wsh', 'hta', 'msc', 'lnk',
  'reg', 'jar', 'app', 'sh', 'run', 'appimage', 'desktop', 'cpl', 'pif', 'url', 'appref-ms', 'chm',
  'application', 'inf', 'scf'
];

test('the executable list is exactly the ruled set', () => {
  assert.deepEqual([...EXECUTABLE_EXTENSIONS].sort(), [...RULED_EXTENSIONS].sort());
});

test('every ruled extension counts as executable, in any case', () => {
  for (const ext of RULED_EXTENSIONS) {
    assert.equal(isExecutablePath(`C:\\vault\\N.assets\\1-thing.${ext}`), true, ext);
    assert.equal(isExecutablePath(`/vault/N.assets/1-thing.${ext.toUpperCase()}`), true, ext.toUpperCase());
  }
  assert.equal(isExecutablePath('C:\\x\\Setup.ExE'), true);
  assert.equal(isExecutablePath('/x/Tool.AppImage'), true);
});

test('Windows and Unix asset paths use only the last segment', () => {
  assert.equal(isExecutablePath('C:\\Users\\me\\AppData\\Roaming\\app\\vault\\notes\\N.assets\\1-setup.exe'), true);
  assert.equal(isExecutablePath('/home/me/.local/share/app/vault/notes/N.assets/1-run.sh'), true);
  assert.equal(isExecutablePath('C:\\odd.exe\\readme.txt'), false);
  assert.equal(isExecutablePath('/odd.sh/notes.md'), false);
});

test('trailing dots, spaces and separators do not hide an executable', () => {
  assert.equal(isExecutablePath('C:\\x\\evil.exe.'), true);
  assert.equal(isExecutablePath('C:\\x\\evil.exe . .'), true);
  assert.equal(isExecutablePath('C:\\x\\evil.bat   '), true);
  assert.equal(isExecutablePath('/Applications/Thing.app/'), true);
});

test('an NTFS stream suffix does not hide an executable', () => {
  assert.equal(isExecutablePath('C:\\x\\evil.exe::$DATA'), true);
  assert.equal(isExecutablePath('C:\\x\\evil.exe:hidden'), true);
});

test('only the final extension decides', () => {
  assert.equal(isExecutablePath('C:\\x\\report.pdf.exe'), true);
  assert.equal(isExecutablePath('C:\\x\\setup.exe.pdf'), false);
});

test('ordinary documents and media are not executable', () => {
  for (const name of ['a.pdf', 'b.PNG', 'c.txt', 'd.md', 'e.docx', 'f.mp4', 'g.jpeg', 'README', 'archive.tar.gz']) {
    assert.equal(isExecutablePath(`C:\\vault\\N.assets\\1-${name}`), false, name);
  }
  assert.equal(isExecutablePath('C:\\x\\notjs.json'), false);
  assert.equal(isExecutablePath('C:\\x\\.bashrc'), false);
  assert.equal(isExecutablePath(''), false);
  assert.equal(isExecutablePath(null), false);
});

test('asset URLs arrive decoded to a path, whose name is what counts', () => {
  const path = 'C:\\notes\\N.assets\\1-installer.msi';
  const target = getBlockOpenTarget('file', `http://asset.localhost/${encodeURIComponent(path)}`);
  assert.deepEqual(target, { kind: 'path', value: path });
  assert.equal(isExecutablePath(target.value), true);
  const json = JSON.stringify({ src: 'C:\\n\\N.assets\\1-run.ps1', title: 'harmless.pdf' });
  assert.equal(isExecutablePath(getBlockOpenTarget('file', json).value), true, 'src decides, not title');
});

// ---- line breaks inside a heading --------------------------------------------

test('a line break inside a heading becomes one space before more content', () => {
  assert.equal(headingBreakText('# foo', true), ' ');
  assert.equal(headingBreakText('## foo **bar**', true), ' ');
});

test('a trailing heading line break adds nothing', () => {
  assert.equal(headingBreakText('# foo', false), '');
});

test('no space is doubled after existing whitespace or the # marker', () => {
  assert.equal(headingBreakText('# foo ', true), '');
  assert.equal(headingBreakText('# foo\t', true), '');
  assert.equal(headingBreakText('# ', true), '');
});
// ---- picked-file card in the block editor ------------------------------------

const PICKED = {
  src: 'C:\\n\\N.assets\\1-cat.png',
  relativePath: 'vault/notes/N.assets/1-cat.png',
  title: 'cat.png',
  mime: 'image/png',
  size: 2048
};

test('a picked file of an asset block is its payload', () => {
  for (const type of ['image', 'video', 'file', 'doc']) {
    assert.deepEqual(assetPayload(type, JSON.stringify({ ...PICKED, kind: type })), { ...PICKED, kind: type }, type);
  }
});

test('only asset blocks show a picked file', () => {
  assert.equal(assetPayload('code', JSON.stringify(PICKED)), null);
  assert.equal(assetPayload('img', JSON.stringify(PICKED)), null, 'canonical types only');
  assert.equal(assetPayload(null, JSON.stringify(PICKED)), null);
});

test('URLs, paths, document links and broken JSON are not a picked file', () => {
  assert.equal(assetPayload('image', 'https://example.com/cat.png'), null);
  assert.equal(assetPayload('file', 'C:\\files\\a.zip'), null);
  assert.equal(assetPayload('doc', JSON.stringify({ src: 'https://example.com/a.pdf', title: 'a.pdf' })), null);
  assert.equal(assetPayload('image', '{"relativePath":'), null);
  assert.equal(assetPayload('image', ''), null);
  assert.equal(assetPayload('image', 'null'), null);
  assert.equal(assetPayload('image', JSON.stringify({ ...PICKED, relativePath: '  ' })), null);
  assert.equal(assetPayload('image', JSON.stringify({ ...PICKED, relativePath: 42 })), null);
});
