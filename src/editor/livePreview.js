// Live preview: Markdown reads as formatted text, and its syntax shows only
// where the caret is. Markers (`**`, `[[`, `- [ ]`, …) collapse when the caret
// leaves their span and open up again when it comes back, animated (their
// width eases to 0 and back) instead of jumping. A heading's text slides
// over to make room for its `#`s, which fade in (and back). Tables, code,
// math, media and the Quicknote blocks are drawn as widgets; the source of a
// block shows while the caret is inside it.
//
// Marker animations are driven from script, one transaction per frame (see
// markerAnimator): the text moves while a marker grows or shrinks, and each
// frame's redraw makes CodeMirror measure and draw the caret again, so the
// caret moves with the text instead of staying where it was.
import { StateEffect, StateField, RangeSet } from '@codemirror/state';
import { Decoration, EditorView, ViewPlugin } from '@codemirror/view';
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
  RuleWidget,
  TaskMorphWidget
} from './widgets.js';
import { TableWidget } from './table.js';
import { destinationValue } from '../lib/noteFile.js';
import { prefersReducedMotion, tween, tweenDone, tweenValue } from '../lib/motion.js';

export const setLivePreview = StateEffect.define();
export const showTableSource = StateEffect.define();
const setFocus = StateEffect.define();
// One frame of the running marker animations, with the widths of heading
// marks measured for it (group start → px), if any.
const animTick = StateEffect.define();

const lineDeco = (cls) => Decoration.line({ class: cls });
const markDeco = (cls, attributes) => Decoration.mark({ class: cls, attributes });
const fmtShown = markDeco('cm-fmt');
const fmtHidden = markDeco('cm-fmt cm-fmt-hidden');
const taskSource = markDeco('cm-fmt cm-task-src');
const hideRange = Decoration.replace({});

// The `#`s (and their space) that start a heading.
const leadShown = markDeco('cm-fmt cm-fmt-lead');
const leadHidden = markDeco('cm-fmt cm-fmt-lead cm-fmt-lead-hidden');
const leadAnim = markDeco('cm-fmt cm-fmt-lead cm-fmt-lead-anim');

// The decorations of the animations running at `now`: markers at their
// current size (`--v`, 0 hidden … 1 shown), task tokens part checkbox, part
// source, and headings. A heading's text slides over (a transform on its
// line) as its `#`s fade in, which needs their width: until the animator has
// measured it, the heading stays as it was.
function animDecorations(anims, now) {
  const out = [];
  for (const anim of anims) {
    const v = Math.round(tweenValue(anim.tw, now) * 1000) / 1000;
    if (anim.kind === 'task') {
      out.push(Decoration.replace({ widget: new TaskMorphWidget(anim.checked, anim.text, v) }).range(anim.from, anim.to));
      continue;
    }
    if (anim.kind === 'heading') {
      const waiting = anim.width == null;
      if (!waiting) out.push(Decoration.line({ class: 'cm-heading-slide', attributes: { style: `--v:${v};--lead-w:${anim.width}px` } }).range(anim.from));
      for (const [from, to, lead] of anim.spans) {
        if (to <= from) continue;
        if (waiting) out.push((anim.tw.from > 0 ? (lead ? leadShown : fmtShown) : lead ? leadHidden : fmtHidden).range(from, to));
        else out.push((lead ? leadAnim : markDeco('cm-fmt cm-fmt-fade', { style: `--v:${v}` })).range(from, to));
      }
      continue;
    }
    for (const [from, to] of anim.spans) {
      if (to > from) out.push(markDeco('cm-fmt cm-fmt-anim', { style: `--v:${v}` }).range(from, to));
    }
  }
  return Decoration.set(out, true);
}

