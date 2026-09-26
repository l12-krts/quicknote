// Markdown for :md and :spoiler block bodies, which the editor renders with
// innerHTML. The webview can call the app's IPC commands, so nothing written in
// a note may turn into live HTML: raw HTML (block or inline) is shown as the
// text it is, and a link keeps its target only for web, mail and in-page
// addresses (never javascript:, file:, data:, …). No Tauri or DOM imports, so
// Node can test it.
import { marked } from 'marked';

const SAFE_HREF = /^(?:https?:|mailto:|#)/i;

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

// `highlightCode(code, lang)` renders fenced code (the editor passes Shiki's
// highlighter); without it, marked's own escaped <pre><code> is used.
export function renderSafeMarkdown(markdownText, { highlightCode } = {}) {
  const renderer = new marked.Renderer();
  const renderLink = renderer.link;

  renderer.html = ({ text }) => escapeHtml(text);
  // A link to anything else keeps only its text.
  renderer.link = function link(token) {
    return isSafeMarkdownHref(token.href) ? renderLink.call(this, token) : this.parser.parseInline(token.tokens);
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

  return marked.parse(String(markdownText ?? ''), { gfm: true, breaks: true, renderer });
}
