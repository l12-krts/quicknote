// Line diffs and three-way merges, for sync: two devices changed the same
// note since they last agreed on it (the base). Changes to different lines
// merge; changes to the same lines that differ are a conflict, shown between
// markers. Pure, no DOM, so Node can test it.
//
//   merge3(base, ours, theirs) → { clean, text, conflicts, regions }
//
// Lines keep their line breaks ("a\n"), so a missing final newline is a
// change like any other. CRLF files are merged as LF and written back in the
// line ending `ours` uses.

export const MARKERS = { ours: '<<<<<<< This device', sep: '=======', theirs: '>>>>>>> Other device' };

// Past this many differences a diff stops looking for the shortest edit and
// calls the rest one change: still correct, just coarser (more conflicts).
const MAX_EDIT_DISTANCE = 2000;

export function splitLines(text) {
  const value = String(text ?? '');
  if (!value) return [];
  const lines = value.match(/[^\n]*\n|[^\n]+$/g);
  return lines || [];
}

// Myers' O(ND) diff over arrays of line ids. Returns the changed regions,
// in order: [{ aStart, aEnd, bStart, bEnd }] (a[aStart..aEnd) became
// b[bStart..bEnd)).
function diffIds(a, b) {
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start += 1;
  let endA = a.length;
  let endB = b.length;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
    endA -= 1;
    endB -= 1;
  }
  const n = endA - start;
  const m = endB - start;
  if (n === 0 && m === 0) return [];
  if (n === 0 || m === 0) return [{ aStart: start, aEnd: endA, bStart: start, bEnd: endB }];

  const max = n + m;
  const offset = max + 1;
  const v = new Int32Array(2 * max + 3);
  const trace = [];
  let found = -1;
  const limit = Math.min(max, MAX_EDIT_DISTANCE);
  for (let d = 0; d <= limit; d += 1) {
    trace.push(v.slice(offset - d - 1, offset + d + 2));
    for (let k = -d; k <= d; k += 2) {
      let x = k === -d || (k !== d && v[offset + k - 1] < v[offset + k + 1]) ? v[offset + k + 1] : v[offset + k - 1] + 1;
      let y = x - k;
      while (x < n && y < m && a[start + x] === b[start + y]) {
        x += 1;
        y += 1;
      }
      v[offset + k] = x;
      if (x >= n && y >= m) {
        found = d;
        break;
      }
    }
    if (found !== -1) break;
  }
  if (found === -1) return [{ aStart: start, aEnd: endA, bStart: start, bEnd: endB }];

  // Walk back through the trace collecting the matched diagonals.
  const matches = [];
  let x = n;
  let y = m;
  for (let d = found; d >= 0; d -= 1) {
    const saved = trace[d];
    const at = (k) => saved[k + d + 1];
    const k = x - y;
    const prevK = k === -d || (k !== d && at(k - 1) < at(k + 1)) ? k + 1 : k - 1;
    const prevX = d === 0 ? 0 : at(prevK);
    const prevY = d === 0 ? 0 : prevX - prevK;
    while (x > prevX && y > prevY) {
      matches.push([x - 1, y - 1]);
      x -= 1;
      y -= 1;
    }
    x = prevX;
    y = prevY;
  }
  matches.reverse();

  const hunks = [];
  let ai = 0;
  let bi = 0;
  for (const [ma, mb] of matches) {
    if (ma > ai || mb > bi) hunks.push({ aStart: start + ai, aEnd: start + ma, bStart: start + bi, bEnd: start + mb });
    ai = ma + 1;
    bi = mb + 1;
  }
  if (ai < n || bi < m) hunks.push({ aStart: start + ai, aEnd: start + n, bStart: start + bi, bEnd: start + m });
  return hunks;
}

function interner() {
  const ids = new Map();
  return (lines) => lines.map((line) => {
    let id = ids.get(line);
    if (id === undefined) {
      id = ids.size;
      ids.set(line, id);
    }
    return id;
  });
}

