// Editing commands: inline formatting (bold, italic, …) that wraps or unwraps
// the selection, links, and inserting blocks (tables, code, math, …) on lines
// of their own. Used by the keymap, the selection toolbar, the `/` menu and
// the command palette.
import { EditorSelection } from '@codemirror/state';
import { indentLess, indentMore } from '@codemirror/commands';
import { serializeTable } from '../lib/markdownTable.js';
import { markdownDestination } from '../lib/noteFile.js';
import { tableControllerNear } from './table.js';

// Wrap each selection in `before`/`after`, or unwrap it when it already is.
export function toggleWrap(view, before, after = before) {
  const { state } = view;
  const changes = state.changeByRange((range) => {
    const text = state.sliceDoc(range.from, range.to);
    const outside = state.sliceDoc(range.from - before.length, range.from) === before
      && state.sliceDoc(range.to, range.to + after.length) === after;
    if (outside) {
      return {
        changes: [{ from: range.from - before.length, to: range.from }, { from: range.to, to: range.to + after.length }],
        range: EditorSelection.range(range.from - before.length, range.to - before.length)
      };
    }
    if (text.startsWith(before) && text.endsWith(after) && text.length >= before.length + after.length) {
      return {
        changes: { from: range.from, to: range.to, insert: text.slice(before.length, text.length - after.length) },
        range: EditorSelection.range(range.from, range.to - before.length - after.length)
      };
    }
    if (range.empty) {
      // Nothing selected: wrap the word at the caret, or open an empty pair.
      const word = state.wordAt(range.head);
      if (word && word.from < range.head && word.to > range.head) {
        return {
          changes: [{ from: word.from, insert: before }, { from: word.to, insert: after }],
          range: EditorSelection.cursor(range.head + before.length)
        };
      }
      return {
        changes: { from: range.from, insert: before + after },
        range: EditorSelection.cursor(range.from + before.length)
      };
    }
    return {
      changes: [{ from: range.from, insert: before }, { from: range.to, insert: after }],
      range: EditorSelection.range(range.from + before.length, range.to + before.length)
    };
  });
  view.dispatch(state.update(changes, { scrollIntoView: true, userEvent: 'input.format' }));
  view.focus();
  return true;
}

export const toggleBold = (view) => toggleWrap(view, '**');
export const toggleItalic = (view) => toggleWrap(view, '*');
export const toggleStrike = (view) => toggleWrap(view, '~~');
export const toggleCode = (view) => toggleWrap(view, '`');
export const toggleHighlight = (view) => toggleWrap(view, '==');

// Ctrl+K: [selection](url). A selected URL becomes the link's target.
export function insertLink(view) {
  const { state } = view;
  const range = state.selection.main;
  const text = state.sliceDoc(range.from, range.to);
  if (/^https?:\/\/\S+$/.test(text)) {
    view.dispatch({
      changes: { from: range.from, to: range.to, insert: `[](${text})` },
      selection: { anchor: range.from + 1 },
      userEvent: 'input.format'
    });
  } else {
    const insert = `[${text}]()`;
    view.dispatch({
      changes: { from: range.from, to: range.to, insert },
      selection: text ? { anchor: range.from + insert.length - 1 } : { anchor: range.from + 1 },
      userEvent: 'input.format'
    });
  }
  view.focus();
  return true;
}

export function insertWikiLink(view) {
  const range = view.state.selection.main;
  const text = view.state.sliceDoc(range.from, range.to);
  view.dispatch({
    changes: { from: range.from, to: range.to, insert: `[[${text}]]` },
    selection: { anchor: range.from + 2, head: range.from + 2 + text.length },
    userEvent: 'input.format'
  });
  view.focus();
  return true;
}

// The changes of a line prefix, with the caret after what was put in where it
// is (on an empty line, too).
function changePrefixes(view, changes) {
  const set = view.state.changes(changes);
  view.dispatch({ changes: set, selection: view.state.selection.map(set, 1), userEvent: 'input.format' });
  view.focus();
  return true;
}

