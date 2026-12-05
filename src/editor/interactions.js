// How the editor responds to the mouse and clipboard: following links,
// pasting and dropping files (they become attachments) and URLs (media links
// become embeds), the formatting toolbar over a mouse selection, and the
// keyboard shortcuts on top of CodeMirror's.
import { StateEffect, StateField, EditorState, Prec } from '@codemirror/state';
import { EditorView, keymap, showTooltip, ViewPlugin } from '@codemirror/view';
import { completionStatus } from '@codemirror/autocomplete';
import { contextOf } from './context.js';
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
import { markdownDestination } from '../lib/noteFile.js';

// ---- Links ---------------------------------------------------------------------

// Whether the span around `pos` shows its syntax (the caret is in it): then a
// click edits instead of following.
function spanShown(view, pos) {
  const { groups } = view.state.field(livePreviewField);
  return groups.some((group) => group.shown && pos >= group.from && pos <= group.to);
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
    if (!mod && view.hasFocus && spanShown(view, pos)) return false;
    event.preventDefault();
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
    const text = view.state.doc.toString();
    const at = text.indexOf(item.token);
    if (at === -1) continue;
    let to = at + item.token.length;
    let from = at;
    if (!replacement) {
      // Drop the placeholder's line too.
      if (text[to] === '\n') to += 1;
      else if (from > 0 && text[from - 1] === '\n') from -= 1;
    }
    view.dispatch({ changes: { from, to, insert: replacement }, userEvent: 'input.paste' });
  }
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
  dragover(event) {
    if ([...(event.dataTransfer?.types || [])].includes('Files')) {
      event.preventDefault();
      event.dataTransfer.dropEffect = 'copy';
      return true;
    }
    return false;
  },
  drop(event, view) {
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
  { label: 'Bold', key: 'Ctrl+B', html: '<b>B</b>', run: toggleBold },
  { label: 'Italic', key: 'Ctrl+I', html: '<i>I</i>', run: toggleItalic },
  { label: 'Strikethrough', key: 'Ctrl+Shift+X', html: '<s>S</s>', run: toggleStrike },
  { label: 'Highlight', key: 'Ctrl+Shift+H', html: '<span class="cm-toolbar-mark">H</span>', run: toggleHighlight },
  { label: 'Code', key: 'Ctrl+E', html: '<span class="cm-toolbar-code">&lt;/&gt;</span>', run: toggleCode },
  null,
  { label: 'Link', key: 'Ctrl+K', html: ICONS.link, run: insertLink },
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
        button.title = item.key ? `${item.label} (${item.key})` : item.label;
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

// Arrowing into a table puts the caret in its nearest cell.
function arrowIntoTable(dir) {
  return (view) => {
    const range = view.state.selection.main;
    if (!range.empty) return false;
    const next = view.moveVertically(range, dir > 0);
    const { blocks } = view.state.field(livePreviewField);
    const block = blocks.find((b) => b.kind === 'table' && next.head >= b.from && next.head <= b.to);
    if (!block) return false;
    const controller = tableControllerNear(view, block.from);
    if (!controller) return false;
    controller.enter(dir < 0);
    return true;
  };
}

export function editorKeymap() {
  return [
    Prec.high(keymap.of([
      { key: 'Mod-b', run: toggleBold },
      { key: 'Mod-i', run: toggleItalic },
      { key: 'Mod-e', run: toggleCode },
      { key: 'Mod-Shift-x', run: toggleStrike },
      { key: 'Mod-Shift-h', run: toggleHighlight },
      { key: 'Mod-k', run: insertLink },
      { key: 'Mod-Enter', run: followLinkOrToggleTask },
      { key: 'Enter', run: quoteEnter(false) },
      { key: 'Shift-Enter', run: quoteEnter(true) },
      { key: 'Mod-Alt-1', run: (view) => setHeading(view, 1) },
      { key: 'Mod-Alt-2', run: (view) => setHeading(view, 2) },
      { key: 'Mod-Alt-3', run: (view) => setHeading(view, 3) },
      { key: 'Mod-Alt-0', run: (view) => setHeading(view, 0) },
      { key: 'ArrowDown', run: arrowIntoTable(1) },
      { key: 'ArrowUp', run: arrowIntoTable(-1) },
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
