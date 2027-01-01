// The things live preview draws in place of Markdown source: list bullets,
// task checkboxes, rules, code block headers, math, media embeds and the
// Quicknote blocks (```qn-pie, ```qn-graph, ```qn-embed, ```qn-spoiler).
import { WidgetType } from '@codemirror/view';
import katex from 'katex';
import { contextOf } from './context.js';
import { createGraphSvg, createPieSvg } from '../lib/charts.js';
import { hosted } from '../lib/backend.js';
import { getYouTubeId, IMAGE_EXTENSIONS, VIDEO_EXTENSIONS } from '../lib/contentConvert.js';
import { isFramableUrl } from '../lib/assetPaths.js';
import { renderSafeMarkdown } from '../lib/safeMarkdown.js';
import { writeClipboard } from '../lib/clipboard.js';
import { ICONS } from './icons.js';
import { codeLanguage, codeLanguageSvg } from './codeLanguages.js';

const AUDIO_EXTENSIONS = new Set(['mp3', 'wav', 'ogg', 'm4a', 'flac', 'aac', 'opus']);

function el(tag, className, attrs = {}) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  for (const [key, value] of Object.entries(attrs)) {
    if (key === 'text') node.textContent = value;
    else if (value != null) node.setAttribute(key, value);
  }
  return node;
}


// A button inside a widget. It acts on mousedown, like the task checkbox:
// inside the editor's contenteditable, a click after a mousedown whose default
// was prevented (to keep the caret and focus where they are) doesn't always
// arrive (WebKit), and the editor's own mouse handling must not see it either.
// Keyboard activation still comes as a click.
function iconButton(name, label, onClick) {
  const button = el('button', 'cm-widget-button', { type: 'button', title: label, 'aria-label': label });
  button.innerHTML = ICONS[name];
  button.addEventListener('mousedown', (event) => {
    event.preventDefault();
    event.stopPropagation();
    if (event.button !== 0) return;
    onClick(event);
  });
  button.addEventListener('click', (event) => {
    event.preventDefault();
    event.stopPropagation();
    if (event.detail === 0) onClick(event);
  });
  return button;
}

// Block widgets sit in a shell with no margins of its own. CodeMirror measures
// a block widget's height without its margins, so a margin on the widget
// would put every line below it lower than CodeMirror thinks (and the arrow
// keys would land lines or blocks away); the shell's flow root keeps the
// inner margins inside its height. Block morphs (blockMorph.js) animate the
// shell's height.
function blockShell(inner, preview = false) {
  const shell = el('div', `cm-block-widget${preview ? ' is-preview' : ''}`);
  shell.append(inner);
  return shell;
}

// Clicking a rendered block puts the caret into its source, to edit it.
function editOnClick(dom, view, offset = 0) {
  dom.addEventListener('mousedown', (event) => {
    if (event.button !== 0 || event.target.closest('button, a, input, summary, video, audio, iframe, .cm-no-edit')) return;
    event.preventDefault();
    const pos = view.posAtDOM(dom);
    const line = view.state.doc.lineAt(Math.min(view.state.doc.length, pos));
    const target = Math.min(view.state.doc.length, line.to + offset);
    view.dispatch({ selection: { anchor: target }, scrollIntoView: false, userEvent: 'select.pointer' });
    view.focus();
  });
}

// ---- Inline -----------------------------------------------------------------------

export class BulletWidget extends WidgetType {
  constructor(depth) {
    super();
    this.depth = depth;
  }
  eq(other) {
    return other.depth === this.depth;
  }
  toDOM() {
    return el('span', `cm-bullet cm-bullet-${this.depth % 3}`, { 'aria-hidden': 'true' });
  }
}

