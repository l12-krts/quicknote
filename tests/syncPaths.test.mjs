import test from 'node:test';
import assert from 'node:assert/strict';
import { conflictName, freeName, isExcluded, isMergeable, pathProblem, syncKey } from '../src/lib/sync/paths.js';

test('ordinary vault paths can sync', () => {
  for (const path of ['Note.md', 'Projects/Roadmap.md', 'attachments/photo 1.png', '日本語/メモ.md', 'café/naïve.md', 'Ünïcödé 🎉.md', 'console.md', 'a'.repeat(255)]) {
    assert.equal(pathProblem(path), null, path);
  }
});

test('paths other systems can’t hold, or that leave the vault, are refused', () => {
  for (const path of ['', '/abs.md', '../up.md', 'a/../b.md', 'a/./b.md', 'a//b.md', 'a/', 'C:/x.md', 'a\\b.md', '\\\\server\\share', '.trash/1/a.md', 'a/.git/x', 'a\u0000.md', 'tab\t.md', 'x<y.md', 'what?.md', 'CON', 'nul.txt', 'COM1.tar.gz', 'dot.', 'space ', 'a'.repeat(256), Array(33).fill('d').join('/'), Array(6).fill('x'.repeat(200)).join('/')]) {
    assert.notEqual(pathProblem(path), null, JSON.stringify(path));
  }
});

test('app and system files are left out', () => {
  for (const path of ['.trash/1/Note.md', 'Note.md.qn-tmp', 'a/.DS_Store', 'Thumbs.db', 'Photos/desktop.ini', '.obsidian/app.json', 'node_modules/x/index.js', '~$Report.docx']) {
    assert.equal(isExcluded(path), true, path);
  }
  for (const path of ['Note.md', 'attachments/a.png', 'vault-icon.png', 'Projects/x.tmp']) {
    assert.equal(isExcluded(path), false, path);
  }
});

test('keys ignore case and Unicode normalization', () => {
  assert.equal(syncKey('Notes/Plan.MD'), syncKey('notes/plan.md'));
  assert.equal(syncKey('caf\u00e9.md'), syncKey('cafe\u0301.md'));
});

test('text files merge, the rest is kept twice', () => {
  assert.equal(isMergeable('a.md'), true);
  assert.equal(isMergeable('a.TXT'), true);
  assert.equal(isMergeable('a.png'), false);
  assert.equal(isMergeable('a.json'), false);
});

test('conflict copies get a readable, free name', () => {
  const date = new Date('2026-12-06T10:00:00Z');
  assert.equal(conflictName('attachments/photo.png', 'Laptop', date), 'attachments/photo (conflict Laptop 2026-12-06).png');
  assert.equal(conflictName('README', 'PC', date), 'README (conflict PC 2026-12-06)');
  const taken = new Set([syncKey('photo (conflict Laptop 2026-12-06).png')]);
  assert.equal(conflictName('photo.png', 'Laptop', date, taken), 'photo (conflict Laptop 2026-12-06 2).png');
  assert.equal(conflictName('a.md', 'My/Desk:top?', date), 'a (conflict MyDesktop 2026-12-06).md');
  assert.equal(pathProblem(conflictName('a.md', '  ', date)), null);
  assert.equal(freeName('Untitled.md', new Set([syncKey('Untitled 1.md')])), 'Untitled 2.md');
});
