import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parser, GFM } from '@lezer/markdown';
import { lineBlocks } from '../src/editor/lineBlocks.js';

const md = parser.configure([GFM, lineBlocks]);

// Top-level blocks as [name, text].
function blocks(doc) {
  const out = [];
  const cursor = md.parse(doc).cursor();
  cursor.firstChild();
  do out.push([cursor.name, doc.slice(cursor.from, cursor.to)]);
  while (cursor.nextSibling());
  return out;
}

test('a quote ends where its > lines end', () => {
  assert.deepEqual(blocks('> quote\nPlain text'), [['Blockquote', '> quote'], ['Paragraph', 'Plain text']]);
  assert.deepEqual(blocks('> one\n> two\nafter').map((b) => b[0]), ['Blockquote', 'Paragraph']);
});

test('a list item does not swallow the next unindented line', () => {
  assert.deepEqual(blocks('- item\nPlain text').map((b) => b[0]), ['BulletList', 'Paragraph']);
  assert.deepEqual(blocks('- item\n  more').map((b) => b[0]), ['BulletList']);
});

test('a table can follow text and ends at a line without a pipe', () => {
  const doc = 'Intro\n| a | b |\n| - | - |\n| 1 | 2 |\nAfter';
  assert.deepEqual(blocks(doc).map((b) => b[0]), ['Paragraph', 'Table', 'Paragraph']);
  assert.equal(blocks(doc)[1][1], '| a | b |\n| - | - |\n| 1 | 2 |');
});

test('--- under text is a divider, not a heading', () => {
  assert.deepEqual(blocks('Text\n---').map((b) => b[0]), ['Paragraph', 'HorizontalRule']);
  assert.deepEqual(blocks('Text\n===').map((b) => b[0]), ['Paragraph']);
});

test('any numbered item starts a list after text', () => {
  assert.deepEqual(blocks('Text\n3. Item').map((b) => b[0]), ['Paragraph', 'OrderedList']);
});

test('headings, fences and quotes still start on the next line', () => {
  assert.deepEqual(blocks('Text\n# H\nText\n```\ncode\n```\nText\n> q').map((b) => b[0]),
    ['Paragraph', 'ATXHeading1', 'Paragraph', 'FencedCode', 'Paragraph', 'Blockquote']);
});

test('plain multi-line paragraphs stay one paragraph', () => {
  assert.deepEqual(blocks('one\ntwo').map((b) => b[0]), ['Paragraph']);
});
