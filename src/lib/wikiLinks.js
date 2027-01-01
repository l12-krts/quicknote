// [[Wiki links]] in note text: finding them (outside code), and rewriting them
// when the note they point at is renamed or moved. Pure, no Tauri or DOM
// imports, so Node can test it.

const LINK = /\[\[([^[\]\n]+?)\]\]/g;

// [from, to) ranges of fenced code blocks and inline code spans, where `[[`
// is just text.
export function codeRanges(text) {
  const source = String(text ?? '');
  const ranges = [];
  let fence = null; // { marker, start }
  let offset = 0;
  for (const line of source.split('\n')) {
    const end = offset + line.length;
    const opener = line.match(/^ {0,3}(`{3,}|~{3,})/);
    if (fence) {
      if (opener && opener[1][0] === fence.marker[0] && opener[1].length >= fence.marker.length && !line.slice(opener[0].length).trim()) {
        ranges.push([fence.start, end]);
        fence = null;
      }
    } else if (opener) {
      fence = { marker: opener[1], start: offset };
    } else {
      for (const span of line.matchAll(/(`+)[^`]*?\1/g)) {
        ranges.push([offset + span.index, offset + span.index + span[0].length]);
      }
    }
    offset = end + 1;
  }
  if (fence) ranges.push([fence.start, source.length]);
  return ranges;
}

function inRanges(ranges, pos) {
  return ranges.some(([from, to]) => pos >= from && pos < to);
}

// `Target#Heading|Shown text` → { ref, target, subpath, alias }. `ref` is all of
// it before the bar: a title can have a `#` in it, which only the notes tell.
export function parseLinkInner(inner) {
  const bar = inner.indexOf('|');
  const ref = bar === -1 ? inner : inner.slice(0, bar);
  const alias = bar === -1 ? '' : inner.slice(bar + 1);
  const hash = ref.search(/[#^]/);
  return {
    ref: ref.trim(),
    target: (hash === -1 ? ref : ref.slice(0, hash)).trim(),
    subpath: hash === -1 ? '' : ref.slice(hash),
    alias: alias.trim()
  };
}

// Every [[link]] outside code: [{ from, to, ref, target, subpath, alias, embed }].
export function extractLinks(text) {
  const source = String(text ?? '');
  if (!source.includes('[[')) return [];
  const ranges = codeRanges(source);
  const links = [];
  for (const match of source.matchAll(LINK)) {
    if (inRanges(ranges, match.index)) continue;
    const embed = match.index > 0 && source[match.index - 1] === '!';
    links.push({ from: match.index, to: match.index + match[0].length, embed, ...parseLinkInner(match[1]) });
  }
  return links;
}

// `text` with links pointed elsewhere: `mapTarget(target)` returns the new
// target for a link, or null to leave it (its #heading and |shown text are
// kept). `split(ref)` tells the target from the heading, as { target, subpath };
// without it the target ends at the first `#`. Unchanged text is returned as
// the same string.
export function retargetLinks(text, mapTarget, split = null) {
  const source = String(text ?? '');
  let out = '';
  let last = 0;
  for (const link of extractLinks(source)) {
    const { target, subpath } = split ? split(link.ref) : link;
    const next = target ? mapTarget(target) : null;
    if (next == null || next === target) continue;
    out += source.slice(last, link.from);
    out += `[[${next}${subpath}${link.alias ? `|${link.alias}` : ''}]]`;
    last = link.to;
  }
  return last === 0 ? source : out + source.slice(last);
}