// The changed regions between two arrays of lines.
export function diffLines(a, b) {
  const intern = interner();
  return diffIds(intern(a), intern(b));
}

// A side-by-side view of two texts for display: [{ kind: 'same'|'changed', a: [lines], b: [lines] }].
export function diffBlocks(aText, bText) {
  const a = splitLines(aText);
  const b = splitLines(bText);
  const blocks = [];
  let ai = 0;
  for (const hunk of diffLines(a, b)) {
    if (hunk.aStart > ai) blocks.push({ kind: 'same', a: a.slice(ai, hunk.aStart), b: a.slice(ai, hunk.aStart) });
    blocks.push({ kind: 'changed', a: a.slice(hunk.aStart, hunk.aEnd), b: b.slice(hunk.bStart, hunk.bEnd) });
    ai = hunk.aEnd;
  }
  if (ai < a.length) blocks.push({ kind: 'same', a: a.slice(ai), b: a.slice(ai) });
  return blocks;
}

// Do two changes of the base (from different sides) touch the same lines?
// Overlapping ranges do, and so do two insertions at the same place (their
// order would be a guess). An insertion right before or after a changed
// range doesn't.
function clash(x, y) {
  if (x.aStart < y.aEnd && y.aStart < x.aEnd) return true;
  return x.aStart === x.aEnd && y.aStart === y.aEnd && x.aStart === y.aStart;
}

function sideText(lines, base, hunks, from, to) {
  const out = [];
  let at = from;
  for (const hunk of hunks) {
    out.push(...base.slice(at, hunk.aStart), ...lines.slice(hunk.bStart, hunk.bEnd));
    at = hunk.aEnd;
  }
  out.push(...base.slice(at, to));
  return out;
}

const sameLines = (a, b) => a.length === b.length && a.every((line, i) => line === b[i]);

const withBreak = (lines) => {
  if (!lines.length) return lines;
  const last = lines[lines.length - 1];
  return last.endsWith('\n') ? lines : [...lines.slice(0, -1), `${last}\n`];
};

function mergeLines(base, ours, theirs) {
  const intern = interner();
  const baseIds = intern(base);
  const tagged = [
    ...diffIds(baseIds, intern(ours)).map((hunk) => ({ ...hunk, side: 'ours' })),
    ...diffIds(baseIds, intern(theirs)).map((hunk) => ({ ...hunk, side: 'theirs' }))
  ].sort((x, y) => x.aStart - y.aStart || x.aEnd - y.aEnd || (x.side === 'ours' ? -1 : 1));

  // Changes that clash (directly or through one another) form one group.
  const groups = [];
  for (const hunk of tagged) {
    const group = groups[groups.length - 1];
    if (group && group.hunks.some((other) => other.side !== hunk.side && clash(other, hunk))) {
      group.hunks.push(hunk);
      group.end = Math.max(group.end, hunk.aEnd);
    } else if (group && hunk.aStart < group.end) {
      // Inside the group's span without clashing (same side as all it overlaps).
      group.hunks.push(hunk);
      group.end = Math.max(group.end, hunk.aEnd);
    } else {
      groups.push({ start: hunk.aStart, end: hunk.aEnd, hunks: [hunk] });
    }
  }

  const regions = [];
  const out = [];
  let conflicts = 0;
  let at = 0;
  const keep = (lines) => {
    if (!lines.length) return;
    regions.push({ kind: 'same', lines });
    out.push(...lines);
  };
  for (const group of groups) {
    keep(base.slice(at, group.start));
    const mine = group.hunks.filter((hunk) => hunk.side === 'ours');
    const yours = group.hunks.filter((hunk) => hunk.side === 'theirs');
    const baseLines = base.slice(group.start, group.end);
    const oursLines = sideText(ours, base, mine, group.start, group.end);
    const theirsLines = sideText(theirs, base, yours, group.start, group.end);
    if (!yours.length || sameLines(oursLines, theirsLines)) {
      regions.push({ kind: yours.length ? 'both' : 'ours', base: baseLines, lines: oursLines });
      out.push(...oursLines);
    } else if (!mine.length) {
      regions.push({ kind: 'theirs', base: baseLines, lines: theirsLines });
      out.push(...theirsLines);
    } else {
      // Lines both sides agree on at the edges stay outside the markers.
      let head = 0;
      while (head < oursLines.length && head < theirsLines.length && oursLines[head] === theirsLines[head]) head += 1;
      let tail = 0;
      while (
        tail < oursLines.length - head && tail < theirsLines.length - head
        && oursLines[oursLines.length - 1 - tail] === theirsLines[theirsLines.length - 1 - tail]
      ) tail += 1;
      keep(oursLines.slice(0, head));
      const o = oursLines.slice(head, oursLines.length - tail);
      const t = theirsLines.slice(head, theirsLines.length - tail);
      regions.push({ kind: 'conflict', base: baseLines, ours: o, theirs: t });
      out.push(`${MARKERS.ours}\n`, ...withBreak(o), `${MARKERS.sep}\n`, ...withBreak(t), `${MARKERS.theirs}\n`);
      conflicts += 1;
      keep(oursLines.slice(oursLines.length - tail));
    }
    at = group.end;
  }
  keep(base.slice(at));
  return { clean: conflicts === 0, conflicts, text: out.join(''), regions };
}

