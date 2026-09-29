import { test } from 'node:test';
import assert from 'node:assert/strict';
import { BLOCK_TOKEN_REGEX, formatBlockToken } from '../src/lib/blockTokens.js';
import { cleanLine, deriveNoteTitle, notePreviewText } from '../src/lib/noteText.js';

const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;
const TABLE_TOKEN = 'table+block{{"header":true,"rows":[["Item","Cost / unit"],["Tea","=A2/2"]]\\}}';

test('BLOCK_TOKEN_REGEX matches serialized block tokens', () => {
  assert.ok(BLOCK_TOKEN_REGEX.global);
  const matches = [...`a ${TABLE_TOKEN} b code+block{x\\}y}`.matchAll(BLOCK_TOKEN_REGEX)].map((m) => m[1]);
  assert.deepEqual(matches, ['table', 'code']);
});

test('a block ending in a backslash does not hide the lines after it', () => {
  const content = `Title\n${formatBlockToken('math', 'x = 1 \\')} after\nnext line ${formatBlockToken('link', 'https://example.com')}`;
  assert.equal(notePreviewText(content, 500), '[math] after · next line [link]');
  assert.equal(deriveNoteTitle(`${formatBlockToken('code', 'C:\\dir\\')}\nReal title}`), 'Real title}');
});

test('a markdown heading first line becomes the title', () => {
  assert.equal(deriveNoteTitle('# Hello world\nbody'), 'Hello world');
  assert.equal(deriveNoteTitle('\n\n###   Spaced   out  \nbody'), 'Spaced out');
});

test('an HTML heading first line becomes the title without tags', () => {
  assert.equal(deriveNoteTitle('<h1>Big <b>bold</b> title</h1>\nmore'), 'Big bold title');
});

test('a first line that is only a block token is skipped', () => {
  const content = 'image+block{{"src":"a.png","relativePath":"vault/notes/a.assets/1-a.png"\\}}\nActual title\nbody';
  assert.equal(deriveNoteTitle(content), 'Actual title');
});

test('a table token with / in its JSON leaves no slash or JSON in the title', () => {
  assert.equal(deriveNoteTitle(`${TABLE_TOKEN}\nBudget`), 'Budget');
  const inline = deriveNoteTitle(`${TABLE_TOKEN} Budget 2024`);
  assert.equal(inline, 'Budget 2024');
  assert.equal(/[/\\{}"]/.test(inline), false);
  assert.equal(deriveNoteTitle('math+block{\\sqrt{5+10x\\}}\nRoots'), 'Roots');
});

test('emphasis markers are stripped but intraword underscores survive', () => {
  assert.equal(deriveNoteTitle('**Bold** and _it_ and *em* and __strong__'), 'Bold and it and em and strong');
  assert.equal(deriveNoteTitle('keep snake_case_name as is'), 'keep snake_case_name as is');
});

test('note links show as their title or their shown text', () => {
  assert.equal(deriveNoteTitle('See [[Plans]] and [[work/Plans|the plan]]'), 'See Plans and the plan');
  assert.equal(cleanLine('broken [[a|]] link'), 'broken [[a|]] link');
});

test('list, quote and checklist markers are stripped', () => {
  assert.equal(cleanLine('- [ ] Buy milk'), 'Buy milk');
  assert.equal(cleanLine('  * [x] Done thing'), 'Done thing');
  assert.equal(cleanLine('> quoted words'), 'quoted words');
  assert.equal(cleanLine('12. Twelfth'), 'Twelfth');
  assert.equal(cleanLine('+ plus item'), 'plus item');
});

test('notes with no text are Untitled Note', () => {
  assert.equal(deriveNoteTitle(''), 'Untitled Note');
  assert.equal(deriveNoteTitle(undefined), 'Untitled Note');
  assert.equal(deriveNoteTitle('\n   \n<br>\n# \nimage+block{{"src":"x"\\}}\n'), 'Untitled Note');
});

test('titles are capped at 100 characters without splitting a surrogate pair', () => {
  assert.equal(deriveNoteTitle('x'.repeat(150)).length, 100);
  const title = deriveNoteTitle(`${'a'.repeat(99)}😀😀`);
  assert.equal(Array.from(title).length, 100);
  assert.equal(LONE_SURROGATE.test(title), false);
});

test('the preview excludes the title line and names blocks by normalized type', () => {
  const content = [
    '',
    '# Title line',
    'img+block{{"src":"x"\\}}',
    'some **bold** text',
    '',
    'latex+block{x^2}',
    'document+block{{"title":"a.pdf"\\}} spoler+block{{"title":"t"\\}}',
    'markdown+block{# x} sep+block{} seperator+block{} video+block{https://x}'
  ].join('\n');
  assert.equal(
    notePreviewText(content, 500),
    '[image] · some bold text · [math] · [doc] [spoiler] · [md] [separator] [separator] [video]'
  );
});

test('the preview is empty when only a title exists', () => {
  assert.equal(notePreviewText('Just a title'), '');
  assert.equal(notePreviewText('Title\n\n   \n'), '');
  assert.equal(notePreviewText(''), '');
});

// The preview as it was built before it learned to stop early: every line.
function fullPreviewText(content, maxLength = 90) {
  const lines = String(content || '').split('\n');
  const titleIndex = lines.findIndex((line) => cleanLine(line));
  if (titleIndex === -1) return '';
  const preview = lines
    .slice(titleIndex + 1)
    .map((line) => cleanLine(line.replace(BLOCK_TOKEN_REGEX, (_, type) => ` [${type === 'img' ? 'image' : type}] `)))
    .filter(Boolean)
    .join(' · ');
  const chars = Array.from(preview);
  if (chars.length <= maxLength) return preview;
  return `${chars.slice(0, Math.max(0, maxLength - 1)).join('').trimEnd()}…`;
}

test('stopping early gives the same preview as reading every line', () => {
  const contents = [
    '',
    'Title only',
    '\n\n# Title\n\nshort',
    `Title\n${'word '.repeat(60)}`,
    `Title\n${Array.from({ length: 50 }, (_, i) => `line ${i} 😀`).join('\n')}`,
    `Title\nexactly\n${'x'.repeat(78)}\n`,
    `Title\n${'a'.repeat(88)}\nb\nc`,
    `# T\nimg+block{{"src":"x"\\}}\n- item **one**\n\n> quote ${'z'.repeat(200)}`
  ];
  for (const content of contents) {
    for (const maxLength of [1, 5, 20, 88, 89, 90, 91, 400, Infinity]) {
      assert.equal(notePreviewText(content, maxLength), fullPreviewText(content, maxLength), `${JSON.stringify(content.slice(0, 30))} @ ${maxLength}`);
    }
  }
});

test('long previews are truncated to maxLength with an ellipsis', () => {
  const content = `Title\n${'word '.repeat(60)}`;
  const preview = notePreviewText(content);
  assert.equal(preview.length, 90);
  assert.ok(preview.endsWith('…'));
  assert.equal(notePreviewText(content, 20), 'word word word word…');
  assert.equal(notePreviewText('Title\nshort body', 90), 'short body');
});
