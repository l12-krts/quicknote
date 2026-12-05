// Live preview: Markdown reads as formatted text, and its syntax shows only
// where the caret is. Markers (`**`, `#`, `[[`, …) collapse when the caret
// leaves their span and open up again when it comes back, animated (their
// width eases to 0 and back) instead of jumping. Tables, code, math, media and
// the QuickNote blocks are drawn as widgets; the source of a block shows
// while the caret is inside it.
import { StateEffect, StateField, RangeSet } from '@codemirror/state';
import { Decoration, EditorView } from '@codemirror/view';
import { ensureSyntaxTree, syntaxTree } from '@codemirror/language';
import { editorContext } from './context.js';
import {
  BlockMathWidget,
  BulletWidget,
  CheckboxWidget,
  CodeHeaderWidget,
  EmbedWidget,
  InlineMathWidget,
  QN_BLOCKS,
  QnBlockWidget,
  RuleWidget
} from './widgets.js';
import { TableWidget } from './table.js';
import { destinationValue } from '../lib/noteFile.js';

export const setLivePreview = StateEffect.define();
export const showTableSource = StateEffect.define();
const setFocus = StateEffect.define();

const ANIMATION_MS = 200;

const lineDeco = (cls) => Decoration.line({ class: cls });
const markDeco = (cls, attributes) => Decoration.mark({ class: cls, attributes });
const fmtShown = markDeco('cm-fmt');
const fmtShownIn = markDeco('cm-fmt cm-fmt-in');
const fmtHidden = markDeco('cm-fmt cm-fmt-hidden');
const fmtHiddenOut = markDeco('cm-fmt cm-fmt-hidden cm-fmt-out');
const hideRange = Decoration.replace({});

