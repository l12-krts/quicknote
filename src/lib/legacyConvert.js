// Notes written before 3.1 kept blocks as inline tokens: `table+block{…}`,
// with escaped line breaks. This turns them into plain Markdown, so a note
// reads well in any editor:
//
//   code        ```lang fences            math       $$ … $$
//   table       GFM pipe table            checklist  - [ ] items
//   image/video/file/doc  ![name](path)   link       [text](url) / <url>
//   separator   ---                       md         its Markdown as is
//   pie / graph / embed / spoiler  ```qn-pie / ```qn-graph / ```qn-embed /
//                                  ```qn-spoiler Title  fences
//
// Pure, no Tauri or DOM imports, so Node can test it.
import { BLOCK_TOKEN_REGEX, unescapeBlockContent } from './blockTokens.js';
import { parsePieItems } from './charts.js';
import { parseTableData } from './tableData.js';
import { markdownDestination } from './noteFile.js';
import { serializeTable } from './markdownTable.js';

const CANONICAL = {
  latex: 'math',
  img: 'image',
  document: 'doc',
  spoler: 'spoiler',
  markdown: 'md',
  sep: 'separator',
  seperator: 'separator'
};

export function hasLegacyBlocks(content) {
  BLOCK_TOKEN_REGEX.lastIndex = 0;
  const found = BLOCK_TOKEN_REGEX.test(String(content ?? ''));
  BLOCK_TOKEN_REGEX.lastIndex = 0;
  return found;
}

function parseJson(text) {
  try {
    const value = JSON.parse(text);
    return value && typeof value === 'object' ? value : null;
  } catch {
    return null;
  }
}

// The vault-relative path of an attachment a block points at, as stored
// (`vault/notes/<folder>/<title>.assets/<file>`), or ''.
function blockAssetPath(content) {
  const data = parseJson(content);
  return data && typeof data.relativePath === 'string' ? data.relativePath : '';
}

// Every attachment the note's blocks refer to (stored relative paths).
export function legacyAssetPaths(content) {
  const paths = new Set();
  for (const match of String(content ?? '').matchAll(BLOCK_TOKEN_REGEX)) {
    const path = blockAssetPath(unescapeBlockContent(match[2]));
    if (path) paths.add(path);
  }
  return [...paths];
}

