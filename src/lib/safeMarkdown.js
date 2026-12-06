// Markdown for :md and :spoiler block bodies, which the editor renders with
// innerHTML. The webview can call the app's IPC commands, so nothing written in
// a note may turn into live HTML: raw HTML (block or inline) is shown as the
// text it is, and a link keeps its target only for web, mail and in-page
// addresses (never javascript:, file:, data:, …); an image loads only from the
// web or a data:image URL. No Tauri or DOM imports, so Node can test it.
import { Marked, marked } from 'marked';
import { assetProtocolPath } from './assetPaths.js';

const SAFE_HREF = /^(?:https?:|mailto:|#)/i;
const SAFE_IMAGE_SRC = /^(?:https?:\/\/|data:image\/)/i;

export function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function isSafeMarkdownHref(href) {
  return SAFE_HREF.test(String(href ?? ''));
}

// Where a Markdown image may load from: the web or a data:image URL, never the
// app's asset protocol (http://asset.localhost/…, asset://…) — asking it about
// a UNC path already makes Windows contact that host (see lib/assetPaths.js),
// so merely showing the note would leak.
export function isSafeMarkdownImageSrc(src) {
  const value = String(src ?? '').trim();
  return SAFE_IMAGE_SRC.test(value) && assetProtocolPath(value) === null;
}

// `highlightCode(code, lang)` renders fenced code (the editor passes Shiki's
// highlighter); without it, marked's own escaped <pre><code> is used.
// `renderer` overrides other renderer methods (never raw HTML, links or
// images, which stay safe), and `extensions` / `walkTokens` are marked's own,
// for extra syntax (lib/noteExport.js).
export function renderSafeMarkdown(markdownText, { highlightCode, renderer: overrides = {}, extensions, walkTokens } = {}) {
  const renderer = new marked.Renderer();
  for (const [name, render] of Object.entries(overrides)) renderer[name] = render;
  const renderLink = renderer.link;

  renderer.html = ({ text }) => escapeHtml(text);
  // A link to anything else keeps only its text.
  renderer.link = function link(token) {
    return isSafeMarkdownHref(token.href) ? renderLink.call(this, token) : this.parser.parseInline(token.tokens);
  };
  // Any other image keeps only its alt text. The tag is built here with every
  // attribute escaped, so an entity (&#46;) can't change the address after the
  // check.
  renderer.image = function image({ href, title, text, tokens }) {
    const alt = tokens ? this.parser.parseInline(tokens, this.parser.textRenderer) : text;
    if (!isSafeMarkdownImageSrc(href)) return escapeHtml(alt);
    const titleAttribute = title ? ` title="${escapeHtml(title)}"` : '';
    return `<img src="${escapeHtml(href)}" alt="${escapeHtml(alt)}"${titleAttribute}>`;
  };

  if (highlightCode) {
    renderer.code = (...args) => {
      let code = '';
      let lang = '';

      const [first, second] = args;
      if (first && typeof first === 'object') {
        code = first.text || '';
        lang = first.lang || '';
      } else {
        code = first || '';
        lang = second || '';
      }

      return highlightCode(code, lang || undefined);
    };
  }

  const parser = extensions || walkTokens ? new Marked({ extensions, walkTokens }) : marked;
  return parser.parse(String(markdownText ?? ''), { gfm: true, breaks: true, renderer });
}