const usesCrlf = (text) => {
  const crlf = (text.match(/\r\n/g) || []).length;
  return crlf > 0 && crlf >= (text.match(/\n/g) || []).length - crlf;
};

export function merge3(base, ours, theirs) {
  const o = String(ours ?? '');
  const t = String(theirs ?? '');
  const b = String(base ?? '');
  if (o === t) return { clean: true, conflicts: 0, text: o, regions: [{ kind: 'same', lines: splitLines(o) }] };
  const lf = (text) => text.replace(/\r\n/g, '\n');
  const result = mergeLines(splitLines(lf(b)), splitLines(lf(o)), splitLines(lf(t)));
  if (usesCrlf(o) || (!o && usesCrlf(t))) result.text = result.text.replace(/\n/g, '\r\n');
  return result;
}

// ---- Settling what a line merge can't ------------------------------------------------

// Words, single spaces and signs. Scripts written without spaces go by
// character: a sentence there would otherwise be one word.
const UNSPACED = '\\p{Script=Han}\\p{Script=Hiragana}\\p{Script=Katakana}\\p{Script=Thai}\\p{Script=Lao}\\p{Script=Khmer}\\p{Script=Myanmar}';
const TOKEN = new RegExp(`[${UNSPACED}]\\p{M}*|(?:(?![${UNSPACED}])[\\p{L}\\p{M}\\p{N}_])+|[^]`, 'gu');
const IS_WORD = /[\p{L}\p{N}]/u;
const MAX_WORD_MERGE = 20000;

// How much of the base's words a side's edit left alone, 0 to 1.
function keptWords(base, side) {
  const intern = interner();
  const isWord = base.map((token) => IS_WORD.test(token));
  const total = isWord.filter(Boolean).length;
  if (!total) return 0;
  let gone = 0;
  for (const hunk of diffIds(intern(base), intern(side))) for (let i = hunk.aStart; i < hunk.aEnd; i += 1) if (isWord[i]) gone += 1;
  return 1 - gone / total;
}

// Two edits of the same lines that touch different words of them: both
// applied. null when they touch the same words, or when a side rewrote most
// of the text (matching what little is left would shuffle two sentences).
function mergeWords(base, ours, theirs) {
  const texts = [base, ours, theirs].map((lines) => lines.join(''));
  if (texts.some((text) => !text.trim() || text.length > MAX_WORD_MERGE)) return null;
  const [b, o, t] = texts.map((text) => text.match(TOKEN) || []);
  if (keptWords(b, o) < 0.5 || keptWords(b, t) < 0.5) return null;
  const result = mergeLines(b, o, t);
  return result.clean ? result.text : null;
}

const LIST_MARK = /^\s*(?:[-*+]|\d+[.)])?\s*(?:\[[ xX]\]\s*)?/;