const CALLOUT = /^\s{0,3}>\s?\[!(\w+)\][+-]?\s*(.*)$/;
const INLINE_MATH = /(?<![\\$\w])\$(?=[^\s$])((?:\\\$|[^$\n])+?)(?<=[^\s\\])\$(?![\w$])/g;
const HIGHLIGHT = /(?<![=\\])==(?=[^\s=])([^=\n]+?)(?<=[^\s=])==(?!=)/g;
const WIKILINK = /(!?)\[\[([^[\]\n]+?)\]\]/g;
const TAG = /(^|[\s(])(#[\p{L}\p{N}_/-]*[\p{L}_/-][\p{L}\p{N}_/-]*)/gu;

function groupKey(from, to) {
  return `${from}:${to}`;
}

function build(state, previous, tr) {
  const ctx = state.facet(editorContext);
  const enabled = previous ? previous.enabled : true;
  const focused = previous ? previous.focused : false;
  const sourceTables = previous ? previous.sourceTables : [];
  const now = Date.now();
  const reduced = typeof document !== 'undefined' && document.documentElement.dataset.motion === 'reduced';

  // What each marker group looked like before this transaction, by its range
  // mapped into this document: shown (true) or hidden (false).
  const before = new Map();
  const animating = new Map();
  if (previous && tr) {
    for (const group of previous.groups) {
      const from = tr.changes.mapPos(group.from, 1);
      const to = tr.changes.mapPos(group.to, -1);
      before.set(groupKey(from, to), group.shown);
    }
    for (const anim of previous.anims) {
      if (anim.until <= now) continue;
      animating.set(groupKey(tr.changes.mapPos(anim.from, 1), tr.changes.mapPos(anim.to, -1)), anim);
    }
  }

  const tree = ensureSyntaxTree(state, state.doc.length, 60) || syntaxTree(state);
  const { doc } = state;
  const ranges = state.selection.ranges;
  const isActive = (from, to) => focused && ranges.some((r) => r.from <= to && r.to >= from);
  const lineActive = (pos) => {
    const line = doc.lineAt(pos);
    return isActive(line.from, line.to);
  };

  const decos = [];
  const atomic = [];
  const groups = [];
  const anims = [];
  const blocks = []; // { from, to, kind } rendered as block widgets
  const skip = []; // [from, to] ranges the text passes leave alone (code, tables)

  const add = (from, to, value) => {
    if (from <= to) decos.push(value.range(from, to));
  };

  // A group of syntax markers that belong to one span (`**` … `**`), shown
  // when `shown`, collapsed otherwise.
  const markers = (groupFrom, groupTo, spans, shown) => {
    if (!enabled) {
      for (const [from, to] of spans) if (to > from) add(from, to, fmtShown);
      return;
    }
    const key = groupKey(groupFrom, groupTo);
    groups.push({ from: groupFrom, to: groupTo, shown });
    let anim = null;
    const was = before.get(key);
    if (!reduced && was !== undefined && was !== shown) anim = { from: groupFrom, to: groupTo, shown, until: now + ANIMATION_MS };
    else if (animating.has(key) && animating.get(key).shown === shown) anim = { ...animating.get(key), from: groupFrom, to: groupTo };
    if (anim) anims.push(anim);
    for (const [from, to] of spans) {
      if (to <= from) continue;
      if (shown) add(from, to, anim ? fmtShownIn : fmtShown);
      else {
        add(from, to, anim ? fmtHiddenOut : fmtHidden);
        atomic.push(hideRange.range(from, to));
      }
    }
  };

  const lineRange = (from, to) => [doc.lineAt(from).from, doc.lineAt(to).to];
  const eachLine = (from, to, callback) => {
    for (let n = doc.lineAt(from).number, last = doc.lineAt(to).number; n <= last; n += 1) callback(doc.line(n), n);
  };

  const blockWidget = (from, to, widget, kind) => {
    const [start, end] = lineRange(from, to);
    add(start, end, Decoration.replace({ widget, block: true }));
    blocks.push({ from: start, to: end, kind });
    skip.push([start, end]);
  };

  tree.iterate({
    enter(node) {
      const { name, from, to } = node;

      if (name === 'FencedCode') {
        const [start, end] = lineRange(from, to);
        skip.push([start, end]);
        const first = doc.lineAt(start);
        const last = doc.lineAt(end);
        const infoNode = node.node.getChild('CodeInfo');
        const info = infoNode ? doc.sliceString(infoNode.from, infoNode.to).trim() : '';
        const kind = info.split(/\s+/)[0].toLowerCase();
        const closed = last.number > first.number && /^\s{0,3}(`{3,}|~{3,})\s*$/.test(last.text);
        const active = isActive(start, end);
        const body = closed && last.number > first.number + 0
          ? doc.sliceString(Math.min(first.to + 1, last.from), Math.max(first.to + 1, last.from)).replace(/\n$/, '')
          : '';
        if (QN_BLOCKS.has(kind) && enabled) {
          const title = info.slice(kind.length).trim();
          if (!active && closed) {
            blockWidget(start, end, new QnBlockWidget(kind, title, body), kind);
            return false;
          }
          if (closed) {
            add(end, end, Decoration.widget({ widget: new QnBlockWidget(kind, title, body, true), block: true, side: 1 }));
          }
        }
        eachLine(start, end, (line, n) => {
          let cls = 'cm-code-line';
          if (n === first.number) cls += ' cm-code-first';
          if (n === last.number) cls += ' cm-code-last';
          add(line.from, line.from, lineDeco(cls));
        });
        if (enabled && !active) {
          if (first.to > first.from) add(first.from, first.to, Decoration.replace({ widget: new CodeHeaderWidget(info.split(/\s+/)[0], start) }));
          if (closed && last.to > last.from) {
            add(last.from, last.to, fmtHidden);
            add(last.from, last.from, lineDeco('cm-code-close'));
          }
        } else {
          add(first.from, first.to, fmtShown);
          if (closed) add(last.from, last.to, fmtShown);
        }
        return false;
      }

      if (name === 'CodeBlock') {
        skip.push(lineRange(from, to));
        eachLine(from, to, (line) => add(line.from, line.from, lineDeco('cm-code-line cm-code-indented')));
        return false;
      }

      if (name === 'Table') {
        const [start, end] = lineRange(from, to);
        // A table being typed stays text until the caret leaves it (a grid
        // is atomic, so the caret is only ever inside a table's source when
        // it's being written, or its source was asked for).
        const typing = focused && ranges.some((r) => r.head >= start && r.head <= end);
        if (enabled && !typing && !sourceTables.some((pos) => pos >= start && pos <= end)) {
          blockWidget(start, end, new TableWidget(doc.sliceString(start, end)), 'table');
        } else {
          skip.push([start, end]);
          eachLine(start, end, (line) => add(line.from, line.from, lineDeco('cm-table-source')));
        }
        return false;
      }

      if (name === 'HTMLBlock' || name === 'CommentBlock') {
        skip.push(lineRange(from, to));
        eachLine(from, to, (line) => add(line.from, line.from, lineDeco('cm-html-line')));
        return false;
      }

      const heading = name.match(/^(ATX|Setext)Heading(\d)$/);
      if (heading) {
        const level = Number(heading[2]);
        const firstLine = doc.lineAt(from);
        if (heading[1] === 'ATX') {
          add(firstLine.from, firstLine.from, lineDeco(`cm-heading cm-h${level}`));
          const active = lineActive(from);
          const spans = [];
          for (let child = node.node.firstChild; child; child = child.nextSibling) {
            if (child.name !== 'HeaderMark') continue;
            const atStart = child.from === firstLine.from || doc.sliceString(firstLine.from, child.from).trim() === '';
            if (atStart) {
              const after = doc.sliceString(child.to, child.to + 1) === ' ' ? 1 : 0;
              spans.push([child.from, child.to + after]);
            } else {
              const space = doc.sliceString(child.from - 1, child.from) === ' ' ? 1 : 0;
              spans.push([child.from - space, child.to]);
            }
          }
          markers(firstLine.from, firstLine.to, spans, active);
        } else {
          eachLine(from, to, (line, n) => {
            const isUnderline = n === doc.lineAt(to).number;
            if (!isUnderline) add(line.from, line.from, lineDeco(`cm-heading cm-h${level}`));
            else {
              const active = lineActive(line.from);
              add(line.from, line.from, lineDeco(`cm-setext-line${active || !enabled ? '' : ' is-collapsed'}`));
              markers(line.from, line.to, [[line.from, line.to]], active);
            }
          });
        }
        return undefined;
      }

      if (name === 'Emphasis' || name === 'StrongEmphasis' || name === 'Strikethrough' || name === 'InlineCode') {
        const cls = { Emphasis: 'cm-em', StrongEmphasis: 'cm-strong', Strikethrough: 'cm-strike', InlineCode: 'cm-inline-code' }[name];
        add(from, to, markDeco(cls));
        const markName = { Emphasis: 'EmphasisMark', StrongEmphasis: 'EmphasisMark', Strikethrough: 'StrikethroughMark', InlineCode: 'CodeMark' }[name];
        const spans = [];
        for (let child = node.node.firstChild; child; child = child.nextSibling) {
          if (child.name === markName) spans.push([child.from, child.to]);
        }
        markers(from, to, spans, isActive(from, to));
        if (name === 'InlineCode') {
          skip.push([from, to]);
          return false;
        }
        return undefined;
      }

      if (name === 'Link' || name === 'Image') {
        const marks = [];
        let url = null;
        for (let child = node.node.firstChild; child; child = child.nextSibling) {
          if (child.name === 'LinkMark') marks.push(child);
          if (child.name === 'URL') url = child;
        }
        const href = url ? destinationValue(doc.sliceString(url.from, url.to)) : '';
        const openBracket = marks[0];
        const closeBracket = marks.find((mark, i) => i > 0 && doc.sliceString(mark.from, mark.to) === ']');
        if (name === 'Image' && enabled && href) {
          const line = doc.lineAt(from);
          const alone = line.text.trim() === doc.sliceString(from, to).trim();
          if (alone) {
            const alt = closeBracket ? doc.sliceString(openBracket.to, closeBracket.from) : '';
            const sizeMatch = alt.match(/^(.*?)\|(\d+)$/);
            const widget = new EmbedWidget(href, sizeMatch ? sizeMatch[1] : alt, sizeMatch ? Number(sizeMatch[2]) : null);
            if (!lineActive(from)) {
              blockWidget(line.from, line.to, widget, 'embed');
              return false;
            }
            add(line.to, line.to, Decoration.widget({ widget, block: true, side: 1 }));
            add(from, to, markDeco('cm-embed-source'));
            return false;
          }
        }
        if (!openBracket || !closeBracket || !url) return undefined;
        const textFrom = openBracket.to;
        const textTo = closeBracket.from;
        add(textFrom, textTo, markDeco('cm-link', { 'data-href': href }));
        markers(from, to, [[from, textFrom], [textTo, to]], isActive(from, to));
        return false;
      }

      if (name === 'Autolink') {
        const url = node.node.getChild('URL');
        if (url) {
          add(url.from, url.to, markDeco('cm-link', { 'data-href': doc.sliceString(url.from, url.to) }));
          markers(from, to, [[from, url.from], [url.to, to]], isActive(from, to));
        }
        return false;
      }

      if (name === 'URL' && node.node.parent?.name !== 'Link' && node.node.parent?.name !== 'Image') {
        add(from, to, markDeco('cm-link cm-bare-url', { 'data-href': doc.sliceString(from, to) }));
        return false;
      }

      if (name === 'Blockquote') {
        const firstLine = doc.lineAt(from);
        const callout = firstLine.text.match(CALLOUT);
        eachLine(from, to, (line, n) => {
          let cls = 'cm-quote';
          if (callout) cls += ` cm-callout cm-callout-${callout[1].toLowerCase()}`;
          if (n === firstLine.number) cls += ' cm-quote-first';
          if (n === doc.lineAt(to).number) cls += ' cm-quote-last';
          if (callout && n === firstLine.number) cls += ' cm-callout-title';
          add(line.from, line.from, lineDeco(cls));
        });
        if (callout) {
          const markerAt = firstLine.text.indexOf('[!');
          const end = firstLine.text.indexOf(']', markerAt) + 1;
          const active = lineActive(firstLine.from);
          markers(firstLine.from, firstLine.to, [[firstLine.from + markerAt, firstLine.from + end + (firstLine.text[end] === ' ' ? 1 : 0)]], active);
        }
        return undefined;
      }

      if (name === 'QuoteMark') {
        const line = doc.lineAt(from);
        const space = doc.sliceString(to, to + 1) === ' ' ? 1 : 0;
        markers(line.from, line.to, [[from, to + space]], lineActive(from));
        return undefined;
      }

      if (name === 'ListMark') {
        const item = node.node.parent;
        const list = item?.parent;
        const task = item?.getChild('Task');
        const markerTo = to + (doc.sliceString(to, to + 1) === ' ' ? 1 : 0);
        if (task) {
          const box = task.getChild('TaskMarker');
          if (box && enabled) {
            const checked = /x/i.test(doc.sliceString(box.from, box.to));
            const end = box.to + (doc.sliceString(box.to, box.to + 1) === ' ' ? 1 : 0);
            const lineEnd = doc.lineAt(from).to;
            if (checked) add(end, Math.max(end, Math.min(task.to, lineEnd)), markDeco('cm-task-done'));
            if (!isActive(from, end)) {
              add(from, end, Decoration.replace({ widget: new CheckboxWidget(checked) }));
              atomic.push(hideRange.range(from, end));
            } else {
              add(from, end, fmtShown);
            }
            add(doc.lineAt(from).from, doc.lineAt(from).from, lineDeco('cm-task-line'));
          }
          return undefined;
        }
        if (list?.name === 'BulletList' && enabled) {
          let depth = 0;
          for (let parent = list.parent; parent; parent = parent.parent) {
            if (parent.name === 'BulletList' || parent.name === 'OrderedList') depth += 1;
          }
          if (!isActive(from, markerTo)) {
            add(from, to, Decoration.replace({ widget: new BulletWidget(depth) }));
            atomic.push(hideRange.range(from, to));
          } else {
            add(from, to, fmtShown);
          }
        } else if (list?.name === 'OrderedList') {
          add(from, to, markDeco('cm-list-number'));
        }
        return undefined;
      }

      if (name === 'HorizontalRule') {
        if (enabled && !lineActive(from)) {
          add(from, to, Decoration.replace({ widget: new RuleWidget() }));
          atomic.push(hideRange.range(from, to));
        } else {
          add(from, to, fmtShown);
        }
        return false;
      }

      if (name === 'HTMLTag' || name === 'Comment') {
        add(from, to, markDeco('cm-html'));
        return false;
      }
      return undefined;
    }
  });

  // ---- Text the parser doesn't know: $$math$$, $math$, ==highlight==, [[links]], #tags
  skip.sort((a, b) => a[0] - b[0]);
  const skipped = (from, to) => skip.some(([a, b]) => from < b && to > a);
  // Whole lines inside code blocks and tables; inline code only skips its span.
  const covered = (from, to) => skip.some(([a, b]) => a <= from && b >= to);
  let mathStart = null;
  for (let n = 1; n <= doc.lines; n += 1) {
    const line = doc.line(n);
    if (covered(line.from, line.to)) continue;
    const text = line.text;

    // $$ math blocks: a `$$` line, the TeX, a `$$` line (or `$$ tex $$` on one).
    const trimmed = text.trim();
    if (mathStart !== null) {
      if (trimmed === '$$' || trimmed.endsWith('$$')) {
        const start = mathStart;
        mathStart = null;
        const tex = doc.sliceString(doc.line(start).to + 1, trimmed === '$$' ? line.from : line.to - 2).replace(/\n$/, '');
        const from = doc.line(start).from;
        if (enabled && !isActive(from, line.to)) {
          blockWidget(from, line.to, new BlockMathWidget(tex), 'math');
        } else {
          eachLine(from, line.to, (l) => add(l.from, l.from, lineDeco('cm-math-source')));
          if (enabled) add(line.to, line.to, Decoration.widget({ widget: new BlockMathWidget(tex, true), block: true, side: 1 }));
        }
      }
      continue;
    }
    if (trimmed === '$$') {
      mathStart = n;
      continue;
    }
    const single = trimmed.match(/^\$\$(.+)\$\$$/);
    if (single) {
      if (enabled && !lineActive(line.from)) blockWidget(line.from, line.to, new BlockMathWidget(single[1]), 'math');
      else add(line.from, line.from, lineDeco('cm-math-source'));
      continue;
    }

    if (text.includes('$')) {
      for (const match of text.matchAll(INLINE_MATH)) {
        const from = line.from + match.index;
        const to = from + match[0].length;
        if (skipped(from, to)) continue;
        if (enabled && !isActive(from, to)) {
          add(from, to, Decoration.replace({ widget: new InlineMathWidget(match[1]) }));
          atomic.push(hideRange.range(from, to));
        } else {
          add(from, to, markDeco('cm-math-src'));
        }
      }
    }

    if (text.includes('==')) {
      for (const match of text.matchAll(HIGHLIGHT)) {
        const from = line.from + match.index;
        const to = from + match[0].length;
        if (skipped(from, to)) continue;
        add(from, to, markDeco('cm-highlight'));
        markers(from, to, [[from, from + 2], [to - 2, to]], isActive(from, to));
      }
    }

    if (text.includes('[[')) {
      for (const match of text.matchAll(WIKILINK)) {
        const from = line.from + match.index;
        const to = from + match[0].length;
        if (skipped(from, to)) continue;
        const inner = match[2];
        const bar = inner.indexOf('|');
        const target = (bar === -1 ? inner : inner.slice(0, bar)).trim();
        const embed = match[1] === '!';
        if (embed && enabled && trimmed === match[0]) {
          const widget = new EmbedWidget(target, '');
          if (!lineActive(from)) blockWidget(line.from, line.to, widget, 'embed');
          else add(line.to, line.to, Decoration.widget({ widget, block: true, side: 1 }));
          continue;
        }
        const linkFrom = from + match[1].length;
        const textFrom = linkFrom + 2 + (bar === -1 ? 0 : bar + 1);
        const textTo = to - 2;
        const missing = !ctx.resolveLink?.(target.split(/[#^]/)[0] || target);
        add(textFrom, textTo, markDeco(`cm-wikilink${missing ? ' is-missing' : ''}`, { 'data-target': target }));
        markers(from, to, [[from, textFrom], [textTo, to]], isActive(from, to));
      }
    }

    if (text.includes('#')) {
      for (const match of text.matchAll(TAG)) {
        const from = line.from + match.index + match[1].length;
        const to = from + match[2].length;
        if (skipped(from, to)) continue;
        add(from, to, markDeco('cm-tag', { 'data-tag': match[2] }));
      }
    }
  }

  return {
    enabled,
    focused,
    sourceTables,
    groups,
    anims,
    blocks,
    decorations: Decoration.set(decos, true),
    atomic: RangeSet.of(atomic, true)
  };
}

export const livePreviewField = StateField.define({
  create(state) {
    return build(state, null, null);
  },
  update(value, tr) {
    let next = value;
    for (const effect of tr.effects) {
      if (effect.is(setLivePreview)) next = { ...next, enabled: effect.value };
      if (effect.is(setFocus)) next = { ...next, focused: effect.value };
      if (effect.is(showTableSource)) next = { ...next, sourceTables: [...next.sourceTables, effect.value] };
    }
    if (next.sourceTables.length) {
      // A table goes back to the grid once the caret leaves its source.
      const head = tr.state.selection.main.head;
      const mapped = next.sourceTables.map((pos) => tr.changes.mapPos(pos));
      const kept = mapped.filter((pos) => {
        let keep = false;
        syntaxTree(tr.state).iterate({
          from: pos,
          to: pos,
          enter(node) {
            if (node.name === 'Table' && head >= node.from && head <= node.to) keep = true;
          }
        });
        return keep || tr.effects.some((effect) => effect.is(showTableSource));
      });
      next = { ...next, sourceTables: kept };
    }
    const treeChanged = syntaxTree(tr.state) !== syntaxTree(tr.startState);
    if (next === value && !tr.docChanged && !tr.selection && !treeChanged && !tr.reconfigured) {
      return value;
    }
    return build(tr.state, next, tr);
  },
  provide: (field) => [
    EditorView.decorations.from(field, (value) => value.decorations),
    EditorView.atomicRanges.of((view) => view.state.field(field).atomic)
  ]
});

const focusTracker = EditorView.focusChangeEffect.of((_state, focusing) => setFocus.of(focusing));

// Animations that finished are dropped on the next transaction; ask for one
// so a collapsed marker loses its animation class even if nothing else happens.
const animationSweeper = EditorView.updateListener.of((update) => {
  const anims = update.state.field(livePreviewField).anims;
  if (!anims.length) return;
  const view = update.view;
  clearTimeout(view.qnSweep);
  view.qnSweep = setTimeout(() => {
    if (view.state.field(livePreviewField).anims.length) view.dispatch({});
  }, ANIMATION_MS + 30);
});

export const livePreview = [livePreviewField, focusTracker, animationSweeper];

// The block widget (table, embed, rendered block) that starts or ends next to
// the caret's line, in direction `dir` (1 below, -1 above).
export function blockNextTo(state, pos, dir) {
  const line = state.doc.lineAt(pos);
  const { blocks } = state.field(livePreviewField);
  if (dir > 0) return blocks.find((block) => block.from === line.to + 1) || null;
  return blocks.find((block) => block.to === line.from - 1) || null;
}
