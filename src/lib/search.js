// Searching notes and commands: fuzzy matching of short names (titles, command
// labels) with the matched characters for highlighting, and full-text search
// of note bodies with a snippet around the first hit. Pure, no Tauri or DOM
// imports, so Node can test it.

// Fuzzy match `query` in `text` (all query characters, in order). Returns
// { score, indices } (higher is better) or null. Word starts, consecutive
// runs and early matches score higher; an exact prefix wins outright.
export function fuzzyMatch(query, text) {
  const q = String(query ?? '').toLowerCase().replace(/\s+/g, ' ').trim();
  const t = String(text ?? '');
  const lower = t.toLowerCase();
  if (!q) return { score: 0, indices: [] };

  const substring = lower.indexOf(q);
  if (substring !== -1) {
    const indices = Array.from({ length: q.length }, (_, i) => substring + i);
    const atWord = substring === 0 || /[\s\-_/.]/.test(t[substring - 1]);
    return { score: 1000 - substring * 2 + (atWord ? 300 : 0) + (substring === 0 ? 400 : 0) - t.length * 0.1, indices };
  }

  const indices = [];
  let score = 0;
  let from = 0;
  let previous = -2;
  for (const char of q) {
    if (char === ' ') continue;
    const at = lower.indexOf(char, from);
    if (at === -1) return null;
    const wordStart = at === 0 || /[\s\-_/.]/.test(t[at - 1]) || (t[at] !== lower[at] && t[at - 1] === lower[at - 1]);
    score += 10 + (at === previous + 1 ? 15 : 0) + (wordStart ? 20 : 0) - Math.min(at - from, 10);
    indices.push(at);
    previous = at;
    from = at + 1;
  }
  return { score: score - t.length * 0.1, indices };
}

// Whether a fuzzy match's letters come in runs that each begin a word
// ("gview" in "Graph view"), rather than scattered through words ("road" in
// "Reload notes from disk").
export function isWordAnchored(text, indices) {
  const t = String(text ?? '');
  const lower = t.toLowerCase();
  const wordStart = (at) => at === 0 || /[\s\-_/.]/.test(t[at - 1]) || (t[at] !== lower[at] && t[at - 1] === lower[at - 1]);
  const separator = (at) => /[\s\-_/.]/.test(t[at]);
  return indices.every((at, i) => (i > 0 && indices[i - 1] === at - 1) || wordStart(at) || separator(at));
}

// Text with markup removed, for snippets.
export function plainText(content) {
  return String(content ?? '')
    .replace(/^<!--[\s\S]*?-->\n?/, '')
    .replace(/```[^\n]*\n([\s\S]*?)```/g, '$1')
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[\[([^\]|]+)\|([^\]]+)\]\]/g, '$2')
    .replace(/\[\[([^\]]+)\]\]/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/^\s{0,3}(#{1,6}\s+|>\s?|[-*+]\s+\[[ xX]\]\s+|[-*+]\s+|\d+[.)]\s+)/gm, '')
    .replace(/(\*\*|__|~~|==|`)/g, '')
    .replace(/^\|?[\s:|-]+\|?$/gm, '')
    .replace(/\|/g, ' ')
    .replace(/\$\$/g, '');
}

export function countWords(content) {
  const plain = plainText(content);
  const words = plain.match(/[\p{L}\p{N}][\p{L}\p{N}'’_-]*/gu);
  return { words: words ? words.length : 0, chars: plain.replace(/\s/g, '').length };
}

// A short excerpt of `text` around its first match of all `terms`, as
// { text, ranges } (ranges are [from, to) inside text), or null.
export function snippetFor(text, terms, radius = 60) {
  const lower = text.toLowerCase();
  const first = Math.min(...terms.map((term) => lower.indexOf(term)).filter((at) => at !== -1));
  if (!Number.isFinite(first)) return null;
  let start = Math.max(0, first - radius);
  let end = Math.min(text.length, first + radius * 2);
  if (start > 0) {
    const space = text.indexOf(' ', start);
    if (space !== -1 && space < first) start = space + 1;
  }
  const slice = text.slice(start, end).replace(/\s+/g, ' ');
  const prefix = start > 0 ? '…' : '';
  const suffix = end < text.length ? '…' : '';
  const shown = prefix + slice.trim() + suffix;
  const ranges = [];
  const shownLower = shown.toLowerCase();
  for (const term of terms) {
    let at = shownLower.indexOf(term);
    while (at !== -1 && term) {
      ranges.push([at, at + term.length]);
      at = shownLower.indexOf(term, at + term.length);
    }
  }
  ranges.sort((a, b) => a[0] - b[0]);
  return { text: shown, ranges };
}

const plainCache = new WeakMap();
function plainOf(note) {
  let cached = plainCache.get(note);
  if (!cached) {
    cached = plainText(note.content);
    plainCache.set(note, cached);
  }
  return cached;
}

// Notes matching `query`: by title (fuzzy) or body (every word present),
// best first. [{ note, score, titleIndices, snippet }]
export function searchNotes(notes, query, { limit = 50 } = {}) {
  const q = String(query ?? '').trim();
  if (!q) return [];
  const terms = q.toLowerCase().split(/\s+/).filter(Boolean);
  const results = [];
  for (const note of notes) {
    const title = fuzzyMatch(q, note.title);
    const pathMatch = title ? null : fuzzyMatch(q, note.folder ? `${note.folder}/${note.title}` : note.title);
    const body = plainOf(note);
    const lowerBody = body.toLowerCase();
    const inBody = terms.every((term) => lowerBody.includes(term));
    if (!title && !pathMatch && !inBody) continue;
    let score = title ? title.score + 500 : pathMatch ? pathMatch.score : 0;
    if (inBody) score += 100;
    results.push({
      note,
      score,
      titleIndices: title?.indices || [],
      snippet: inBody ? snippetFor(body, terms) : null
    });
  }
  results.sort((a, b) => b.score - a.score || (b.note.mtime || 0) - (a.note.mtime || 0));
  return results.slice(0, limit);
}
