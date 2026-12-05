// The things live preview draws in place of Markdown source: list bullets,
// task checkboxes, rules, code block headers, math, media embeds and the
// QuickNote blocks (```qn-pie, ```qn-graph, ```qn-embed, ```qn-spoiler).
import { WidgetType } from '@codemirror/view';
import katex from 'katex';
import { contextOf } from './context.js';
import { createGraphSvg, createPieSvg } from '../lib/charts.js';
import { getYouTubeId, IMAGE_EXTENSIONS, VIDEO_EXTENSIONS } from '../lib/contentConvert.js';
import { isFramableUrl } from '../lib/assetPaths.js';
import { renderSafeMarkdown } from '../lib/safeMarkdown.js';
import { ICONS } from './icons.js';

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


function iconButton(name, label, onClick) {
  const button = el('button', 'cm-widget-button', { type: 'button', title: label, 'aria-label': label });
  button.innerHTML = ICONS[name];
  button.addEventListener('mousedown', (event) => event.preventDefault());
  button.addEventListener('click', (event) => {
    event.preventDefault();
    event.stopPropagation();
    onClick(event);
  });
  return button;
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
    header.append(el('span', 'cm-code-lang', { text: this.lang || 'text' }));
    const copy = iconButton('copy', 'Copy code', () => {
      const pos = view.posAtDOM(header);
      const start = view.state.doc.lineAt(pos);
      const lines = [];
      for (let n = start.number + 1; n <= view.state.doc.lines; n += 1) {
        const line = view.state.doc.line(n);
        if (/^\s{0,3}(`{3,}|~{3,})\s*$/.test(line.text)) break;
        lines.push(line.text);
      }
      navigator.clipboard?.writeText(lines.join('\n')).then(() => {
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
    return div;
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
      return wrap;
    }

    if (local && !resolved) {
      wrap.classList.add('is-missing');
      wrap.append(this.fileCard(view, name, null, 'Not found in this vault'));
      editOnClick(wrap, view);
      return wrap;
    }

    const withSrc = (callback) => {
      if (!local) {
        callback(this.dest);
        return;
      }
      Promise.resolve(ctx.assetUrl?.(resolved)).then((url) => url && callback(url)).catch(() => {});
    };

    if (kind === 'image') {
      const img = el('img', 'cm-embed-image', { alt: name, draggable: 'false', loading: 'lazy' });
      if (this.width) img.style.width = `${this.width}px`;
      img.addEventListener('load', () => wrap.classList.add('is-loaded'));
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
        referrerpolicy: 'strict-origin-when-cross-origin',
        loading: 'lazy'
      });
      wrap.append(frame);
    } else if (kind === 'pdf') {
      wrap.append(this.fileCard(view, name, resolved, 'PDF'));
      const frame = el('iframe', 'cm-embed-pdf', { title: name, loading: 'lazy' });
      withSrc((url) => { frame.src = url; });
      wrap.append(frame);
    } else {
      wrap.append(this.fileCard(view, name, resolved, local ? '' : this.dest));
    }
    editOnClick(wrap, view);
    return wrap;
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
      actions.append(iconButton('external', 'Open with default app', () => ctx.openFile?.(path)));
      actions.append(iconButton('folder', 'Show in folder', () => ctx.revealFile?.(path)));
    } else if (isWeb(this.dest)) {
      actions.append(iconButton('external', 'Open in browser', () => ctx.openUrl?.(this.dest)));
    }
    card.append(actions);
    return card;
  }

  ignoreEvent() {
    return true;
  }
}

// ---- QuickNote blocks -------------------------------------------------------------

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
    return this.kind === 'qn-embed' ? 420 : this.kind === 'qn-spoiler' ? 44 : 180;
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
          referrerpolicy: 'no-referrer',
          loading: 'lazy'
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
    return wrap;
  }
  ignoreEvent() {
    return true;
  }
}
