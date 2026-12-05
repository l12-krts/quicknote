// `:name` symbol tags: typing one and then Space turns it into the symbol
// (`:rightarrow` + Space gives `→ `). They are not in the block menu.
// Pure, so Node can test it.

export const SYMBOLS = Object.freeze({
  uparrow: '↑',
  downarrow: '↓',
  leftarrow: '←',
  rightarrow: '→',
  leftrightarrow: '↔',
  implies: '⇒',
  check: '✓',
  cross: '✗',
  deg: '°',
  pm: '±',
  times: '×',
  div: '÷',
  neq: '≠',
  leq: '≤',
  geq: '≥',
  approx: '≈',
  inf: '∞',
  copy: '©',
  reg: '®',
  tm: '™',
  ellipsis: '…',
  mdash: '—',
  ndash: '–',
  bullet: '•',
  section: '§'
});

// A tag at the very end of `before` (the text before the caret on its line):
// `:name`, at the start of the line or after a character that isn't part of
// a word (so `http://host:check` or `a:b` stay as they are).
const TAG_AT_END = /(?:^|[^\p{L}\p{N}_:])(:([a-z]+))$/u;

// { from, name, symbol } with `from` the tag's offset in `before`, or null.
export function symbolTagBefore(before) {
  const match = TAG_AT_END.exec(String(before ?? ''));
  if (!match) return null;
  const name = match[2];
  if (!Object.prototype.hasOwnProperty.call(SYMBOLS, name)) return null;
  return { from: before.length - match[1].length, name, symbol: SYMBOLS[name] };
}
