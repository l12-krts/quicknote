// Obsidian-style live preview. Inline Markdown keeps its markers in the note's
// text (`**bold**`, `_italic_`, `[[link]]`, `## heading`): the editor styles the text and
// only hides the markers while the caret is elsewhere. So a line's segments
// always add up to exactly its source text — nothing is added or dropped.

import { unescapeBlockContent } from './blockTokens.js';

// [[note link]] | [[note link|shown text]] | **bold** | __bold__ | *italic* |
// _italic_. A link's target can't be blank or hold `[`, `]` or `|`. Emphasis
// can't start or end with a space, and `_` / `__` don't work inside words
// (snake_case stays plain), as in CommonMark.
const INLINE_MARKDOWN = new RegExp([
  String.raw`\[\[(?![^\S\n]*[\]|])([^[\]|\n]+)(?:\|([^[\]\n]+))?\]\]`,
  String.raw`(\*\*)(?=\S)([^\n]*?\S)\*\*`,
  String.raw`(?<![\p{L}\p{N}_])(__)(?=\S)([^\n]*?\S)__(?![\p{L}\p{N}_])`,
  String.raw`(?<!\*)(\*)(?![\s*])([^*\n]*?[^\s*])\*(?!\*)`,
  String.raw`(?<![\p{L}\p{N}_])(_)(?![\s_])([^_\n]*?[^\s_])_(?![\p{L}\p{N}_])`
].join('|'), 'gu');

// `#`–`######` then at least one space or tab, at the start of a line.
const HEADING_PREFIX = /^#{1,6}[^\S\n]+/;

// The inline segments of text with no block tokens in it:
// { kind: 'text', text } | { kind: 'strong' | 'em', open, content, close }
// | { kind: 'link', open, content, close, target }. A link's markers are the
// same as bold's: `[[` / `]]`, or `[[target|` / `]]` when it shows other text.
export function inlineSegments(text) {
  const source = String(text || '');
  const segments = [];
  let cursor = 0;
  for (const match of source.matchAll(INLINE_MARKDOWN)) {
    if (match.index > cursor) segments.push({ kind: 'text', text: source.slice(cursor, match.index) });
    if (match[1] != null) {
      const target = match[1];
      segments.push(match[2] == null
        ? { kind: 'link', open: '[[', content: target, close: ']]', target }
        : { kind: 'link', open: `[[${target}|`, content: match[2], close: ']]', target });
    } else {
      const open = match[3] || match[5] || match[7] || match[9];
      const content = match[4] ?? match[6] ?? match[8] ?? match[10];
      segments.push({ kind: match[3] || match[5] ? 'strong' : 'em', open, content, close: open });
    }
    cursor = match.index + match[0].length;
  }
  if (cursor < source.length) segments.push({ kind: 'text', text: source.slice(cursor) });
  return segments;
}

// The segments of one line, block tokens included as
// { kind: 'chip', type, content, text }. `blockRegex` is the editor's block
// token regex (global).
export function lineSegments(text, blockRegex) {
  const source = String(text || '');
  const segments = [];
  let cursor = 0;
  for (const match of source.matchAll(blockRegex)) {
    if (match.index > cursor) segments.push(...inlineSegments(source.slice(cursor, match.index)));
    segments.push({ kind: 'chip', type: match[1], content: unescapeBlockContent(match[2]), text: match[0] });
    cursor = match.index + match[0].length;
  }
  if (cursor < source.length) segments.push(...inlineSegments(source.slice(cursor)));
  return segments;
}

// The source text a segment stands for.
export function segmentSource(segment) {
  if (segment.kind === 'text' || segment.kind === 'chip') return segment.text;
  return `${segment.open}${segment.content}${segment.close}`;
}

// The note a `[[…]]` in `text` points to (its first link), or '' — how the
// editor reads a link it shows, whose text may have been edited since.
export function linkTargetIn(text) {
  return inlineSegments(text).find((segment) => segment.kind === 'link')?.target || '';
}

// The `## ` a heading line starts with ('' for any other line).
export function headingPrefix(line) {
  const match = HEADING_PREFIX.exec(String(line || ''));
  return match ? match[0] : '';
}

// A comparable description of segments — the editor builds the same from a
// line's DOM to tell whether the line has to be rendered again.
export function segmentSignature(segments) {
  return segments.map((segment) => {
    if (segment.kind === 'text') return `t:${segment.text}`;
    if (segment.kind === 'chip') return 'c';
    return `${segment.kind}:${segment.open}|${segment.content}|${segment.close}`;
  }).join('\u0000');
}