const CALLOUT = /^\s{0,3}>\s?\[!(\w+)\][+-]?\s*(.*)$/;
const INLINE_MATH = /(?<![\\$\w])\$(?=[^\s$])((?:\\\$|[^$\n])+?)(?<=[^\s\\])\$(?![\w$])/g;
const HIGHLIGHT = /(?<![=\\])==(?=[^\s=])([^=\n]+?)(?<=[^\s=])==(?!=)/g;
const WIKILINK = /(!?)\[\[([^[\]\n]+?)\]\]/g;
const TAG = /(^|[\s(])(#[\p{L}\p{N}_/-]*[\p{L}_/-][\p{L}\p{N}_/-]*)/gu;

function groupKey(from, to) {
  return `${from}:${to}`;
}

const touches = (ranges, focused, from, to) => focused && ranges.some((r) => r.from <= to && r.to >= from);
const headIn = (ranges, focused, from, to) => focused && ranges.some((r) => r.head >= from && r.head <= to);

// Whether the caret, now in `state`, leaves everything as `value` shows it:
// the same spans hold it as when it was built. Most caret moves do, and then
// the document needn't be gone through again.
function sameActivity(value, state, focused) {
  const { ranges } = state.selection;
  return value.asked.every(({ from, to, active, head }) => (head ? headIn : touches)(ranges, focused, from, to) === active);
}

function build(state, previous, tr) {
  const ctx = state.facet(editorContext);
  const enabled = previous ? previous.enabled : true;
  const focused = previous ? previous.focused : false;
  const sourceTables = previous ? previous.sourceTables : [];
  const now = Date.now();
  // Markers change instantly while typing (an animation there would trail the
  // caret), and with reduced motion.
  const still = prefersReducedMotion() || Boolean(tr && tr.docChanged);

  // What each marker group looked like before this transaction, by its range
  // mapped into this document: shown (true) or hidden (false).
  const before = new Map();
  const animating = new Map();
  if (previous && tr && !still) {
    for (const group of previous.groups) {
      const from = tr.changes.mapPos(group.from, 1);
      const to = tr.changes.mapPos(group.to, -1);
      before.set(groupKey(from, to), group.shown);
    }
    for (const anim of previous.anims) {
      if (tweenDone(anim.tw, now)) continue;
      animating.set(groupKey(tr.changes.mapPos(anim.from, 1), tr.changes.mapPos(anim.to, -1)), anim);
    }
  }

  // The animation for a group that is now `shown`: the one already running
  // (reversed from where it is if the caret came back), or a new one if the
  // group just changed.
  const animFor = (key, shown) => {
    if (still) return null;
    const running = animating.get(key);
    if (running) {
      if (running.shown === shown) return running.tw;
      return tween(tweenValue(running.tw, now), shown ? 1 : 0, now);
    }
    const was = before.get(key);
    if (was === undefined || was === shown) return null;
    return tween(shown ? 0 : 1, shown ? 1 : 0, now);
  };

  const tree = ensureSyntaxTree(state, state.doc.length, 60) || syntaxTree(state);
  const { doc } = state;
  const ranges = state.selection.ranges;
  // What was asked about the caret, and the answers (see sameActivity).
  const asked = [];
  const isActive = (from, to) => {
    const active = touches(ranges, focused, from, to);
    asked.push({ from, to, active });
    return active;
  };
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
  // when `shown`, collapsed otherwise. A span `[from, to, true]` is the `#`s
  // that start a heading.
  const markers = (groupFrom, groupTo, spans, shown) => {
    if (!enabled) {
      for (const [from, to] of spans) if (to > from) add(from, to, fmtShown);
      return;
    }
    groups.push({ from: groupFrom, to: groupTo, shown });
    const key = groupKey(groupFrom, groupTo);
    const tw = animFor(key, shown);
    const heading = spans.some((span) => span[2]);
    if (tw) {
      // A heading keeps its marks' width when it turns back midway.
      const width = heading ? animating.get(key)?.width ?? null : undefined;
      anims.push({ from: groupFrom, to: groupTo, shown, tw, kind: heading ? 'heading' : 'fmt', spans, width });
    }
    for (const [from, to, lead] of spans) {
      if (to <= from) continue;
      if (!tw) add(from, to, lead ? (shown ? leadShown : leadHidden) : shown ? fmtShown : fmtHidden);
      if (!shown) atomic.push(hideRange.range(from, to));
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
        const typing = headIn(ranges, focused, start, end);
        asked.push({ from: start, to: end, active: typing, head: true });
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
              spans.push([child.from, child.to + after, true]);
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
            // The token and the checkbox it draws as: a group like other
            // markers, whose width eases between the two.
            const shown = isActive(from, end);
            groups.push({ from, to: end, shown });
            const tw = animFor(groupKey(from, end), shown);
            if (tw) {
              anims.push({ from, to: end, shown, tw, kind: 'task', checked, text: doc.sliceString(from, end), spans: [] });
            } else if (!shown) {
              add(from, end, Decoration.replace({ widget: new CheckboxWidget(checked) }));
            } else {
              add(from, end, taskSource);
            }
            if (!shown) atomic.push(hideRange.range(from, end));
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
  // (Those ranges as they are now: blocks found below add more to `skip`, but
  // only behind the line being read.)
  const spans = [...skip].sort((a, b) => a[0] - b[0]);
  // The furthest end among the ranges up to each one: with it, one search
  // answers for all of them (a long note has thousands of lines and ranges).
  const reach = [];
  for (const [, b] of spans) reach.push(Math.max(b, reach.length ? reach[reach.length - 1] : -1));
  const startingBy = (pos) => {
    let lo = 0;
    let hi = spans.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (spans[mid][0] <= pos) lo = mid + 1;
      else hi = mid;
    }
    return lo - 1; // the last range that starts at `pos` or before
  };
  const skipped = (from, to) => {
    const last = startingBy(to - 1);
    return last >= 0 && reach[last] > from;
  };
  // Whole lines inside code blocks and tables; inline code only skips its span.
  const covered = (from, to) => {
    const last = startingBy(from);
    return last >= 0 && reach[last] >= to;
  };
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
    asked,
    linksVersion: ctx.linksVersion?.(),
    groups,
    anims,
    blocks,
    decorations: Decoration.set(decos, true),
    animDecorations: animDecorations(anims, now),
    atomic: RangeSet.of(atomic, true)
  };
}

export const livePreviewField = StateField.define({
  create(state) {
    return build(state, null, null);
  },
  update(value, tr) {
    const tick = tr.effects.find((effect) => effect.is(animTick));
    if (tick && !tr.docChanged && !tr.selection) {
      // A frame: move the animations on, or settle the ones that finished.
      const now = Date.now();
      if (value.anims.some((anim) => tweenDone(anim.tw, now))) return build(tr.state, value, tr);
      const widths = tick.value;
      const anims = widths ? value.anims.map((anim) => (widths.has(anim.from) ? { ...anim, width: widths.get(anim.from) } : anim)) : value.anims;
      return { ...value, anims, animDecorations: animDecorations(anims, now) };
    }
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
    if (
      !tr.docChanged && !treeChanged && !tr.reconfigured
      && next.enabled === value.enabled && !value.anims.length && !value.sourceTables.length && !next.sourceTables.length
      && value.linksVersion === tr.state.facet(editorContext).linksVersion?.()
      && sameActivity(value, tr.state, next.focused)
    ) {
      return next;
    }
    return build(tr.state, next, tr);
  },
  provide: (field) => [
    // Of two marks on the same text, the one given first is the inner one. The
    // moving markers have to be inside the span they belong to: around it, they
    // would cut inline code or a highlight in three boxes while they move.
    EditorView.decorations.from(field, (value) => value.animDecorations),
    EditorView.decorations.from(field, (value) => value.decorations),
    EditorView.atomicRanges.of((view) => view.state.field(field).atomic)
  ]
});

const focusTracker = EditorView.focusChangeEffect.of((_state, focusing) => setFocus.of(focusing));

// The width of the `#`s (and their space) that start the heading at `pos`,
// as drawn, or null when it isn't on screen.
function leadWidth(view, pos) {
  try {
    let { node } = view.domAtPos(pos);
    if (node.nodeType !== 1) node = node.parentNode;
    const lead = node.closest('.cm-line')?.querySelector('.cm-fmt-lead');
    const width = lead?.getBoundingClientRect().width;
    return width ? Math.round(width * 100) / 100 : null;
  } catch {
    return null;
  }
}

// Runs the marker animations: while any is running, one transaction per frame
// moves them on (and brings the widths of heading marks that just started
// to move). The frame's redraw makes CodeMirror measure the caret again
// (layers redraw after the document view does), so the caret glides with the
// text. That measure runs right after the transaction, in the same frame:
// left to its own frame callback, it ran before the next transaction every
// other frame, and the caret trailed the text by a frame.
const markerAnimator = ViewPlugin.fromClass(class {
  constructor(view) {
    this.view = view;
    this.frame = 0;
    this.schedule();
  }
  update() {
    this.schedule();
  }
  schedule() {
    if (this.frame || !this.view.state.field(livePreviewField, false)?.anims.length) return;
    this.frame = requestAnimationFrame(() => {
      this.frame = 0;
      const { view } = this;
      if (!view.state.field(livePreviewField, false)?.anims.length) return;
      if (view.composing) {
        this.schedule();
        return;
      }
      let widths = null;
      for (const anim of view.state.field(livePreviewField).anims) {
        if (anim.kind !== 'heading' || anim.width != null) continue;
        const width = leadWidth(view, anim.from);
        if (width != null) (widths ||= new Map()).set(anim.from, width);
      }
      view.dispatch({ effects: animTick.of(widths) });
      // Reading a position runs the measure the transaction asked for now.
      view.coordsAtPos(view.state.selection.main.head);
    });
  }
  destroy() {
    cancelAnimationFrame(this.frame);
  }
});

export const livePreview = [livePreviewField, focusTracker, markerAnimator];

// The block widget (table, embed, rendered block) that starts or ends next to
// the caret's line, in direction `dir` (1 below, -1 above).
export function blockNextTo(state, pos, dir) {
  const line = state.doc.lineAt(pos);
  const { blocks } = state.field(livePreviewField);
  if (dir > 0) return blocks.find((block) => block.from === line.to + 1) || null;
  return blocks.find((block) => block.to === line.from - 1) || null;
}
