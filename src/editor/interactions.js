// How the editor responds to the mouse and clipboard: following links,
// pasting and dropping files (they become attachments) and URLs (media links
// become embeds), the formatting toolbar over a mouse selection, and the
// keyboard shortcuts on top of CodeMirror's.
import { StateEffect, StateField, EditorState, Prec } from '@codemirror/state';
import { isolateHistory } from '@codemirror/commands';
import { EditorView, keymap, showTooltip, ViewPlugin } from '@codemirror/view';
import { completionStatus } from '@codemirror/autocomplete';
import { syntaxTree } from '@codemirror/language';
import { contextOf, noteOf } from './context.js';
import { ICONS } from './icons.js';
import { livePreviewField } from './livePreview.js';
import { tableControllerNear } from './table.js';
import {
  insertBlock,
  insertLink,
  insertWikiLink,
  setHeading,
  toggleBold,
  toggleCode,
  toggleHighlight,
  toggleItalic,
  toggleStrike,
  toggleTask,
  indentLess,
  indentMore
} from './commands.js';
import { classifyUrl, MAX_ASSET_BYTES } from '../lib/contentConvert.js';
import { NOTE_DRAG_TYPE } from '../lib/noteExport.js';
import { markdownDestination } from '../lib/noteFile.js';
import { symbolTagBefore } from '../lib/symbols.js';
import { taskPrefixToDelete } from '../lib/taskLine.js';
import { keyLabel, matches, SHORTCUTS } from '../lib/shortcuts.js';

// ---- Links ---------------------------------------------------------------------

// Whether the span around `pos` is being edited: it shows its syntax and the
// caret is inside it (not just touching its edge, as right after typing
// `[[Note]]`). Then a click edits instead of following.
function spanEdited(view, pos) {
  const { groups } = view.state.field(livePreviewField);
  const { ranges } = view.state.selection;
  return groups.some((group) => group.shown && pos >= group.from && pos <= group.to
    && ranges.some((range) => range.to > group.from && range.from < group.to));
}

export const linkClicks = EditorView.domEventHandlers({
  mousedown(event, view) {
    const ctx = contextOf(view);
    // Middle-click (or Ctrl/⌘+Shift+click) opens a note link in a new tab.
    const wikiTarget = event.target.closest?.('.cm-wikilink');
    if (wikiTarget && (event.button === 1 || (event.button === 0 && (event.ctrlKey || event.metaKey) && event.shiftKey))) {
      event.preventDefault();
      ctx.openLink?.(wikiTarget.dataset.target, { newTab: true });
      return true;
    }
    if (event.button !== 0) return false;
    const wiki = wikiTarget;
    const link = event.target.closest?.('.cm-link');
    const tag = event.target.closest?.('.cm-tag');
    const node = wiki || link || tag;
    if (!node) return false;
    const mod = event.ctrlKey || event.metaKey;
    let pos;
    try {
      pos = view.posAtDOM(node);
    } catch {
      return false;
    }
    if (!mod && view.hasFocus && spanEdited(view, pos)) return false;
    event.preventDefault();
    // A link to a note that doesn't exist yet creates it (openLink does).
    if (wiki) ctx.openLink?.(wiki.dataset.target);
    else if (link) ctx.openUrl?.(link.dataset.href);
    else if (tag) ctx.searchFor?.(tag.dataset.tag);
    return true;
  }
});

// The link at the caret, for Ctrl+Enter.
function linkAt(state, pos) {
  const line = state.doc.lineAt(pos);
  const offset = pos - line.from;
  for (const match of line.text.matchAll(/\[\[([^[\]\n]+?)\]\]/g)) {
    if (offset >= match.index && offset <= match.index + match[0].length) {
      return { wiki: match[1].split('|')[0].trim() };
    }
  }
  for (const match of line.text.matchAll(/\[[^\]\n]*\]\(([^)\s]+)[^)]*\)|<(https?:[^>\s]+)>|(https?:\/\/[^\s)>]+)/g)) {
    if (offset >= match.index && offset <= match.index + match[0].length) {
      return { url: match[1] || match[2] || match[3] };
    }
  }
  return null;
}

function followLinkOrToggleTask(view) {
  const link = linkAt(view.state, view.state.selection.main.head);
  const ctx = contextOf(view);
  if (link?.wiki) {
    ctx.openLink?.(link.wiki);
    return true;
  }
  if (link?.url) {
    if (/^https?:/i.test(link.url)) ctx.openUrl?.(link.url);
    else ctx.openFile?.(ctx.resolveFile?.(link.url));
    return true;
  }
  return toggleTask(view);
}

