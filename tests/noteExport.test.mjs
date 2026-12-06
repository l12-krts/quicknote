import { test } from 'node:test';
import assert from 'node:assert/strict';
import { noteHtml, noteMarkdown, notePlainText, noteTransfer } from '../src/lib/noteExport.js';

// A real (unescaped) tag that could run script, or app markup, in the target.
const LIVE_MARKUP = /<(?:script|iframe|svg|object|embed|style|div|input)\b|<[a-z][^>]*\son\w+\s*=|class="/i;

test('the Markdown copy is the note with its title on top', () => {
  assert.equal(noteMarkdown('Plan', 'Some **text**\n'), '# Plan\n\nSome **text**\n');
  assert.equal(noteMarkdown('Plan', '\n\n## Plan\nbody'), '## Plan\nbody\n');
  assert.equal(noteMarkdown('Plan', '# plan\n\nbody'), '# plan\n\nbody\n');
  assert.equal(noteMarkdown('', 'just text'), 'just text\n');
  assert.equal(noteMarkdown('Empty', ''), '# Empty\n');
  assert.equal(noteMarkdown('', ''), '');
});

test('a Markdown transfer carries only plain text, untouched', () => {
  const content = 'A [[Link|shown]] and ==mark== and $x$\n\n| a | b |\n| - | - |\n| 1 | =A3 |';
  assert.deepEqual(noteTransfer('T', content, 'markdown'), { 'text/plain': `# T\n\n${content}\n` });
});

test('rich text carries HTML and readable plain text', () => {
  const transfer = noteTransfer('Notes', 'Hello **world**', 'rich');
  assert.deepEqual(Object.keys(transfer).sort(), ['text/html', 'text/plain']);
  assert.match(transfer['text/html'], /^<h1>Notes<\/h1>\s*<p>Hello <strong>world<\/strong><\/p>$/);
  assert.equal(transfer['text/plain'], 'Notes\n\nHello world');
});

test('Quicknote syntax is written out as what it shows', () => {
  const md = 'See [[Projects/Roadmap|the roadmap]], [[Ideas]], [[Ideas#Later]], ==this== and $e^x$ (costs $5 and $10).';
  const html = noteHtml(md);
  assert.match(html, /See the roadmap, Ideas, Ideas › Later, <mark>this<\/mark> and <code>e\^x<\/code> \(costs \$5 and \$10\)\./);
  assert.equal(notePlainText(md), 'See the roadmap, Ideas, Ideas › Later, this and e^x (costs $5 and $10).');
});

test('wiki links inside code stay as written', () => {
  assert.match(noteHtml('`[[Not a link]]`'), /<code>\[\[Not a link\]\]<\/code>/);
  assert.equal(notePlainText('```\n[[x]]\n```'), '[[x]]');
});

test('table formulas become their values', () => {
  const md = '| Item | Qty | Price | Total |\n| -- | --: | --: | --: |\n| Coffee | 2 | 3.5 | =B2*C2 |\n| Sum | | | =SUM(D2:D2) |';
  const html = noteHtml(md);
  assert.match(html, /<td align="right">7<\/td>/);
  assert.doesNotMatch(html, /=B2/);
  assert.equal(notePlainText(md), [
    'Item     Qty   Price   Total',
    '──────   ───   ─────   ─────',
    'Coffee     2     3.5       7',
    'Sum                        7'
  ].join('\n'));
});

test('lists and tasks read as characters in plain text', () => {
  const md = '- [x] done\n- [ ] todo\n  - nested\n- plain\n\n1. one\n2. two';
  assert.equal(notePlainText(md), '☑ done\n☐ todo\n  • nested\n• plain\n\n1. one\n2. two');
  const html = noteHtml(md);
  assert.match(html, /<li>☑ done<\/li>/);
  assert.doesNotMatch(html, /<input/);
});

test('callouts, quotes, rules and math', () => {
  const md = '> [!warning] Careful\n> mind the gap\n\n---\n\n$$\na^2\n$$';
  assert.equal(notePlainText(md), '    Careful\n    mind the gap\n\n———\n\na^2');
  const html = noteHtml(md);
  assert.match(html, /<blockquote>\s*<p><strong>Careful<\/strong><br>mind the gap<\/p>/);
  assert.match(html, /<pre><code>a\^2<\/code><\/pre>/);
});

test('links keep their address in plain text; unsafe ones keep only their text', () => {
  assert.equal(notePlainText('[site](https://example.com) and [bad](javascript:alert(1)) and https://x.io'), 'site (https://example.com) and bad and https://x.io');
  const html = noteHtml('[bad](javascript:alert(1)) [ok](https://example.com)');
  assert.doesNotMatch(html, /javascript:/);
  assert.match(html, /<a href="https:\/\/example\.com">ok<\/a>/);
});

test('local images become their names; web images stay', () => {
  const md = '![shot.png](attachments/shot.png) ![web](https://example.com/a.png)';
  const html = noteHtml(md);
  assert.match(html, /shot\.png <img src="https:\/\/example\.com\/a\.png" alt="web">/);
  assert.doesNotMatch(html, /attachments\//);
  assert.equal(notePlainText(md), 'shot.png web');
});

test('no raw HTML or app markup reaches the rich copy', () => {
  const md = 'hi <img src=x onerror="alert(1)"> <div class="cm-x">x</div>\n\n<script>alert(1)</script>\n\n```js\nconst a = "<b>";\n```';
  const html = noteHtml(md);
  assert.equal(LIVE_MARKUP.test(html), false, html);
  assert.match(html, /<pre><code>const a = &quot;&lt;b&gt;&quot;;<\/code><\/pre>/);
});

test('Quicknote blocks', () => {
  const md = '```qn-spoiler The answer\n**42**\n```\n\n```qn-pie Budget\nRent: 50\nFood: 30\n```\n\n```qn-embed\nexample.com/page\n```\n\n```qn-graph\nsin(x)\n```';
  const html = noteHtml(md);
  assert.match(html, /<p><strong>The answer<\/strong><\/p>\s*<p><strong>42<\/strong><\/p>/);
  assert.match(html, /<p>Rent: 50<br>Food: 30<\/p>/);
  assert.match(html, /<a href="https:\/\/example\.com\/page">example\.com\/page<\/a>/);
  assert.match(html, /<p>y = sin\(x\)<\/p>/);
  assert.equal(notePlainText(md), 'The answer\n\n42\n\nBudget\nRent: 50\nFood: 30\n\nexample.com/page\n\ny = sin(x)');
});

test('entities read as characters in plain text', () => {
  assert.equal(notePlainText('R&amp;D & more &lt;tags&gt;'), 'R&D & more <tags>');
});