// Set every selected line's heading level (0: plain text). The same level
// again turns it back into text.
export function setHeading(view, level) {
  const { state } = view;
  const lines = new Set();
  for (const range of state.selection.ranges) {
    for (let pos = range.from; pos <= range.to;) {
      const line = state.doc.lineAt(pos);
      lines.add(line.number);
      pos = line.to + 1;
    }
  }
  const changes = [];
  for (const n of lines) {
    const line = state.doc.line(n);
    const match = line.text.match(/^(#{1,6})\s+/);
    const current = match ? match[1].length : 0;
    const next = current === level ? 0 : level;
    const prefix = next ? `${'#'.repeat(next)} ` : '';
    changes.push({ from: line.from, to: line.from + (match ? match[0].length : 0), insert: prefix });
  }
  return changePrefixes(view, changes);
}

// Toggle a line prefix (`- `, `1. `, `- [ ] `, `> `) on every selected line.
export function toggleLinePrefix(view, kind) {
  const { state } = view;
  const prefixes = {
    bullet: { test: /^(\s*)[-*+]\s+(?!\[[ xX]\])/, make: () => '- ' },
    ordered: { test: /^(\s*)\d+[.)]\s+/, make: (i) => `${i + 1}. ` },
    task: { test: /^(\s*)[-*+]\s+\[[ xX]\]\s+/, make: () => '- [ ] ' },
    quote: { test: /^(\s*)>\s?/, make: () => '> ' }
  };
  const spec = prefixes[kind];
  const range = state.selection.main;
  const first = state.doc.lineAt(range.from).number;
  const last = state.doc.lineAt(range.to).number;
  const changes = [];
  let index = 0;
  for (let n = first; n <= last; n += 1) {
    const line = state.doc.line(n);
    const match = line.text.match(spec.test);
    if (match) {
      changes.push({ from: line.from + match[1].length, to: line.from + match[0].length });
    } else {
      const indent = line.text.match(/^\s*/)[0].length;
      // Replace another list prefix instead of stacking prefixes.
      const other = line.text.slice(indent).match(/^([-*+]\s+\[[ xX]\]\s+|[-*+]\s+|\d+[.)]\s+|>\s?)/);
      changes.push({ from: line.from + indent, to: line.from + indent + (other ? other[0].length : 0), insert: spec.make(index) });
      index += 1;
    }
  }
  return changePrefixes(view, changes);
}

// Toggle the task checkbox on the caret's line (or make it a task).
export function toggleTask(view) {
  const { state } = view;
  const line = state.doc.lineAt(state.selection.main.head);
  const match = line.text.match(/^(\s*[-*+]\s+\[)([ xX])\]/);
  if (!match) return toggleLinePrefix(view, 'task');
  const at = line.from + match[1].length;
  view.dispatch({ changes: { from: at, to: at + 1, insert: match[2] === ' ' ? 'x' : ' ' }, userEvent: 'input.toggle' });
  return true;
}

// Insert `text` as lines of its own at the caret: on the caret's line when
// it's empty, else on a new line after it. No blank lines are added around
// it: the editor reads a block that starts on the next line (lineBlocks.js).
// `caret`: offset inside `text` for the caret.
export function insertBlock(view, text, caret = text.length) {
  const { state } = view;
  const range = state.selection.main;
  const line = state.doc.lineAt(range.from);
  const lineEmpty = !line.text.trim();
  const from = lineEmpty ? line.from : line.to;
  const to = lineEmpty ? Math.max(range.to, line.to) : line.to;
  const before = lineEmpty ? '' : '\n';
  // At the end of the note, a line after the block to keep writing on.
  const after = to >= state.doc.length ? '\n' : '';
  const insert = before + text + after;
  view.dispatch({
    changes: { from, to, insert },
    selection: { anchor: Math.min(from + before.length + caret, view.state.doc.length + insert.length - (to - from)) },
    scrollIntoView: true,
    userEvent: 'input.block'
  });
  view.focus();
  return from + before.length;
}

