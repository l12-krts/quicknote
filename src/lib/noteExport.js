// A whole note, as it leaves Quicknote by its copy and drag handles
// (ui/NoteHandles.jsx): as Markdown (the note's own text), or as rich text —
// HTML for mail, documents and forms, with a readable plain-text twin (no
// Markdown marks) for places like Notepad that only take text.
//
// The HTML goes through the same safe renderer as the editor's Markdown
// blocks (lib/safeMarkdown.js), so nothing in a note becomes live markup on
// the way out either, and it carries no app classes: only plain tags the
// target styles itself. Quicknote's own syntax ([[links]], ==highlights==,
// math, table formulas, callouts, ```qn-… blocks) is written out as what it
// shows. No Tauri or DOM imports, so Node can test it.
import { Marked } from 'marked';
import { escapeHtml, isSafeMarkdownHref, renderSafeMarkdown } from './safeMarkdown.js';
import { createTableEvaluator } from './tableFormula.js';
import { parseLinkInner } from './wikiLinks.js';

// What an in-app drop reads: the note's Markdown, whatever the drag carries
// for other apps (editor/interactions.js).
export const NOTE_DRAG_TYPE = 'application/x-quicknote-note';

// ---- The note as Markdown ---------------------------------------------------------

function firstHeadingText(markdown) {
  const line = String(markdown).split('\n').find((text) => text.trim());
  const heading = line?.match(/^\s{0,3}#{1,6}\s+(.*?)\s*#*\s*$/);
  return heading ? heading[1].trim() : null;
}

// The note with its title as a heading on top, unless it already starts with
// that heading. The metadata comment is never part of a note's content.
export function noteMarkdown(title, content) {
  const body = String(content ?? '').replace(/^\s*\n/, '').replace(/\s+$/, '');
  const name = String(title ?? '').trim();
  if (!name || firstHeadingText(body)?.toLowerCase() === name.toLowerCase()) return body ? `${body}\n` : '';
  return body ? `# ${name}\n\n${body}\n` : `# ${name}\n`;
}

// ---- Quicknote's own syntax -------------------------------------------------------

const INLINE_MATH = /^\$(?=[^\s$])((?:\\\$|[^$\n])+?)(?<=[^\s\\])\$(?![\w$])/;
const HIGHLIGHT = /^==(?=[^\s=])([^=\n]+?)(?<=[^\s=])==(?!=)/;
const WIKI_LINK = /^!?\[\[([^[\]\n]+?)\]\]/;
const MATH_BLOCK = /^ {0,3}\$\$[ \t]*\n([\s\S]*?)\n {0,3}\$\$[ \t]*(?:\n+|$)/;
const CALLOUT = /^\[!(\w+)\][+-]?[ \t]*/;

const EXTENSIONS = [
  {
    name: 'qnMathBlock',
    level: 'block',
    start: (src) => src.match(/^ {0,3}\$\$/m)?.index,
    tokenizer(src) {
      const match = MATH_BLOCK.exec(src);
      if (match) return { type: 'qnMathBlock', raw: match[0], text: match[1] };
      return undefined;
    },
    renderer: (token) => codeBlockHtml(token.text)
  },
  {
    name: 'qnWikiLink',
    level: 'inline',
    start: (src) => src.match(/!?\[\[/)?.index,
    tokenizer(src) {
      const match = WIKI_LINK.exec(src);
      if (!match) return undefined;
      // As the editor shows it: the shown text, else the note (› heading).
      const { target, subpath, alias } = parseLinkInner(match[1]);
      const heading = subpath.replace(/^[#^]+/, '');
      const text = alias || [target, heading].filter(Boolean).join(' › ') || match[1];
      return { type: 'qnWikiLink', raw: match[0], text };
    },
    renderer: (token) => escapeHtml(token.text)
  },
  {
    name: 'qnHighlight',
    level: 'inline',
    start: (src) => src.indexOf('=='),
    tokenizer(src) {
      const match = HIGHLIGHT.exec(src);
      if (!match) return undefined;
      return { type: 'qnHighlight', raw: match[0], text: match[1], tokens: this.lexer.inlineTokens(match[1]) };
    },
    renderer(token) {
      return `<mark>${this.parser.parseInline(token.tokens)}</mark>`;
    }
  },
  {
    name: 'qnMath',
    level: 'inline',
    start: (src) => src.indexOf('$'),
    tokenizer(src) {
      const match = INLINE_MATH.exec(src);
      if (match) return { type: 'qnMath', raw: match[0], text: match[1] };
      return undefined;
    },
    renderer: (token) => `<code>${escapeHtml(token.text)}</code>`
  }
];

// A table's formula cells (=SUM(B2:B4)) as the values the editor shows.
function computeTable(token) {
  const rows = [token.header, ...token.rows];
  const evaluator = createTableEvaluator(rows.map((row) => row.map((cell) => cell.text)));
  rows.forEach((row, r) => row.forEach((cell, c) => {
    if (!evaluator.isFormulaAt(r, c)) return;
    const text = evaluator.displayAt(r, c);
    cell.text = text;
    cell.tokens = [{ type: 'text', raw: text, text, escaped: false }];
  }));
}

// A callout (> [!note] Title) reads as its title, in bold.
function plainCallout(token) {
  const first = token.tokens?.[0];
  const lead = first?.type === 'paragraph' ? first.tokens?.[0] : null;
  if (lead?.type !== 'text' || !CALLOUT.test(lead.text)) return;
  const kind = lead.text.match(CALLOUT)[1];
  const rest = lead.text.replace(CALLOUT, '');
  const title = rest || kind.charAt(0).toUpperCase() + kind.slice(1);
  first.tokens.splice(0, 1, { type: 'strong', raw: title, text: title, tokens: [{ type: 'text', raw: title, text: title, escaped: false }] });
}

function walkTokens(token) {
  if (token.type === 'table') computeTable(token);
  if (token.type === 'blockquote') plainCallout(token);
}

// ---- Rich text: HTML --------------------------------------------------------------

function codeBlockHtml(code) {
  return `<pre><code>${escapeHtml(code.replace(/\n$/, ''))}</code></pre>\n`;
}

function linesHtml(lines) {
  return lines.length ? `<p>${lines.map(escapeHtml).join('<br>')}</p>\n` : '';
}

// Fenced code, and the ```qn-… blocks as what they stand for.
function blockHtml(code, info = '') {
  const [kind = '', ...rest] = info.trim().split(/\s+/);
  const title = rest.join(' ');
  const lines = code.split('\n').map((line) => line.trim()).filter(Boolean);
  switch (kind.toLowerCase()) {
    case 'qn-spoiler':
      return `<p><strong>${escapeHtml(title || 'Spoiler')}</strong></p>\n${renderNoteHtml(code)}`;
    case 'qn-embed': {
      const url = lines[0] || '';
      const href = /^https?:\/\//i.test(url) ? url : `https://${url}`;
      return url && isSafeMarkdownHref(href) ? `<p><a href="${escapeHtml(href)}">${escapeHtml(url)}</a></p>\n` : '';
    }
    case 'qn-pie':
      return (title ? `<p><strong>${escapeHtml(title)}</strong></p>\n` : '') + linesHtml(lines.join(',').split(',').map((part) => part.trim()).filter(Boolean));
    case 'qn-graph':
      return linesHtml(lines.map((expression) => `y = ${expression}`));
    default:
      return codeBlockHtml(code);
  }
}

const HTML_RENDERER = {
  checkbox: ({ checked }) => `${checked ? '☑' : '☐'} `
};

function renderNoteHtml(markdown) {
  return renderSafeMarkdown(markdown, { highlightCode: blockHtml, renderer: HTML_RENDERER, extensions: EXTENSIONS, walkTokens });
}

// The note as an HTML fragment.
export function noteHtml(markdown) {
  return renderNoteHtml(markdown).trim();
}

// ---- Rich text: readable plain text -----------------------------------------------

const lexer = new Marked({ gfm: true, breaks: true, extensions: EXTENSIONS, walkTokens });

function inlineText(tokens = []) {
  let out = '';
  for (const token of tokens) {
    switch (token.type) {
      case 'br':
        out += '\n';
        break;
      case 'link': {
        const text = inlineText(token.tokens);
        const href = String(token.href || '');
        const bare = href.replace(/^mailto:/i, '');
        const shown = !isSafeMarkdownHref(href) || href.startsWith('#') || text === href || text === bare;
        out += shown ? text : `${text} (${bare})`;
        break;
      }
      case 'image':
        out += token.text || '';
        break;
      case 'checkbox':
        break;
      case 'html':
      case 'codespan':
      case 'qnMath':
      case 'qnWikiLink':
        out += token.text;
        break;
      case 'escape':
        out += token.text;
        break;
      default:
        out += token.tokens ? inlineText(token.tokens) : decodeEntities(token.text ?? '');
    }
  }
  return out;
}

// marked keeps &amp; and friends in plain text tokens escaped.
function decodeEntities(text) {
  return String(text)
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, '&');
}

const indent = (text, prefix) => text.split('\n').map((line) => (line ? prefix + line : line)).join('\n');

function displayWidth(text) {
  return Array.from(text).length;
}

function tableText(token) {
  const rows = [token.header, ...token.rows].map((row) => row.map((cell) => inlineText(cell.tokens).replace(/\s*\n\s*/g, ' ')));
  const widths = token.header.map((_, c) => Math.max(...rows.map((row) => displayWidth(row[c] ?? ''))));
  const line = (row) => row.map((cell, c) => {
    const gap = ' '.repeat(Math.max(0, widths[c] - displayWidth(cell)));
    return token.align[c] === 'right' ? gap + cell : cell + gap;
  }).join('   ').trimEnd();
  return [line(rows[0]), widths.map((w) => '─'.repeat(w)).join('   '), ...rows.slice(1).map(line)].join('\n');
}

function listText(token) {
  const start = Number(token.start) || 1;
  return token.items.map((item, i) => {
    let marker = token.ordered ? `${start + i}.` : '•';
    if (item.task) marker = item.checked ? '☑' : '☐';
    const body = blocksText(item.tokens, !item.loose);
    const pad = ' '.repeat(marker.length + 1);
    return indent(body, pad).replace(new RegExp(`^${pad}`), `${marker} `);
  }).join(token.loose ? '\n\n' : '\n');
}

function blockText(token) {
  switch (token.type) {
    case 'space':
    case 'def':
    case 'checkbox':
      return null;
    case 'heading':
    case 'paragraph':
      return inlineText(token.tokens);
    case 'text':
      return token.tokens ? inlineText(token.tokens) : decodeEntities(token.text);
    case 'code':
      return codeText(token.text, token.lang || '');
    case 'qnMathBlock':
      return token.text;
    case 'table':
      return tableText(token);
    case 'hr':
      return '———';
    case 'blockquote':
      return indent(blocksText(token.tokens), '    ');
    case 'list':
      return listText(token);
    case 'html':
      return token.text.replace(/\n$/, '');
    default:
      return token.tokens ? blocksText(token.tokens) : token.text || null;
  }
}

function codeText(code, info) {
  const [kind = '', ...rest] = info.trim().split(/\s+/);
  const title = rest.join(' ');
  const lines = code.split('\n').map((line) => line.trim()).filter(Boolean);
  switch (kind.toLowerCase()) {
    case 'qn-spoiler':
      return [title || 'Spoiler', notePlainText(code)].filter(Boolean).join('\n\n');
    case 'qn-embed':
      return lines[0] || null;
    case 'qn-pie':
      return [title, ...lines.join(',').split(',').map((part) => part.trim()).filter(Boolean)].filter(Boolean).join('\n');
    case 'qn-graph':
      return lines.map((expression) => `y = ${expression}`).join('\n');
    default:
      return code.replace(/\n$/, '');
  }
}

// Blocks a blank line apart; a tight list item's a line apart.
function blocksText(tokens = [], tight = false) {
  return tokens.map(blockText).filter(Boolean).join(tight ? '\n' : '\n\n');
}

// The note as plain text that reads well where formatting can't go: bullets
// and checkboxes as characters, links with their address, tables lined up.
export function notePlainText(markdown) {
  const tokens = lexer.lexer(String(markdown ?? ''));
  lexer.walkTokens(tokens, walkTokens);
  return blocksText(tokens).replace(/\n{3,}/g, '\n\n').replace(/^\n+|\s+$/g, '');
}

// ---- What a copy or a drag carries ------------------------------------------------

// { 'text/plain': …, 'text/html'?: … } for the note in `format`
// ('markdown' or 'rich').
export function noteTransfer(title, content, format) {
  const markdown = noteMarkdown(title, content);
  if (format === 'markdown') return { 'text/plain': markdown };
  return { 'text/html': noteHtml(markdown), 'text/plain': notePlainText(markdown) };
}