// Both sides added lines at the same place (two devices appending to a list
// or a log): both stay, the other side's first since it was there first.
// null when one looks like an unfinished copy of the other.
function keepBothAdded(ours, theirs) {
  const o = (ours[0] || '').replace(LIST_MARK, '').trim();
  const t = (theirs[0] || '').replace(LIST_MARK, '').trim();
  if (o && t && (o.startsWith(t) || t.startsWith(o))) return null;
  return [...withBreak(theirs), ...withBreak(ours)].join('');
}

// merge3, going further before it calls something a conflict: edits to
// different words of the same lines are both applied, and lines both sides
// added at the same place are both kept. A text without a final newline
// merges as if it had one. When a real conflict is left, the result is
// merge3's own.
export function mergeText(base, ours, theirs) {
  const plain = merge3(base, ours, theirs);
  const b = String(base ?? '');
  const o = String(ours ?? '');
  const t = String(theirs ?? '');
  if (plain.clean || !b || !o || !t) return plain;
  const ends = [b, o, t].map((text) => text.endsWith('\n'));
  const lf = (text, ended) => text.replace(/\r\n/g, '\n') + (ended ? '' : '\n');
  const lines = mergeLines(splitLines(lf(b, ends[0])), splitLines(lf(o, ends[1])), splitLines(lf(t, ends[2])));
  let text = '';
  for (const region of lines.regions) {
    if (region.kind !== 'conflict') {
      text += region.lines.join('');
      continue;
    }
    const settled = region.base.length ? mergeWords(region.base, region.ours, region.theirs) : keepBothAdded(region.ours, region.theirs);
    if (settled === null) return plain;
    text += settled;
  }
  // The final newline comes from the side that changed it.
  if (!(ends[1] !== ends[0] ? ends[1] : ends[2])) text = text.replace(/\n$/, '');
  if (usesCrlf(o)) text = text.replace(/\n/g, '\r\n');
  return { clean: true, conflicts: 0, text, regions: lines.regions };
}

// Does a text still contain conflict markers (an "edit merged" left half done)?
export function hasConflictMarkers(text) {
  const lines = String(text ?? '').split(/\r?\n/);
  return lines.some((line) => line.startsWith('<<<<<<< ')) && lines.includes(MARKERS.sep) && lines.some((line) => line.startsWith('>>>>>>> '));
}

// The smallest single edit that turns `a` into `b`: { from, to, insert }
// (what lies before and after it is the same in both). For an editor, so a
// change made elsewhere doesn't move the caret when it's outside the edit.
export function textChange(a, b) {
  let from = 0;
  const max = Math.min(a.length, b.length);
  while (from < max && a.charCodeAt(from) === b.charCodeAt(from)) from += 1;
  let endA = a.length;
  let endB = b.length;
  while (endA > from && endB > from && a.charCodeAt(endA - 1) === b.charCodeAt(endB - 1)) {
    endA -= 1;
    endB -= 1;
  }
  // Never split a surrogate pair.
  if (from > 0 && /[\uD800-\uDBFF]/.test(a[from - 1] || '')) from -= 1;
  if (endA < a.length && /[\uDC00-\uDFFF]/.test(a[endA] || '')) {
    endA += 1;
    endB += 1;
  }
  return { from, to: endA, insert: b.slice(from, endB) };
}

// `a` → `b` as separate small edits, in order, each like textChange's, so an
// editor's caret between two of them stays with its text.
export function textChanges(a, b) {
  const from = splitLines(a);
  const to = splitLines(b);
  const changes = [];
  let line = 0;
  let at = 0;
  for (const hunk of diffLines(from, to)) {
    while (line < hunk.aStart) at += from[line++].length;
    const old = from.slice(hunk.aStart, hunk.aEnd).join('');
    const change = textChange(old, to.slice(hunk.bStart, hunk.bEnd).join(''));
    changes.push({ from: at + change.from, to: at + change.to, insert: change.insert });
  }
  return changes;
}