// A new table: the caret goes into its first cell, with the text selected.
function insertTable(view) {
  const text = serializeTable({ rows: [['Column 1', 'Column 2', 'Column 3'], ['', '', ''], ['', '', '']] });
  const at = insertBlock(view, text, text.length + 1);
  requestAnimationFrame(() => {
    const controller = tableControllerNear(view, at);
    if (!controller) return;
    controller.enter(false);
    controller.input?.select();
  });
  return true;
}

export const BLOCKS = [
  { id: 'h1', label: 'Heading 1', keywords: 'title h1', hint: '#', run: (view) => setHeading(view, 1) },
  { id: 'h2', label: 'Heading 2', keywords: 'subtitle h2', hint: '##', run: (view) => setHeading(view, 2) },
  { id: 'h3', label: 'Heading 3', keywords: 'h3', hint: '###', run: (view) => setHeading(view, 3) },
  { id: 'bullet', label: 'Bulleted list', keywords: 'ul list bullet', hint: '-', run: (view) => toggleLinePrefix(view, 'bullet') },
  { id: 'ordered', label: 'Numbered list', keywords: 'ol ordered list number', hint: '1.', run: (view) => toggleLinePrefix(view, 'ordered') },
  { id: 'task', label: 'Task list', keywords: 'todo checklist checkbox', hint: '[ ]', run: (view) => toggleLinePrefix(view, 'task') },
  { id: 'quote', label: 'Quote', keywords: 'blockquote', hint: '>', run: (view) => toggleLinePrefix(view, 'quote') },
  { id: 'callout', label: 'Callout', keywords: 'note info warning tip admonition', hint: '[!]', run: (view) => insertBlock(view, '> [!note] Note\n> ', 17) },
  { id: 'code', label: 'Code block', keywords: 'snippet fence pre', hint: '```', run: (view) => insertBlock(view, '```\n\n```', 4) },
  { id: 'table', label: 'Table', keywords: 'grid spreadsheet formula', hint: '|', run: (view) => insertTable(view) },
  { id: 'math', label: 'Math block', keywords: 'latex tex equation formula katex', hint: '$$', run: (view) => insertBlock(view, '$$\n\n$$', 3) },
  { id: 'divider', label: 'Divider', keywords: 'separator rule hr line', hint: '---', run: (view) => insertBlock(view, '---', 4) },
  { id: 'link', label: 'Link', keywords: 'url href', hint: '[]()', run: (view) => insertLink(view) },
  { id: 'wikilink', label: 'Link to note', keywords: 'wiki note reference', hint: '[[ ]]', run: (view) => insertWikiLink(view) },
  { id: 'file', label: 'Image or file…', keywords: 'attach attachment upload picture image img photo video pdf document', hint: 'Attach', run: (view, ctx) => ctx.attachFiles?.(view) },
  { id: 'embed', label: 'Web page', keywords: 'iframe embed website', hint: 'qn-embed', run: (view) => insertBlock(view, '```qn-embed\nhttps://\n```', 20) },
  { id: 'pie', label: 'Pie chart', keywords: 'chart donut data', hint: 'qn-pie', run: (view) => insertBlock(view, '```qn-pie\nFirst: 50\nSecond: 30\nThird: 20\n```', 10) },
  { id: 'graph', label: 'Function graph', keywords: 'plot chart function curve', hint: 'qn-graph', run: (view) => insertBlock(view, '```qn-graph\nsin(x)\n```', 12) },
  { id: 'spoiler', label: 'Spoiler', keywords: 'collapse toggle details hidden', hint: 'qn-spoiler', run: (view) => insertBlock(view, '```qn-spoiler Spoiler\n\n```', 22) }
];

export function insertMarkdownLink(view, name, path) {
  const dest = markdownDestination(path);
  return `![${name.replace(/[[\]]/g, '')}](${dest})`;
}

export { indentLess, indentMore };
