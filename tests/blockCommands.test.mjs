import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  BLOCK_COMMANDS,
  MAX_BLOCK_SUGGESTIONS,
  matchBlockCommands,
  matchCommandQuery
} from '../src/lib/blockCommands.js';
import { matchTrailingCommand } from '../src/lib/editorHelpers.js';

const types = (items) => items.map((item) => item.type);

// ---- The list ---------------------------------------------------------------

test('BLOCK_COMMANDS lists every canonical block type in order with its hint', () => {
  assert.deepEqual(
    BLOCK_COMMANDS.map(({ type, hint }) => [type, hint]),
    [
      ['code', 'Code block'],
      ['math', 'LaTeX math'],
      ['graph', 'Plot y=f(x)'],
      ['pie', 'Pie chart'],
      ['table', 'Table with formulas'],
      ['checklist', 'Checklist'],
      ['spoiler', 'Collapsible section'],
      ['link', 'Link'],
      ['image', 'Image (file or URL)'],
      ['video', 'Video / YouTube'],
      ['file', 'Attach a file'],
      ['doc', 'PDF / Word document'],
      ['embed', 'Embed a webpage'],
      ['md', 'Markdown block'],
      ['separator', 'Horizontal separator']
    ]
  );
});

test('aliases belong to their canonical type and every name is unique', () => {
  const aliases = Object.fromEntries(BLOCK_COMMANDS.map(({ type, aliases }) => [type, aliases]));
  assert.deepEqual(aliases.image, ['img']);
  assert.deepEqual(aliases.math, ['latex']);
  assert.deepEqual(aliases.doc, ['document']);
  assert.deepEqual(aliases.spoiler, ['spoler']);
  assert.deepEqual(aliases.md, ['markdown']);
  assert.deepEqual([...aliases.separator].sort(), ['sep', 'seperator']);
  assert.deepEqual(aliases.code, []);

  const names = BLOCK_COMMANDS.flatMap(({ type, aliases }) => [type, ...aliases]);
  assert.equal(new Set(names).size, names.length);
});

// ---- Filtering ----------------------------------------------------------------

test('an empty query shows the first 8 in order', () => {
  assert.equal(MAX_BLOCK_SUGGESTIONS, 8);
  assert.deepEqual(types(matchBlockCommands('')), ['code', 'math', 'graph', 'pie', 'table', 'checklist', 'spoiler', 'link']);
  assert.deepEqual(types(matchBlockCommands(undefined)), types(matchBlockCommands('')));
});

test('prefix match on the canonical name', () => {
  assert.deepEqual(types(matchBlockCommands('c')), ['code', 'checklist']);
  assert.deepEqual(types(matchBlockCommands('ta')), ['table']);
  assert.deepEqual(types(matchBlockCommands('code')), ['code']);
  assert.deepEqual(types(matchBlockCommands('e')), ['embed']);
});

test('prefix match on an alias returns the canonical type', () => {
  assert.deepEqual(types(matchBlockCommands('img')), ['image']);
  assert.deepEqual(types(matchBlockCommands('lat')), ['math']);
  assert.deepEqual(types(matchBlockCommands('docu')), ['doc']);
  assert.deepEqual(types(matchBlockCommands('sep')), ['separator']);
  assert.deepEqual(types(matchBlockCommands('seper')), ['separator']);
  assert.deepEqual(types(matchBlockCommands('spol')), ['spoiler']);
  assert.deepEqual(types(matchBlockCommands('mark')), ['md']);
});

test('a type matched by its name and aliases appears once', () => {
  assert.deepEqual(types(matchBlockCommands('d')), ['doc']);
  assert.deepEqual(types(matchBlockCommands('s')), ['spoiler', 'separator']);
  assert.deepEqual(types(matchBlockCommands('m')), ['math', 'md']);
});

test('results keep the list order, not the order names matched in', () => {
  // `link` matches by name, `math` only through its `latex` alias.
  assert.deepEqual(types(matchBlockCommands('l')), ['math', 'link']);
  assert.deepEqual(types(matchBlockCommands('i')), ['image']);
});

test('prefix only: a query in the middle of a name does not match', () => {
  assert.deepEqual(matchBlockCommands('ode'), []);
  assert.deepEqual(matchBlockCommands('xyz'), []);
  assert.deepEqual(matchBlockCommands('codes'), []);
});

test('the query is matched case-insensitively', () => {
  assert.deepEqual(types(matchBlockCommands('IMG')), ['image']);
});

test('returns the BLOCK_COMMANDS entries themselves', () => {
  const [first] = matchBlockCommands('code');
  assert.equal(first, BLOCK_COMMANDS[0]);
});

// ---- The `:query` token before the caret -------------------------------------

test('a colon at a word start opens a query', () => {
  assert.deepEqual(matchCommandQuery(':'), { query: '', start: 0 });
  assert.deepEqual(matchCommandQuery('see :'), { query: '', start: 4 });
  assert.deepEqual(matchCommandQuery('see :co'), { query: 'co', start: 4 });
  assert.deepEqual(matchCommandQuery('tab\t:md'), { query: 'md', start: 4 });
  assert.deepEqual(matchCommandQuery('nbsp :'), { query: '', start: 5 });
});

test('a colon glued to a word is not a query', () => {
  assert.equal(matchCommandQuery('http:'), null);
  assert.equal(matchCommandQuery('ratio 1:ma'), null);
  assert.equal(matchCommandQuery('x ::'), null);
});

test('whitespace, digits, capitals or punctuation after the colon end the query', () => {
  assert.equal(matchCommandQuery('x :co '), null);
  assert.equal(matchCommandQuery('x :co '), null);
  assert.equal(matchCommandQuery('x :c0'), null);
  assert.equal(matchCommandQuery('x :Co'), null);
  assert.equal(matchCommandQuery('x :co-'), null);
});

test('no colon, no query', () => {
  assert.equal(matchCommandQuery(''), null);
  assert.equal(matchCommandQuery(undefined), null);
  assert.equal(matchCommandQuery('plain text'), null);
});

// ---- Accepting goes through the existing Enter trigger -----------------------

// Accepting a suggestion writes `:type` and calls openBlockEditorFromCommand,
// which re-matches it with these patterns — every canonical type must match.
test('every canonical :type is accepted by the editor trigger patterns', () => {
  const source = readFileSync(new URL('../src/components/Editor.jsx', import.meta.url), 'utf8');
  const pattern = (name) => source.match(new RegExp(`const ${name} = '([^']+)'`))[1];
  const blocks = pattern('BLOCK_COMMAND_PATTERN');
  const separators = pattern('SEPARATOR_COMMAND_PATTERN');

  for (const { type } of BLOCK_COMMANDS) {
    const keywordPattern = type === 'separator' ? separators : blocks;
    assert.deepEqual(matchTrailingCommand(`see :${type}`, keywordPattern), { keyword: type, start: 4 }, type);
  }
});