// ---- Paste & drop ----------------------------------------------------------------

let uploadCounter = 0;

// Attach `files` at `pos`: each becomes `![name](attachments/…)` on its own
// line. A placeholder holds its place while the file is written.
export async function attachFiles(view, files, pos = view.state.selection.main.head) {
  const ctx = contextOf(view);
  const list = [...files];
  if (!list.length) return;
  const noteId = view.state.facet(noteOf);
  const items = list.map((file) => {
    uploadCounter += 1;
    const name = file.name || 'pasted-image.png';
    return { file, name, token: `![Uploading ${name.replace(/[[\]]/g, '')}…](#qn-upload-${uploadCounter})` };
  });
  view.dispatch({ selection: { anchor: Math.min(pos, view.state.doc.length) } });
  insertBlock(view, items.map((item) => item.token).join('\n'));

  for (const item of items) {
    let replacement = '';
    try {
      if (item.file.size > MAX_ASSET_BYTES) {
        ctx.notify?.(`“${item.name}” is over 100 MB and wasn't attached`, 'error');
      } else {
        const bytes = new Uint8Array(await item.file.arrayBuffer());
        const path = await ctx.saveAttachment(item.name, bytes);
        replacement = `![${item.name.replace(/[[\]]/g, '')}](${markdownDestination(path)})`;
      }
    } catch (error) {
      ctx.notify?.(`Couldn't attach “${item.name}”: ${error?.message || error}`, 'error');
    }
    // The editor may be gone by now, or show another note: then the link goes
    // into the note itself.
    if (view.dom.isConnected && view.state.facet(noteOf) === noteId) {
      const changes = uploadChange(view.state.doc.toString(), item.token, replacement);
      if (changes) view.dispatch({ changes, userEvent: 'input.paste' });
    } else {
      ctx.changeNote?.(noteId, (text) => {
        const change = uploadChange(text, item.token, replacement);
        return change ? text.slice(0, change.from) + change.insert + text.slice(change.to) : text;
      });
    }
  }
}

// What puts `link` where the placeholder `token` is in `text` ('' takes its line
// out too); null when someone deleted it.
function uploadChange(text, token, link) {
  let from = text.indexOf(token);
  if (from === -1) return null;
  let to = from + token.length;
  if (!link) {
    if (text[to] === '\n') to += 1;
    else if (from > 0 && text[from - 1] === '\n') from -= 1;
  }
  return { from, to, insert: link };
}

function insertUrl(view, url, kind) {
  const range = view.state.selection.main;
  const selected = view.state.sliceDoc(range.from, range.to);
  if (selected && !/\n/.test(selected)) {
    view.dispatch({ changes: { from: range.from, to: range.to, insert: `[${selected}](${url})` }, userEvent: 'input.paste' });
    return true;
  }
  if (kind === 'link') return false;
  insertBlock(view, `![](${url})`);
  return true;
}

// A whole note dragged out by its handle (ui/NoteHandles.jsx). Dropped into
// another note it adds its Markdown, whatever the drag carries for other
// apps; its own note doesn't take it.
let noteDragSource = null;

export function setNoteDragSource(view) {
  noteDragSource = view;
}

function isNoteDrag(event) {
  return [...(event.dataTransfer?.types || [])].includes(NOTE_DRAG_TYPE);
}

