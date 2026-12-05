// Blocks drawn as widgets (math, embeds, charts, web pages, spoilers) show
// their source while the caret is in them. The swap changes the block's
// height; this eases the change instead of letting everything below jump.
//
// Before the swap is drawn, the block's height on screen is measured. After
// it, the new widget (the rendered block, or the preview under the source)
// starts at the height that keeps the block as tall as it was, and its shell
// (.cm-block-widget) transitions to its natural height. CodeMirror measures
// again on every frame of the transition, so its height map, and the caret
// drawn from it, follow along.
import { ViewPlugin } from '@codemirror/view';
import { livePreviewField } from './livePreview.js';
import { prefersReducedMotion } from '../lib/motion.js';

const MORPH_MS = 180; // --dur
const sameRange = (a, b) => a.from === b.from && a.to === b.to;

// The lines and block widgets on screen that show [from, to], in order.
function regionNodes(view, from, to) {
  const nodes = [];
  for (const child of view.contentDOM.children) {
    let pos;
    try {
      pos = view.posAtDOM(child, 0);
    } catch {
      continue;
    }
    if (pos > to) break;
    if (pos >= from) nodes.push(child);
  }
  return nodes;
}

function regionHeight(nodes) {
  if (!nodes.length) return null;
  let top = Infinity;
  let bottom = -Infinity;
  for (const node of nodes) {
    const rect = node.getBoundingClientRect();
    top = Math.min(top, rect.top);
    bottom = Math.max(bottom, rect.bottom);
  }
  return bottom - top;
}

function settle(shell) {
  clearTimeout(shell.qnMorphTimer);
  if (shell.qnMorphEnd) shell.removeEventListener('transitionend', shell.qnMorphEnd);
  shell.qnMorphEnd = null;
  shell.classList.remove('is-morphing');
  shell.style.height = '';
  shell.qnMorphing = false;
}

export const blockMorph = ViewPlugin.fromClass(class {
  constructor(view) {
    this.view = view;
    this.active = new Set();
    this.frame = 0;
  }

  update(update) {
    if (update.docChanged || prefersReducedMotion()) return;
    const before = update.startState.field(livePreviewField, false)?.blocks;
    const after = update.state.field(livePreviewField, false)?.blocks;
    if (!before || !after) return;
    // Tables keep their grid while the caret moves through them; their source
    // only shows while one is typed, so they don't morph.
    const opened = before.filter((b) => b.kind !== 'table' && !after.some((a) => sameRange(a, b)));
    const closed = after.filter((a) => a.kind !== 'table' && !before.some((b) => sameRange(a, b)));
    if (!opened.length && !closed.length) return;
    // The old layout is still on screen: how tall each block is now.
    const morphs = [...opened, ...closed].map((block) => ({
      block,
      height: regionHeight(regionNodes(this.view, block.from, block.to))
    })).filter((morph) => morph.height != null);
    if (!morphs.length) return;
    this.view.requestMeasure({
      read: (view) => morphs.map((morph) => {
        const nodes = regionNodes(view, morph.block.from, morph.block.to);
        // The widget that takes up the difference: the rendered block, or the
        // preview drawn under the source.
        const last = nodes[nodes.length - 1];
        const shell = last?.classList.contains('cm-block-widget') ? last : null;
        return { ...morph, shell, now: regionHeight(nodes), natural: shell ? shell.getBoundingClientRect().height : 0 };
      }),
      write: (measured) => {
        for (const { shell, height, now, natural } of measured) {
          if (!shell || now == null) continue;
          const delta = height - now;
          if (Math.abs(delta) < 2) continue;
          settle(shell);
          // Start as tall as keeps the block its old height, then ease to
          // the natural height.
          shell.style.height = `${Math.max(0, natural + delta)}px`;
          shell.getBoundingClientRect();
          shell.classList.add('is-morphing');
          shell.style.height = `${natural}px`;
          shell.qnMorphing = true;
          this.active.add(shell);
          const done = () => {
            if (!shell.qnMorphing) return;
            settle(shell);
            this.active.delete(shell);
            this.view.requestMeasure();
          };
          shell.qnMorphEnd = (event) => {
            if (event.target === shell && event.propertyName === 'height') done();
          };
          shell.addEventListener('transitionend', shell.qnMorphEnd);
          shell.qnMorphTimer = setTimeout(done, MORPH_MS + 120);
        }
        this.follow();
      }
    });
  }

  // While a block morphs, have CodeMirror measure every frame: the heights it
  // knows, and the caret it draws, move with the block.
  follow() {
    if (this.frame || !this.active.size) return;
    this.frame = requestAnimationFrame(() => {
      this.frame = 0;
      for (const shell of this.active) if (!shell.isConnected || !shell.qnMorphing) this.active.delete(shell);
      if (!this.active.size) return;
      this.view.requestMeasure();
      this.follow();
    });
  }

  destroy() {
    cancelAnimationFrame(this.frame);
    for (const shell of this.active) settle(shell);
  }
});