export class CheckboxWidget extends WidgetType {
  constructor(checked) {
    super();
    this.checked = checked;
  }
  eq(other) {
    return other.checked === this.checked;
  }
  toDOM(view) {
    const box = el('span', `cm-task-box${this.checked ? ' is-checked' : ''}`, {
      role: 'checkbox',
      'aria-checked': String(this.checked)
    });
    box.innerHTML = ICONS.check;
    box.addEventListener('mousedown', (event) => {
      event.preventDefault();
      const pos = view.posAtDOM(box);
      const line = view.state.doc.lineAt(pos);
      const match = line.text.match(/^(\s*(?:[-*+]|\d+[.)])\s+\[)([ xX])\]/);
      if (!match) return;
      const at = line.from + match[1].length;
      view.dispatch({ changes: { from: at, to: at + 1, insert: this.checked ? ' ' : 'x' }, userEvent: 'input.toggle' });
    });
    return box;
  }
  ignoreEvent() {
    return true;
  }
}

// The width of `text` in the editor's marker font (what `.cm-fmt` text takes).
const textWidths = new Map();
let measureContext = null;
function markerTextWidth(view, text) {
  const style = getComputedStyle(view.contentDOM);
  const font = `400 ${style.fontSize} ${style.fontFamily}`;
  const key = `${font}\n${text}`;
  if (!textWidths.has(key)) {
    measureContext ||= document.createElement('canvas').getContext('2d');
    let width = 0;
    if (measureContext) {
      measureContext.font = font;
      width = measureContext.measureText(text.replace(/\t/g, '    ')).width;
    }
    if (textWidths.size > 200) textWidths.clear();
    textWidths.set(key, width);
  }
  return textWidths.get(key);
}

// A task token on its way between its checkbox (`v` 0) and its `- [ ] `
// source (`v` 1): as wide as the mix of the two, the box fading out as the
// text fades in. Updated in place each frame.
export class TaskMorphWidget extends WidgetType {
  constructor(checked, text, v) {
    super();
    this.checked = checked;
    this.text = text;
    this.v = v;
  }
  eq(other) {
    return other.checked === this.checked && other.text === this.text && other.v === this.v;
  }
  get key() {
    return `${this.checked}\n${this.text}`;
  }
  toDOM(view) {
    const dom = el('span', 'cm-task-morph', { 'aria-hidden': 'true' });
    const box = el('span', `cm-task-box${this.checked ? ' is-checked' : ''}`);
    box.innerHTML = ICONS.check;
    dom.append(el('span', 'cm-fmt cm-task-morph-src', { text: this.text }), box);
    dom.qnKey = this.key;
    dom.style.setProperty('--src-w', `${markerTextWidth(view, this.text)}px`);
    dom.style.setProperty('--v', String(this.v));
    return dom;
  }
  updateDOM(dom) {
    if (dom.qnKey !== this.key) return false;
    dom.style.setProperty('--v', String(this.v));
    return true;
  }
  ignoreEvent() {
    return true;
  }
}

export class RuleWidget extends WidgetType {
  eq() {
    return true;
  }
  toDOM() {
    return el('span', 'cm-rule', { 'aria-hidden': 'true' });
  }
}

