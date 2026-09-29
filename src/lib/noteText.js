// Pure text helpers for note titles and menu previews. No Tauri or DOM imports,
// so Node can test them.
import { BLOCK_TOKEN_REGEX } from './blockTokens.js';

const UNTITLED = 'Untitled Note';

const PREVIEW_TYPE_ALIASES = {
  img: 'image',
  document: 'doc',
  latex: 'math',
  spoler: 'spoiler',
  markdown: 'md',
  seperator: 'separator',
  sep: 'separator'
};

// Slice by code points so a cut never leaves half of a surrogate pair (an emoji).
function sliceChars(text, maxLength) {
  return Array.from(text).slice(0, maxLength).join('');
}

function stripEmphasis(text) {
  return text
    // [[note link]] → its title, [[note link|shown text]] → the shown text.
    .replace(/\[\[[^[\]|\n]+\|([^[\]\n]+)\]\]/g, '$1')
    .replace(/\[\[([^[\]|\n]+)\]\]/g, '$1')
    .replace(/\*\*(\S(?:.*?\S)?)\*\*/g, '$1')
    .replace(/(^|[^\p{L}\p{N}_])__(\S(?:.*?\S)?)__(?![\p{L}\p{N}_])/gu, '$1$2')
    .replace(/\*(\S(?:.*?\S)?)\*/g, '$1')
    // Underscores only count at word edges, so snake_case_names survive.
    .replace(/(^|[^\p{L}\p{N}_])_(\S(?:.*?\S)?)_(?![\p{L}\p{N}_])/gu, '$1$2');
}

// One line of note content as plain text: no block tokens, HTML tags, heading /
// list / quote / checklist markers or emphasis wrappers.
export function cleanLine(line) {
  const text = String(line || '')
    .replace(BLOCK_TOKEN_REGEX, ' ')
    .replace(/<[^>]*>/g, '')
    .trim()
    .replace(/^#{1,6}(?:\s+|$)/, '')
    .replace(/^(?:[-*+]\s+|\d+\.\s+|>\s?)/, '')
    .replace(/^\[[ xX]\]\s+/, '');
  return stripEmphasis(text).replace(/\s+/g, ' ').trim();
}

export function deriveNoteTitle(content) {
  for (const line of String(content || '').split('\n')) {
    const cleaned = cleanLine(line);
    if (cleaned) return sliceChars(cleaned, 100).trim();
  }
  return UNTITLED;
}

// The text after the title line, blocks shown as [type], joined with ' · '.
// Reads lines only until the preview is past `maxLength`, so a long note is not
// read to its end (the result is the same as building the whole preview).
export function notePreviewText(content, maxLength = 90) {
  const text = String(content || '');
  const parts = [];
  let length = 0; // code points so far, separators included
  let seenTitle = false;

  for (let start = 0; start <= text.length && length <= maxLength;) {
    const newline = text.indexOf('\n', start);
    const end = newline === -1 ? text.length : newline;
    const line = text.slice(start, end);
    start = end + 1;

    if (!seenTitle) {
      seenTitle = Boolean(cleanLine(line));
      continue;
    }
    const cleaned = cleanLine(line.replace(BLOCK_TOKEN_REGEX, (_, type) => ` [${PREVIEW_TYPE_ALIASES[type] || type}] `));
    if (!cleaned) continue;
    length += (parts.length > 0 ? 3 : 0) + Array.from(cleaned).length;
    parts.push(cleaned);
  }

  const preview = parts.join(' · ');
  const chars = Array.from(preview);
  if (chars.length <= maxLength) return preview;
  return `${chars.slice(0, Math.max(0, maxLength - 1)).join('').trimEnd()}…`;
}
