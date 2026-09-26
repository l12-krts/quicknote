import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  BLOCK_COMMANDS,
  BLOCK_COMMAND_PATTERN,
  MAX_BLOCK_SUGGESTIONS,
  SEPARATOR_COMMAND_PATTERN,
  blockHint,
  canonicalBlockType,
  enterAcceptType,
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

// ---- What Enter accepts ---------------------------------------------------------

const popover = (query, selected = 0, navigated = false) => ({ query, items: matchBlockCommands(query), selected, navigated });

test('Enter does not accept a suggestion for ordinary text ending in a colon word', () => {
  // `Liste :`, `that's funny :p`, `:s`, `:d`, `:c` — Enter must make a new line.
  for (const query of ['', 'p', 's', 'd', 'c', 'co', 'imag', 'spoi', 'mark']) {
    assert.equal(enterAcceptType(popover(query)), null, query);
  }
});

test('Enter accepts the exact name or alias that was typed', () => {
  assert.equal(enterAcceptType(popover('code')), 'code');
  assert.equal(enterAcceptType(popover('doc')), 'doc');
  assert.equal(enterAcceptType(popover('document')), 'doc');
  assert.equal(enterAcceptType(popover('img')), 'image');
  assert.equal(enterAcceptType(popover('latex')), 'math');
  assert.equal(enterAcceptType(popover('markdown')), 'md');
  assert.equal(enterAcceptType(popover('md')), 'md');
  assert.equal(enterAcceptType(popover('sep')), 'separator');
  assert.equal(enterAcceptType(popover('pie')), 'pie');
});

test('once the selection was moved, Enter accepts the selected suggestion', () => {
  assert.equal(enterAcceptType(popover('', 0, true)), 'code');
  assert.equal(enterAcceptType(popover('', 2, true)), 'graph');
  assert.equal(enterAcceptType(popover('s', 1, true)), 'separator');
  assert.equal(enterAcceptType(popover('c', 1, true)), 'checklist');
});

// ---- The Enter/Space trigger accepts the same names ---------------------------

const allNames = BLOCK_COMMANDS.flatMap(({ type, aliases }) => [type, ...aliases]);
const triggerPatternFor = (name) => (canonicalBlockType(name) === 'separator' ? SEPARATOR_COMMAND_PATTERN : BLOCK_COMMAND_PATTERN);

test('the trigger patterns are built from BLOCK_COMMANDS', () => {
  assert.deepEqual(SEPARATOR_COMMAND_PATTERN.split('|').sort(), ['sep', 'separator', 'seperator']);
  const triggerNames = [...BLOCK_COMMAND_PATTERN.split('|'), ...SEPARATOR_COMMAND_PATTERN.split('|')];
  assert.deepEqual([...triggerNames].sort(), [...allNames].sort());
  assert.ok(BLOCK_COMMAND_PATTERN.split('|').includes('latex'));
  assert.ok(BLOCK_COMMAND_PATTERN.split('|').includes('markdown'));
  assert.ok(!BLOCK_COMMAND_PATTERN.split('|').includes('sep'));
  // Plain words only, so they are safe inside the trigger RegExp.
  for (const name of triggerNames) assert.match(name, /^[a-z]+$/);
});

// Every name the autocomplete offers must also trigger on Enter/Space (and the
// reverse), resolving to the type the autocomplete shows for it.
test('every name triggers on Enter/Space and lands on the type the autocomplete lists', () => {
  for (const name of allNames) {
    assert.deepEqual(matchTrailingCommand(`see :${name}`, triggerPatternFor(name)), { keyword: name, start: 4 }, name);
    assert.ok(matchBlockCommands(name).some(({ type }) => type === canonicalBlockType(name)), name);
  }
  // A separator name never opens a block editor, and the reverse.
  assert.equal(matchTrailingCommand('x :sep', BLOCK_COMMAND_PATTERN), null);
  assert.equal(matchTrailingCommand('x :code', SEPARATOR_COMMAND_PATTERN), null);
});

// Accepting a suggestion writes the canonical `:type` and calls
// openBlockEditorFromCommand, which re-matches it with these patterns.
test('every canonical :type is accepted by the trigger patterns', () => {
  for (const { type } of BLOCK_COMMANDS) {
    assert.deepEqual(matchTrailingCommand(`see :${type}`, triggerPatternFor(type)), { keyword: type, start: 4 }, type);
  }
});

// The `:keyword` trigger runs before the Space shortcuts in the editor, so it
// must never claim their text: `:uparrow`-style symbols and Markdown prefixes.
test('arrow symbols and Markdown prefixes never match the trigger patterns', () => {
  for (const text of [':uparrow', ':downarrow', ':leftarrow', ':rightarrow', 'go :uparrow', '#', '###', '-', '*', '1.', '>']) {
    assert.equal(matchTrailingCommand(text, BLOCK_COMMAND_PATTERN), null, text);
    assert.equal(matchTrailingCommand(text, SEPARATOR_COMMAND_PATTERN), null, text);
  }
});

test('canonicalBlockType collapses aliases to the canonical type', () => {
  assert.equal(canonicalBlockType('latex'), 'math');
  assert.equal(canonicalBlockType('markdown'), 'md');
  assert.equal(canonicalBlockType('img'), 'image');
  assert.equal(canonicalBlockType('document'), 'doc');
  assert.equal(canonicalBlockType('spoler'), 'spoiler');
  assert.equal(canonicalBlockType('sep'), 'separator');
  assert.equal(canonicalBlockType('seperator'), 'separator');
  for (const { type } of BLOCK_COMMANDS) assert.equal(canonicalBlockType(type), type);
  // Unknown names pass through unchanged.
  assert.equal(canonicalBlockType('mystery'), 'mystery');
});

// Serialized `type+block{…}` tokens are read by BLOCK_REGEX in Editor.jsx, a
// separate list that must keep reading old alias tokens (latex, markdown).
test('BLOCK_REGEX reads every canonical type and the old alias tokens', () => {
  const source = readFileSync(new URL('../src/components/Editor.jsx', import.meta.url), 'utf8');
  const types = source.match(/const BLOCK_REGEX = blockTokenRegex\('([^']+)'\)/)[1].split('|');
  for (const { type } of BLOCK_COMMANDS) assert.ok(types.includes(type), type);
  assert.ok(types.includes('latex'));
  assert.ok(types.includes('markdown'));
  assert.ok(types.includes('img'));
  assert.ok(types.includes('document'));
});

// ---- block editor title -------------------------------------------------------

test('the block editor title is the autocomplete hint of the type', () => {
  assert.equal(blockHint('table'), 'Table with formulas');
  assert.equal(blockHint('image'), 'Image (file or URL)');
  for (const { type, hint } of BLOCK_COMMANDS) assert.equal(blockHint(type), hint, type);
});

test('aliases get the title of their canonical type; unknown types a plain one', () => {
  assert.equal(blockHint('img'), 'Image (file or URL)');
  assert.equal(blockHint('latex'), 'LaTeX math');
  assert.equal(blockHint('mystery'), 'mystery block');
});
