import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import CommandPalette, { COMMANDS, KEEP_COMMAND } from './CommandPalette';
import katex from 'katex';
import 'katex/dist/katex.min.css';
import { highlight, isHighlighterReady } from '../lib/shiki';
import { convertFileSrc, invoke } from '@tauri-apps/api/core';
import { renderSafeMarkdown } from '../lib/safeMarkdown';
import { copyAssetToNoteFolder, getVaultNotesDir } from '../lib/storage';
import { isFramableUrl, isVaultFile, resolveMediaSrc } from '../lib/assetPaths';
import { toast } from '../lib/toast';
import { createTableEvaluator, columnLabel } from '../lib/tableFormula';
import {
  assetPayload,
  autoPairEdit,
  getBlockOpenTarget,
  headingBreakText,
  isExecutablePath,
  isExternalUrl,
  matchTrailingCommand
} from '../lib/editorHelpers';
import {
  BLOCK_COMMAND_PATTERN,
  SEPARATOR_COMMAND_PATTERN,
  blockHint,
  canonicalBlockType,
  enterAcceptType,
  matchBlockCommands,
  matchCommandQuery
} from '../lib/blockCommands';
import {
  IMAGE_EXTENSIONS,
  MAX_ASSET_BYTES,
  VIDEO_EXTENSIONS,
  classifyFile,
  dropEffectFor,
  getYouTubeId,
  isDroppableTransfer,
  resolveTransfer
} from '../lib/contentConvert';

import {
  blockTokenRegex,
  formatBlockToken,
  keepBlockTokensOnOneLine
} from '../lib/blockTokens';
import { headingPrefix, lineSegments, segmentSignature } from '../lib/livePreview';

import { IoTrash } from 'react-icons/io5';

// Saved tokens of the block types the editor renders (old aliases included).
// The token grammar itself (escaping, content pattern) is lib/blockTokens.js.
const BLOCK_REGEX = blockTokenRegex('code|math|latex|graph|pie|link|video|image|img|file|doc|document|table|spoiler|embed|checklist|separator|md|markdown');

// The `:keyword` names that open the modal editor (BLOCK_COMMAND_PATTERN) and
// that insert a separator directly (SEPARATOR_COMMAND_PATTERN, `:sep` and
// friends) come from BLOCK_COMMANDS in lib/blockCommands.js, the same list as
// the `:` autocomplete, so both accept the same names and aliases.

// Canonical type used for storage/rendering (collapses aliases: latex → math,
// markdown → md, img → image, document → doc, spoler → spoiler).
function normalizeBlockType(type) {
  return canonicalBlockType(type);
}

const HELP_COMMANDS = [
  { id: 'keybindings', label: 'keybindings', hint: 'Show keyboard shortcuts' },
  { id: 'cheats', label: 'cheats', hint: 'Show markdown and block keywords' },
  { id: 'credits', label: 'credits', hint: 'Show app credits and contributors' }
];

const CREDIT_COMMANDS = [
  { id: 'credit-author', label: 'Author', hint: 'Labros Karatasios' },
  { id: 'credit-tech', label: 'Built with', hint: 'React, Tauri, Vite' },
  { id: 'credit-libraries', label: 'Libraries', hint: 'Shiki, KaTeX, Marked' },
  { id: 'credit-version', label: 'Version', hint: '2.1.0' }
];

const KEYBINDING_COMMANDS = [
  { id: 'noop-ctrl-space', label: 'ctrl+space command palette' },
  { id: 'noop-escape', label: 'esc back or cancel' },
  { id: 'noop-j', label: 'j / arrowdown next item' },
  { id: 'noop-k', label: 'k / arrowup previous item' },
  { id: 'noop-filter', label: '/ filter notes' },
  { id: 'noop-enter', label: 'enter select item' },
  { id: 'noop-rename', label: 'f2 or ctrl+r rename note' },
  { id: 'noop-rename-dialog', label: 'rename dialog: enter save · esc cancel · tab next control · ← → / h l between buttons' },
  { id: 'noop-settings', label: 'ctrl+, settings' },
  { id: 'noop-menu', label: 'ctrl+shift+w notes menu' },
  { id: 'noop-close', label: 'ctrl+w close window' },
  { id: 'noop-block', label: 'tab insert block' },
  { id: 'noop-autocomplete', label: ': block suggestions (at a word start)' },
  { id: 'noop-autocomplete-move', label: 'arrowdown / arrowup or ctrl+j / ctrl+k next / previous suggestion' },
  { id: 'noop-autocomplete-insert', label: 'tab insert suggestion (enter once picked with arrows) · esc close suggestions' },
  { id: 'noop-edit-block', label: 'ctrl+enter edit block / open link at caret' },
  { id: 'noop-open-block', label: 'ctrl+o open block target' },
  { id: 'noop-reveal-block', label: 'ctrl+shift+o show block file in folder' },
  { id: 'noop-pick-asset', label: 'ctrl+o pick a file (image/file/video/doc editor)' },
  { id: 'noop-clear-asset', label: 'backspace / delete clear the picked file (image/file/video/doc editor)' },
  { id: 'noop-paste-plain', label: 'ctrl+shift+v paste as plain text' }
];

const CHEAT_COMMANDS = [
  { id: 'cheat-h1', label: '# heading 1', insert: '# ' },
  { id: 'cheat-h2', label: '## heading 2', insert: '## ' },
  { id: 'cheat-bold', label: '**bold**', insert: '**bold**' },
  { id: 'cheat-italic', label: '_italic_', insert: '_italic_' },
  { id: 'cheat-list', label: '- list item', insert: '- ' },
  { id: 'cheat-ordered', label: '1. ordered item', insert: '1. ' },
  { id: 'cheat-wikilink', label: '[[note title]] note link', insert: '[[note title]]' },
  { id: 'cheat-code', label: ':code code block', insert: ':code' },
  { id: 'cheat-math', label: ':math / :latex math block', insert: ':math' },
  { id: 'cheat-graph', label: ':graph y=f(x) graph', insert: ':graph' },
  { id: 'cheat-pie', label: ':pie pie chart (e.g. Work:40, Life:35, Sleep:25)', insert: ':pie' },
  { id: 'cheat-link', label: ':link link block', insert: ':link' },
  { id: 'cheat-image', label: ':image / :img image block', insert: ':image' },
  { id: 'cheat-video', label: ':video video (file/YouTube/URL)', insert: ':video' },
  { id: 'cheat-file', label: ':file file embed', insert: ':file' },
  { id: 'cheat-doc', label: ':doc / :document attach (pdf/doc/odt)', insert: ':doc' },
  { id: 'cheat-table', label: ':table interactive table', insert: ':table' },
  { id: 'cheat-spoiler', label: ':spoiler collapsible block', insert: ':spoiler' },
  { id: 'cheat-embed', label: ':embed embed a webpage', insert: ':embed' },
  { id: 'cheat-checklist', label: ':checklist checklist block', insert: ':checklist' },
  { id: 'cheat-md', label: ':md / :markdown markdown block', insert: ':md' },
  { id: 'cheat-separator', label: ':separator / :sep separator block', insert: ':sep' },
  { id: 'cheat-quote', label: '> quote', insert: '> ' },
  { id: 'cheat-paste', label: 'paste or drop a link/file → block' }
];

function asHref(value) {
  if (!value) return '#';
  if (/^(asset|file|data|blob):/i.test(value)) return value;
  if (/^https?:\/\//i.test(value) || /^(mailto|tel):/i.test(value)) return value;
  return `https://${value}`;
}

// What an image / video / file / doc chip loads, or '' (the chip shows its
// fallback). A local file only when it is inside the vault's notes folder:
// handing the asset protocol a UNC path (\\host\share\…) would already make
// Windows contact that host (lib/assetPaths.js).
function asAssetSrc(value) {
  const media = resolveMediaSrc(value, getVaultNotesDir());
  if (!media) return '';
  return media.url ?? convertFileSrc(media.path);
}

// A local target the open / reveal commands may be asked about: inside the
// notes folder by name. They check again themselves before touching anything.
function assertVaultFile(target) {
  if (!isVaultFile(target.value, getVaultNotesDir())) throw new Error('Not a file in the vault');
}

// Open a chip's target outside the webview (target="_blank" does nothing in
// Tauri): URLs in the system browser, attachments through the `open_asset`
// command (src-tauri/src/lib.rs). Its allow-list alone decides: documents and
// media open with their default app, anything else (programs, scripts,
// unknown types) is shown in its folder instead, and paths outside the
// vault's `.assets` folders are refused.
async function openBlockTarget(target) {
  if (!target) return;
  try {
    if (target.kind === 'url') {
      await invoke('plugin:opener|open_url', { url: target.value });
    } else {
      assertVaultFile(target);
      if (await invoke('open_asset', { path: target.value }) === 'revealed') {
        toast("Shown in folder — this file type isn't opened directly");
      }
    }
  } catch (error) {
    console.error('Failed to open block target:', error);
    toast('Could not open that item', { tone: 'error' });
  }
}

// Show an attachment selected in the system file manager, through the
// `reveal_asset` command, which refuses what `open_asset` refuses. The webview
// has no `opener:allow-reveal-item-in-dir`: the plugin's own command would look
// up any path it's given, a UNC one included.
async function revealBlockTarget(target) {
  try {
    if (target?.kind !== 'path') throw new Error('Not a local file');
    assertVaultFile(target);
    await invoke('reveal_asset', { path: target.value });
  } catch (error) {
    console.error('Failed to show block file in folder:', error);
    toast('Could not open that item', { tone: 'error' });
  }
}

function getFileKind(data) {
  const mime = String(data?.mime || '').toLowerCase();
  const title = String(data?.title || data?.src || '').toLowerCase();
  const extension = title.includes('.') ? title.split('.').pop() : '';

  // Other image/* and video/* (TIFF, MKV, …) still get the IMG / VID glyph; their
  // preview just falls back to it.
  if (mime.startsWith('image/') || IMAGE_EXTENSIONS.has(extension)) return 'image';
  if (mime.startsWith('video/') || VIDEO_EXTENSIONS.has(extension) || ['mkv', 'avi'].includes(extension)) return 'video';
  if (mime.startsWith('audio/') || ['mp3', 'wav', 'flac', 'ogg', 'm4a'].includes(extension)) return 'audio';
  if (isExecutablePath(title)) return 'exe';
  if (['md', 'txt', 'pdf', 'doc', 'docx', 'rtf'].includes(extension)) return 'document';
  return 'file';
}

// The file chip's glyph text per getFileKind() kind (also the block editor's card).
const FILE_GLYPH_LABELS = {
  image: 'IMG',
  video: 'VID',
  audio: 'AUD',
  exe: 'EXE',
  document: 'DOC',
  file: 'FILE'
};

function createFileGlyph(kind) {
  const glyph = document.createElement('span');
  glyph.className = 'qn-file-embed-glyph';
  glyph.textContent = FILE_GLYPH_LABELS[kind] || 'FILE';
  return glyph;
}

function parseBlockData(value, fallbackType = '') {
  const raw = String(value || '');
  try {
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === 'object') return parsed;
  } catch {
    // Old blocks are plain strings.
  }
  return { src: raw, title: raw.split(/[\\/]/).pop() || fallbackType || 'attachment' };
}

function formatBytes(size) {
  const value = Number(size || 0);
  if (!value) return '';
  if (value < 1024) return `${value} B`;
  if (value < 1024 * 1024) return `${Math.round(value / 1024)} KB`;
  return `${(value / 1024 / 1024).toFixed(1)} MB`;
}

// ---- Table helpers -------------------------------------------------------
// Stored as JSON: { header: bool, rows: string[][] }
function parseTableData(value) {
  const raw = String(value || '').trim();
  if (raw) {
    try {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed?.rows) && parsed.rows.length) {
        return {
          header: parsed.header !== false,
          rows: parsed.rows.map((row) => (Array.isArray(row) ? row.map((cell) => String(cell ?? '')) : ['']))
        };
      }
    } catch {
      // Fall back to a markdown-pipe table if it isn't JSON.
      const lines = raw.split('\n').map((line) => line.trim()).filter(Boolean);
      const rows = lines
        .filter((line) => !/^\|?\s*:?-{2,}/.test(line)) // drop separator row
        .map((line) => line.replace(/^\||\|$/g, '').split('|').map((cell) => cell.trim()));
      if (rows.length) return { header: true, rows };
    }
  }
  return { header: true, rows: [['Column 1', 'Column 2'], ['', '']] };
}

function serializeTableData(data) {
  const rows = (data?.rows || []).map((row) => row.map((cell) => String(cell ?? '')));
  return JSON.stringify({ header: data?.header !== false, rows });
}

// Pad every row to the same width so the grid is never ragged.
function rectangularRows(rows) {
  const width = rows.reduce((max, row) => Math.max(max, row.length), 1);
  return rows.map((row) => {
    const next = row.map((cell) => String(cell ?? ''));
    while (next.length < width) next.push('');
    return next;
  });
}

// ---- Spoiler helpers -----------------------------------------------------
// Stored as JSON: { title: string, body: string }
function parseSpoilerData(value) {
  const raw = String(value || '');
  try {
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === 'object' && ('title' in parsed || 'body' in parsed)) {
      return { title: String(parsed.title || ''), body: String(parsed.body || '') };
    }
  } catch {
    // Legacy: first line is the title, the rest is the body.
  }
  const newline = raw.indexOf('\n');
  if (newline === -1) return { title: raw, body: '' };
  return { title: raw.slice(0, newline), body: raw.slice(newline + 1) };
}

function serializeSpoilerData(data) {
  return JSON.stringify({ title: String(data?.title || ''), body: String(data?.body || '') });
}

