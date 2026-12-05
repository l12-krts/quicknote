import { test } from 'node:test';
import assert from 'node:assert/strict';
import { formatBlockToken } from '../src/lib/blockTokens.js';
import { convertLegacyContent, dropDerivedTitle, hasLegacyBlocks, legacyAssetPaths, legacyAssetRelative } from '../src/lib/legacyConvert.js';

const token = formatBlockToken;

test('notes without blocks are unchanged', () => {
  assert.equal(hasLegacyBlocks('# Hi\ntext'), false);
  assert.equal(convertLegacyContent('# Hi\ntext'), '# Hi\ntext');
});

test('code blocks become fences on their own paragraph', () => {
  const content = `Intro ${token('code', '```js\nconst a = 1;\n```')} after`;
  assert.equal(hasLegacyBlocks(content), true);
  assert.equal(convertLegacyContent(content), 'Intro\n\n```js\nconst a = 1;\n```\n\nafter');
});

test('code containing backticks gets a longer fence', () => {
  const out = convertLegacyContent(token('code', 'a ``` b'));
  assert.equal(out, '````\na ``` b\n````');
});

test('a block ending in a backslash does not swallow the note', () => {
  const out = convertLegacyContent(`${token('code', 'C:\\dir\\')}\nnext line`);
  assert.equal(out, '```\nC:\\dir\\\n```\n\nnext line');
});

test('tables become aligned GFM tables', () => {
  const data = JSON.stringify({ header: true, rows: [['Item', 'Cost'], ['Tea', '3'], ['Sum', '=SUM(B2:B2)']] });
  assert.equal(convertLegacyContent(token('table', data)), [
    '| Item | Cost        |',
    '| ---- | ----------- |',
    '| Tea  | 3           |',
    '| Sum  | =SUM(B2:B2) |'
  ].join('\n'));
});

test('math, separator, checklist, md', () => {
  assert.equal(convertLegacyContent(token('latex', 'x^2')), '$$\nx^2\n$$');
  assert.equal(convertLegacyContent(`a\n${token('separator', '')}\nb`), 'a\n\n---\n\nb');
  assert.equal(convertLegacyContent(token('checklist', '- [ ] one\n- [x] two\nthree')), '- [ ] one\n- [x] two\n- [ ] three');
  assert.equal(convertLegacyContent(token('md', '**bold**')), '**bold**');
});

test('pie, graph, embed and spoiler become qn fences', () => {
  assert.equal(convertLegacyContent(token('pie', 'Tea:3, Cake:1,5')), '```qn-pie\nTea: 3\nCake: 1,5\n```');
  assert.equal(convertLegacyContent(token('graph', 'sin(x)')), '```qn-graph\nsin(x)\n```');
  assert.equal(convertLegacyContent(token('embed', 'https://example.com')), '```qn-embed\nhttps://example.com\n```');
  assert.equal(convertLegacyContent(token('spoiler', JSON.stringify({ title: 'Answer', body: '42' }))), '```qn-spoiler Answer\n42\n```');
  assert.equal(convertLegacyContent(token('spoler', 'Legacy title\nbody')), '```qn-spoiler Legacy title\nbody\n```');
});

test('links stay inline', () => {
  assert.equal(convertLegacyContent(`go to ${token('link', 'https://example.com')} now`), 'go to <https://example.com> now');
});

test('attachments map to their new vault path', () => {
  const payload = JSON.stringify({ src: 'C:\\x\\vault\\notes\\a\\T.assets\\1700000000000-cat pic.png', relativePath: 'vault/notes/a/T.assets/1700000000000-cat pic.png', title: '1700000000000-cat pic.png' });
  const content = `${token('image', payload)}`;
  assert.deepEqual(legacyAssetPaths(content), ['vault/notes/a/T.assets/1700000000000-cat pic.png']);
  assert.equal(legacyAssetRelative('vault/notes/a/T.assets/x.png'), 'a/T.assets/x.png');
  const out = convertLegacyContent(content, { mapAsset: () => 'attachments/cat pic.png' });
  assert.equal(out, '![cat pic.png](<attachments/cat pic.png>)');
});

test('URL media stays a URL', () => {
  assert.equal(convertLegacyContent(token('video', 'https://youtu.be/abc')), '![](https://youtu.be/abc)');
  assert.equal(convertLegacyContent(token('doc', JSON.stringify({ src: 'https://x.org/a.pdf', title: 'a.pdf' }))), '![a.pdf](https://x.org/a.pdf)');
});

test('a 3.0 title line is dropped once the file name is the title', () => {
  const meta = { id: 'a', title: 'Plan', folder: 'work' };
  assert.equal(dropDerivedTitle(meta, 'Plan\n\nBody', 'Plan'), 'Body');
  assert.equal(dropDerivedTitle(meta, '# Plan\nBody', 'Plan'), 'Body');
  assert.equal(dropDerivedTitle(meta, '\nplan\nBody', 'Plan'), 'Body');
  assert.equal(dropDerivedTitle(meta, 'Plan', 'Plan'), '');
  // sanitized file name: matches the stored title
  assert.equal(dropDerivedTitle({ title: 'a/b' }, 'a/b\nx', 'a-b'), 'x');
});

test('the first line is kept when it is not a derived title', () => {
  assert.equal(dropDerivedTitle({ id: 'a' }, 'Plan\nBody', 'Plan'), 'Plan\nBody'); // 3.1 header
  assert.equal(dropDerivedTitle({ title: 'Plan', manuallyRenamed: true }, 'Plan\nBody', 'Plan'), 'Plan\nBody');
  assert.equal(dropDerivedTitle({ title: 'Plan' }, 'Other\nPlan', 'Plan'), 'Other\nPlan');
  assert.equal(dropDerivedTitle({ title: 'Plan' }, 'Planning\nx', 'Plan'), 'Planning\nx');
  assert.equal(dropDerivedTitle(null, 'Plan', 'Plan'), 'Plan');
});
