import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  BLOCK_BACKSLASH_TOKEN,
  BLOCK_NEWLINE_TOKEN,
  BLOCK_TOKEN_REGEX,
  blockTokenRegex,
  escapeBlockContent,
  formatBlockToken,
  keepBlockTokensOnOneLine,
  unescapeBlockContent
} from '../src/lib/blockTokens.js';

// The escaping every earlier version wrote: files on disk look like this.
const oldEscape = (value) => String(value).replace(/\n/g, BLOCK_NEWLINE_TOKEN).replace(/}/g, '\\}');

const tokensIn = (text) => [...text.matchAll(BLOCK_TOKEN_REGEX)].map((match) => ({
  type: match[1],
  content: unescapeBlockContent(match[2])
}));

const TRICKY_CONTENT = [
  'x = 1 \\',
  'C:\\dir\\',
  'a \\\\',
  'ends with three \\\\\\',
  '\\',
  'a \\} b',
  'text with } inside',
  '}\\',
  '\\}',
  'line one\nline two\n',
  'last line\n\\',
  '\\\nnext',
  '{"src":"C:\\\\x\\\\","relativePath":"vault/notes/A.assets/1-a.png"}',
  '\\frac{1}{2} \\\\',
  ''
];

test('tricky content round-trips through escape / unescape', () => {
  for (const value of TRICKY_CONTENT) {
    assert.equal(unescapeBlockContent(escapeBlockContent(value)), value, JSON.stringify(value));
  }
});

test('a token never swallows the text or tokens after it', () => {
  for (const value of TRICKY_CONTENT) {
    const note = `intro ${formatBlockToken('code', value)}\nmiddle }\n${formatBlockToken('link', 'https://example.com')} end}`;
    assert.deepEqual(tokensIn(note), [
      { type: 'code', content: value },
      { type: 'link', content: 'https://example.com' }
    ], JSON.stringify(value));
  }
});

test('the trailing-backslash reproduction keeps the following link a separate token', () => {
  const note = `${formatBlockToken('math', 'x = 1 \\')}\nsome text\n${formatBlockToken('link', 'https://example.com')}`;
  assert.equal(note, `math+block{x = 1 ${BLOCK_BACKSLASH_TOKEN}}\nsome text\nlink+block{https://example.com}`);
  assert.deepEqual(tokensIn(note), [
    { type: 'math', content: 'x = 1 \\' },
    { type: 'link', content: 'https://example.com' }
  ]);
});

test('only the trailing run of backslashes is encoded', () => {
  assert.equal(escapeBlockContent('a\\b\\\\'), `a\\b${BLOCK_BACKSLASH_TOKEN}${BLOCK_BACKSLASH_TOKEN}`);
  assert.equal(escapeBlockContent('C:\\dir\\file.txt'), 'C:\\dir\\file.txt');
  assert.equal(escapeBlockContent('}\\'), `\\}${BLOCK_BACKSLASH_TOKEN}`);
});

test('content without a trailing backslash escapes exactly as before', () => {
  for (const value of TRICKY_CONTENT.filter((item) => !item.endsWith('\\'))) {
    assert.equal(escapeBlockContent(value), oldEscape(value), JSON.stringify(value));
  }
});

test('old-format tokens (no backslash token) read unchanged', () => {
  const note = [
    'math+block{\\frac{1\\}{2\\}}',
    'code+block{const x = {a: 1\\};__QN_BLOCK_NL__next line}',
    'link+block{C:\\dir\\file.txt} file+block{{"title":"a\\\\b"\\}}'
  ].join('\n');
  assert.deepEqual(tokensIn(note), [
    { type: 'math', content: '\\frac{1}{2}' },
    { type: 'code', content: 'const x = {a: 1};\nnext line' },
    { type: 'link', content: 'C:\\dir\\file.txt' },
    { type: 'file', content: '{"title":"a\\\\b"}' }
  ]);
  // A backslash token that is not trailing is left as text.
  assert.equal(unescapeBlockContent(`a${BLOCK_BACKSLASH_TOKEN}b`), `a${BLOCK_BACKSLASH_TOKEN}b`);
});

test('a typed token regex matches only the listed types', () => {
  const regex = blockTokenRegex('code|math');
  assert.ok(regex.global);
  const found = [...'code+block{a} link+block{b} math+block{c\\}d}'.matchAll(regex)].map((match) => [match[1], match[2]]);
  assert.deepEqual(found, [['code', 'a'], ['math', 'c\\}d']]);
});

test('raw newlines inside tokens become the newline token, text outside is untouched', () => {
  const text = 'a\ncode+block{one\ntwo} b\nc';
  assert.equal(keepBlockTokensOnOneLine(text), `a\ncode+block{one${BLOCK_NEWLINE_TOKEN}two} b\nc`);
  assert.equal(keepBlockTokensOnOneLine('x\nlink+block{y}', blockTokenRegex('code')), 'x\nlink+block{y}');
});