export const pasteAndDrop = EditorView.domEventHandlers({
  paste(event, view) {
    const ctx = contextOf(view);
    const data = event.clipboardData;
    if (!data) return false;
    const files = [...(data.files || [])];
    if (files.length && ctx.settings?.().convertPaste !== false) {
      event.preventDefault();
      attachFiles(view, files);
      return true;
    }
    if (ctx.settings?.().convertPaste === false) return false;
    const text = data.getData('text/plain');
    const url = classifyUrl(text);
    if (url) {
      if (insertUrl(view, url.value, url.type)) {
        event.preventDefault();
        return true;
      }
    }
    return false;
  },
  dragover(event, view) {
    if (isNoteDrag(event)) {
      event.preventDefault();
      event.dataTransfer.dropEffect = view === noteDragSource ? 'none' : 'copy';
      return view === noteDragSource;
    }
    if ([...(event.dataTransfer?.types || [])].includes('Files')) {
      event.preventDefault();
      event.dataTransfer.dropEffect = 'copy';
      return true;
    }
    return false;
  },
  drop(event, view) {
    if (isNoteDrag(event)) {
      event.preventDefault();
      const markdown = event.dataTransfer.getData(NOTE_DRAG_TYPE);
      if (view === noteDragSource || !markdown) return true;
      const pos = view.posAtCoords({ x: event.clientX, y: event.clientY }) ?? view.state.selection.main.head;
      view.dispatch({ selection: { anchor: pos } });
      insertBlock(view, markdown.replace(/\n+$/, ''));
      return true;
    }
    const files = [...(event.dataTransfer?.files || [])];
    if (!files.length) return false;
    event.preventDefault();
    const pos = view.posAtCoords({ x: event.clientX, y: event.clientY }) ?? view.state.selection.main.head;
    attachFiles(view, files, pos);
    return true;
  }
});

