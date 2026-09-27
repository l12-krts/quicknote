import { test } from 'node:test';
import assert from 'node:assert/strict';
import { escapeHtml, isSafeMarkdownHref, isSafeMarkdownImageSrc, renderSafeMarkdown } from '../src/lib/safeMarkdown.js';

// A real (unescaped) tag that could run script once it reaches innerHTML.
const LIVE_MARKUP = /<(?:img|script|iframe|svg|object|embed|style|details|div)\b|<[a-z][^>]*\son\w+\s*=|<a\s[^>]*href="(?!https?:|mailto:|#)/i;

test('raw inline HTML is shown as text', () => {
  const html = renderSafeMarkdown('hi <img src=x onerror="alert(1)"> there');
  assert.equal(LIVE_MARKUP.test(html), false, html);
  assert.ok(html.includes('&lt;img src=x onerror=&quot;alert(1)&quot;&gt;'), html);
});

test('raw HTML blocks are shown as text', () => {
  const html = renderSafeMarkdown('<div onclick="x()">\n<script>alert(1)</script>\n</div>\n\nafter');
  assert.equal(LIVE_MARKUP.test(html), false, html);
  assert.ok(html.includes('&lt;script&gt;alert(1)&lt;/script&gt;'), html);
  assert.ok(html.includes('<p>after</p>'), html);
});

test('links keep web, mail and in-page targets', () => {
  assert.match(renderSafeMarkdown('[site](https://example.com/a?b=1)'), /<a href="https:\/\/example\.com\/a\?b=1">site<\/a>/);
  assert.match(renderSafeMarkdown('[old](http://example.com)'), /<a href="http:\/\/example\.com">old<\/a>/);
  assert.match(renderSafeMarkdown('[me](mailto:me@example.com)'), /<a href="mailto:me@example\.com">me<\/a>/);
  assert.match(renderSafeMarkdown('[top](#top)'), /<a href="#top">top<\/a>/);
  assert.match(renderSafeMarkdown('see https://example.com'), /<a href="https:\/\/example\.com">/);
});

test('javascript:, data:, file: and relative links keep only their text', () => {
  for (const href of ['javascript:alert(1)', 'JavaScript:alert(1)', 'data:text/html,hi', 'file:///C:/x.bat', 'notes/other.md', 'vbscript:x']) {
    const html = renderSafeMarkdown(`[click **me**](${href})`);
    assert.equal(html.includes('<a'), false, `${href}: ${html}`);
    assert.ok(html.includes('click <strong>me</strong>'), `${href}: ${html}`);
  }
});

test('images load from the web or data:image only, never the asset protocol', () => {
  assert.match(renderSafeMarkdown('![cat](https://example.com/cat.png "Cat")'), /<img src="https:\/\/example\.com\/cat\.png" alt="cat" title="Cat">/);
  assert.match(renderSafeMarkdown('![dot](data:image/png;base64,AAAA)'), /<img src="data:image\/png;base64,AAAA" alt="dot">/);
  const unc = encodeURIComponent('\\\\host\\share\\x.png');
  for (const src of [
    `http://asset.localhost/${unc}`,
    `https://asset.localhost/${unc}`,
    `HTTP://Asset.Localhost/${unc}`,
    `asset://localhost/${unc}`,
    'file://host/share/x.png',
    '//asset.localhost/x.png',
    'x.png',
    'javascript:alert(1)',
    'data:text/html,hi'
  ]) {
    const html = renderSafeMarkdown(`![a *cat*](${src})`);
    assert.equal(html.includes('<img'), false, `${src}: ${html}`);
    assert.ok(html.includes('a cat'), `${src}: ${html}`);
  }
});

test('an image address is escaped, so an entity cannot turn it into an asset URL', () => {
  const html = renderSafeMarkdown('![x](http://asset&#46;localhost/%5C%5Chost%5Cshare%5Cx.png)');
  assert.equal(/asset\.localhost/i.test(html), false, html);
  const quoted = renderSafeMarkdown('![x" onerror="alert(1)](https://x.io/a.png)');
  assert.ok(quoted.includes('alt="x&quot; onerror=&quot;alert(1)"'), quoted);
});

test('ordinary Markdown still renders', () => {
  const html = renderSafeMarkdown('# Title\n\n- **bold** and _em_\n- `a < b`');
  assert.ok(html.includes('<h1>Title</h1>'), html);
  assert.ok(html.includes('<strong>bold</strong>'), html);
  assert.ok(html.includes('<code>a &lt; b</code>'), html);
});

test('fenced code goes through the given highlighter', () => {
  const calls = [];
  const html = renderSafeMarkdown('```js\nlet a = 1;\n```', {
    highlightCode: (code, lang) => {
      calls.push([code, lang]);
      return '<pre class="shiki">ok</pre>';
    }
  });
  assert.deepEqual(calls, [['let a = 1;', 'js']]);
  assert.ok(html.includes('<pre class="shiki">ok</pre>'));
  assert.ok(renderSafeMarkdown('```\n<b>x</b>\n```').includes('&lt;b&gt;x&lt;/b&gt;'));
});

test('isSafeMarkdownHref and escapeHtml', () => {
  assert.equal(isSafeMarkdownHref('https://x'), true);
  assert.equal(isSafeMarkdownHref('#a'), true);
  assert.equal(isSafeMarkdownHref(' javascript:x'), false);
  assert.equal(isSafeMarkdownHref(null), false);
  assert.equal(isSafeMarkdownImageSrc(' https://x.io/a.png'), true);
  assert.equal(isSafeMarkdownImageSrc('http://asset.localhost/x'), false);
  assert.equal(isSafeMarkdownImageSrc(null), false);
  assert.equal(escapeHtml(`<a href="x">'&'</a>`), '&lt;a href=&quot;x&quot;&gt;&#39;&amp;&#39;&lt;/a&gt;');
});
