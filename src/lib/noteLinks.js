// [[note links]]: which note a link points to, what the `[[` suggestions offer,
// and the note a link to a missing note creates. Pure, no Tauri or DOM imports,
// so Node can test it.

const UNTITLED = 'Untitled Note';

// A link target's comparable form: `folder/title`, `\` as `/`, every part
// trimmed, lowercase (titles match case-insensitively, like the vault's paths).
function linkKey(value) {
  return String(value || '')
    .replace(/\\/g, '/')
    .split('/')
    .map((part) => part.trim())
    .filter(Boolean)
    .join('/')
    .toLowerCase();
}

// `Title#Heading` / `Title^block` name a place inside a note: the note is the
// part before.
function withoutSubpath(target) {
  return String(target || '').split(/[#^]/)[0];
}

function notePath(note) {
  const title = String(note?.title || '').trim();
  return note?.folder ? `${note.folder}/${title}` : title;
}

// A lookup of `notes` by link target, built once per notes list: target -> the
// note, or null. A full `folder/title` (or the note file's path) wins over a
// bare title; among notes sharing a title, the first in `notes`.
//
// Its `split(ref)` also tells where in the reference the note's name ends:
// { note, target, subpath }. The longest name that is a note's wins, so a title
// with a `#` in it matches, with or without a heading after it.
export function createLinkResolver(notes) {
  const byPath = new Map();
  const byTitle = new Map();
  (notes || []).forEach((note) => {
    if (!note || note.scratch) return;
    const add = (map, key) => {
      if (key && !map.has(key)) map.set(key, note);
    };
    add(byPath, linkKey(notePath(note)));
    add(byPath, linkKey(String(note.path || '').replace(/\.md$/i, '')));
    add(byTitle, linkKey(note.title));
  });

  const split = (value) => {
    const ref = String(value || '');
    for (let end = ref.length; end > 0; end = Math.max(ref.lastIndexOf('#', end - 1), ref.lastIndexOf('^', end - 1))) {
      const key = linkKey(ref.slice(0, end));
      const note = key && (byPath.get(key) || byTitle.get(key));
      if (note) return { note, target: ref.slice(0, end).trim(), subpath: ref.slice(end) };
    }
    const target = withoutSubpath(ref);
    return { note: null, target: target.trim(), subpath: ref.slice(target.length) };
  };
  const resolve = (target) => split(target).note;
  resolve.split = split;
  return resolve;
}

export function findLinkedNote(notes, target) {
  return createLinkResolver(notes)(target);
}

// What to write between the brackets for `note`: its title, or `folder/title`
// when another note has the same title. '' when it can't be a link target (no
// title, or a `[`, `]`, `|` or line break in it).
export function linkTextFor(note, notes = []) {
  const title = String(note?.title || '').trim();
  if (!title || /[[\]|\n]/.test(title)) return '';
  const key = linkKey(title);
  const shared = (notes || []).some((other) => other && other !== note && other.id !== note.id
    && !other.scratch && linkKey(other.title) === key);
  return linkText(note, title, shared);
}

function linkText(note, title, shared) {
  const text = shared && note.folder ? `${note.folder}/${title}` : title;
  return /[[\]|\n]/.test(text) ? '' : text;
}

// The `[[` suggestions for `query` (what's typed after the brackets): notes whose
// title starts with it first, then a word in the title, then anywhere in
// `folder/title`; in `notes` order within each (the caller passes the most
// recent first). The open note, scratch notes and untitled notes are left out.
// [{ id, title, folder, link }] — `link` is what goes between the brackets.
export function noteLinkSuggestions(notes, query, { excludeId = null, limit = 8 } = {}) {
  const needle = linkKey(query);
  const ranked = [];
  // How many notes have each title, counted once (linkTextFor would go
  // through all the notes for every one of them).
  const titles = new Map();
  for (const note of notes || []) {
    if (!note || note.scratch) continue;
    const key = linkKey(note.title);
    titles.set(key, (titles.get(key) || 0) + 1);
  }
  (notes || []).forEach((note, index) => {
    if (!note || note.id === excludeId || note.scratch) return;
    const title = String(note.title || '').trim();
    if (!title || title === UNTITLED) return;
    if (/[[\]|\n]/.test(title)) return;
    const titleKey = linkKey(title);
    const link = linkText(note, title, titles.get(titleKey) > 1);
    if (!link) return;
    const pathKey = linkKey(notePath(note));
    let rank;
    if (!needle) rank = 3;
    else if (titleKey === needle || pathKey === needle) rank = 0;
    else if (titleKey.startsWith(needle) || pathKey.startsWith(needle)) rank = 1;
    else if (titleKey.split(/[\s\-_.,:;/]+/).some((word) => word.startsWith(needle))) rank = 2;
    else if (pathKey.includes(needle)) rank = 3;
    else return;
    ranked.push({ rank, index, item: { id: note.id, title, folder: String(note.folder || ''), link } });
  });

  return ranked
    .sort((a, b) => a.rank - b.rank || a.index - b.index)
    .slice(0, limit)
    .map(({ item }) => item);
}

// The note a link to a missing note creates: titled (and filed) after the
// target, `#heading` dropped (and `.` / `..` folders). `manuallyRenamed`, so
// typing in it doesn't retitle it away from what the link says. Null for a
// blank target.
export function noteFromLinkTarget(target, { id, now = new Date().toISOString() } = {}) {
  const parts = String(withoutSubpath(target) || '')
    .replace(/\\/g, '/')
    .split('/')
    .map((part) => part.trim())
    .filter((part) => part && part !== '.' && part !== '..');
  const title = parts.pop();
  if (!title) return null;
  return {
    id,
    title,
    folder: parts.join('/'),
    content: '',
    manuallyRenamed: true,
    createdAt: now,
    updatedAt: now
  };
}