// The old notes folder prefix of a stored asset path: `vault/notes/x` → `x`.
export function legacyAssetRelative(relativePath) {
  return String(relativePath ?? '').replace(/\\/g, '/').replace(/^vault\/notes\//, '');
}

// A fence long enough that nothing inside can close it.
function fenceFor(text) {
  const longest = Math.max(2, ...Array.from(String(text).matchAll(/`+/g), (m) => m[0].length));
  return '`'.repeat(longest + 1);
}

function fenced(info, body) {
  const text = String(body ?? '').replace(/\n+$/, '');
  const fence = fenceFor(text);
  return `${fence}${info}\n${text}\n${fence}`;
}

function parseCodeBlock(content) {
  const match = String(content ?? '').match(/^```([^\n`]*)\n([\s\S]*?)\n?```\s*$/);
  return match ? { lang: match[1].trim(), code: match[2] } : { lang: '', code: String(content ?? '') };
}

function parseSpoiler(content) {
  const data = parseJson(content);
  if (data && ('title' in data || 'body' in data)) {
    return { title: String(data.title ?? ''), body: String(data.body ?? '') };
  }
  const raw = String(content ?? '');
  const newline = raw.indexOf('\n');
  return newline === -1 ? { title: raw, body: '' } : { title: raw.slice(0, newline), body: raw.slice(newline + 1) };
}

function checklistLines(content) {
  const lines = String(content ?? '').split('\n').map((line) => line.trim()).filter(Boolean);
  return (lines.length ? lines : ['']).map((line) => {
    const match = line.match(/^[-*]\s*\[( |x|X)\]\s*(.*)$/);
    return match ? `- [${match[1] === ' ' ? ' ' : 'x'}] ${match[2]}`.trimEnd() : `- [ ] ${line}`.trimEnd();
  }).join('\n');
}

// Text for an alt / link label: no brackets or line breaks.
function label(text) {
  return String(text ?? '').replace(/[[\]\n]/g, ' ').replace(/\s+/g, ' ').trim();
}

function fileName(path) {
  return String(path ?? '').split(/[\\/]/).pop() || '';
}

// An attachment / media block: `![name](path)`.
function mediaMarkdown(content, mapAsset) {
  const data = parseJson(content);
  let src;
  let name;
  if (data) {
    const mapped = data.relativePath ? mapAsset(data.relativePath) : null;
    src = mapped || String(data.src ?? '').trim();
    name = data.title || fileName(mapped || src);
  } else {
    src = String(content ?? '').trim();
    name = '';
  }
  if (!src) return '';
  // An absolute local path that is not in the vault keeps working as a link.
  return `![${label(name.replace(/^\d{13}-/, ''))}](${markdownDestination(src)})`;
}

function linkMarkdown(content) {
  const value = String(content ?? '').trim();
  if (!value) return '';
  if (/^https?:\/\/\S+$/i.test(value)) return `<${value}>`;
  return `[${label(value)}](${markdownDestination(value)})`;
}

// The Markdown for one block, and whether it is a block of its own (on its own
// lines) rather than inline text.
function blockMarkdown(type, content, mapAsset) {
  switch (type) {
    case 'code': {
      const { lang, code } = parseCodeBlock(content);
      return { text: fenced(lang, code), block: true };
    }
    case 'math':
      return { text: `$$\n${String(content ?? '').trim()}\n$$`, block: true };
    case 'graph':
      return { text: fenced('qn-graph', String(content ?? '').trim()), block: true };
    case 'pie': {
      const items = parsePieItems(content).map((item) => `${item.label || 'Slice'}: ${item.amount || 0}`);
      return { text: fenced('qn-pie', items.join('\n')), block: true };
    }
    case 'table':
      return { text: serializeTable({ rows: parseTableData(content).rows }), block: true };
    case 'checklist':
      return { text: checklistLines(content), block: true };
    case 'spoiler': {
      const { title, body } = parseSpoiler(content);
      return { text: fenced(`qn-spoiler${title.trim() ? ` ${label(title)}` : ''}`, body), block: true };
    }
    case 'embed':
      return { text: fenced('qn-embed', String(content ?? '').trim()), block: true };
    case 'separator':
      return { text: '---', block: true };
    case 'md':
      return { text: String(content ?? '').trim(), block: true };
    case 'link':
      return { text: linkMarkdown(content), block: false };
    case 'image':
    case 'video':
    case 'file':
    case 'doc':
      return { text: mediaMarkdown(content, mapAsset), block: true };
    default:
      return { text: String(content ?? ''), block: false };
  }
}

// `content` with every block token as Markdown. `mapAsset(storedPath)` gives
// the vault path an attachment now has (or null to keep its old `src`).
export function convertLegacyContent(content, { mapAsset = () => null } = {}) {
  const source = String(content ?? '');
  let out = '';
  let last = 0;
  for (const match of source.matchAll(BLOCK_TOKEN_REGEX)) {
    const type = CANONICAL[match[1]] || match[1];
    const { text, block } = blockMarkdown(type, unescapeBlockContent(match[2]), mapAsset);
    let before = source.slice(last, match.index);
    last = match.index + match[0].length;

    if (!block) {
      out += before + text;
      continue;
    }
    // A block starts and ends its own paragraph: a blank line on each side,
    // unless it is the start / end of the note or a line already is blank.
    out += before;
    const trailing = out.match(/\n*$/)[0].length;
    if (out.trim()) out = out.replace(/[ \t]+$/, '') + '\n'.repeat(Math.max(0, 2 - trailing));
    out += text;
    const rest = source.slice(last);
    const leading = rest.match(/^[ \t]*\n*/)[0];
    const newlines = (leading.match(/\n/g) || []).length;
    if (rest.slice(leading.length)) {
      out += '\n'.repeat(Math.max(2, newlines));
      last += leading.length;
    }
  }
  return out + source.slice(last);
}

// Before 3.1 a note's title was its first line, unless renamed by hand; in
// 3.1 the file name is the title, shown above the text. A 3.0 header (it has
// a `title` key, which 3.1 never writes) whose first line repeats the title
// has that line dropped, with the blank lines after it, so the title does
// not show twice.
export function dropDerivedTitle(meta, content, fileTitle) {
  const text = String(content ?? '');
  if (!meta || typeof meta.title !== 'string' || meta.manuallyRenamed) return text;
  const match = /^[ \t]*\n*([^\n]*)(\n|$)/.exec(text);
  if (!match) return text;
  const line = match[1].replace(/^#{1,6}\s+/, '').trim();
  if (!line) return text;
  const same = (title) => typeof title === 'string' && title.trim() !== '' && title.trim().toLowerCase() === line.toLowerCase();
  if (!same(meta.title) && !same(fileTitle)) return text;
  return text.slice(match[0].length).replace(/^\s*\n/, '');
}
