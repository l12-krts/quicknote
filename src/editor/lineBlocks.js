// Markdown the way people type it in a notes app: a new kind of block starts
// on the next line, without the blank line CommonMark wants in between.
//
//   > quote           the quote is only its `>` lines; the next line is a
//   Plain text        new paragraph (no "lazy continuation")
//
//   | a | b |         a table ends at the first line without a pipe
//   | - | - |
//   Plain text
//
//   Plain text        `---` under text is a divider, never a heading
//   ---               (no setext headings; ATX `#` headings remain)
//
//   Plain text        any numbered item starts a list, not only `1.`
//   3. Item
//
// The file stays standard Markdown; other editors may join some of these
// lines, Quicknote shows them as written.

const hasPipe = (text) => /(^|[^\\])\|/.test(text);

function isTableLeaf(leaf) {
  // The GFM table parser keeps its parsed rows in `rows` (an array once the
  // delimiter line confirmed a table). Duck-typed: the class isn't exported.
  return leaf.parsers.some((parser) => Array.isArray(parser.rows));
}

export const lineBlocks = {
  remove: ['SetextHeading'],
  parseBlock: [
    {
      name: 'QnLineBlocks',
      endLeaf(cx, line, leaf) {
        // A line that isn't inside the quote or list the paragraph is in.
        if (line.depth < cx.depth) return true;
        const text = line.text.slice(line.pos);
        if (isTableLeaf(leaf) && !hasPipe(text)) return true;
        if (/^\d{1,9}[.)](\s|$)/.test(text)) return true;
        return false;
      }
    }
  ]
};