// A note that ends with a table or block keeps an empty line after it, so
// there is always somewhere to put the caret below.
export const trailingLine = EditorState.transactionFilter.of((tr) => {
  if (!tr.docChanged) return tr;
  const doc = tr.newDoc;
  const last = doc.line(doc.lines).text;
  if (!/^\s*\|.*\|\s*$|^\s{0,3}(`{3,}|~{3,})\s*$|^\$\$\s*$|^!\[[^\]]*\]\([^)]+\)\s*$/.test(last)) return tr;
  if (doc.lines > 1 && /^\s{0,3}(`{3,}|~{3,})/.test(last)) {
    // An opening fence just typed: leave it alone until it is closed.
    const fences = doc.toString().split('\n').filter((line) => /^\s{0,3}(`{3,}|~{3,})/.test(line)).length;
    if (fences % 2 === 1) return tr;
  }
  return [tr, { changes: { from: doc.length, insert: '\n' }, sequential: true }];
});

// ---- Selection toolbar -----------------------------------------------------------

const setToolbar = StateEffect.define();

const TOOLBAR_ITEMS = [
  { label: 'Bold', command: 'bold', html: '<b>B</b>', run: toggleBold },
  { label: 'Italic', command: 'italic', html: '<i>I</i>', run: toggleItalic },
  { label: 'Strikethrough', command: 'strikethrough', html: '<s>S</s>', run: toggleStrike },
  { label: 'Highlight', command: 'highlight', html: '<span class="cm-toolbar-mark">H</span>', run: toggleHighlight },
  { label: 'Code', command: 'inlineCode', html: '<span class="cm-toolbar-code">&lt;/&gt;</span>', run: toggleCode },
  null,
  { label: 'Link', command: 'link', html: ICONS.link, run: insertLink },
  { label: 'Link to note', key: '[[', html: '<span class="cm-toolbar-code">[[ ]]</span>', run: insertWikiLink },
  { label: 'Heading', key: '', html: '<span class="cm-toolbar-h">H</span>', run: (view) => setHeading(view, 2) }
];

function toolbarTooltip(state) {
  const range = state.selection.main;
  return {
    pos: range.from,
    end: range.to,
    above: true,
    arrow: false,
    create(view) {
      const dom = document.createElement('div');
      dom.className = 'cm-format-toolbar';
      dom.setAttribute('role', 'toolbar');
      for (const item of TOOLBAR_ITEMS) {
        if (!item) {
          dom.append(Object.assign(document.createElement('span'), { className: 'cm-format-sep' }));
          continue;
        }
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'cm-format-button';
        button.innerHTML = item.html;
        const keys = item.command ? keyLabel(SHORTCUTS[item.command]) : item.key;
        button.title = keys ? `${item.label} (${keys})` : item.label;
        button.setAttribute('aria-label', item.label);
        button.addEventListener('mousedown', (event) => {
          event.preventDefault();
          item.run(view);
        });
        dom.append(button);
      }
      return { dom, offset: { x: 0, y: 6 } };
    }
  };
}

const toolbarField = StateField.define({
  create: () => null,
  update(value, tr) {
    for (const effect of tr.effects) {
      if (effect.is(setToolbar)) return effect.value && !tr.state.selection.main.empty ? toolbarTooltip(tr.state) : null;
    }
    if (!value) return null;
    if (tr.state.selection.main.empty) return null;
    if (tr.docChanged || tr.selection) return toolbarTooltip(tr.state);
    return value;
  },
  provide: (field) => showTooltip.from(field)
});

const toolbarTrigger = ViewPlugin.fromClass(class {
  constructor(view) {
    this.view = view;
    this.onUp = () => {
      setTimeout(() => {
        if (!this.view.state.selection.main.empty && this.view.hasFocus) this.view.dispatch({ effects: setToolbar.of(true) });
      }, 0);
    };
    view.contentDOM.addEventListener('mouseup', this.onUp);
  }
  destroy() {
    this.view.contentDOM.removeEventListener('mouseup', this.onUp);
  }
});

const hideToolbarOnKeys = EditorView.domEventHandlers({
  keydown(event, view) {
    if (view.state.field(toolbarField) && (event.key === 'Escape' || event.shiftKey)) {
      view.dispatch({ effects: setToolbar.of(false) });
      return event.key === 'Escape';
    }
    return false;
  }
});

export const selectionToolbar = [toolbarField, toolbarTrigger, hideToolbarOnKeys];

// ---- Keys ------------------------------------------------------------------------

function inList(state) {
  const line = state.doc.lineAt(state.selection.main.head);
  return /^\s*([-*+]|\d+[.)])\s/.test(line.text);
}

// Quotes are one line by default: Enter at the end of a quote line starts a
// plain line, Shift+Enter (or Enter mid-line) continues the quote. Callouts
// (`> [!note]`) hold several lines, so Enter continues them. Enter on an
// empty quote line drops its `>`, like an empty list item.
const QUOTE_LINE = /^(\s{0,3}>\s?)(.*)$/;
const CALLOUT_LINE = /^\s{0,3}>\s?\[!\w+\]/;

function quoteEnter(continueQuote) {
  return (view) => {
    const { state } = view;
    if (completionStatus(state) === 'active') return false;
    if (state.selection.ranges.length > 1 || !state.selection.main.empty) return false;
    const head = state.selection.main.head;
    const line = state.doc.lineAt(head);
    const match = QUOTE_LINE.exec(line.text);
    if (!match || head < line.from + match[1].length) return false;
    const prefix = match[1].endsWith(' ') ? match[1] : `${match[1]} `;
    if (!match[2].trim()) {
      view.dispatch({ changes: { from: line.from, to: line.to, insert: '' }, userEvent: 'delete' });
      return true;
    }
    // In a callout when a `> [!type]` line is above, within this quote.
    let callout = false;
    for (let n = line.number; n >= 1; n -= 1) {
      const text = state.doc.line(n).text;
      if (!QUOTE_LINE.test(text)) break;
      if (CALLOUT_LINE.test(text)) {
        callout = true;
        break;
      }
    }
    const atEnd = !line.text.slice(head - line.from).trim();
    const insert = continueQuote || callout || !atEnd ? `\n${prefix}` : '\n';
    view.dispatch(state.update({
      changes: { from: head, to: atEnd ? line.to : head, insert },
      selection: { anchor: head + insert.length },
      scrollIntoView: true,
      userEvent: 'input'
    }));
    return true;
  };
}

// Arrowing up or down onto a rendered block (math, an embed, a chart, a
// table) goes into it, one block at a time: a table puts the caret in its
// nearest cell, other blocks open their source with the caret on its first
// line (going down) or last line (going up). CodeMirror's own vertical motion
// would step over the whole block.
function arrowIntoBlock(dir) {
  return (view) => {
    if (completionStatus(view.state) === 'active') return false;
    const { state } = view;
    if (state.selection.ranges.length > 1) return false;
    const range = state.selection.main;
    if (!range.empty) return false;
    const line = state.doc.lineAt(range.head);
    const next = view.moveVertically(range, dir > 0);
    const { blocks } = state.field(livePreviewField);
    let block = null;
    for (const b of blocks) {
      if (dir > 0 && b.from > line.to && b.from <= Math.max(next.head, line.to + 1) && (!block || b.from < block.from)) block = b;
      if (dir < 0 && b.to < line.from && b.to >= Math.min(next.head, line.from - 1) && (!block || b.to > block.to)) block = b;
    }
    if (!block) return false;
    if (block.kind === 'table') {
      const controller = tableControllerNear(view, block.from);
      if (!controller) return false;
      controller.enter(dir < 0);
      return true;
    }
    view.dispatch({
      selection: { anchor: dir > 0 ? block.from : block.to },
      scrollIntoView: true,
      userEvent: 'select'
    });
    return true;
  };
}

// Backspace right after a task's `- [ ] ` removes the whole token, leaving
// the text as a plain line (CodeMirror's Markdown Backspace would turn it into
// indentation when the task continues a list).
function deleteTaskToken(view) {
  const { state } = view;
  if (state.selection.ranges.length > 1 || !state.selection.main.empty) return false;
  const head = state.selection.main.head;
  const line = state.doc.lineAt(head);
  const token = taskPrefixToDelete(line.text, head - line.from);
  if (!token) return false;
  view.dispatch({
    changes: { from: line.from + token.from, to: line.from + token.to },
    selection: { anchor: line.from + token.from },
    userEvent: 'delete.backward'
  });
  return true;
}

// `:name` then Space: the symbol (`:rightarrow ` → `→ `). The Space goes in
// first as typed, then the tag is swapped in a step of its own, so Ctrl+Z
// right after brings the tag back. Not inside code.
export const symbolTags = EditorView.inputHandler.of((view, from, to, text, insert) => {
  if (text !== ' ' || from !== to || view.state.selection.ranges.length > 1) return false;
  const { state } = view;
  const line = state.doc.lineAt(from);
  const tag = symbolTagBefore(line.text.slice(0, from - line.from));
  if (!tag) return false;
  const tagFrom = line.from + tag.from;
  if (inCode(state, tagFrom) || inCode(state, from)) return false;
  view.dispatch(insert());
  const spaceAt = view.state.doc.sliceString(from, from + 1) === ' ' ? from : -1;
  if (spaceAt < 0 || view.state.doc.sliceString(tagFrom, from) !== `:${tag.name}`) return true;
  view.dispatch({
    changes: { from: tagFrom, to: from, insert: tag.symbol },
    userEvent: 'input.symbol',
    annotations: isolateHistory.of('full')
  });
  return true;
});

function inCode(state, pos) {
  for (let node = syntaxTree(state).resolveInner(pos, -1); node; node = node.parent) {
    if (/^(FencedCode|CodeBlock|InlineCode|CodeText|CodeMark|HTMLBlock|Comment)/.test(node.name)) return true;
  }
  return false;
}

const EDITOR_COMMANDS = {
  bold: toggleBold,
  italic: toggleItalic,
  inlineCode: toggleCode,
  strikethrough: toggleStrike,
  highlight: toggleHighlight,
  link: insertLink,
  followLink: followLinkOrToggleTask,
  heading1: (view) => setHeading(view, 1),
  heading2: (view) => setHeading(view, 2),
  heading3: (view) => setHeading(view, 3),
  plainText: (view) => setHeading(view, 0)
};

function runEditorShortcut(view, event) {
  if (event.type !== 'keydown' || !(event.ctrlKey || event.metaKey || event.altKey)) return false;
  for (const [id, run] of Object.entries(EDITOR_COMMANDS)) {
    if (matches(event, SHORTCUTS[id]) && run(view)) return true;
  }
  return false;
}

export function editorKeymap() {
  return [
    Prec.high(keymap.of([
      // Formatting keys come from Settings (SHORTCUTS is live), so they're
      // matched per key press rather than fixed when the editor is made.
      { any: (view, event) => runEditorShortcut(view, event) },
      { key: 'Enter', run: quoteEnter(false) },
      { key: 'Shift-Enter', run: quoteEnter(true) },
      { key: 'ArrowDown', run: arrowIntoBlock(1) },
      { key: 'ArrowUp', run: arrowIntoBlock(-1) },
      { key: 'Backspace', run: deleteTaskToken },
      { key: 'Tab', run: (view) => (inList(view.state) ? indentMore(view) : false) },
      { key: 'Shift-Tab', run: (view) => (inList(view.state) ? indentLess(view) : false) }
    ])),
    Prec.lowest(keymap.of([
      {
        key: 'Tab',
        run: (view) => {
          view.dispatch(view.state.replaceSelection('\t'));
          return true;
        }
      },
      {
        key: 'Escape',
        run: (view) => {
          const ctx = contextOf(view);
          return Boolean(ctx.onEscape?.());
        }
      },
      {
        key: 'ArrowUp',
        run: (view) => {
          const head = view.state.selection.main.head;
          if (view.state.doc.lineAt(head).number !== 1) return false;
          const ctx = contextOf(view);
          return Boolean(ctx.focusTitle?.());
        }
      }
    ]))
  ];
}