// ---- File helpers --------------------------------------------------------
// (getYouTubeId lives in lib/contentConvert.js, shared with paste / drop.)
function getFileExtension(value) {
  const name = String(value || '').split(/[?#]/)[0];
  return name.includes('.') ? name.split('.').pop().toLowerCase() : '';
}

function escapeSvgText(value) {
  return String(value || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function normalizeMathExpression(value) {
  return String(value || '')
    .replace(/^y\s*=\s*/i, '')
    .replace(/\^/g, '**')
    .replace(/\b(sin|cos|tan|sqrt|abs|log|exp|pow|min|max|floor|ceil|round|PI|E)\b/g, 'Math.$1');
}

function evaluateGraphExpression(expression, x) {
  const normalized = normalizeMathExpression(expression);
  if (!/^[\d\s+\-*/().,xMathPIEabscdefgilmnopqrstuw]+$/.test(normalized)) return null;
  try {
    const result = Function('x', `"use strict"; return (${normalized});`)(x);
    return Number.isFinite(result) ? result : null;
  } catch {
    return null;
  }
}

function createGraphSvg(value) {
  const width = 320;
  const height = 150;
  const padding = 10;
  const points = [];

  for (let i = 0; i <= 80; i += 1) {
    const x = -10 + (20 * i) / 80;
    const y = evaluateGraphExpression(value, x);
    if (y == null) continue;
    points.push({ x, y });
  }

  const valid = points.filter((point) => Math.abs(point.y) < 1000);
  const yValues = valid.map((point) => point.y);
  const minY = Math.min(-1, ...yValues);
  const maxY = Math.max(1, ...yValues);
  const spanY = maxY - minY || 1;
  const mapX = (x) => padding + ((x + 10) / 20) * (width - padding * 2);
  const mapY = (y) => height - padding - ((y - minY) / spanY) * (height - padding * 2);
  const polyline = valid.map((point) => `${mapX(point.x).toFixed(1)},${mapY(point.y).toFixed(1)}`).join(' ');
  const zeroY = mapY(0);
  const zeroX = mapX(0);

  return `
    <svg class="qn-chart-svg" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}" role="img" aria-label="graph">
      <rect width="${width}" height="${height}" rx="8" fill="#18181b"/>
      <line x1="${padding}" y1="${zeroY}" x2="${width - padding}" y2="${zeroY}" stroke="#3f3f46" stroke-width="1"/>
      <line x1="${zeroX}" y1="${padding}" x2="${zeroX}" y2="${height - padding}" stroke="#3f3f46" stroke-width="1"/>
      <polyline fill="none" stroke="#60a5fa" stroke-width="2" points="${polyline}"/>
      <text x="12" y="18" fill="#a1a1aa" font-size="11">y=${escapeSvgText(String(value || '').replace(/^y\s*=\s*/i, ''))}</text>
    </svg>
  `;
}

function createPieSvg(value) {
  const items = String(value || '')
    .split(/[,;\n]/)
    .map((item, index) => {
      const [label, rawAmount] = item.includes(':') ? item.split(':') : [`Slice ${index + 1}`, item];
      return { label: label.trim(), amount: Number(rawAmount) };
    })
    .filter((item) => item.label && Number.isFinite(item.amount) && item.amount > 0);
  const slices = items.length ? items : [{ label: 'A', amount: 50 }, { label: 'B', amount: 50 }];
  const total = slices.reduce((sum, item) => sum + item.amount, 0);
  const colors = ['#60a5fa', '#f472b6', '#34d399', '#fbbf24', '#a78bfa'];
  const centerX = 54;
  const centerY = 54;
  const radius = 48;
  let currentAngle = -90;
  const pointOnCircle = (angle) => {
    const radians = (Math.PI / 180) * angle;
    return {
      x: centerX + radius * Math.cos(radians),
      y: centerY + radius * Math.sin(radians)
    };
  };
  const paths = slices.map((item, index) => {
    const sweep = (item.amount / total) * 360;
    const start = pointOnCircle(currentAngle);
    const end = pointOnCircle(currentAngle + sweep);
    const largeArc = sweep > 180 ? 1 : 0;
    const path = sweep >= 359.99
      ? `<circle cx="${centerX}" cy="${centerY}" r="${radius}" fill="${colors[index % colors.length]}"/>`
      : `<path d="M ${centerX} ${centerY} L ${start.x.toFixed(2)} ${start.y.toFixed(2)} A ${radius} ${radius} 0 ${largeArc} 1 ${end.x.toFixed(2)} ${end.y.toFixed(2)} Z" fill="${colors[index % colors.length]}"/>`;
    currentAngle += sweep;
    return path;
  }).join('');
  const labels = slices.slice(0, 5).map((item, index) => {
    const percent = Math.round((item.amount / total) * 100);
    return `
      <rect x="120" y="${17 + index * 17}" width="8" height="8" rx="2" fill="${colors[index % colors.length]}"/>
      <text x="134" y="${26 + index * 17}" fill="#d4d4d8" font-size="11">${escapeSvgText(item.label)}: ${percent}%</text>
    `;
  }).join('');

  return `
    <svg class="qn-chart-svg" viewBox="0 0 280 108" width="320" height="124" role="img" aria-label="pie chart">
      <rect width="280" height="108" rx="8" fill="#18181b"/>
      ${paths}
      <circle cx="${centerX}" cy="${centerY}" r="16" fill="#18181b"/>
      ${labels}
    </svg>
  `;
}

function parseChecklistLine(line) {
  const match = String(line || '').match(/^[-*]\s*\[( |x|X)\]\s*(.*)$/);
  if (!match) {
    return {
      checked: false,
      text: String(line || '').trim()
    };
  }

  return {
    checked: /x/i.test(match[1] || ''),
    text: match[2] || ''
  };
}

function formatChecklistLine({ checked, text }) {
  return `- [${checked ? 'x' : ' '}] ${text || ''}`;
}

// md / spoiler bodies: raw HTML shows as text and only web / mail / in-page
// links survive (lib/safeMarkdown.js), since the result goes into innerHTML.
function renderMarkdownWithHighlighting(markdownText) {
  return renderSafeMarkdown(markdownText, { highlightCode: highlight });
}

// "open" / "show in folder" links for file and doc chips. The editor's delegated
// click handler runs them (data-chip-action) through openBlockTarget /
// revealBlockTarget; "show in folder" only exists for local files.
function createChipFileActions(type, value, href) {
  const makeAction = (action, label) => {
    const anchor = document.createElement('a');
    anchor.href = href;
    anchor.target = '_blank';
    anchor.rel = 'noopener noreferrer';
    anchor.className = 'qn-file-embed-action';
    anchor.setAttribute('data-chip-action', action);
    anchor.textContent = label;
    // A double-click on an action is not the chip's "edit" double-click.
    anchor.addEventListener('dblclick', (event) => {
      event.preventDefault();
      event.stopPropagation();
    });
    return anchor;
  };

  const actions = [makeAction('open', 'open')];
  if (getBlockOpenTarget(type, value)?.kind === 'path') {
    actions.push(makeAction('reveal', 'show in folder'));
  }
  return actions;
}

// Chips built by createBlockChip (or revived). A chip the browser copied
// instead (moved by dragging it inside the note) is missing: see reviveCopiedChips.
const LIVE_CHIPS = new WeakSet();

// Double-click opens the chip's block editor.
function listenForChipEdit(chip) {
  chip.addEventListener('dblclick', (event) => {
    event.preventDefault();
    event.stopPropagation();
    window.dispatchEvent(new CustomEvent('quicknote:edit-block', { detail: { element: chip } }));
  });
}

function createBlockChip(type, value) {
  const chip = document.createElement('span');
  LIVE_CHIPS.add(chip);
  const normalizedType = normalizeBlockType(type);
  chip.setAttribute('data-block-type', normalizedType);
  chip.setAttribute('data-block-content', value);
  chip.setAttribute('contenteditable', 'false');
  chip.className = 'inline-flex items-center align-middle max-w-full px-2 py-0.5 mx-0.5 rounded-md border border-zinc-800 bg-zinc-800 text-zinc-100 text-xs whitespace-nowrap overflow-hidden';
  listenForChipEdit(chip);

  const preview = value.replace(/\s+/g, ' ').trim().slice(0, 56);

  if (type === 'code') {
    chip.className = 'inline-flex items-center align-middle max-w-full mx-0.5 rounded-md border border-zinc-800 bg-zinc-900 text-zinc-100 text-xs overflow-hidden';
    const rendered = document.createElement('span');
    rendered.className = 'max-w-[420px] block';
    rendered.innerHTML = highlight(value || '');
    const pre = rendered.querySelector('pre');
    if (pre) {
      pre.style.margin = '0';
      pre.style.padding = '6px 8px';
      pre.style.borderRadius = '0';
      pre.style.fontSize = '12px';
      pre.style.lineHeight = '1.35';
      pre.style.whiteSpace = 'pre';
      pre.style.overflow = 'hidden';
      pre.style.textOverflow = 'ellipsis';
      pre.style.maxWidth = '420px';
      pre.style.display = 'block';
    }
    chip.appendChild(rendered);
    return chip;
  }

  if (type === 'link') {
    const anchor = document.createElement('a');
    anchor.href = asHref(value.trim());
    anchor.target = '_blank';
    anchor.rel = 'noopener noreferrer';
    anchor.className = 'text-blue-400 underline hover:text-blue-300 max-w-[420px] truncate';
    anchor.textContent = value.trim() || 'empty link';
    chip.appendChild(anchor);
    return chip;
  }

  if (normalizedType === 'math') {
    chip.className = 'inline-flex items-center align-middle max-w-full px-2 py-1 mx-0.5 rounded-md border border-zinc-800 bg-zinc-900 text-zinc-100 text-xs overflow-hidden';
    const latexWrap = document.createElement('span');
    latexWrap.className = 'max-w-[420px] overflow-hidden';
    latexWrap.innerHTML = katex.renderToString(value || '', { throwOnError: false });
    chip.appendChild(latexWrap);
    return chip;
  }

  if (normalizedType === 'graph') {
    chip.className = 'qn-chart-chip inline-flex items-center align-top max-w-full mx-0.5 rounded-md border border-zinc-800 bg-zinc-900 text-zinc-100 text-xs overflow-hidden';
    const graphWrap = document.createElement('span');
    graphWrap.className = 'qn-chart-wrap block max-w-[420px] overflow-hidden';
    graphWrap.innerHTML = createGraphSvg(value || 'x');
    chip.appendChild(graphWrap);
    return chip;
  }

  if (normalizedType === 'pie') {
    chip.className = 'qn-chart-chip inline-flex items-center align-top max-w-full mx-0.5 rounded-md border border-zinc-800 bg-zinc-900 text-zinc-100 text-xs overflow-hidden';
    const pieWrap = document.createElement('span');
    pieWrap.className = 'qn-chart-wrap block max-w-[420px] overflow-hidden';
    pieWrap.innerHTML = createPieSvg(value || 'A:50, B:50');
    chip.appendChild(pieWrap);
    return chip;
  }

  if (normalizedType === 'image') {
    const data = parseBlockData(value, 'image');
    const src = data.src || value;
    chip.className = 'inline-flex items-center align-middle max-w-full mx-0.5 rounded-md border border-zinc-800 bg-zinc-900 text-zinc-100 text-xs overflow-hidden';
    const showMissing = () => {
      chip.textContent = `image: ${data.title || preview || 'missing source'}`;
    };
    const imageSrc = asAssetSrc(src);
    if (!imageSrc) {
      showMissing();
      return chip;
    }
    const img = document.createElement('img');
    img.src = imageSrc;
    img.alt = data.title || preview || 'image';
    img.className = 'max-w-[420px] max-h-[260px] object-contain';
    img.onerror = showMissing;
    chip.appendChild(img);
    return chip;
  }

  if (normalizedType === 'video') {
    const data = parseBlockData(value, 'video');
    const src = String(data.src || value || '').trim();
    chip.className = 'qn-video inline-flex items-center align-top max-w-full mx-0.5 rounded-xl border border-zinc-800 bg-black overflow-hidden';
    const youtubeId = getYouTubeId(src);

    if (youtubeId) {
      const frame = document.createElement('iframe');
      frame.className = 'qn-video-frame';
      frame.src = `https://www.youtube-nocookie.com/embed/${youtubeId}`;
      frame.setAttribute('allow', 'accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture');
      frame.setAttribute('allowfullscreen', 'true');
      frame.setAttribute('loading', 'lazy');
      chip.appendChild(frame);
      return chip;
    }

    if (!src) {
      chip.className = 'inline-flex items-center align-middle max-w-full px-2 py-1 mx-0.5 rounded-md border border-zinc-800 bg-zinc-900 text-zinc-400 text-xs';
      chip.textContent = 'video: no source';
      return chip;
    }

    const showUnavailable = () => {
      chip.className = 'inline-flex items-center align-middle max-w-full px-2 py-1 mx-0.5 rounded-md border border-zinc-800 bg-zinc-900 text-zinc-400 text-xs';
      chip.textContent = `video: ${data.title || preview || 'unavailable'}`;
    };
    const videoSrc = asAssetSrc(src);
    if (!videoSrc) {
      showUnavailable();
      return chip;
    }
    const video = document.createElement('video');
    video.className = 'qn-video-player';
    video.src = videoSrc;
    video.controls = true;
    video.preload = 'metadata';
    video.playsInline = true;
    video.setAttribute('playsinline', 'true');
    video.onerror = showUnavailable;
    chip.appendChild(video);
    return chip;
  }

  if (normalizedType === 'table') {
    const data = parseTableData(value);
    const rows = rectangularRows(data.rows);
    const evaluator = createTableEvaluator(rows);
    chip.className = 'qn-table-chip inline-flex items-start align-top max-w-full mx-0.5 rounded-md border border-zinc-800 bg-zinc-900 overflow-hidden';
    const wrap = document.createElement('span');
    wrap.className = 'qn-table-wrap';
    const table = document.createElement('table');
    table.className = 'qn-table';

    rows.forEach((row, rowIndex) => {
      const isHeader = data.header && rowIndex === 0;
      const tr = document.createElement('tr');
      row.forEach((cell, colIndex) => {
        const cellEl = document.createElement(isHeader ? 'th' : 'td');
        const raw = String(cell ?? '');
        const display = evaluator.displayAt(rowIndex, colIndex);
        cellEl.textContent = display;
        if (raw.trim().startsWith('=')) {
          cellEl.classList.add('qn-table-formula');
          if (typeof display === 'string' && display.startsWith('#')) {
            cellEl.classList.add('qn-table-error');
          }
        }
        tr.appendChild(cellEl);
      });
      table.appendChild(tr);
    });

    wrap.appendChild(table);
    chip.appendChild(wrap);
    return chip;
  }

  if (normalizedType === 'spoiler') {
    const data = parseSpoilerData(value);
    chip.className = 'qn-spoiler inline-flex items-stretch align-top max-w-full mx-0.5 rounded-md border border-zinc-800 bg-zinc-900 overflow-hidden';
    const details = document.createElement('details');
    details.className = 'qn-spoiler-details';

    const summary = document.createElement('summary');
    summary.className = 'qn-spoiler-summary';
    summary.setAttribute('tabindex', '0');
    const caret = document.createElement('span');
    caret.className = 'qn-spoiler-caret';
    caret.textContent = '▸';
    const label = document.createElement('span');
    label.className = 'qn-spoiler-title';
    label.textContent = data.title || 'Spoiler';
    summary.appendChild(caret);
    summary.appendChild(label);

    const body = document.createElement('span');
    body.className = 'qn-spoiler-body';
    body.innerHTML = renderMarkdownWithHighlighting(data.body || '');
    body.querySelectorAll('h1,h2,h3,h4,h5,h6,p,ul,ol,pre,blockquote,table').forEach((node) => {
      node.style.margin = '0 0 6px 0';
    });

    summary.addEventListener('keydown', (event) => {
      if (event.key === 'ArrowRight') {
        event.preventDefault();
        details.open = true;
      } else if (event.key === 'ArrowLeft') {
        event.preventDefault();
        details.open = false;
      }
    });

    details.appendChild(summary);
    details.appendChild(body);
    chip.appendChild(details);
    return chip;
  }

  if (normalizedType === 'embed') {
    const url = String(value || '').trim();
    chip.className = 'qn-embed inline-flex flex-col align-top max-w-full mx-0.5 rounded-xl border border-zinc-800 bg-zinc-900 overflow-hidden';
    const bar = document.createElement('span');
    bar.className = 'qn-embed-bar';
    const dot = document.createElement('span');
    dot.className = 'qn-embed-dot';
    const link = document.createElement('a');
    link.className = 'qn-embed-url';
    link.href = asHref(url);
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    link.textContent = url || 'empty embed';
    bar.appendChild(dot);
    bar.appendChild(link);
    chip.appendChild(bar);

    // A web page only: framing an asset URL would hand the path it names (UNC
    // or not) to the asset protocol. Anything else shows just the bar.
    const frameSrc = asHref(url);
    if (url && isFramableUrl(frameSrc)) {
      const frame = document.createElement('iframe');
      frame.className = 'qn-embed-frame';
      frame.src = frameSrc;
      frame.setAttribute('loading', 'lazy');
      frame.setAttribute('referrerpolicy', 'no-referrer');
      frame.setAttribute('sandbox', 'allow-scripts allow-same-origin allow-popups allow-forms');
      chip.appendChild(frame);
    }
    return chip;
  }

  if (normalizedType === 'doc') {
    const data = parseBlockData(value, 'document');
    const href = asAssetSrc(data.src || value);
    const extension = getFileExtension(data.title || data.src || value);
    chip.className = 'qn-doc inline-flex flex-col align-top max-w-full mx-0.5 rounded-xl border border-zinc-800 bg-zinc-900 overflow-hidden';

    const bar = document.createElement('span');
    bar.className = 'qn-doc-bar';
    const glyph = document.createElement('span');
    glyph.className = 'qn-doc-glyph';
    glyph.textContent = (extension || 'doc').toUpperCase().slice(0, 4);
    const titleWrap = document.createElement('span');
    titleWrap.className = 'qn-doc-titlewrap';
    const title = document.createElement('span');
    title.className = 'qn-doc-title';
    title.textContent = data.title || preview || 'document';
    const meta = document.createElement('span');
    meta.className = 'qn-doc-meta';
    meta.textContent = formatBytes(data.size) || (extension ? extension.toUpperCase() : 'DOCUMENT');
    titleWrap.appendChild(title);
    titleWrap.appendChild(meta);

    const actions = document.createElement('span');
    actions.className = 'qn-doc-actions';
    createChipFileActions(normalizedType, value, href).forEach((action) => actions.appendChild(action));

    bar.appendChild(glyph);
    bar.appendChild(titleWrap);
    bar.appendChild(actions);
    chip.appendChild(bar);

    if (extension === 'pdf' && href) {
      const frame = document.createElement('iframe');
      frame.className = 'qn-doc-frame';
      frame.src = href;
      frame.setAttribute('loading', 'lazy');
      chip.appendChild(frame);
    }
    return chip;
  }

  if (normalizedType === 'file') {
    const data = parseBlockData(value, 'file');
    const href = asAssetSrc(data.src || value);
    const kind = getFileKind(data);
    chip.className = 'qn-file-embed inline-flex items-center align-middle max-w-full mx-0.5 text-zinc-100 text-xs overflow-hidden';
    const wrap = document.createElement('span');
    wrap.className = 'qn-file-embed-inner';

    const previewBox = document.createElement('span');
    previewBox.className = `qn-file-embed-preview qn-file-kind-${kind}`;
    // No loadable source (see asAssetSrc): just the kind's glyph.
    if (kind === 'image' && href) {
      const image = document.createElement('img');
      image.src = href;
      image.alt = data.title || 'image file';
      image.loading = 'lazy';
      image.onerror = () => {
        previewBox.innerHTML = '';
        previewBox.appendChild(createFileGlyph(kind));
      };
      previewBox.appendChild(image);
    } else if (kind === 'video' && href) {
      const video = document.createElement('video');
      video.src = href;
      video.muted = true;
      video.preload = 'metadata';
      video.playsInline = true;
      video.onerror = () => {
        previewBox.innerHTML = '';
        previewBox.appendChild(createFileGlyph(kind));
      };
      previewBox.appendChild(video);
    } else {
      previewBox.appendChild(createFileGlyph(kind));
    }

    const body = document.createElement('span');
    body.className = 'qn-file-embed-body';
    const title = document.createElement('span');
    title.className = 'qn-file-embed-title';
    title.textContent = data.title || preview || 'file';
    const meta = document.createElement('span');
    meta.className = 'qn-file-embed-meta';
    meta.textContent = formatBytes(data.size) || kind.toUpperCase();
    const actions = document.createElement('span');
    actions.className = 'qn-file-embed-actions';
    createChipFileActions(normalizedType, value, href).forEach((action) => actions.appendChild(action));

    body.appendChild(title);
    body.appendChild(meta);
    body.appendChild(actions);
    wrap.appendChild(previewBox);
    wrap.appendChild(body);
    chip.appendChild(wrap);
    return chip;
  }

  if (type === 'checklist') {
    chip.className = 'inline-flex items-center align-middle max-w-full mx-0.5 rounded-md border border-zinc-800 bg-zinc-900 text-zinc-100 text-xs overflow-hidden';
    const checklistWrap = document.createElement('span');
    checklistWrap.className = 'max-w-[420px] block p-2';

    const lines = String(value || '').split('\n').map((line) => line.trim()).filter(Boolean);
    const rows = lines.length > 0 ? lines : ['- [ ] checklist item'];

    rows.forEach((line, rowIndex) => {
      const row = document.createElement('div');
      row.className = 'flex items-center gap-2';
      const parsed = parseChecklistLine(line);
      const input = document.createElement('input');
      input.type = 'checkbox';
      input.checked = parsed.checked;
      const label = document.createElement('span');
      label.textContent = parsed.text;
      label.style.whiteSpace = 'nowrap';
      label.style.overflow = 'hidden';
      label.style.textOverflow = 'ellipsis';
      label.style.maxWidth = '360px';

      input.addEventListener('change', () => {
        const hostChip = input.closest('[data-block-type="checklist"]');
        if (!hostChip) return;

        const currentContent = hostChip.getAttribute('data-block-content') || '';
        const currentLines = String(currentContent)
          .split('\n')
          .map((item) => item.trim())
          .filter(Boolean);

        const normalizedRows = currentLines.length > 0 ? currentLines : ['- [ ] checklist item'];
        const targetIndex = rowIndex;
        if (targetIndex < 0 || targetIndex >= normalizedRows.length) return;

        const updatedRows = normalizedRows.map((item, index) => {
          if (index !== targetIndex) return item;
          const current = parseChecklistLine(item);
          return formatChecklistLine({ checked: input.checked, text: current.text });
        });

        const nextContent = updatedRows.join('\n');
        hostChip.setAttribute('data-block-content', nextContent);
        hostChip.dispatchEvent(new Event('input', { bubbles: true }));
      });

      row.appendChild(input);
      row.appendChild(label);
      checklistWrap.appendChild(row);
    });

    chip.appendChild(checklistWrap);
    return chip;
  }

  if (type === 'separator') {
    chip.className = 'inline-flex items-center align-middle w-full my-1 p-0 border-0 bg-transparent';
    const line = document.createElement('span');
    line.className = 'block w-full border-t border-zinc-800 opacity-70';
    chip.appendChild(line);
    return chip;
  }

  if (type === 'md' || type === 'markdown') {
    chip.className = 'inline-flex items-center align-middle max-w-full mx-0.5 rounded-md border border-zinc-800 bg-zinc-900 text-zinc-100 text-xs overflow-hidden';
    const mdWrap = document.createElement('span');
    mdWrap.className = 'max-w-[480px] block p-2';
    mdWrap.innerHTML = renderMarkdownWithHighlighting(value || '');
    mdWrap.querySelectorAll('h1,h2,h3,h4,h5,h6,p,ul,ol,table,pre,blockquote').forEach((node) => {
      node.style.margin = '0 0 6px 0';
    });
    mdWrap.querySelectorAll('pre code').forEach((node) => {
      node.style.whiteSpace = 'pre';
    });
    mdWrap.querySelectorAll('pre.shiki').forEach((node) => {
      node.style.borderRadius = '8px';
      node.style.padding = '8px 10px';
      node.style.overflowX = 'auto';
    });
    mdWrap.querySelectorAll('ul,ol').forEach((node) => {
      node.style.paddingLeft = '16px';
    });
    mdWrap.querySelectorAll('table').forEach((table) => {
      table.style.borderCollapse = 'collapse';
      table.style.fontSize = '12px';
      table.querySelectorAll('th,td').forEach((cell) => {
        cell.style.border = '1px solid #3f3f46';
        cell.style.padding = '2px 6px';
      });
    });
    chip.appendChild(mdWrap);
    return chip;
  }

  chip.textContent = `${type.toUpperCase()}: ${preview}${value.length > 56 ? '…' : ''}`;
  return chip;
}

// ---- Live preview (Obsidian-style; the segments come from lib/livePreview.js) --
// Markdown markers stay in the text as `.qn-md-mark` spans, hidden until the caret
// is in their bold / italic span or heading line (updateLivePreview); so a line's
// text is always exactly its source, and editing a marker re-renders the line.

function createMarkNode(text, headingMark = false) {
  const mark = document.createElement('span');
  mark.className = headingMark ? 'qn-md-mark qn-md-hmark' : 'qn-md-mark';
  mark.textContent = text;
  return mark;
}

function createFormattedNode(segment) {
  const span = document.createElement('span');
  span.className = `qn-md qn-md-${segment.kind}`;
  span.setAttribute('data-md', segment.kind);
  span.appendChild(createMarkNode(segment.open));
  span.appendChild(document.createTextNode(segment.content));
  span.appendChild(createMarkNode(segment.close));
  return span;
}

function createNoteLinkNode(target) {
  const noteLink = document.createElement('button');
  noteLink.type = 'button';
  noteLink.setAttribute('data-note-link', target);
  noteLink.setAttribute('contenteditable', 'false');
  noteLink.className = 'text-blue-400 underline hover:text-blue-300';
  noteLink.textContent = `[[${target}]]`;
  noteLink.addEventListener('click', () => {
    window.dispatchEvent(new CustomEvent('quicknote:open-note-link', { detail: target }));
  });
  return noteLink;
}

// A line re-rendered from its text keeps its chips (no re-render of an embed,
// video or KaTeX): the next chip in `pool` for this token, else null.
function takeChip(pool, segment) {
  if (!pool?.length) return null;
  const type = normalizeBlockType(segment.type);
  const index = pool.findIndex((chip) => chip.getAttribute('data-block-type') === type
    && (chip.getAttribute('data-block-content') || '') === segment.content);
  if (index < 0) return null;
  pool.splice(0, index);
  return pool.shift();
}

function parseInlineNodes(text, chipPool = null) {
  return lineSegments(text, BLOCK_REGEX).map((segment) => {
    if (segment.kind === 'text') return document.createTextNode(segment.text);
    if (segment.kind === 'link') return createNoteLinkNode(segment.target);
    if (segment.kind === 'chip') return takeChip(chipPool, segment) || createBlockChip(segment.type, segment.content);
    return createFormattedNode(segment);
  });
}

// `## Title`: the `## ` stays as the heading's first, hidden, mark. `data-live-heading`
// tells the serializer the #s are in the text (even once the user deleted them).
function createHeadingElement(level, markText, inlineNodes) {
  const heading = document.createElement(`h${level}`);
  heading.setAttribute('data-heading-level', String(level));
  heading.setAttribute('data-live-heading', '');
  applyHeadingStyles(heading, level);
  heading.appendChild(createMarkNode(markText, true));
  inlineNodes.forEach((node) => heading.appendChild(node));
  if (inlineNodes.length === 0) heading.appendChild(document.createElement('br'));
  return heading;
}

function parseContentToNodes(content, chipPool = null) {
  const normalized = String(content || '').replace(/\r\n?/g, '\n');
  const safeContent = keepBlockTokensOnOneLine(normalized, BLOCK_REGEX);
  const lines = safeContent.split('\n');
  const nodes = [];
  let index = 0;

  while (index < lines.length) {
    const line = lines[index] || '';
    const unorderedMatch = line.match(/^\s*[-*+]\s+(.*)$/);
    const orderedMatch = line.match(/^\s*\d+\.\s+(.*)$/);
    const quoteMatch = line.match(/^\s*>\s?(.*)$/);

    if (quoteMatch) {
      const quote = document.createElement('blockquote');
      quote.className = 'border-l border-zinc-700 pl-3 py-1 my-1 text-zinc-300 italic bg-zinc-900/40 rounded-r-md';

      while (index < lines.length) {
        const quoteLine = lines[index] || '';
        const match = quoteLine.match(/^\s*>\s?(.*)$/);
        if (!match) break;

        const block = document.createElement('div');
        const inline = parseInlineNodes(match[1], chipPool);
        if (inline.length === 0) {
          block.appendChild(document.createElement('br'));
        } else {
          inline.forEach((node) => block.appendChild(node));
        }
        quote.appendChild(block);
        index += 1;
      }

      nodes.push(quote);
      continue;
    }

    if (unorderedMatch || orderedMatch) {
      const isOrdered = Boolean(orderedMatch);
      const listEl = document.createElement(isOrdered ? 'ol' : 'ul');

      while (index < lines.length) {
        const listLine = lines[index] || '';
        const match = isOrdered
          ? listLine.match(/^\s*\d+\.\s+(.*)$/)
          : listLine.match(/^\s*[-*+]\s+(.*)$/);
        if (!match) break;

        const li = document.createElement('li');
        const inline = parseInlineNodes(match[1], chipPool);
        if (inline.length === 0) {
          li.appendChild(document.createElement('br'));
        } else {
          inline.forEach((node) => li.appendChild(node));
        }
        listEl.appendChild(li);
        index += 1;
      }

      nodes.push(listEl);
      continue;
    }

    // Old notes saved headings as <h1>…</h1>: shown (and saved again) as `# …`.
    const htmlHeadingMatch = line.match(/^\s*<h([1-6])>([\s\S]*)<\/h\1>\s*$/i);
    const prefix = headingPrefix(line);
    if (htmlHeadingMatch || prefix) {
      const level = htmlHeadingMatch ? Number(htmlHeadingMatch[1]) : prefix.trim().length;
      const markText = htmlHeadingMatch ? `${'#'.repeat(level)} ` : prefix;
      const headingText = htmlHeadingMatch ? htmlHeadingMatch[2] : line.slice(prefix.length);
      nodes.push(createHeadingElement(level, markText, parseInlineNodes(headingText, chipPool)));
      index += 1;
      continue;
    }

    const block = document.createElement('div');
    const inline = parseInlineNodes(line, chipPool);
    if (inline.length === 0) {
      block.appendChild(document.createElement('br'));
    } else {
      inline.forEach((node) => block.appendChild(node));
    }
    nodes.push(block);
    index += 1;
  }

  if (nodes.length === 0) {
    const empty = document.createElement('div');
    empty.appendChild(document.createElement('br'));
    nodes.push(empty);
  }

  return nodes;
}

// Whether a node shows anything: non-blank text or a block chip.
function nodeHasContent(node) {
  if (node.nodeType === Node.TEXT_NODE) return /\S/.test(node.textContent || '');
  if (node.nodeType !== Node.ELEMENT_NODE) return false;
  if (node.hasAttribute('data-block-type') || node.querySelector('[data-block-type]')) return true;
  return /\S/.test(node.textContent || '');
}

// Whether anything with content follows `node` inside `container`.
function hasContentAfter(node, container) {
  for (let current = node; current && current !== container; current = current.parentNode) {
    for (let sibling = current.nextSibling; sibling; sibling = sibling.nextSibling) {
      if (nodeHasContent(sibling)) return true;
    }
  }
  return false;
}

// The Markdown of `nodes`: the editor's lines, or one line's children (see
// liveLineSource). Live-preview marks are plain text here, so they need nothing.
function serializeNodes(nodes) {
  let result = '';

  const walk = (node, context = {}) => {
    if (node.nodeType === Node.TEXT_NODE) {
      const text = node.textContent || '';
      // A Markdown heading is exactly one line.
      result += context.heading ? text.replace(/\n/g, ' ') : text;
      return;
    }

    if (node.nodeType !== Node.ELEMENT_NODE) return;

    const el = node;
    const blockType = el.getAttribute('data-block-type');
    if (blockType) {
      result += formatBlockToken(blockType, el.getAttribute('data-block-content') || '');
      return;
    }

    if (el.tagName === 'BR') {
      // Inside a heading a break is a space between words, nothing when trailing.
      result += context.heading ? headingBreakText(result, hasContentAfter(el, context.heading)) : '\n';
      return;
    }

    if (el.tagName === 'UL' || el.tagName === 'OL') {
      el.childNodes.forEach((child) => walk(child, { listType: el.tagName }));
      return;
    }

    if (el.tagName === 'BLOCKQUOTE') {
      el.childNodes.forEach((child) => {
        result += '> ';
        child.childNodes.forEach((grandChild) => walk(grandChild, context));
        if (!result.endsWith('\n')) result += '\n';
      });
      return;
    }

    if (el.tagName === 'LI') {
      const prefix = context.listType === 'OL' ? '1. ' : '- ';
      result += prefix;
      el.childNodes.forEach((child) => walk(child, context));
      if (!result.endsWith('\n')) result += '\n';
      return;
    }

    if (el.tagName === 'STRONG' || el.tagName === 'B') {
      result += '**';
      el.childNodes.forEach((child) => walk(child, context));
      result += '**';
      return;
    }

    if (el.tagName === 'EM' || el.tagName === 'I') {
      result += '_';
      el.childNodes.forEach((child) => walk(child, context));
      result += '_';
      return;
    }

    const headingLevelAttr = el.getAttribute('data-heading-level');
    if (/^H[1-6]$/.test(el.tagName) || headingLevelAttr) {
      const level = Math.min(6, Math.max(1, Number(headingLevelAttr || el.tagName[1]) || 1));
      // `## text` on its own line; <br>s and nested lines inside it become
      // spaces (see context.heading) so the heading never spills onto a second line.
      // A live heading has its `## ` in its text already (its first mark).
      if (result && !result.endsWith('\n')) result += '\n';
      if (!el.hasAttribute('data-live-heading')) result += `${'#'.repeat(level)} `;
      el.childNodes.forEach((child) => walk(child, { ...context, heading: el }));
      result += '\n';
      return;
    }

    const isLineContainer = el.tagName === 'DIV' || el.tagName === 'P';
    if (isLineContainer && context.heading) {
      // A nested line in a heading is set off by spaces, never newlines.
      if (nodeHasContent(el)) result += headingBreakText(result, true);
      el.childNodes.forEach((child) => walk(child, context));
      result += headingBreakText(result, hasContentAfter(el, context.heading));
      return;
    }

    const before = result.length;
    el.childNodes.forEach((child) => walk(child, context));

    if (isLineContainer) {
      const changed = result.length !== before;
      if (changed && !result.endsWith('\n')) {
        result += '\n';
      }
      if (!changed) {
        result += '\n';
      }
    }
  };

  Array.from(nodes).forEach((node) => walk(node));
  return result;
}

function serializeEditor(root) {
  if (!root) return '';
  const result = serializeNodes(root.childNodes);
  return result.endsWith('\n') ? result.replace(/\n+$/g, '\n') : result;
}

// A line of the editor that live preview renders: { el, mode } — 'top' for a
// top-level line (div / heading), 'inline' for a list item or a quote line
// (only their text, the `- ` / `> ` is structure). Null outside any line.
function liveLineOf(node, editor) {
  let el = node?.nodeType === Node.ELEMENT_NODE ? node : node?.parentElement;
  while (el && el !== editor) {
    const parent = el.parentElement;
    if (parent === editor && /^(DIV|P|H[1-6])$/.test(el.tagName)) return { el, mode: 'top' };
    if (parent?.parentElement === editor) {
      if (el.tagName === 'LI' && /^(UL|OL)$/.test(parent.tagName)) return { el, mode: 'inline' };
      if (el.tagName === 'DIV' && parent.tagName === 'BLOCKQUOTE') return { el, mode: 'inline' };
    }
    el = parent;
  }
  return null;
}

// Every line of the editor, for a check after a paste, undo, Enter, …
function allLiveLines(editor) {
  const lines = [];
  Array.from(editor.children).forEach((el) => {
    if (/^(DIV|P|H[1-6])$/.test(el.tagName)) {
      lines.push({ el, mode: 'top' });
    } else if (el.tagName === 'UL' || el.tagName === 'OL' || el.tagName === 'BLOCKQUOTE') {
      const lineTag = el.tagName === 'BLOCKQUOTE' ? 'DIV' : 'LI';
      Array.from(el.children).forEach((child) => {
        if (child.tagName === lineTag) lines.push({ el: child, mode: 'inline' });
      });
    }
  });
  return lines;
}

// The line's source text (one line, or several when a <br> split it).
function liveLineSource(el, mode) {
  const raw = serializeNodes(mode === 'top' ? [el] : el.childNodes);
  return raw.endsWith('\n') ? raw.slice(0, -1) : raw;
}

// The same description as lib/livePreview.js segmentSignature, read from a
// line's DOM: a mismatch means the line no longer shows its own text right.
function domLineSignature(el) {
  const parts = [];
  let text = '';
  const flush = () => {
    if (text) parts.push(`t:${text}`);
    text = '';
  };
  const children = Array.from(el.childNodes);
  // A <br> at the very end is only an empty line's placeholder.
  let last = children.length - 1;
  while (last >= 0 && children[last].nodeType === Node.TEXT_NODE && !children[last].textContent) last -= 1;

  children.forEach((node, index) => {
    if (node.nodeType === Node.TEXT_NODE) {
      text += node.textContent;
      return;
    }
    if (node.nodeType !== Node.ELEMENT_NODE) return;
    flush();
    if (node.tagName === 'BR') {
      if (index !== last) parts.push('br');
    } else if (node.hasAttribute('data-block-type')) {
      parts.push('c');
    } else if (node.hasAttribute('data-note-link')) {
      parts.push(`l:${node.getAttribute('data-note-link')}`);
    } else if (node.classList.contains('qn-md-hmark')) {
      parts.push(`m:${node.textContent}`);
    } else if (node.hasAttribute('data-md')) {
      // Exactly: mark, text, mark — anything else (a character typed outside
      // the marks, a nested element) needs a re-render.
      const [open, ...rest] = Array.from(node.childNodes);
      const close = rest.pop();
      const isMark = (item) => item?.nodeType === Node.ELEMENT_NODE && item.classList.contains('qn-md-mark');
      parts.push(isMark(open) && isMark(close) && rest.every((item) => item.nodeType === Node.TEXT_NODE)
        ? `${node.getAttribute('data-md')}:${open.textContent}|${rest.map((item) => item.textContent).join('')}|${close.textContent}`
        : 'x:md');
    } else {
      parts.push(`x:${node.tagName}`);
    }
  });
  flush();
  return parts.join('\u0000');
}

// A list / quote / old <h1> line: what parseContentToNodes turns into structure.
const STRUCTURAL_LINE = /^\s*(?:>\s?|[-*+]\s+|\d+\.\s+)|^\s*<h[1-6]>/i;

// Whether a top-level line's DOM is what its text renders to.
function topLineMatches(el, source) {
  if (source.includes('\n') || STRUCTURAL_LINE.test(source)) return false;
  const prefix = headingPrefix(source);
  if (prefix) {
    if (el.tagName !== `H${prefix.trim().length}` || !el.hasAttribute('data-live-heading')) return false;
    const rest = segmentSignature(lineSegments(source.slice(prefix.length), BLOCK_REGEX));
    return domLineSignature(el) === [`m:${prefix}`, rest].filter(Boolean).join('\u0000');
  }
  return el.tagName === 'DIV' && domLineSignature(el) === segmentSignature(lineSegments(source, BLOCK_REGEX));
}

// Render a line again from its text when its DOM no longer matches it (a marker
// typed or deleted, a heading's `#` removed, pasted Markdown). Chips are carried
// over. Returns { nodes, shift } — the nodes now standing for the line, and how
// many characters of structure (`- `, `> `) left the text — or null if it was right.
function renderLiveLine(el, mode) {
  const source = liveLineSource(el, mode);
  const pool = Array.from(el.querySelectorAll('[data-block-type]'));

  if (mode === 'inline') {
    if (source.includes('\n')) return null;
    if (domLineSignature(el) === segmentSignature(lineSegments(source, BLOCK_REGEX))) return null;
    const nodes = parseInlineNodes(source, pool);
    el.replaceChildren(...(nodes.length ? nodes : [document.createElement('br')]));
    return { nodes: [el], shift: 0 };
  }

  if (topLineMatches(el, source)) return null;
  const nodes = parseContentToNodes(source, pool);
  el.replaceWith(...nodes);
  const structure = /^(DIV|H[1-6])$/.test(nodes[0]?.tagName) ? '' : (source.match(STRUCTURAL_LINE)?.[0] || '');
  return { nodes, shift: structure.length };
}

// The caret's character offset from the start of `el` (null if it isn't in it).
function caretOffsetIn(el) {
  const selection = window.getSelection();
  if (!selection?.rangeCount) return null;
  const range = selection.getRangeAt(0);
  if (!el.contains(range.endContainer)) return null;
  const probe = document.createRange();
  probe.selectNodeContents(el);
  probe.setEnd(range.endContainer, range.endOffset);
  return probe.toString().length;
}

// A collapsed range `offset` characters into `nodes`. Chips and note links count
// as one block (the caret never goes inside them). Where two text nodes meet,
// the one that isn't a marker wins, so typing lands in the text, not in `**`.
function rangeAtTextOffset(nodes, offset) {
  const units = [];
  const collect = (node) => {
    if (node.nodeType === Node.TEXT_NODE) {
      units.push(node);
    } else if (node.nodeType === Node.ELEMENT_NODE) {
      if (node.getAttribute('contenteditable') === 'false') units.push(node);
      else node.childNodes.forEach(collect);
    }
  };
  nodes.forEach(collect);

  const range = document.createRange();
  let remaining = Math.max(0, offset);
  for (let index = 0; index < units.length; index += 1) {
    const unit = units[index];
    const length = (unit.textContent || '').length;
    if (unit.nodeType !== Node.TEXT_NODE) {
      if (remaining <= length) {
        if (remaining > 0) range.setStartAfter(unit);
        else range.setStartBefore(unit);
        range.collapse(true);
        return range;
      }
      remaining -= length;
      continue;
    }
    const inMark = Boolean(unit.parentElement?.closest('.qn-md-mark'));
    if (remaining < length || (remaining === length && !(inMark && units[index + 1]))) {
      range.setStart(unit, remaining);
      range.collapse(true);
      return range;
    }
    remaining -= length;
  }

  // Past the end, or no text at all: the end of the last line (inside an empty
  // line's <br> placeholder, before it).
  const last = nodes[nodes.length - 1];
  if (last?.nodeType === Node.ELEMENT_NODE && last.childNodes.length === 1 && last.firstChild.tagName === 'BR') {
    range.setStart(last, 0);
  } else if (last) {
    range.selectNodeContents(last);
    range.collapse(false);
  }
  return range;
}

// Whether `range` touches `el`: overlaps it or sits right against either side.
function rangeTouches(el, range) {
  const around = document.createRange();
  const previous = el.previousSibling;
  const next = el.nextSibling;
  if (previous?.nodeType === Node.TEXT_NODE) around.setStart(previous, previous.textContent.length);
  else around.setStartBefore(el);
  if (next?.nodeType === Node.TEXT_NODE) around.setEnd(next, 0);
  else around.setEndAfter(el);
  try {
    return around.comparePoint(range.startContainer, range.startOffset) <= 0
      && around.comparePoint(range.endContainer, range.endOffset) >= 0;
  } catch {
    return false;
  }
}

// The formatted spans and headings whose marks show for this caret / selection:
// a span the caret touches (or the selection overlaps), the heading line it's in.
function liveElementsAt(editor, range) {
  const active = new Set();
  if (range.collapsed) {
    const line = liveLineOf(range.startContainer, editor)?.el;
    if (!line) return active;
    if (line.hasAttribute('data-live-heading')) active.add(line);
    line.querySelectorAll('.qn-md').forEach((span) => {
      if (rangeTouches(span, range)) active.add(span);
    });
    return active;
  }
  editor.querySelectorAll('[data-live-heading]').forEach((heading) => {
    if (range.intersectsNode(heading)) active.add(heading);
  });
  editor.querySelectorAll('.qn-md').forEach((span) => {
    if (rangeTouches(span, range)) active.add(span);
  });
  return active;
}

function setCaretAfterNode(node) {
  const selection = window.getSelection();
  if (!selection) return;
  const range = document.createRange();
  range.setStartAfter(node);
  range.collapse(true);
  selection.removeAllRanges();
  selection.addRange(range);
}

function collapsedRangeAfter(node) {
  const range = document.createRange();
  range.setStartAfter(node);
  range.collapse(true);
  return range;
}

// Remove the zero-width `:command` marker and return a collapsed range where it
// sat, merging the text it split so typing continues in one text node.
function removeMarkerKeepingCaret(marker) {
  const range = document.createRange();
  const previous = marker.previousSibling;
  const next = marker.nextSibling;
  if (previous?.nodeType === Node.TEXT_NODE) {
    const offset = previous.data.length;
    marker.remove();
    if (next?.nodeType === Node.TEXT_NODE) {
      previous.appendData(next.data);
      next.remove();
    }
    range.setStart(previous, offset);
  } else {
    range.setStartBefore(marker);
    marker.remove();
  }
  range.collapse(true);
  return range;
}

function isChipNode(node) {
  return node?.nodeType === Node.ELEMENT_NODE
    && (node.hasAttribute('data-block-type') || node.hasAttribute('data-note-link'));
}

// The block chip or [[note link]] right before the collapsed caret, else right
// after it. Same candidates as the Backspace/Delete handling: text-node offsets
// 0 / end, or the children around an element-container offset.
function getChipNearCaret(editor) {
  const selection = window.getSelection();
  if (!editor || !selection || selection.rangeCount === 0 || !selection.isCollapsed) return null;
  const range = selection.getRangeAt(0);
  const container = range.startContainer;
  const offset = range.startOffset;
  if (!editor.contains(container)) return null;

  // A selection that ended up inside a chip belongs to that chip.
  const host = (container.nodeType === Node.ELEMENT_NODE ? container : container.parentElement)
    ?.closest('[data-block-type], [data-note-link]');
  if (host && host !== editor && editor.contains(host)) return host;

  let before = null;
  let after = null;
  if (container.nodeType === Node.TEXT_NODE) {
    if (offset === 0) before = container.previousSibling;
    if (offset === (container.textContent || '').length) after = container.nextSibling;
  } else if (container.nodeType === Node.ELEMENT_NODE) {
    before = offset > 0 ? container.childNodes[offset - 1] : null;
    after = container.childNodes[offset] || null;
  }

  if (isChipNode(before)) return before;
  if (isChipNode(after)) return after;
  return null;
}

// The `:query` the collapsed caret sits right after (see matchCommandQuery), in
// text typed into the note rather than inside a chip:
// { textNode, start, offset, query } with `start` the index of the ':', or null.
function getCommandQueryAtCaret(editor) {
  const selection = window.getSelection();
  if (!editor || !selection || selection.rangeCount === 0 || !selection.isCollapsed) return null;
  const range = selection.getRangeAt(0);
  const textNode = range.startContainer;
  if (textNode.nodeType !== Node.TEXT_NODE || !editor.contains(textNode)) return null;
  if (textNode.parentElement?.closest('[data-block-type], [data-note-link]')) return null;
  const match = matchCommandQuery((textNode.textContent || '').slice(0, range.startOffset));
  if (!match) return null;
  return { textNode, start: match.start, offset: range.startOffset, query: match.query };
}

// Where a `:query` token is on screen. Measured over its characters (the ':' is
// always there) because a collapsed caret range can report an all-zero rect;
// the last line box is the one the caret is on.
function getCommandQueryRect(token) {
  const range = document.createRange();
  range.setStart(token.textNode, token.start);
  range.setEnd(token.textNode, token.offset);
  const rects = range.getClientRects();
  const rect = rects[rects.length - 1];
  if (!rect || (!rect.width && !rect.height)) return null;
  return { left: rect.left, top: rect.top, bottom: rect.bottom };
}

// ---- Paste / drop ----------------------------------------------------------

// The parts of a clipboard / drop DataTransfer that resolveTransfer reads. A
// pasted image can be listed only as an item, not in `files`.
function readDataTransfer(dataTransfer) {
  let files = Array.from(dataTransfer?.files || []);
  if (files.length === 0 && dataTransfer?.items) {
    files = Array.from(dataTransfer.items)
      .filter((item) => item.kind === 'file')
      .map((item) => item.getAsFile())
      .filter(Boolean);
  }
  return {
    files,
    uriList: dataTransfer?.getData('text/uri-list') || '',
    text: dataTransfer?.getData('text/plain') || '',
    hasHtml: Array.from(dataTransfer?.types || []).includes('text/html')
  };
}

// Where pasted / dropped content goes: `range`, moved after a chip or [[note
// link]] it points into (their insides are not editable), or null when it is
// not in the editor.
function insertionRange(editor, range) {
  if (!editor || !range || !editor.contains(range.startContainer) || !editor.contains(range.endContainer)) return null;
  const chipAround = (node) => (node.nodeType === Node.ELEMENT_NODE ? node : node.parentElement)
    ?.closest('[data-block-type], [data-note-link]');
  const chip = chipAround(range.startContainer) || chipAround(range.endContainer);
  return chip && editor.contains(chip) ? collapsedRangeAfter(chip) : range;
}

function endOfEditorRange(editor) {
  const range = document.createRange();
  range.selectNodeContents(editor);
  range.collapse(false);
  return range;
}

// The caret under a viewport point (a drop), or null.
function rangeFromPoint(x, y) {
  const range = document.caretRangeFromPoint?.(x, y);
  if (range) return range;
  const position = document.caretPositionFromPoint?.(x, y);
  if (!position?.offsetNode) return null;
  const fallback = document.createRange();
  fallback.setStart(position.offsetNode, position.offset);
  fallback.collapse(true);
  return fallback;
}

// Where the selection starts, to tell later whether it has moved.
function selectionPosition() {
  const selection = window.getSelection();
  if (!selection || selection.rangeCount === 0) return null;
  const range = selection.getRangeAt(0);
  return { node: range.startContainer, offset: range.startOffset, collapsed: range.collapsed };
}

function samePosition(a, b) {
  if (!a || !b) return a === b;
  return a.node === b.node && a.offset === b.offset && a.collapsed === b.collapsed;
}

// Chips the browser copied rather than createBlockChip built — moved by
// dragging them inside the note — have lost their listeners (double-click to
// edit, checklist boxes, spoiler arrows). Rebuild their insides in place: the
// node itself stays, so undoing the move still finds it, and its attributes
// (the Markdown) do not change.
function reviveCopiedChips(editor) {
  editor?.querySelectorAll('[data-block-type]').forEach((node) => {
    if (LIVE_CHIPS.has(node) || node.parentElement?.closest('[data-block-type]')) return;
    const fresh = createBlockChip(node.getAttribute('data-block-type'), node.getAttribute('data-block-content') || '');
    node.className = fresh.className;
    node.replaceChildren(...fresh.childNodes);
    listenForChipEdit(node);
    LIVE_CHIPS.add(node);
  });
}

function setCaretAtStart(node) {
  const selection = window.getSelection();
  if (!selection || !node) return;
  const range = document.createRange();
  range.selectNodeContents(node);
  range.collapse(true);
  selection.removeAllRanges();
  selection.addRange(range);
}

function applyHeadingStyles(element, level) {
  const sizes = {
    1: '2rem',
    2: '1.65rem',
    3: '1.4rem',
    4: '1.2rem',
    5: '1.06rem',
    6: '0.95rem'
  };
  const weights = {
    1: '800',
    2: '780',
    3: '750',
    4: '720',
    5: '690',
    6: '660'
  };
  element.style.fontSize = sizes[level] || sizes[6];
  element.style.fontWeight = weights[level] || weights[6];
  element.style.margin = '0';
}

function setCaretInTextNode(textNode, offset) {
  const selection = window.getSelection();
  if (!selection || !textNode) return;
  const range = document.createRange();
  const safeOffset = Math.max(0, Math.min(offset, (textNode.textContent || '').length));
  range.setStart(textNode, safeOffset);
  range.collapse(true);
  selection.removeAllRanges();
  selection.addRange(range);
}

function getCaretCharacterOffset(root) {
  const selection = window.getSelection();
  if (!selection || selection.rangeCount === 0 || !selection.isCollapsed || !root) return null;
  const range = selection.getRangeAt(0);
  if (!root.contains(range.startContainer)) return null;

  const probe = document.createRange();
  probe.selectNodeContents(root);
  probe.setEnd(range.startContainer, range.startOffset);
  return probe.toString().length;
}

function getClosestBlockElement(node, editorRoot) {
  let current = node?.nodeType === Node.ELEMENT_NODE ? node : node?.parentElement;
  while (current && current !== editorRoot) {
    const tag = current.tagName;
    if (tag === 'DIV' || tag === 'P' || /^H[1-6]$/.test(tag) || tag === 'LI') {
      return current;
    }
    current = current.parentElement;
  }
  return null;
}

function ensureBlockElementAtCaret(editorRoot, selection) {
  if (!editorRoot || !selection || selection.rangeCount === 0) return null;
  const range = selection.getRangeAt(0);
  let blockEl = getClosestBlockElement(range.startContainer, editorRoot);
  if (blockEl) return blockEl;

  const container = range.startContainer;
  if (container.nodeType === Node.TEXT_NODE && container.parentNode === editorRoot) {
    const wrapper = document.createElement('div');
    container.parentNode.insertBefore(wrapper, container);
    wrapper.appendChild(container);
    return wrapper;
  }

  if (container === editorRoot) {
    const wrapper = document.createElement('div');
    const nodeAtOffset = editorRoot.childNodes[range.startOffset] || null;
    if (nodeAtOffset) {
      editorRoot.insertBefore(wrapper, nodeAtOffset);
    } else {
      editorRoot.appendChild(wrapper);
    }
    wrapper.appendChild(document.createElement('br'));
    setCaretAtStart(wrapper);
    return wrapper;
  }

  return null;
}

function getTextBeforeCaretInBlock(selection, blockEl) {
  if (!selection || !blockEl || selection.rangeCount === 0) return '';
  const range = selection.getRangeAt(0);
  const probe = document.createRange();
  probe.setStart(blockEl, 0);
  probe.setEnd(range.startContainer, range.startOffset);
  return probe.toString();
}

function PieEditor({ value, onChange, onCommit, onCancel }) {
  const [items, setItems] = useState(() => {
    const raw = String(value || '');
    if (!raw) return [{ label: '', amount: '' }];
    return raw.split(/[,;\n]/).map((item) => {
      const [label, amount] = item.includes(':') ? item.split(':') : ['', item];
      return { label: label.trim(), amount: amount.trim() };
    });
  });

  const containerRef = useRef(null);
  const normalizeAmount = (amount) => {
    const parsed = Number(String(amount ?? '').replace(',', '.'));
    return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
  };

  const serializeItems = (nextItems) =>
    nextItems
      .map((i) => `${String(i.label || 'Slice').trim()}:${String(i.amount || 0).trim() || 0}`)
      .join(', ');

  const serializeAmount = (amount) => {
    const rounded = Math.round(Number(amount || 0) * 100) / 100;
    return Number.isInteger(rounded) ? String(rounded) : String(rounded);
  };

  const balanceItems = (nextItems, changedIndex = null) => {
    const cleanItems = nextItems.map((item) => ({
      label: item.label,
      amount: String(item.amount ?? '').trim()
    }));

    if (changedIndex != null) {
      const othersTotal = cleanItems.reduce((sum, item, index) => {
        if (index === changedIndex) return sum;
        return sum + normalizeAmount(item.amount);
      }, 0);
      const maxForChanged = Math.max(0, 100 - othersTotal);
      const requested = normalizeAmount(cleanItems[changedIndex]?.amount);
      if (requested > maxForChanged) {
        cleanItems[changedIndex] = {
          ...cleanItems[changedIndex],
          amount: serializeAmount(maxForChanged)
        };
      }
      return cleanItems;
    }

    const total = cleanItems.reduce((sum, item) => sum + normalizeAmount(item.amount), 0);
    if (total <= 100) return cleanItems;

    const equal = serializeAmount(100 / cleanItems.length);
    return cleanItems.map((item) => ({ ...item, amount: equal }));
  };

  const focusInput = (rowIndex, field = 'label') => {
    const inputIndex = rowIndex * 2 + (field === 'label' ? 0 : 1);
    requestAnimationFrame(() => {
      containerRef.current?.querySelectorAll('input')[inputIndex]?.focus();
    });
  };

  useEffect(() => {
    focusInput(0, 'label');
  }, []);

  const updateItem = (index, field, val) => {
    let next = [...items];
    next[index] = { ...next[index], [field]: val };
    if (field === 'amount') {
      next = balanceItems(next, index);
    }
    setItems(next);
    onChange(serializeItems(next));
  };

  const addItem = (focus = true) => {
    const total = items.reduce((sum, item) => sum + normalizeAmount(item.amount), 0);
    let next = [...items, { label: '', amount: total < 100 ? serializeAmount(100 - total) : '' }];
    if (total >= 100) {
      const equal = serializeAmount(100 / next.length);
      next = next.map((item) => ({ ...item, amount: equal }));
    } else {
      next = balanceItems(next);
    }
    setItems(next);
    onChange(serializeItems(next));
    if (focus) focusInput(next.length - 1, 'label');
  };

  const removeItem = (index) => {
    if (items.length <= 1) {
      setItems([{ label: '', amount: '' }]);
      onChange('');
      return;
    }
    const next = items.filter((_, i) => i !== index);
    setItems(next);
    onChange(serializeItems(next));
    focusInput(Math.max(0, index - 1), 'label');
  };

  const handleKeyDown = (e, index, field) => {
    if (e.key === 'Tab') {
      e.preventDefault();
      onCommit();
      return;
    }
    if (e.key === 'Escape') {
      e.preventDefault();
      onCancel?.();
      return;
    }

    const isEmptyVimNav = (e.key === 'j' || e.key === 'k') && !e.ctrlKey && !e.metaKey && !e.altKey && !String(e.currentTarget.value || '').trim();

    if (e.key === 'ArrowDown' || (e.ctrlKey && e.key === 'j') || (isEmptyVimNav && e.key === 'j')) {
      e.preventDefault();
      const nextIndex = index + 1;
      if (nextIndex < items.length) {
        focusInput(nextIndex, field);
      } else {
        addItem(true);
      }
      return;
    }

    if (e.key === 'ArrowUp' || (e.ctrlKey && e.key === 'k') || (isEmptyVimNav && e.key === 'k')) {
      e.preventDefault();
      if (index > 0) {
        focusInput(index - 1, field);
      }
      return;
    }

    if (e.key === 'ArrowRight' && field === 'label') {
      const input = e.target;
      if (input.selectionStart === input.value.length) {
        e.preventDefault();
        focusInput(index, 'amount');
      }
    }

    if (e.key === 'ArrowLeft' && field === 'amount') {
      const input = e.target;
      if (input.selectionStart === 0) {
        e.preventDefault();
        focusInput(index, 'label');
      }
    }

    if (e.key === 'ArrowRight' && field === 'amount') {
      const input = e.target;
      if (input.selectionStart === input.value.length) {
        e.preventDefault();
        containerRef.current?.querySelectorAll('button[data-pie-delete]')[index]?.focus();
      }
    }

    if (e.key === 'Enter') {
      e.preventDefault();
      if (index === items.length - 1) {
        addItem(true);
      } else {
        focusInput(index + 1, field);
      }
    }
  };

  return (
    <div ref={containerRef} className="flex flex-col gap-2 overflow-y-auto subtle-scrollbar max-h-[60vh] pr-2">
      {items.map((item, index) => (
        <div key={index} className="qn-pie-row">
          <input
            className="qn-input qn-input-small qn-pie-label"
            placeholder={`Slice ${index + 1}`}
            value={item.label}
            onKeyDown={(e) => handleKeyDown(e, index, 'label')}
            onChange={(e) => updateItem(index, 'label', e.target.value)}
          />
          <input
            className="qn-input qn-input-small qn-pie-value"
            placeholder="%"
            type="text"
            inputMode="decimal"
            value={item.amount}
            onKeyDown={(e) => handleKeyDown(e, index, 'amount')}
            onChange={(e) => updateItem(index, 'amount', e.target.value)}
          />
          <button
            type="button"
            data-pie-delete
            aria-label={`Delete ${item.label || `slice ${index + 1}`}`}
            className="qn-icon-button qn-icon-button-small qn-pie-delete text-zinc-500 hover:text-red-400 border-none bg-transparent hover:bg-zinc-800"
            onClick={() => removeItem(index)}
            onKeyDown={(event) => {
              if (event.key === 'Enter' || event.key === ' ') {
                event.preventDefault();
                removeItem(index);
                return;
              }
              if (event.key === 'ArrowLeft' || event.key === 'h') {
                event.preventDefault();
                focusInput(index, 'amount');
                return;
              }
              if (event.key === 'ArrowDown' || event.key === 'j') {
                event.preventDefault();
                focusInput(Math.min(items.length - 1, index + 1), 'label');
              }
              if (event.key === 'ArrowUp' || event.key === 'k') {
                event.preventDefault();
                focusInput(Math.max(0, index - 1), 'label');
              }
            }}
          >
            <IoTrash size={14} />
          </button>
        </div>
      ))}
      <div className="flex justify-between items-center mt-2 px-1">
        <button
          type="button"
          className="text-[11px] text-zinc-500 hover:text-zinc-300 transition-colors"
          onClick={() => addItem(true)}
          onKeyDown={(event) => {
            if (event.key === 'ArrowUp' || event.key === 'k') {
              event.preventDefault();
              focusInput(items.length - 1, 'label');
            }
            if (event.key === 'Tab') {
              event.preventDefault();
              onCommit();
            }
          }}
        >
          + Add item (or press Enter)
        </button>
        <span className="text-[10px] text-zinc-600">Arrows/Ctrl+JK to navigate · Tab to insert</span>
      </div>
    </div>
  );
}

function TableEditor({ value, onChange, onCommit, onCancel }) {
  const [table, setTable] = useState(() => {
    const parsed = parseTableData(value);
    return { ...parsed, rows: rectangularRows(parsed.rows) };
  });
  const containerRef = useRef(null);
  // Coordinate of the cell currently holding a formula being edited. While set,
  // mousedown on another cell inserts that cell's reference instead of focusing it.
  const formulaCellRef = useRef(null);

  const push = (next) => {
    const normalized = { ...next, rows: rectangularRows(next.rows) };
    setTable(normalized);
    onChange(serializeTableData(normalized));
  };

  const cellInput = (rowIndex, colIndex) =>
    containerRef.current?.querySelector(`input[data-row="${rowIndex}"][data-col="${colIndex}"]`);

  const focusCell = (rowIndex, colIndex) => {
    requestAnimationFrame(() => {
      const input = cellInput(rowIndex, colIndex);
      input?.focus();
      input?.setSelectionRange(input.value.length, input.value.length);
    });
  };

  const focusDelete = (rowIndex) => {
    requestAnimationFrame(() => {
      containerRef.current?.querySelector(`button[data-row-delete="${rowIndex}"]`)?.focus();
    });
  };

  useEffect(() => {
    focusCell(0, 0);
  }, []);

  const colCount = table.rows.reduce((max, row) => Math.max(max, row.length), 1);

  const updateCell = (rowIndex, colIndex, text) => {
    const rows = table.rows.map((row, r) => {
      if (r !== rowIndex) return row;
      const nextRow = [...row];
      while (nextRow.length <= colIndex) nextRow.push('');
      nextRow[colIndex] = text;
      return nextRow;
    });
    push({ ...table, rows });
  };

  const trackFormulaCell = (rowIndex, colIndex, text) => {
    formulaCellRef.current = String(text || '').trim().startsWith('=') ? { r: rowIndex, c: colIndex } : null;
  };

  const insertReference = (rowIndex, colIndex) => {
    const target = formulaCellRef.current;
    if (!target) return;
    const input = cellInput(target.r, target.c);
    const ref = `${columnLabel(colIndex)}${rowIndex + 1}`;
    const current = String(table.rows[target.r]?.[target.c] ?? '');
    const start = input?.selectionStart ?? current.length;
    const end = input?.selectionEnd ?? start;
    const nextValue = current.slice(0, start) + ref + current.slice(end);
    updateCell(target.r, target.c, nextValue);
    requestAnimationFrame(() => {
      const refocus = cellInput(target.r, target.c);
      refocus?.focus();
      const caret = start + ref.length;
      refocus?.setSelectionRange(caret, caret);
    });
  };

  const addRow = (focus = true) => {
    const rows = [...table.rows, Array.from({ length: colCount }, () => '')];
    push({ ...table, rows });
    if (focus) focusCell(rows.length - 1, 0);
  };

  const addColumn = () => {
    const rows = table.rows.map((row) => [...row, '']);
    push({ ...table, rows });
    focusCell(0, colCount);
  };

  const removeRow = (rowIndex) => {
    if (table.rows.length <= 1) return;
    const rows = table.rows.filter((_, r) => r !== rowIndex);
    push({ ...table, rows });
    focusCell(Math.max(0, rowIndex - 1), 0);
  };

  const removeColumn = (colIndex) => {
    if (colCount <= 1) return;
    const rows = table.rows.map((row) => row.filter((_, c) => c !== colIndex));
    push({ ...table, rows });
    focusCell(0, Math.max(0, colIndex - 1));
  };

  const toggleHeader = () => push({ ...table, header: !table.header });

  const handleKeyDown = (event, rowIndex, colIndex) => {
    if (event.key === 'Tab') {
      event.preventDefault();
      onCommit();
      return;
    }
    if (event.key === 'Escape') {
      event.preventDefault();
      onCancel?.();
      return;
    }

    const input = event.currentTarget;
    const atStart = input.selectionStart === 0 && input.selectionEnd === 0;
    const atEnd = input.selectionStart === input.value.length && input.selectionEnd === input.value.length;
    // Vim j/k only navigate when the cell is empty (otherwise they're text).
    const isEmptyVim = (event.key === 'j' || event.key === 'k') && !event.ctrlKey && !event.metaKey && !event.altKey && !input.value.trim();

    if (event.key === 'ArrowDown' || (event.ctrlKey && event.key === 'j') || (isEmptyVim && event.key === 'j')) {
      event.preventDefault();
      if (rowIndex + 1 < table.rows.length) focusCell(rowIndex + 1, colIndex);
      else addRow(true);
      return;
    }
    if (event.key === 'ArrowUp' || (event.ctrlKey && event.key === 'k') || (isEmptyVim && event.key === 'k')) {
      event.preventDefault();
      if (rowIndex > 0) focusCell(rowIndex - 1, colIndex);
      return;
    }
    if (event.key === 'ArrowRight' && atEnd) {
      event.preventDefault();
      if (colIndex + 1 < colCount) focusCell(rowIndex, colIndex + 1);
      else focusDelete(rowIndex);
      return;
    }
    if (event.key === 'ArrowLeft' && atStart) {
      event.preventDefault();
      if (colIndex > 0) focusCell(rowIndex, colIndex - 1);
      else if (rowIndex > 0) focusCell(rowIndex - 1, colCount - 1);
      return;
    }
    if (event.key === 'Enter') {
      event.preventDefault();
      if (rowIndex + 1 < table.rows.length) focusCell(rowIndex + 1, colIndex);
      else addRow(true);
      return;
    }
    if (event.key === 'Backspace' && !input.value && table.rows[rowIndex].every((cell) => !cell)) {
      event.preventDefault();
      removeRow(rowIndex);
    }
  };

  const columns = Array.from({ length: colCount }, (_, index) => index);

  return (
    <div ref={containerRef} className="flex flex-col gap-3 overflow-auto subtle-scrollbar max-h-[60vh] pr-1">
      <div className="qn-table-editor">
        <div className="qn-table-editor-headrow">
          <span className="qn-table-corner" />
          {columns.map((colIndex) => (
            <span key={colIndex} className="qn-table-colhead">{columnLabel(colIndex)}</span>
          ))}
          <span className="qn-table-delspacer" />
        </div>
        {table.rows.map((row, rowIndex) => (
          <div key={rowIndex} className="qn-table-editor-row">
            <span className="qn-table-rowhead">{rowIndex + 1}</span>
            {columns.map((colIndex) => (
              <input
                key={colIndex}
                data-row={rowIndex}
                data-col={colIndex}
                className={`qn-input qn-input-small qn-table-cell ${table.header && rowIndex === 0 ? 'qn-table-cell-head' : ''}`}
                placeholder={rowIndex === 0 && table.header ? columnLabel(colIndex) : '—'}
                value={row[colIndex] ?? ''}
                onChange={(e) => { trackFormulaCell(rowIndex, colIndex, e.target.value); updateCell(rowIndex, colIndex, e.target.value); }}
                onFocus={(e) => trackFormulaCell(rowIndex, colIndex, e.target.value)}
                onMouseDown={(e) => {
                  const target = formulaCellRef.current;
                  if (target && !(target.r === rowIndex && target.c === colIndex)) {
                    e.preventDefault();
                    insertReference(rowIndex, colIndex);
                  }
                }}
                onKeyDown={(e) => handleKeyDown(e, rowIndex, colIndex)}
              />
            ))}
            <button
              type="button"
              data-row-delete={rowIndex}
              aria-label={`Delete row ${rowIndex + 1}`}
              className="qn-icon-button qn-icon-button-small qn-pie-delete text-zinc-500 hover:text-red-400 border-none bg-transparent hover:bg-zinc-800"
              onClick={() => removeRow(rowIndex)}
              onFocus={() => { formulaCellRef.current = null; }}
              onKeyDown={(event) => {
                if (event.key === 'Enter' || event.key === ' ') {
                  event.preventDefault();
                  removeRow(rowIndex);
                } else if (event.key === 'Tab') {
                  event.preventDefault();
                  onCommit();
                } else if (event.key === 'Escape') {
                  event.preventDefault();
                  onCancel?.();
                } else if (event.key === 'ArrowLeft' || event.key === 'h') {
                  event.preventDefault();
                  focusCell(rowIndex, colCount - 1);
                } else if (event.key === 'ArrowDown' || event.key === 'j') {
                  event.preventDefault();
                  if (rowIndex + 1 < table.rows.length) focusDelete(rowIndex + 1);
                } else if (event.key === 'ArrowUp' || event.key === 'k') {
                  event.preventDefault();
                  if (rowIndex > 0) focusDelete(rowIndex - 1);
                }
              }}
            >
              <IoTrash size={14} />
            </button>
          </div>
        ))}
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <button type="button" className="qn-button text-xs" onClick={() => addRow(true)}>+ Row</button>
        <button type="button" className="qn-button text-xs" onClick={addColumn}>+ Column</button>
        <button type="button" className="qn-button text-xs" onClick={() => removeColumn(colCount - 1)}>− Column</button>
        <button type="button" className={`qn-button text-xs ${table.header ? 'qn-button-primary' : ''}`} onClick={toggleHeader}>
          Header row {table.header ? 'on' : 'off'}
        </button>
      </div>

      <span className="text-[10px] text-zinc-600">
        Start a cell with <code>=</code> for formulas (e.g. <code>=SUM(A2:A5)</code>, <code>=A1*B1</code>, <code>=MOD(A1,3)</code>).
        Type refs like A2 B4 or click a cell while editing a formula to insert it. · Arrows to move (→ at row end selects delete) · Enter new row · Tab to insert · Esc to cancel
      </span>
    </div>
  );
}

function SpoilerEditor({ value, onChange, onCommit, onCancel }) {
  const initial = parseSpoilerData(value);
  const [title, setTitle] = useState(initial.title);
  const [body, setBody] = useState(initial.body);
  const titleRef = useRef(null);
  const bodyRef = useRef(null);

  useEffect(() => {
    requestAnimationFrame(() => titleRef.current?.focus());
  }, []);

  const push = (nextTitle, nextBody) => {
    setTitle(nextTitle);
    setBody(nextBody);
    onChange(serializeSpoilerData({ title: nextTitle, body: nextBody }));
  };

  return (
    <div className="flex flex-col gap-3 h-full">
      <input
        ref={titleRef}
        value={title}
        onChange={(e) => push(e.target.value, body)}
        onKeyDown={(e) => {
          if (e.key === 'Tab') { e.preventDefault(); onCommit(); }
          else if (e.key === 'Escape') { e.preventDefault(); onCancel?.(); }
          else if (e.key === 'Enter' || e.key === 'ArrowDown') { e.preventDefault(); bodyRef.current?.focus(); }
        }}
        className="qn-input qn-input-small"
        placeholder="Spoiler title (shown when collapsed)"
      />
      <textarea
        ref={bodyRef}
        value={body}
        onChange={(e) => push(title, e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Tab') { e.preventDefault(); onCommit(); }
          else if (e.key === 'Escape') { e.preventDefault(); onCancel?.(); }
          else if (e.key === 'ArrowUp' && e.target.selectionStart === 0) { e.preventDefault(); titleRef.current?.focus(); }
        }}
        className="qn-block-textarea w-full flex-1 bg-transparent outline-none text-sm resize-none leading-relaxed"
        placeholder="Hidden content (markdown supported)..."
      />
      <span className="text-[10px] text-zinc-600">Arrows between fields · Tab to insert · Esc to cancel</span>
    </div>
  );
}

export default function Editor({ content, setContent, currentNote, autoConvert = true }) {
  const [cmdOpen, setCmdOpen] = useState(false);
  const [helpOpen, setHelpOpen] = useState(false);
  const [helpDetail, setHelpDetail] = useState(null);
  const [editingBlock, setEditingBlock] = useState(null);
  const [editingBlockElement, setEditingBlockElement] = useState(null);
  const [blockContent, setBlockContent] = useState('');
  const [isFocused, setIsFocused] = useState(false);

  const editorRef = useRef(null);
  const blockInputRef = useRef(null);
  const assetCardRef = useRef(null);
  const imageInputRef = useRef(null);
  const fileInputRef = useRef(null);
  const videoInputRef = useRef(null);
  const docInputRef = useRef(null);
  const pickButtonRef = useRef(null);
  const markerRef = useRef(null);
  const initializedRef = useRef(false);
  const forceNextRenderRef = useRef(false);
  // Where the caret goes back when the palettes / block editor close: saved when
  // one opens, replaced by commitBlock ("after the chip") / cancelBlockEditing
  // ("at the marker"). { range, container } — container is the node the range
  // started in, so a range the DOM moved (its line was rebuilt) is detected.
  const savedCaretRef = useRef(null);
  // The same, kept while the rename dialog (App.jsx) is open: saved on
  // `quicknote:open-rename`, restored by the `quicknote:focus-editor` it sends
  // when it closes.
  const renameCaretRef = useRef(null);
  const overlayOpenRef = useRef(false);
  const caretAdjacentRef = useRef(null);
  // Live preview: the spans / headings currently showing their markers.
  const activeLiveRef = useRef(new Set());
  // The `:` block autocomplete while open: { query, items, selected, navigated,
  // anchor } — `navigated`: the selection was moved since the query last changed.
  // Mirrored in a ref for the keydown / selectionchange handlers.
  const [autocomplete, setAutocomplete] = useState(null);
  const autocompleteRef = useRef(null);
  const autocompletePopoverRef = useRef(null);
  // Paste / drop: `plainPasteRef` marks the paste Ctrl+Shift+V triggers;
  // `insertingTextRef` is set while a paste / drop types its text (it must not
  // open the `:` autocomplete); `internalDragRef` while a drag started inside
  // the note; `dropDepthRef` counts dragenter/dragleave for the drop overlay.
  const plainPasteRef = useRef(false);
  const insertingTextRef = useRef(false);
  const internalDragRef = useRef(false);
  const dropDepthRef = useRef(0);
  const [dropActive, setDropActive] = useState(false);
  // The open note, for file copies that finish after it was switched.
  const currentNoteIdRef = useRef(currentNote?.id);
  currentNoteIdRef.current = currentNote?.id;
  // Ids a note had before a `quicknote:note-id-changed` (`keep` gives the open
  // scratch note a new id): old id -> new id. Such a change is the same note,
  // not a switch. `shownNoteIdRef`: the id the note-switch effect last saw.
  const noteIdChangesRef = useRef(new Map());
  const shownNoteIdRef = useRef(null);
  const [highlighterRenderTick, setHighlighterRenderTick] = useState(0);

  const overlayOpen = cmdOpen || helpOpen || Boolean(helpDetail) || Boolean(editingBlock);

  const focusEditorAtEnd = () => {
    const editor = editorRef.current;
    if (!editor) return;
    editor.focus();
    const range = document.createRange();
    range.selectNodeContents(editor);
    range.collapse(false);
    const selection = window.getSelection();
    if (!selection) return;
    selection.removeAllRanges();
    selection.addRange(range);
  };

  const setPendingCaret = (range) => {
    savedCaretRef.current = range ? { range, container: range.startContainer } : null;
  };

  // The saved caret, if it still points where it did (its container is still in the editor).
  const getSavedCaretRange = () => {
    const editor = editorRef.current;
    const saved = savedCaretRef.current;
    if (!editor || !saved) return null;
    if (saved.range.startContainer !== saved.container || !editor.contains(saved.container)) return null;
    return saved.range;
  };

  const saveEditorSelection = () => {
    const editor = editorRef.current;
    const selection = window.getSelection();
    if (!editor || !selection || selection.rangeCount === 0) return;
    const range = selection.getRangeAt(0);
    if (!editor.contains(range.startContainer)) return;
    setPendingCaret(range.cloneRange());
  };

  const restoreEditorSelection = () => {
    const editor = editorRef.current;
    const range = getSavedCaretRange();
    savedCaretRef.current = null;
    if (!editor) return;
    if (!range) {
      focusEditorAtEnd();
      return;
    }
    editor.focus();
    const selection = window.getSelection();
    if (!selection) return;
    selection.removeAllRanges();
    selection.addRange(range);
  };

  const setAutocompleteState = (next) => {
    autocompleteRef.current = next;
    setAutocomplete(next);
  };

  const closeAutocomplete = () => {
    if (autocompleteRef.current) setAutocompleteState(null);
  };

  // Keep the `:` autocomplete on the `:query` before the caret (typing, Backspace,
  // arrows, scrolling). `opening`: a ':' was just typed, so it may open. It closes
  // once the caret leaves the token, whitespace ends it, nothing matches, the
  // editor loses focus or a palette / block editor opens.
  const refreshAutocomplete = (opening = false) => {
    const current = autocompleteRef.current;
    if (!current && !opening) return;
    const editor = editorRef.current;
    const token = editor && !overlayOpenRef.current && document.activeElement === editor
      ? getCommandQueryAtCaret(editor)
      : null;
    const items = token ? matchBlockCommands(token.query) : [];
    const anchor = items.length ? getCommandQueryRect(token) || current?.anchor : null;
    if (!anchor) {
      closeAutocomplete();
      return;
    }
    // A new query starts again from the first, not yet picked, suggestion.
    const sameQuery = current?.query === token.query;
    setAutocompleteState({
      query: token.query,
      items,
      selected: sameQuery ? current.selected : 0,
      navigated: sameQuery ? current.navigated : false,
      anchor
    });
  };

  // Save the caret when the first palette / block editor opens; hand it back
  // once they are all closed (a palette can open another one, e.g. help).
  useLayoutEffect(() => {
    const wasOpen = overlayOpenRef.current;
    overlayOpenRef.current = overlayOpen;
    if (overlayOpen && !wasOpen) {
      closeAutocomplete();
      if (!savedCaretRef.current) saveEditorSelection();
    } else if (!overlayOpen && wasOpen) {
      requestAnimationFrame(() => {
        if (!overlayOpenRef.current) restoreEditorSelection();
      });
    }
  }, [overlayOpen]);

  useEffect(() => {
    // `quicknote:focus-editor` (palette commands, rename dialog). A palette or the
    // block editor that is open, or whose caret is still being handed back, owns
    // the caret; after the rename dialog the caret goes back where it was;
    // otherwise focus at the end.
    const handleFocusEditor = () => {
      if (overlayOpenRef.current || savedCaretRef.current) return;
      const renameCaret = renameCaretRef.current;
      renameCaretRef.current = null;
      if (document.activeElement === editorRef.current) return;
      if (renameCaret) {
        // At the end instead if its line was rebuilt meanwhile.
        savedCaretRef.current = renameCaret;
        restoreEditorSelection();
        return;
      }
      focusEditorAtEnd();
    };

    // The rename dialog is about to take the focus: remember the caret — the
    // live one, or the one a palette (the `rename` command) saved when it opened.
    const handleOpenRename = () => {
      const editor = editorRef.current;
      const selection = window.getSelection();
      const live = selection?.rangeCount ? selection.getRangeAt(0) : null;
      const range = live && editor?.contains(live.startContainer) && !overlayOpenRef.current
        ? live.cloneRange()
        : getSavedCaretRange()?.cloneRange();
      renameCaretRef.current = range ? { range, container: range.startContainer } : null;
    };

    // `keep`: the open scratch note continues under a new id.
    const handleNoteIdChanged = (event) => {
      const { from, to } = event.detail || {};
      if (from && to) noteIdChangesRef.current.set(from, to);
    };

    window.addEventListener('quicknote:focus-editor', handleFocusEditor);
    window.addEventListener('quicknote:open-rename', handleOpenRename);
    window.addEventListener('quicknote:note-id-changed', handleNoteIdChanged);
    return () => {
      window.removeEventListener('quicknote:focus-editor', handleFocusEditor);
      window.removeEventListener('quicknote:open-rename', handleOpenRename);
      window.removeEventListener('quicknote:note-id-changed', handleNoteIdChanged);
    };
  }, []);

  const hideDropOverlay = () => {
    dropDepthRef.current = 0;
    setDropActive(false);
  };

  // A drop or drag end anywhere, or Esc, ends the drop overlay and an internal
  // drag, in case the editor's own dragleave / dragend never came.
  useEffect(() => {
    const handleDragFinished = () => {
      internalDragRef.current = false;
      hideDropOverlay();
    };
    const handleKeyDown = (event) => {
      if (event.key !== 'Escape' || dropDepthRef.current === 0) return;
      // Closes the overlay only; never the notes menu.
      event.preventDefault();
      event.stopPropagation();
      hideDropOverlay();
    };

    window.addEventListener('drop', handleDragFinished);
    window.addEventListener('dragend', handleDragFinished);
    window.addEventListener('keydown', handleKeyDown, true);
    return () => {
      window.removeEventListener('drop', handleDragFinished);
      window.removeEventListener('dragend', handleDragFinished);
      window.removeEventListener('keydown', handleKeyDown, true);
    };
  }, []);

  // Mark the chip / [[note link]] beside the caret (Ctrl+Enter / Ctrl+O act on it).
  const updateCaretAdjacentChip = () => {
    const editor = editorRef.current;
    const next = editor && document.activeElement === editor ? getChipNearCaret(editor) : null;
    if (next === caretAdjacentRef.current) return;
    // Sweep rather than only clearing the last one, in case a marked chip was copied.
    editor?.querySelectorAll('[data-caret-adjacent]').forEach((node) => node.removeAttribute('data-caret-adjacent'));
    caretAdjacentRef.current?.removeAttribute('data-caret-adjacent');
    caretAdjacentRef.current = next;
    next?.setAttribute('data-caret-adjacent', 'true');
  };

  // Live preview: the bold / italic spans the caret touches (or the selection
  // overlaps) and the heading line it's in show their markers (`data-md-active`;
  // styles.css opens them smoothly). `instant`: right after a line was
  // re-rendered — its markers were visible text a moment ago, so no animation.
  // While the focus is elsewhere (a palette) nothing changes.
  const updateLivePreview = ({ instant = false } = {}) => {
    const editor = editorRef.current;
    const selection = window.getSelection();
    if (!editor || !selection?.rangeCount || document.activeElement !== editor) return;
    const range = selection.getRangeAt(0);
    if (!editor.contains(range.startContainer) || !editor.contains(range.endContainer)) return;

    const next = liveElementsAt(editor, range);
    const previous = activeLiveRef.current;
    if (next.size === previous.size && [...next].every((el) => previous.has(el))) return;

    if (instant) editor.classList.add('qn-live-instant');
    previous.forEach((el) => {
      if (!next.has(el)) el.removeAttribute('data-md-active');
    });
    next.forEach((el) => el.setAttribute('data-md-active', ''));
    activeLiveRef.current = next;
    if (instant) {
      void editor.offsetWidth; // apply the new widths before transitions come back
      editor.classList.remove('qn-live-instant');
    }
  };

  useEffect(() => {
    const handleSelectionChange = () => {
      updateCaretAdjacentChip();
      updateLivePreview();
      refreshAutocomplete();
    };
    // A resize reflows the text: move an open `:` autocomplete with its token.
    const handleResize = () => refreshAutocomplete();

    document.addEventListener('selectionchange', handleSelectionChange);
    window.addEventListener('resize', handleResize);
    return () => {
      document.removeEventListener('selectionchange', handleSelectionChange);
      window.removeEventListener('resize', handleResize);
    };
  }, []);

  // Place the open `:` autocomplete below its token, or above it when there is
  // no room below, kept inside the editor's visible box. Measured before paint.
  useLayoutEffect(() => {
    const popover = autocompletePopoverRef.current;
    const editor = editorRef.current;
    if (!autocomplete || !popover || !editor) return;

    const bounds = editor.getBoundingClientRect();
    const { anchor } = autocomplete;
    const gap = 4;
    // Measure at the left edge: a previous spot near the right edge would narrow it.
    popover.style.left = '0px';
    const width = popover.offsetWidth;
    const height = popover.offsetHeight;
    const roomBelow = bounds.bottom - anchor.bottom - gap;
    const roomAbove = anchor.top - bounds.top - gap;
    const below = roomBelow >= height || roomBelow >= roomAbove;
    const top = below ? anchor.bottom + gap : anchor.top - gap - height;

    const left = Math.max(bounds.left, Math.min(anchor.left, bounds.right - width));
    popover.style.top = `${Math.max(bounds.top, Math.min(top, bounds.bottom - height))}px`;
    popover.style.left = `${left}px`;
    // It grows out of the `:` it belongs to (see .qn-autocomplete in styles.css).
    popover.style.transformOrigin = `${Math.max(0, anchor.left - left)}px ${below ? 'top' : 'bottom'}`;
  }, [autocomplete]);

  useEffect(() => {
    const handleEditBlock = (event) => {
      const element = event.detail?.element;
      if (!element?.getAttribute) return;
      const type = element.getAttribute('data-block-type');
      if (!type) return;
      setEditingBlock(type);
      setEditingBlockElement(element);
      setBlockContent(element.getAttribute('data-block-content') || '');
    };

    window.addEventListener('quicknote:edit-block', handleEditBlock);
    return () => {
      window.removeEventListener('quicknote:edit-block', handleEditBlock);
    };
  }, []);

  const normalizeCaretAfterBlock = () => {
    const editor = editorRef.current;
    const selection = window.getSelection();
    if (!editor || !selection || selection.rangeCount === 0 || !selection.isCollapsed) return;

    const range = selection.getRangeAt(0);
    const container = range.startContainer;
    const offset = range.startOffset;

    if (container.nodeType === Node.ELEMENT_NODE) {
      const el = container;
      const nodeAtCaret = el.childNodes[offset] || null;
      if (nodeAtCaret && nodeAtCaret.nodeType === Node.ELEMENT_NODE && nodeAtCaret.getAttribute('data-block-type')) {
        setCaretAfterNode(nodeAtCaret);
      }
    }
  };

  const placeholderVisible = useMemo(() => {
    return !content.trim() && !isFocused && !editingBlock;
  }, [content, isFocused, editingBlock]);

  // The picked file of an image / video / file / doc block, shown in the block
  // editor as a card instead of its JSON (null: the textarea, for URLs / text).
  const assetCard = useMemo(() => assetPayload(editingBlock, blockContent), [editingBlock, blockContent]);
  const showsAssetCard = Boolean(assetCard);
  // The same glyph, title and size as the file chip (a doc block is always a document).
  const assetCardKind = assetCard && (editingBlock === 'doc' ? 'document' : getFileKind(assetCard));
  const assetCardTitle = assetCard && String(assetCard.title || assetCard.relativePath.split('/').pop() || 'file');

  useEffect(() => {
    const onHighlighterReady = () => {
      forceNextRenderRef.current = true;
      setHighlighterRenderTick((tick) => tick + 1);
    };

    window.addEventListener('quicknote:highlighter-ready', onHighlighterReady);

    if (isHighlighterReady()) {
      onHighlighterReady();
    }

    return () => {
      window.removeEventListener('quicknote:highlighter-ready', onHighlighterReady);
    };
  }, []);

  useEffect(() => {
    const editor = editorRef.current;
    if (!editor) return;

    // Typing keeps its own line rendered (renderLiveAfterInput), so the whole
    // note is rebuilt only for text that came from outside: another note, an
    // import, the highlighter becoming ready.
    const current = serializeEditor(editor);
    if (!forceNextRenderRef.current && initializedRef.current && current === content) return;

    const caretOffset = getCaretCharacterOffset(editor);

    editor.innerHTML = '';
    activeLiveRef.current = new Set();
    parseContentToNodes(content).forEach((node) => editor.appendChild(node));
    if (caretOffset != null) {
      requestAnimationFrame(() => {
        const range = rangeAtTextOffset(Array.from(editor.childNodes), caretOffset);
        const selection = window.getSelection();
        if (!selection || !editor.contains(range.startContainer)) return;
        selection.removeAllRanges();
        selection.addRange(range);
      });
    }

    forceNextRenderRef.current = false;
    initializedRef.current = true;
  }, [content, highlighterRenderTick]);

  useEffect(() => {
    // The asset card and the textarea take each other's place (a file is
    // picked, Backspace clears it): whichever is showing takes the focus.
    const input = assetCardRef.current || blockInputRef.current;
    if (editingBlock && input) {
      input.focus();
      window.dispatchEvent(new CustomEvent('quicknote:hide-cursor'));
    } else if (!editingBlock) {
      window.dispatchEvent(new CustomEvent('quicknote:show-cursor'));
    }
  }, [editingBlock, showsAssetCard]);

  // Opening a note (first mount or switching notes) starts at the end. Declared
  // after the content effect so this frame runs after its caret restore. A note
  // opened from outside (a `--scratchpad` relaunch) doesn't inherit a palette or
  // block editor left open on the previous one. A new id for the note that is
  // already open (`keep`, announced by `quicknote:note-id-changed`) is not a
  // switch: the caret and any open palette stay as they are.
  useEffect(() => {
    const previousId = shownNoteIdRef.current;
    shownNoteIdRef.current = currentNote?.id;
    if (previousId && noteIdChangesRef.current.get(previousId) === currentNote?.id) return undefined;

    savedCaretRef.current = null;
    renameCaretRef.current = null;
    closeAutocomplete();
    setCmdOpen(false);
    setHelpOpen(false);
    setHelpDetail(null);
    markerRef.current?.remove();
    markerRef.current = null;
    setEditingBlock(null);
    setEditingBlockElement(null);
    setBlockContent('');
    const frame = requestAnimationFrame(() => focusEditorAtEnd());
    return () => cancelAnimationFrame(frame);
  }, [currentNote?.id]);

  const syncContent = () => {
    const editor = editorRef.current;
    if (!editor) return;
    setContent(serializeEditor(editor));
  };

  // Live preview after an edit: lines whose DOM no longer matches their text are
  // rendered again (a `**` just closed, a heading's `# ` typed or deleted), with
  // the caret kept at the same character. Typing or deleting in one line checks
  // only that line; Enter, paste, undo, drop… check them all. `onlyCaretLine`
  // forces the cheap check (after an IME composition).
  const renderLiveAfterInput = (inputType, data, { onlyCaretLine = false } = {}) => {
    const editor = editorRef.current;
    const selection = window.getSelection();
    if (!editor || !selection) return;

    const caretNode = selection.rangeCount ? selection.getRangeAt(0).startContainer : null;
    let caretLine = caretNode && editor.contains(caretNode) ? liveLineOf(caretNode, editor) : null;
    // Text typed straight into the editor (an emptied note) gets a line first.
    if (!caretLine && caretNode?.parentNode === editor && caretNode.nodeType === Node.TEXT_NODE) {
      ensureBlockElementAtCaret(editor, selection);
      caretLine = liveLineOf(caretNode, editor);
    }

    const simple = onlyCaretLine || (!insertingTextRef.current
      && ((inputType === 'insertText' && String(data || '').length <= 1) || String(inputType).startsWith('delete')));
    const lines = simple ? (caretLine ? [caretLine] : []) : allLiveLines(editor);

    let caretRange = null;
    let rendered = false;
    lines.forEach(({ el, mode }) => {
      const offset = caretLine?.el === el ? caretOffsetIn(el) : null;
      const result = renderLiveLine(el, mode);
      if (!result) return;
      rendered = true;
      if (offset != null) caretRange = rangeAtTextOffset(result.nodes, offset - result.shift);
    });

    if (caretRange) {
      selection.removeAllRanges();
      selection.addRange(caretRange);
    }
    if (rendered) updateLivePreview({ instant: true });
  };

  // Enter in a quote line: the text after the caret leaves the quote for a normal
  // line right below it; quote lines after this one stay quoted (in a quote of
  // their own); a quote line left empty is dropped — so Enter on an empty quote
  // line just steps out. With `continueQuote` (Shift+Enter) the text goes to a
  // new quoted line instead.
  const splitQuoteLine = (line, caret, continueQuote) => {
    const quote = line.parentElement;
    const tail = document.createRange();
    tail.setStart(caret.startContainer, caret.startOffset);
    tail.setEnd(line, line.childNodes.length);
    const moved = tail.extractContents();

    const newLine = document.createElement('div');
    if (Array.from(moved.childNodes).some(nodeHasContent)) newLine.appendChild(moved);
    else newLine.appendChild(document.createElement('br'));

    let caretNodes;
    if (continueQuote) {
      line.after(newLine);
      if (!nodeHasContent(line)) line.replaceChildren(document.createElement('br'));
      renderLiveLine(line, 'inline');
      caretNodes = renderLiveLine(newLine, 'inline')?.nodes || [newLine];
    } else {
      const rest = [];
      for (let node = line.nextSibling; node; node = node.nextSibling) rest.push(node);
      quote.after(newLine);
      if (rest.length) {
        const restQuote = document.createElement('blockquote');
        restQuote.className = quote.className;
        restQuote.append(...rest);
        newLine.after(restQuote);
      }
      if (nodeHasContent(line)) renderLiveLine(line, 'inline');
      else line.remove();
      if (!quote.children.length) quote.remove();
      caretNodes = renderLiveLine(newLine, 'top')?.nodes || [newLine];
    }

    const selection = window.getSelection();
    selection?.removeAllRanges();
    selection?.addRange(rangeAtTextOffset(caretNodes, 0));
    updateLivePreview({ instant: true });
    syncContent();
  };

  // Insert text at the caret. From a palette (cheats) the live selection is in the
  // palette's input, so use the caret saved when it opened and leave the caret
  // after the text for the palette's close to restore.
  const insertTextAtCaret = (text) => {
    const editor = editorRef.current;
    if (!editor) return;

    const selection = window.getSelection();
    const live = selection?.rangeCount ? selection.getRangeAt(0) : null;
    const liveInEditor = live && editor.contains(live.startContainer) ? live : null;
    let range = overlayOpenRef.current ? getSavedCaretRange() || liveInEditor : liveInEditor;
    if (!range) {
      range = document.createRange();
      range.selectNodeContents(editor);
      range.collapse(false);
    }

    range.deleteContents();
    const textNode = document.createTextNode(text);
    range.insertNode(textNode);
    let after = document.createRange();
    after.setStart(textNode, text.length);
    after.collapse(true);
    // Inserted Markdown (the `**bold**` cheat) shows formatted right away.
    const line = liveLineOf(textNode, editor);
    if (line) {
      const probe = document.createRange();
      probe.selectNodeContents(line.el);
      probe.setEnd(textNode, text.length);
      const offset = probe.toString().length;
      const result = renderLiveLine(line.el, line.mode);
      if (result) after = rangeAtTextOffset(result.nodes, offset - result.shift);
    }
    if (overlayOpenRef.current) {
      setPendingCaret(after);
    } else {
      editor.focus();
      selection?.removeAllRanges();
      selection?.addRange(after);
    }
    syncContent();
  };

  // ---- Paste & drop --------------------------------------------------------

  // Insert chips at `range` (else at the end) with a single space between them
  // (and before the first with `leadingSpace`), put the caret after the last
  // one unless `placeCaret` is false, and sync once. Between top-level lines
  // they get a line of their own.
  const insertNodesAtRange = (range, nodes, { placeCaret = true, leadingSpace = false } = {}) => {
    const editor = editorRef.current;
    if (!editor || nodes.length === 0) return;
    const target = insertionRange(editor, range) || endOfEditorRange(editor);

    const fragment = document.createDocumentFragment();
    nodes.forEach((node, index) => {
      if (index > 0 || leadingSpace) fragment.appendChild(document.createTextNode(' '));
      fragment.appendChild(node);
    });
    target.deleteContents();
    if (target.startContainer === editor) {
      const line = document.createElement('div');
      line.appendChild(fragment);
      target.insertNode(line);
    } else {
      target.insertNode(fragment);
    }

    if (placeCaret) {
      editor.focus({ preventScroll: true });
      setCaretAfterNode(nodes[nodes.length - 1]);
    }
    syncContent();
  };

  // Type plain text at `range` (else the selection) with the browser's own
  // insertText, so it stays on the undo stack. Flagged so a ':' in it never
  // opens the `:` autocomplete (see handleEditorInput).
  const insertPlainText = (text, range) => {
    const editor = editorRef.current;
    const selection = window.getSelection();
    if (!editor || !selection || !text) return;
    const live = selection.rangeCount ? selection.getRangeAt(0) : null;
    const target = insertionRange(editor, range || live) || endOfEditorRange(editor);
    if (target !== live) {
      if (document.activeElement !== editor) editor.focus({ preventScroll: true });
      selection.removeAllRanges();
      selection.addRange(target);
    }

    insertingTextRef.current = true;
    try {
      if (!document.execCommand('insertText', false, text)) insertTextAtCaret(text);
    } finally {
      insertingTextRef.current = false;
    }
  };

  // Whether `noteId` is the open note — also under the new id `keep` gave it.
  const isOpenNote = (noteId) => noteId === currentNoteIdRef.current
    || noteIdChangesRef.current.get(noteId) === currentNoteIdRef.current;

  // Copy pasted / dropped files beside the note and insert their chips at
  // `range` — the same payload as the block editor's "Pick …" buttons. Each
  // chip goes in as soon as its copy is done (one space after the previous
  // one), so a long batch never outlives a copied file's cleanup grace period.
  // Nothing blocks meanwhile; the caret follows only if it has not moved since.
  const attachFiles = async (files, range, { dropped = false } = {}) => {
    const editor = editorRef.current;
    if (!editor) return;
    const nameOf = (file) => file.name || 'file';
    const accepted = files.filter((file) => {
      if (file.size <= MAX_ASSET_BYTES) return true;
      toast(`"${nameOf(file)}" is larger than 100 MB and was skipped`, { tone: 'error' });
      return false;
    });
    if (accepted.length === 0) return;

    // A copy of the spot (a live range, so it follows typing meanwhile); a
    // selection there is replaced right away.
    const anchor = (insertionRange(editor, range) || endOfEditorRange(editor)).cloneRange();
    if (!anchor.collapsed) {
      anchor.deleteContents();
      syncContent();
    }
    const anchorContainer = anchor.startContainer;
    let caretBefore = selectionPosition();
    const note = currentNote;
    // The chip this batch inserted last; the next one goes right after it.
    let previousChip = null;

    for (const file of accepted) {
      let chip;
      try {
        const type = classifyFile(file);
        const copied = await copyAssetToNoteFolder(note, file);
        chip = createBlockChip(type, JSON.stringify({ ...copied, kind: type }));
        if (dropped) markDroppedChip(chip);
      } catch (error) {
        console.error('Failed to copy a pasted / dropped file into the note folder:', error);
        toast(`Could not add "${nameOf(file)}" to this note`, { tone: 'error' });
        continue;
      }

      // The note was closed or switched while copying: the chip has nowhere to
      // go (the unreferenced copy is cleaned up later).
      const current = editorRef.current;
      if (!current || !isOpenNote(note?.id)) {
        toast(`Could not add "${nameOf(file)}" to this note`, { tone: 'error' });
        continue;
      }

      const afterPrevious = Boolean(previousChip && current.contains(previousChip));
      let spot;
      if (afterPrevious) {
        spot = collapsedRangeAfter(previousChip);
      } else {
        // The first chip goes at the spot; if its line was rebuilt meanwhile (or
        // the previous chip is gone), at the caret, else the end.
        const spotIntact = !previousChip && anchor.startContainer === anchorContainer && current.contains(anchorContainer);
        const selection = window.getSelection();
        spot = spotIntact ? anchor : (selection?.rangeCount ? selection.getRangeAt(0) : null);
      }
      const placeCaret = !overlayOpenRef.current && samePosition(selectionPosition(), caretBefore);
      insertNodesAtRange(spot, [chip], { placeCaret, leadingSpace: afterPrevious });
      // The caret we just moved keeps following the batch.
      if (placeCaret) caretBefore = selectionPosition();
      previousChip = chip;
    }
  };

  // A chip brought in by a mouse drop settles into place (.qn-chip-enter), so
  // it's clear where it landed. Pasted chips (Ctrl+V) appear at once. The class
  // never reaches the note: the serializer reads only the data-block-* attributes.
  const markDroppedChip = (chip) => {
    chip.classList.add('qn-chip-enter');
    chip.addEventListener('transitionend', () => chip.classList.remove('qn-chip-enter'), { once: true });
  };

  // What a paste / drop resolved to (resolveTransfer), inserted at `range`.
  const applyTransfer = (action, files, range, { dropped = false } = {}) => {
    if (action?.kind === 'files') {
      attachFiles(files, range, { dropped });
    } else if (action?.kind === 'block') {
      const chip = createBlockChip(action.type, action.content);
      if (dropped) markDroppedChip(chip);
      insertNodesAtRange(range, [chip]);
    } else if (action?.kind === 'text') {
      insertPlainText(action.text, range);
    }
  };

  // Files become blocks, a lone link becomes its block (when enabled), the
  // rest is plain text: clipboard HTML never enters the note. Ctrl+Shift+V
  // (flagged in handleEditorKeyDown) always pastes plain text.
  const handleEditorPaste = (e) => {
    const plainOnly = plainPasteRef.current;
    plainPasteRef.current = false;
    if (!e.clipboardData) return;
    e.preventDefault();

    const selection = window.getSelection();
    const range = selection?.rangeCount ? selection.getRangeAt(0) : null;
    const transfer = readDataTransfer(e.clipboardData);
    applyTransfer(resolveTransfer({ ...transfer, autoConvert, plainOnly }), transfer.files, range);
  };

  // A drag inside the note moves text or chips (the browser's own move). An
  // image or link inside a chip is not dragged on its own — dropped back it
  // would land as a stray <img> / <a> copy — unless the selection holds it.
  const handleEditorDragStart = (e) => {
    const source = e.target instanceof Element ? e.target : e.target?.parentElement;
    const selection = window.getSelection();
    const selected = Boolean(source && selection && !selection.isCollapsed && selection.containsNode(source, true));
    if (source?.closest('[data-block-type]') && !selected) {
      e.preventDefault();
      return;
    }
    internalDragRef.current = true;
  };

  const handleEditorDragEnd = () => {
    internalDragRef.current = false;
    hideDropOverlay();
  };

  // The overlay shows while an external drag with files, a link or text is
  // over the editor; the depth counter keeps child elements from flickering it.
  const handleEditorDragEnter = (e) => {
    if (internalDragRef.current || !isDroppableTransfer(e.dataTransfer?.types)) return;
    dropDepthRef.current += 1;
    if (dropDepthRef.current === 1) setDropActive(true);
  };

  const handleEditorDragLeave = () => {
    if (dropDepthRef.current === 0) return;
    dropDepthRef.current -= 1;
    if (dropDepthRef.current === 0) setDropActive(false);
  };

  // Every external drop is handled here (rich HTML never enters the note); a
  // drag that started inside the note keeps the browser's own move.
  const handleEditorDragOver = (e) => {
    if (internalDragRef.current) return;
    e.preventDefault();
    const { dataTransfer } = e;
    if (!dataTransfer) return;
    dataTransfer.dropEffect = isDroppableTransfer(dataTransfer.types) ? dropEffectFor(dataTransfer.effectAllowed) : 'none';
  };

  const handleEditorDrop = (e) => {
    hideDropOverlay();
    if (internalDragRef.current) {
      // Moving text or a chip inside the note: synced by onInput.
      internalDragRef.current = false;
      return;
    }
    e.preventDefault();

    const editor = editorRef.current;
    const transfer = readDataTransfer(e.dataTransfer);
    const action = resolveTransfer({ ...transfer, autoConvert });
    if (!editor || !action) return;
    const range = insertionRange(editor, rangeFromPoint(e.clientX, e.clientY)) || endOfEditorRange(editor);
    applyTransfer(action, transfer.files, range, { dropped: true });
  };

  const commitBlock = (nextContent = blockContent) => {
    const editor = editorRef.current;
    if (!editor || !editingBlock) return;

    const chip = createBlockChip(editingBlock, nextContent);
    if (editingBlockElement?.parentNode) {
      editingBlockElement.replaceWith(chip);
    } else if (markerRef.current?.parentNode) {
      markerRef.current.replaceWith(chip);
    } else {
      editor.appendChild(chip);
    }

    markerRef.current = null;
    // Restored right after the chip once the modal has closed.
    setPendingCaret(collapsedRangeAfter(chip));
    setEditingBlock(null);
    setEditingBlockElement(null);
    setBlockContent('');
    syncContent();
  };

  const cancelBlockEditing = () => {
    const marker = markerRef.current;
    if (!editingBlockElement && marker && marker.parentNode) {
      // Back to where the `:command` was typed.
      setPendingCaret(removeMarkerKeepingCaret(marker));
    } else if (editingBlockElement && editorRef.current?.contains(editingBlockElement) && !getSavedCaretRange()) {
      // Editing an existing chip: keep the caret saved on open, else go after the chip.
      setPendingCaret(collapsedRangeAfter(editingBlockElement));
    }
    markerRef.current = null;
    setEditingBlock(null);
    setEditingBlockElement(null);
    setBlockContent('');
    syncContent();
  };

  const handlePickedAsset = async (file, type) => {
    if (!file) return;
    try {
      const copied = await copyAssetToNoteFolder(currentNote, file);
      const payload = JSON.stringify({
        ...copied,
        kind: type
      });
      setBlockContent(payload);
      // The card (a replacement keeps it showing, so its effect doesn't run again).
      requestAnimationFrame(() => (assetCardRef.current || blockInputRef.current)?.focus());
    } catch (error) {
      console.error('Failed to copy asset into note folder:', error);
      toast('Could not copy that file into the note folder.', { tone: 'error' });
    }
  };

  const openBlockEditorFromCommand = (type, textNode, offset) => {
    const editor = editorRef.current;
    if (!editor) return;

    if (type === 'separator') {
      const before = (textNode.textContent || '').slice(0, offset);
      const command = matchTrailingCommand(before, SEPARATOR_COMMAND_PATTERN);
      if (!command) return;

      // Drop `:sep` but keep the whitespace in front of it.
      const commandStart = command.start;
      textNode.textContent = (textNode.textContent || '').slice(0, commandStart) + (textNode.textContent || '').slice(offset);

      const selection = window.getSelection();
      if (!selection) return;
      const range = document.createRange();
      range.setStart(textNode, commandStart);
      range.collapse(true);

      const chip = createBlockChip('separator', '');
      range.insertNode(chip);
      setCaretAfterNode(chip);
      syncContent();
      return;
    }

    const before = (textNode.textContent || '').slice(0, offset);
    const command = matchTrailingCommand(before, BLOCK_COMMAND_PATTERN);
    if (!command) return;

    // Drop `:keyword` but keep the whitespace in front of it.
    const commandStart = command.start;
    textNode.textContent = (textNode.textContent || '').slice(0, commandStart) + (textNode.textContent || '').slice(offset);

    const selection = window.getSelection();
    if (!selection) return;
    const range = document.createRange();
    range.setStart(textNode, commandStart);
    range.collapse(true);

    const marker = document.createElement('span');
    marker.setAttribute('data-block-marker', 'true');
    marker.setAttribute('contenteditable', 'false');
    marker.style.display = 'inline-block';
    marker.style.width = '0';
    marker.style.height = '0';
    marker.style.overflow = 'hidden';
    marker.textContent = '\u200b';

    range.insertNode(marker);
    markerRef.current = marker;
    setEditingBlock(normalizeBlockType(type));
    setEditingBlockElement(null);
    setBlockContent('');
    syncContent();
  };

  // Accept a `:` autocomplete suggestion: the typed `:query` becomes the
  // canonical `:type`, then the same path as Enter after a complete `:keyword`.
  const acceptAutocomplete = (type) => {
    const token = getCommandQueryAtCaret(editorRef.current);
    closeAutocomplete();
    if (!token) return;

    const { textNode, start, offset } = token;
    const text = textNode.textContent || '';
    const command = `:${type}`;
    textNode.textContent = text.slice(0, start) + command + text.slice(offset);
    const end = start + command.length;
    setCaretInTextNode(textNode, end);
    openBlockEditorFromCommand(type, textNode, end);
  };

  const handleEditorKeyDown = (e) => {
    // Ctrl+Shift+V: the paste it triggers is plain text (handleEditorPaste runs
    // before the timeout; the flag is dropped if no paste comes).
    if ((e.ctrlKey || e.metaKey) && e.shiftKey && !e.altKey && (e.code === 'KeyV' || e.key.toLowerCase() === 'v')) {
      plainPasteRef.current = true;
      setTimeout(() => {
        plainPasteRef.current = false;
      }, 0);
    }

    // The `:` autocomplete owns these keys while open — ahead of the Esc→menu and
    // Enter `:keyword` branches below. Letters (j/k too) keep typing the query.
    const suggestions = autocompleteRef.current;
    if (suggestions && !e.nativeEvent.isComposing) {
      const plain = !e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey;
      // Ctrl+J / Ctrl+K by letter, or by physical key on non-Latin layouts.
      const ctrlLetter = (letter) => (e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey
        && (e.key.toLowerCase() === letter || (e.code === `Key${letter.toUpperCase()}` && !/^[a-z]$/i.test(e.key)));
      let step = 0;
      if ((plain && e.key === 'ArrowDown') || ctrlLetter('j')) step = 1;
      else if ((plain && e.key === 'ArrowUp') || ctrlLetter('k')) step = -1;

      if (step) {
        e.preventDefault();
        const count = suggestions.items.length;
        setAutocompleteState({ ...suggestions, selected: (suggestions.selected + step + count) % count, navigated: true });
        return;
      }

      if (plain && e.key === 'Tab') {
        e.preventDefault();
        acceptAutocomplete(suggestions.items[suggestions.selected].type);
        return;
      }

      // Enter accepts only a picked suggestion or an exact `:name`: text such as
      // `Liste :` or `:p` must still get its new line (below) — see enterAcceptType.
      if (plain && e.key === 'Enter') {
        const type = enterAcceptType(suggestions);
        if (type) {
          e.preventDefault();
          acceptAutocomplete(type);
          return;
        }
        closeAutocomplete();
      }

      // Closes the suggestions only (leaves the typed text); never the notes menu.
      if (e.key === 'Escape') {
        e.preventDefault();
        closeAutocomplete();
        return;
      }
    }

    if (e.ctrlKey && e.code === 'Space') {
      e.preventDefault();
      setCmdOpen((v) => !v);
      return;
    }

    if (e.ctrlKey && (e.key === 'r' || e.key === 'R')) {
      e.preventDefault();
      window.dispatchEvent(new CustomEvent('quicknote:open-rename'));
      return;
    }

    if (e.key === 'F2') {
      e.preventDefault();
      window.dispatchEvent(new CustomEvent('quicknote:open-rename'));
      return;
    }

    // Esc with nothing open goes back to the notes menu ("esc back"). An
    // in-editor popover that closes on Esc must handle it (and return) above here.
    if (e.key === 'Escape' && !e.nativeEvent.isComposing) {
      if (!cmdOpen && !helpOpen && !helpDetail && !editingBlock) {
        e.preventDefault();
        window.dispatchEvent(new CustomEvent('quicknote:go-menu'));
      }
      return;
    }

    const editor = editorRef.current;
    const selection = window.getSelection();
    if (!editor || !selection || selection.rangeCount === 0) return;

    const isShortcut = (e.ctrlKey || e.metaKey) && !e.altKey;

    // Ctrl+Enter: edit the block chip beside the caret, or follow its [[note link]].
    // Without a chip it falls through to the normal Enter handling.
    if (isShortcut && e.key === 'Enter') {
      const chip = getChipNearCaret(editor);
      if (chip) {
        e.preventDefault();
        if (chip.hasAttribute('data-note-link')) {
          window.dispatchEvent(new CustomEvent('quicknote:open-note-link', { detail: chip.getAttribute('data-note-link') }));
        } else {
          window.dispatchEvent(new CustomEvent('quicknote:edit-block', { detail: { element: chip } }));
        }
        return;
      }
    }

    // Ctrl+O opens the chip's link / file outside the app; Ctrl+Shift+O shows
    // its file in the folder. By physical key, so non-Latin layouts work too.
    if (isShortcut && e.code === 'KeyO') {
      e.preventDefault();
      const chip = getChipNearCaret(editor);
      const target = chip?.hasAttribute('data-block-type')
        ? getBlockOpenTarget(chip.getAttribute('data-block-type'), chip.getAttribute('data-block-content'))
        : null;
      if (target) {
        if (e.shiftKey) revealBlockTarget(target);
        else openBlockTarget(target);
      }
      return;
    }

    const range = selection.getRangeAt(0);

    // A complete `:keyword` opens its block on Enter or Space — in any line,
    // headings included. Checked before the heading Enter and the Space Markdown
    // shortcuts below: those return first, so Space never reached it before.
    if ((e.key === 'Enter' || e.key === ' ') && range.collapsed) {
      const container = range.startContainer;
      const offset = range.startOffset;

      if (container.nodeType === Node.TEXT_NODE) {
        // Only at a word start: `see :code` triggers, `host:code` does not.
        const textBefore = (container.textContent || '').slice(0, offset);
        if (matchTrailingCommand(textBefore, SEPARATOR_COMMAND_PATTERN)) {
          e.preventDefault();
          openBlockEditorFromCommand('separator', container, offset);
          return;
        }

        const command = matchTrailingCommand(textBefore, BLOCK_COMMAND_PATTERN);
        if (command) {
          e.preventDefault();
          openBlockEditorFromCommand(command.keyword, container, offset);
          return;
        }
      }
    }

    // Enter ends a blockquote instead of growing it: the text after the caret
    // goes to a normal line below the quote. Shift+Enter adds a quoted line.
    if (e.key === 'Enter' && range.collapsed && !isShortcut && !e.altKey && !e.nativeEvent.isComposing) {
      const line = liveLineOf(range.startContainer, editor);
      if (line?.mode === 'inline' && line.el.parentElement?.tagName === 'BLOCKQUOTE') {
        e.preventDefault();
        splitQuoteLine(line.el, range, e.shiftKey);
        return;
      }
    }

    if (e.key === 'Enter' && !e.shiftKey && range.collapsed) {
      const blockEl = getClosestBlockElement(range.startContainer, editor);
      if (blockEl && /^H[1-6]$/.test(blockEl.tagName)) {
        e.preventDefault();

        const nextLine = document.createElement('div');
        nextLine.appendChild(document.createElement('br'));

        if (blockEl.nextSibling) {
          blockEl.parentNode.insertBefore(nextLine, blockEl.nextSibling);
        } else {
          blockEl.parentNode.appendChild(nextLine);
        }

        setCaretAtStart(nextLine);
        syncContent();
        return;
      }
    }

    if (e.key === ' ' && range.collapsed) {
      const container = range.startContainer;
      const offset = range.startOffset;

      if (container.nodeType === Node.TEXT_NODE) {
        const arrowSymbolMap = {
          ':uparrow': '↑',
          ':downarrow': '↓',
          ':leftarrow': '←',
          ':rightarrow': '→'
        };

        const textNode = container;
        const textBefore = (textNode.textContent || '').slice(0, offset);
        const arrowMatch = textBefore.match(/:(uparrow|downarrow|leftarrow|rightarrow)$/);

        if (arrowMatch) {
          e.preventDefault();
          const token = arrowMatch[0];
          const symbol = arrowSymbolMap[token] || token;
          const tokenStart = offset - token.length;
          const fullText = textNode.textContent || '';
          textNode.textContent = `${fullText.slice(0, tokenStart)}${symbol} ${fullText.slice(offset)}`;
          setCaretInTextNode(textNode, tokenStart + symbol.length + 1);
          syncContent();
          return;
        }
      }

      // `- `, `1. ` and `> ` become a list / quote. (`# ` needs nothing here: the
      // space is typed and live preview renders the line as a heading.)
      let blockEl = getClosestBlockElement(range.startContainer, editor);
      let preText = blockEl ? getTextBeforeCaretInBlock(selection, blockEl).trim() : '';

      const isMarkdownTrigger = /^([-*+]|\d+\.|>)$/.test(preText);
      if (!isMarkdownTrigger) return;

      if (!blockEl) {
        blockEl = ensureBlockElementAtCaret(editor, selection);
        preText = getTextBeforeCaretInBlock(selection, blockEl).trim();
      }

      const unorderedMatch = preText.match(/^[-*+]$/);
      const orderedMatch = preText.match(/^\d+\.$/);
      const quoteMatch = preText.match(/^>$/);

      if ((unorderedMatch || orderedMatch || quoteMatch) && blockEl) {
        e.preventDefault();

        const raw = blockEl.textContent || '';

        if (unorderedMatch) {
          const remaining = raw.replace(/^\s*[-*+]\s?/, '');
          const list = document.createElement('ul');
          const item = document.createElement('li');
          if (remaining) {
            item.textContent = remaining;
          } else {
            item.appendChild(document.createElement('br'));
          }
          list.appendChild(item);
          blockEl.replaceWith(list);
          setCaretAtStart(item);
        } else if (orderedMatch) {
          const remaining = raw.replace(/^\s*\d+\.\s?/, '');
          const list = document.createElement('ol');
          const item = document.createElement('li');
          if (remaining) {
            item.textContent = remaining;
          } else {
            item.appendChild(document.createElement('br'));
          }
          list.appendChild(item);
          blockEl.replaceWith(list);
          setCaretAtStart(item);
        } else if (quoteMatch) {
          const remaining = raw.replace(/^\s*>\s?/, '');
          const quote = document.createElement('blockquote');
          quote.className = 'border-l border-zinc-700 pl-3 py-1 my-1 text-zinc-300 italic bg-zinc-900/40 rounded-r-md';
          const line = document.createElement('div');
          if (remaining) {
            line.textContent = remaining;
          } else {
            line.appendChild(document.createElement('br'));
          }
          quote.appendChild(line);
          blockEl.replaceWith(quote);
          setCaretAtStart(line);
        }

        syncContent();
        return;
      }
    }

    if ((e.key === 'Backspace' || e.key === 'Delete') && range.collapsed) {
      const container = range.startContainer;
      const offset = range.startOffset;

      let candidate = null;
      if (container.nodeType === Node.TEXT_NODE) {
        const textNode = container;
        if (e.key === 'Backspace' && offset === 0) {
          candidate = textNode.previousSibling;
        }
        if (e.key === 'Delete' && offset === (textNode.textContent || '').length) {
          candidate = textNode.nextSibling;
        }
      } else if (container.nodeType === Node.ELEMENT_NODE) {
        const el = container;
        if (e.key === 'Backspace' && offset > 0) candidate = el.childNodes[offset - 1];
        if (e.key === 'Delete') candidate = el.childNodes[offset] || null;
      }

      if (candidate && candidate.nodeType === Node.ELEMENT_NODE && candidate.getAttribute('data-block-type')) {
        e.preventDefault();
        candidate.remove();
        syncContent();
      }
    }
  };

  const handleEditorInput = (e) => {
    const { inputType, data, isComposing } = e.nativeEvent;
    // Chips moved by dragging inside the note arrive as the browser's copies.
    if (inputType === 'insertFromDrop') reviveCopiedChips(editorRef.current);
    // Never re-render under an IME composition; compositionend does it after.
    if (!isComposing) renderLiveAfterInput(inputType, data);
    syncContent();
    // A ':' typed at a word start opens the `:` autocomplete; other input
    // updates (or closes) an open one. Text a paste / drop inserts never opens it.
    refreshAutocomplete(!insertingTextRef.current && inputType === 'insertText' && data === ':');
  };

  const handleBlockKeyDown = (e) => {
    if (e.key === 'Tab') {
      if (editingBlock !== 'pie') {
        e.preventDefault();
        commitBlock();
      }
      return;
    }

    if (e.key === 'Escape') {
      if (editingBlock) {
        e.preventDefault();
        cancelBlockEditing();
      } else if (!cmdOpen) {
        e.preventDefault();
        window.dispatchEvent(new CustomEvent('quicknote:go-menu'));
      }
      return;
    }

    if (editingBlock === 'math' || editingBlock === 'graph') {
       if (e.key === 'Enter') {
         e.preventDefault();
         commitBlock();
         return;
       }
    }

    if (editingBlock === 'pie') return; // Handled by PieEditor internally

    // Auto-pairing (see autoPairEdit): pairs and wraps brackets/quotes, steps
    // over a typed closer, Backspace in an empty pair deletes both. Real
    // Ctrl/Cmd shortcuts (Ctrl+Backspace) are left alone; AltGr (Ctrl+Alt) types.
    if (((e.ctrlKey || e.metaKey) && !e.altKey) || e.nativeEvent.isComposing) return;
    const textarea = blockInputRef.current;
    if (!textarea) return;

    const edit = autoPairEdit(textarea.value, textarea.selectionStart, textarea.selectionEnd, e.key);
    if (!edit) return;

    e.preventDefault();
    if (edit.value === textarea.value) {
      textarea.setSelectionRange(edit.selectionStart, edit.selectionEnd);
      return;
    }

    setBlockContent(edit.value);
    requestAnimationFrame(() => {
      textarea.selectionStart = edit.selectionStart;
      textarea.selectionEnd = edit.selectionEnd;
    });
  };

  // Ctrl+O in an asset block editor presses its "Pick …" button, whichever
  // element inside the modal has focus.
  const handleBlockModalKeyDown = (e) => {
    if (!(e.ctrlKey || e.metaKey) || e.altKey || e.shiftKey || e.code !== 'KeyO') return;
    if (!pickButtonRef.current) return;
    e.preventDefault();
    pickButtonRef.current.click();
  };

  // The asset card: Backspace / Delete clear the picked file (back to the empty
  // textarea, which the focus effect focuses), Tab or Enter insert the block,
  // Esc cancels. Ctrl+O reaches handleBlockModalKeyDown to pick a replacement.
  const handleAssetCardKeyDown = (e) => {
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    if (e.key === 'Backspace' || e.key === 'Delete') {
      e.preventDefault();
      setBlockContent('');
    } else if (e.key === 'Tab' || e.key === 'Enter') {
      e.preventDefault();
      commitBlock();
    } else if (e.key === 'Escape') {
      e.preventDefault();
      cancelBlockEditing();
    }
  };

  // Anchors inside chips (link, embed bar, file/doc actions, links rendered in
  // md / spoiler bodies) must never navigate the webview: open them outside.
  const handleEditorClick = (e) => {
    if (e.button !== 0 && e.button !== 1) return;
    const anchor = e.target?.closest?.('a[href]');
    const chip = anchor?.closest('[data-block-type]');
    if (!chip || !editorRef.current?.contains(chip)) return;
    e.preventDefault();
    // The second click of a double-click: the first one already opened it.
    if (e.detail > 1) return;

    const action = anchor.getAttribute('data-chip-action');
    if (action) {
      const target = getBlockOpenTarget(chip.getAttribute('data-block-type'), chip.getAttribute('data-block-content'));
      if (action === 'reveal') revealBlockTarget(target);
      else openBlockTarget(target);
      return;
    }

    const href = anchor.getAttribute('href');
    if (isExternalUrl(href)) openBlockTarget({ kind: 'url', value: href.trim() });
  };

  return (
    <div className={`qn-editor h-full relative overflow-hidden${dropActive ? ' qn-editor-dropping' : ''}`}>
        <div className={`qn-editor-placeholder absolute top-6 left-6 text-zinc-500 text-sm pointer-events-none ${placeholderVisible ? 'opacity-100' : 'opacity-0'}`}>
          Write your note… type : for blocks · Ctrl+Space for commands
        </div>
      <div
        ref={editorRef}
        contentEditable
        suppressContentEditableWarning
        aria-activedescendant={autocomplete ? `qn-autocomplete-${autocomplete.items[autocomplete.selected].type}` : undefined}
        onKeyDown={handleEditorKeyDown}
        onKeyUp={normalizeCaretAfterBlock}
        onMouseUp={normalizeCaretAfterBlock}
        onClick={handleEditorClick}
        onAuxClick={handleEditorClick}
        onInput={handleEditorInput}
        onCompositionEnd={() => {
          renderLiveAfterInput('insertCompositionText', null, { onlyCaretLine: true });
          syncContent();
        }}
        onPaste={handleEditorPaste}
        onDragStart={handleEditorDragStart}
        onDragEnd={handleEditorDragEnd}
        onDragEnter={handleEditorDragEnter}
        onDragLeave={handleEditorDragLeave}
        onDragOver={handleEditorDragOver}
        onDrop={handleEditorDrop}
        onFocus={() => {
          setIsFocused(true);
          updateCaretAdjacentChip();
        }}
        onBlur={() => {
          setIsFocused(false);
          updateCaretAdjacentChip();
          closeAutocomplete();
        }}
        onScroll={() => refreshAutocomplete()}
        className="qn-editor-surface w-full h-full overflow-y-auto subtle-scrollbar outline-none text-sm leading-relaxed px-6 pb-6 whitespace-pre-wrap break-words"
      />

      {/* No title bar: this strip moves the window. It fills the editor's 10px
          top band, above the scrolling note (see .qn-drag-strip). */}
      <div className="qn-drag-strip" data-tauri-drag-region aria-hidden="true" />

      {currentNote?.scratch && (
        <div className="qn-pill qn-scratch-pill">Scratchpad · not saved</div>
      )}

      <div className="qn-drop-overlay" data-visible={dropActive} aria-hidden="true">
        Drop to add as blocks
      </div>

      {autocomplete && (
        // Mouse down anywhere on it keeps the focus (and caret) in the editor.
        <div ref={autocompletePopoverRef} className="qn-autocomplete" onMouseDown={(e) => e.preventDefault()}>
          <div role="listbox" aria-label="Blocks">
            {autocomplete.items.map((item, index) => (
              <div
                key={item.type}
                id={`qn-autocomplete-${item.type}`}
                role="option"
                aria-selected={index === autocomplete.selected}
                className="qn-autocomplete-item"
                onMouseDown={(e) => {
                  e.preventDefault();
                  if (e.button === 0) acceptAutocomplete(item.type);
                }}
              >
                {item.type}
              </div>
            ))}
          </div>
        </div>
      )}

      {editingBlock && (
        <div className='qn-anim-overlay fixed inset-0 flex items-center justify-center p-4 bg-black/50 z-50' onKeyDown={handleBlockModalKeyDown}>
        <div className="qn-anim-panel absolute inset-0 flex items-center justify-center p-6">
          <div className="qn-dialog w-full h-full border border-zinc-800 bg-zinc-900 p-6 flex flex-col">
            <div className="mb-2 flex items-baseline justify-between gap-3">
              <span className="qn-block-modal-title">{blockHint(editingBlock)}</span>
              <span className="text-xs text-zinc-500 whitespace-nowrap">{editingBlock === 'math' || editingBlock === 'graph' ? 'Enter to insert' : 'Tab to insert'} · Esc to cancel</span>
            </div>
            {(editingBlock === 'image' || editingBlock === 'file' || editingBlock === 'video' || editingBlock === 'doc') && (
              <div className="flex items-center gap-2 mb-3">
                {editingBlock === 'image' && (
                  <button ref={pickButtonRef} type="button" className="qn-button text-xs" onClick={() => imageInputRef.current?.click()}>
                    Pick image
                  </button>
                )}
                {editingBlock === 'file' && (
                  <button ref={pickButtonRef} type="button" className="qn-button text-xs" onClick={() => fileInputRef.current?.click()}>
                    Pick file
                  </button>
                )}
                {editingBlock === 'video' && (
                  <button ref={pickButtonRef} type="button" className="qn-button text-xs" onClick={() => videoInputRef.current?.click()}>
                    Pick video
                  </button>
                )}
                {editingBlock === 'doc' && (
                  <button ref={pickButtonRef} type="button" className="qn-button text-xs" onClick={() => docInputRef.current?.click()}>
                    Pick document
                  </button>
                )}
                {!assetCard && (
                  <span className="text-xs text-zinc-500">
                    {editingBlock === 'image' ? 'Ctrl+O to pick an image, or type a URL.'
                      : editingBlock === 'video' ? 'Ctrl+O to pick a video, or paste a YouTube link / video URL.'
                      : editingBlock === 'doc' ? 'Ctrl+O to pick a PDF, DOC, DOCX, ODT or ODF (PDFs preview inline).'
                      : 'Ctrl+O to pick a local file to copy beside this note.'}
                  </span>
                )}
              </div>
            )}

            {editingBlock === 'pie' ? (
              <PieEditor value={blockContent} onChange={setBlockContent} onCommit={commitBlock} onCancel={cancelBlockEditing} />
            ) : editingBlock === 'table' ? (
              <TableEditor value={blockContent} onChange={setBlockContent} onCommit={commitBlock} onCancel={cancelBlockEditing} />
            ) : editingBlock === 'spoiler' ? (
              <SpoilerEditor value={blockContent} onChange={setBlockContent} onCommit={commitBlock} onCancel={cancelBlockEditing} />
            ) : assetCard ? (
              <div
                ref={assetCardRef}
                tabIndex={0}
                role="group"
                aria-label={`${assetCardTitle}: Ctrl+O replace, Backspace clear, Tab insert, Esc cancel`}
                className="qn-asset-card"
                onKeyDown={handleAssetCardKeyDown}
              >
                <span className={`qn-file-embed-preview qn-file-kind-${assetCardKind}`} aria-hidden="true">
                  <span className="qn-file-embed-glyph">{FILE_GLYPH_LABELS[assetCardKind] || 'FILE'}</span>
                </span>
                <span className="qn-file-embed-body">
                  <span className="qn-file-embed-title">{assetCardTitle}</span>
                  <span className="qn-file-embed-meta">{formatBytes(assetCard.size) || assetCardKind.toUpperCase()}</span>
                </span>
                <span className="qn-asset-card-hint" aria-hidden="true">Ctrl+O replace · Backspace clear · Tab insert · Esc cancel</span>
              </div>
            ) : (
              <textarea
                ref={blockInputRef}
                value={blockContent}
                onChange={(e) => setBlockContent(e.target.value)}
                onKeyDown={handleBlockKeyDown}
                className={`qn-block-textarea w-full h-full bg-transparent outline-none text-sm resize-none leading-relaxed ${
                  (editingBlock === 'math' || editingBlock === 'graph') ? 'max-h-[32px]' : ''
                }`}
                placeholder={
                  editingBlock === 'embed' ? 'Paste a webpage URL to embed...'
                    : editingBlock === 'video' ? 'Paste a YouTube link or video URL...'
                    : `Enter ${editingBlock} content...`
                }
              />
            )}

            <input
              ref={imageInputRef}
              type="file"
              accept="image/*"
              className="hidden"
              onChange={(event) => {
                const file = event.target.files?.[0];
                event.target.value = '';
                handlePickedAsset(file, 'image');
              }}
            />
            <input
              ref={fileInputRef}
              type="file"
              className="hidden"
              onChange={(event) => {
                const file = event.target.files?.[0];
                event.target.value = '';
                handlePickedAsset(file, 'file');
              }}
            />
            <input
              ref={videoInputRef}
              type="file"
              accept="video/*"
              className="hidden"
              onChange={(event) => {
                const file = event.target.files?.[0];
                event.target.value = '';
                handlePickedAsset(file, 'video');
              }}
            />
            <input
              ref={docInputRef}
              type="file"
              accept=".pdf,.doc,.docx,.odt,.odf,application/pdf,application/msword,application/vnd.openxmlformats-officedocument.wordprocessingml.document,application/vnd.oasis.opendocument.text"
              className="hidden"
              onChange={(event) => {
                const file = event.target.files?.[0];
                event.target.value = '';
                handlePickedAsset(file, 'doc');
              }}
            />
          </div>
        </div>
        </div>
      )}

      <CommandPalette
        open={cmdOpen}
        setOpen={setCmdOpen}
        commands={currentNote?.scratch ? [...COMMANDS, KEEP_COMMAND] : COMMANDS}
        onCommand={(id) => {
          if (id === 'keep') {
            window.dispatchEvent(new CustomEvent('quicknote:keep-scratch'));
            return;
          }

          if (id === 'copyall') {
            navigator.clipboard.writeText(content || '');
            return;
          }

          if (id === 'exportmd') {
            const blob = new Blob([content || ''], { type: 'text/markdown;charset=utf-8' });
            const url = URL.createObjectURL(blob);
            const anchor = document.createElement('a');
            anchor.href = url;
            anchor.download = 'quicknote.md';
            anchor.click();
            URL.revokeObjectURL(url);
            return;
          }

          if (id === 'importmd') {
            // Imported as a new note (App.jsx, `quicknote:import-note`): the
            // open note is never replaced.
            const input = document.createElement('input');
            input.type = 'file';
            input.accept = '.md,text/markdown,text/plain';
            input.onchange = async (event) => {
              const file = event.target.files?.[0];
              if (!file) return;
              try {
                const text = await file.text();
                window.dispatchEvent(new CustomEvent('quicknote:import-note', { detail: { text, fileName: file.name } }));
              } catch (error) {
                console.error('Failed to read the imported file:', error);
                toast(`Could not read "${file.name}"`, { tone: 'error' });
              }
            };
            input.click();
            return;
          }

          if (id === 'exit') {
            window.dispatchEvent(new CustomEvent('quicknote:go-menu'));
            return;
          }

          if (id === 'settings') {
            window.dispatchEvent(new CustomEvent('quicknote:open-settings'));
            return;
          }

          if (id === 'rename') {
            window.dispatchEvent(new CustomEvent('quicknote:open-rename'));
            return;
          }

          if (id === 'help') {
            setTimeout(() => setHelpOpen(true), 0);
          }
        }}
      />
      <CommandPalette
        open={helpOpen}
        setOpen={setHelpOpen}
        commands={HELP_COMMANDS}
        title="Help"
        onCommand={(id) => {
          if (id === 'keybindings' || id === 'cheats' || id === 'credits') {
            setTimeout(() => setHelpDetail(id), 0);
          }
        }}
      />
      <CommandPalette
        open={Boolean(helpDetail)}
        setOpen={(nextOpen) => {
          if (!nextOpen) setHelpDetail(null);
        }}
        commands={
          helpDetail === 'keybindings' ? KEYBINDING_COMMANDS : 
          helpDetail === 'cheats' ? CHEAT_COMMANDS : 
          CREDIT_COMMANDS
        }
        title={
          helpDetail === 'keybindings' ? 'Keybindings' : 
          helpDetail === 'cheats' ? 'Cheats' : 
          'Credits'
        }
        onCommand={(id) => {
          const cheat = CHEAT_COMMANDS.find((command) => command.id === id);
          if (cheat?.insert) {
            insertTextAtCaret(cheat.insert);
          }
        }}
      />
    </div>
  );
}