export class CodeHeaderWidget extends WidgetType {
  constructor(lang, from) {
    super();
    this.lang = lang;
    this.from = from;
  }
  eq(other) {
    return other.lang === this.lang;
  }
  toDOM(view) {
    const header = el('span', 'cm-code-header');
    // The language as its icon; its name slides out on hover.
    const { icon, name } = codeLanguage(this.lang);
    const lang = el('span', 'cm-code-lang', { role: 'img', 'aria-label': name });
    const glyph = el('span', 'cm-code-lang-icon');
    glyph.innerHTML = codeLanguageSvg(icon);
    lang.append(glyph, el('span', 'cm-code-lang-name', { text: name, 'aria-hidden': 'true' }));
    header.append(lang);
    const copy = iconButton('copy', 'Copy code', () => {
      const pos = view.posAtDOM(header);
      const start = view.state.doc.lineAt(pos);
      const lines = [];
      for (let n = start.number + 1; n <= view.state.doc.lines; n += 1) {
        const line = view.state.doc.line(n);
        if (/^\s{0,3}(`{3,}|~{3,})\s*$/.test(line.text)) break;
        lines.push(line.text);
      }
      writeClipboard({ 'text/plain': lines.join('\n') }).then((copied) => {
        if (!copied) return;
        copy.classList.add('is-done');
        copy.innerHTML = ICONS.check;
        setTimeout(() => {
          copy.classList.remove('is-done');
          copy.innerHTML = ICONS.copy;
        }, 1200);
      });
    });
    header.append(copy);
    return header;
  }
  ignoreEvent() {
    return false;
  }
}

// ---- Math -------------------------------------------------------------------------

const mathCache = new Map();
function renderTex(tex, displayMode) {
  const key = `${displayMode ? 'D' : 'I'}${tex}`;
  if (!mathCache.has(key)) {
    let html;
    try {
      html = katex.renderToString(tex, { displayMode, throwOnError: false, output: 'html', strict: 'ignore' });
    } catch (error) {
      html = `<span class="cm-math-error">${String(error.message || error).replace(/</g, '&lt;')}</span>`;
    }
    if (mathCache.size > 500) mathCache.clear();
    mathCache.set(key, html);
  }
  return mathCache.get(key);
}

export class InlineMathWidget extends WidgetType {
  constructor(tex) {
    super();
    this.tex = tex;
  }
  eq(other) {
    return other.tex === this.tex;
  }
  toDOM() {
    const span = el('span', 'cm-math-inline');
    span.innerHTML = renderTex(this.tex, false);
    return span;
  }
  ignoreEvent() {
    return false;
  }
}

export class BlockMathWidget extends WidgetType {
  constructor(tex, preview = false) {
    super();
    this.tex = tex;
    this.preview = preview;
  }
  eq(other) {
    return other.tex === this.tex && other.preview === this.preview;
  }
  get estimatedHeight() {
    return 64;
  }
  toDOM(view) {
    const div = el('div', `cm-math-block${this.preview ? ' is-preview' : ''}`);
    div.innerHTML = this.tex.trim() ? renderTex(this.tex, true) : '<span class="cm-block-empty">Empty math block</span>';
    if (!this.preview) editOnClick(div, view, 0);
    return blockShell(div, this.preview);
  }
  ignoreEvent() {
    return true;
  }
}

// ---- Embeds -----------------------------------------------------------------------

function extensionOf(path) {
  const clean = String(path).split(/[?#]/)[0];
  const dot = clean.lastIndexOf('.');
  return dot > clean.lastIndexOf('/') ? clean.slice(dot + 1).toLowerCase() : '';
}

export function embedKind(dest) {
  if (getYouTubeId(dest)) return 'youtube';
  const ext = extensionOf(dest);
  if (IMAGE_EXTENSIONS.has(ext)) return 'image';
  if (VIDEO_EXTENSIONS.has(ext)) return 'video';
  if (AUDIO_EXTENSIONS.has(ext)) return 'audio';
  if (ext === 'pdf') return 'pdf';
  return 'file';
}

function safeDecode(value) {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

const isWeb = (dest) => /^https?:\/\//i.test(dest);

function formatBytes(size) {
  if (!size) return '';
  const units = ['B', 'KB', 'MB', 'GB'];
  let value = size;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return `${value < 10 && unit ? value.toFixed(1) : Math.round(value)} ${units[unit]}`;
}

export class EmbedWidget extends WidgetType {
  constructor(dest, alt, width = null) {
    super();
    this.dest = dest;
    this.alt = alt;
    this.width = width;
  }
  eq(other) {
    return other.dest === this.dest && other.alt === this.alt && other.width === this.width;
  }
  get estimatedHeight() {
    const kind = embedKind(this.dest);
    return kind === 'file' || kind === 'audio' ? 64 : 320;
  }
  toDOM(view) {
    const ctx = contextOf(view);
    const kind = embedKind(this.dest);
    const wrap = el('div', `cm-embed cm-embed-${kind}`);
    const local = !isWeb(this.dest);
    const resolved = local ? ctx.resolveFile?.(this.dest) : null;
    const name = this.alt || safeDecode(this.dest.split(/[\\/]/).pop() || this.dest);

    if (this.dest.startsWith('#qn-upload-')) {
      wrap.classList.add('is-uploading');
      wrap.append(this.fileCard(view, name.replace(/^Uploading\s+/, '').replace(/…$/, ''), null, 'Adding to attachments…'));
      return blockShell(wrap);
    }

    if (local && !resolved) {
      wrap.classList.add('is-missing');
      wrap.append(this.fileCard(view, name, null, 'Not found in this vault'));
      editOnClick(wrap, view);
      const shell = blockShell(wrap);
      // A sync brings a note's pictures after the note.
      shell.qnStop = ctx.whenFile?.(this.dest, () => {
        shell.replaceChildren(...this.toDOM(view).childNodes);
        view.requestMeasure();
      });
      return shell;
    }

    const withSrc = (callback) => {
      if (!local) {
        callback(this.dest);
        return;
      }
      Promise.resolve(ctx.assetUrl?.(resolved)).then((url) => url && callback(url)).catch(() => {});
    };

    if (kind === 'image') {
      const img = el('img', 'cm-embed-image', { alt: name, draggable: 'false' });
      if (this.width) img.style.width = `${this.width}px`;
      img.addEventListener('error', () => {
        wrap.replaceChildren(this.fileCard(view, name, resolved, 'Image could not be loaded'));
      });
      withSrc((url) => { img.src = url; });
      wrap.append(img);
      if (resolved) {
        const tools = el('div', 'cm-embed-tools cm-no-edit');
        tools.append(iconButton('external', 'Open', () => ctx.openFile?.(resolved)));
        wrap.append(tools);
      }
    } else if (kind === 'video' || kind === 'audio') {
      const media = el(kind, `cm-embed-${kind}-el`, { controls: '', preload: 'metadata' });
      withSrc((url) => { media.src = url; });
      wrap.append(media);
      if (kind === 'audio') wrap.prepend(el('div', 'cm-embed-caption', { text: name }));
    } else if (kind === 'youtube') {
      const id = getYouTubeId(this.dest);
      const frame = el('iframe', 'cm-embed-frame', {
        src: `https://www.youtube-nocookie.com/embed/${encodeURIComponent(id)}`,
        title: name || 'YouTube video',
        allow: 'encrypted-media; picture-in-picture; fullscreen',
        allowfullscreen: '',
        sandbox: 'allow-scripts allow-same-origin allow-presentation allow-popups',
        referrerpolicy: 'strict-origin-when-cross-origin'
      });
      wrap.append(frame);
    } else if (kind === 'pdf') {
      wrap.append(this.fileCard(view, name, resolved, 'PDF'));
      const frame = el('iframe', 'cm-embed-pdf-frame', { title: name });
      withSrc((url) => { frame.src = url; });
      wrap.append(frame);
    } else {
      wrap.append(this.fileCard(view, name, resolved, local ? '' : this.dest));
    }
    editOnClick(wrap, view);
    return blockShell(wrap);
  }

  fileCard(view, name, path, detail) {
    const ctx = contextOf(view);
    const card = el('div', 'cm-file-card');
    const icon = el('span', 'cm-file-icon');
    icon.innerHTML = ICONS.file;
    const meta = el('div', 'cm-file-meta');
    meta.append(el('div', 'cm-file-name', { text: name }));
    const size = path ? formatBytes(ctx.fileSize?.(path)) : '';
    const ext = extensionOf(path || this.dest).toUpperCase();
    const info = detail || [ext, size].filter(Boolean).join(' · ');
    if (info) meta.append(el('div', 'cm-file-detail', { text: info }));
    card.append(icon, meta);
    const actions = el('div', 'cm-file-actions cm-no-edit');
    if (path) {
      actions.append(iconButton('external', hosted ? 'Open' : 'Open with default app', () => ctx.openFile?.(path)));
      if (!hosted) actions.append(iconButton('folder', 'Show in folder', () => ctx.revealFile?.(path)));
    } else if (isWeb(this.dest)) {
      actions.append(iconButton('external', 'Open in browser', () => ctx.openUrl?.(this.dest)));
    }
    card.append(actions);
    return card;
  }

  destroy(dom) {
    dom.qnStop?.();
  }

  ignoreEvent() {
    return true;
  }
}

// ---- Quicknote blocks -------------------------------------------------------------

export const QN_BLOCKS = new Set(['qn-pie', 'qn-graph', 'qn-embed', 'qn-spoiler', 'math']);

export class QnBlockWidget extends WidgetType {
  constructor(kind, title, body, preview = false) {
    super();
    this.kind = kind;
    this.title = title;
    this.body = body;
    this.preview = preview;
  }
  eq(other) {
    return other.kind === this.kind && other.title === this.title && other.body === this.body && other.preview === this.preview;
  }
  get estimatedHeight() {
    // Roughly what each draws as (off screen, until CodeMirror measures it).
    if (this.kind === 'qn-embed') return 440;
    if (this.kind === 'qn-spoiler') return 44;
    if (this.kind === 'math') return 72;
    if (this.kind === 'qn-pie') return 150;
    return 200;
  }
  toDOM(view) {
    const ctx = contextOf(view);
    const wrap = el('div', `cm-qn-block cm-${this.kind}${this.preview ? ' is-preview' : ''}`);
    const body = this.body.trim();
    if (this.kind === 'math') {
      wrap.innerHTML = body ? renderTex(body, true) : '<span class="cm-block-empty">Empty math block</span>';
    } else if (this.kind === 'qn-pie') {
      wrap.innerHTML = body ? createPieSvg(body.replace(/\n/g, ',')) : '<span class="cm-block-empty">Pie chart: write one “Label: amount” per line</span>';
    } else if (this.kind === 'qn-graph') {
      const expressions = body.split('\n').map((line) => line.trim()).filter(Boolean);
      wrap.innerHTML = expressions.length
        ? expressions.slice(0, 4).map((expression) => createGraphSvg(expression)).join('')
        : '<span class="cm-block-empty">Graph: write an expression in x, like sin(x)</span>';
    } else if (this.kind === 'qn-embed') {
      const url = body.split('\n')[0].trim();
      const href = /^https?:\/\//i.test(url) ? url : `https://${url}`;
      if (url && isFramableUrl(href)) {
        const bar = el('div', 'cm-embed-bar cm-no-edit');
        bar.append(el('span', 'cm-embed-url', { text: url }));
        bar.append(iconButton('external', 'Open in browser', () => ctx.openUrl?.(href)));
        const frame = el('iframe', 'cm-embed-frame cm-embed-web', {
          src: href,
          title: url,
          sandbox: 'allow-scripts allow-same-origin allow-forms allow-popups',
          referrerpolicy: 'no-referrer'
        });
        wrap.append(bar, frame);
      } else {
        wrap.innerHTML = '<span class="cm-block-empty">Web embed: write an https:// address</span>';
      }
    } else if (this.kind === 'qn-spoiler') {
      const details = el('details', 'cm-spoiler cm-no-edit');
      const summary = el('summary', 'cm-spoiler-summary');
      const caret = el('span', 'cm-spoiler-caret');
      caret.innerHTML = ICONS.chevron;
      summary.append(caret, el('span', 'cm-spoiler-title', { text: this.title || 'Spoiler' }));
      const content = el('div', 'cm-spoiler-body');
      content.innerHTML = renderSafeMarkdown(body);
      content.addEventListener('click', (event) => {
        const anchor = event.target.closest('a[href]');
        if (anchor) {
          event.preventDefault();
          ctx.openUrl?.(anchor.getAttribute('href'));
        }
      });
      details.append(summary, content);
      wrap.append(details);
      if (!this.preview) {
        const edit = el('button', 'cm-widget-button cm-spoiler-edit', { type: 'button', text: 'Edit' });
        edit.addEventListener('mousedown', (event) => {
          event.preventDefault();
          const pos = view.posAtDOM(wrap);
          view.dispatch({ selection: { anchor: view.state.doc.lineAt(pos).to }, userEvent: 'select.pointer' });
          view.focus();
        });
        summary.append(edit);
      }
    }
    if (!this.preview && this.kind !== 'qn-spoiler') editOnClick(wrap, view, 0);
    return blockShell(wrap, this.preview);
  }
  ignoreEvent() {
    return true;
  }
}
