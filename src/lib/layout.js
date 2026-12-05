// The dock's bookkeeping that doesn't need a DOM: each note tab's own
// back/forward history, panel ids, and a note's outline. Pure, so Node can
// test it (the dock itself is ui/Dock.jsx).

const HISTORY_LIMIT = 100;

// A note tab's history: { stack: [note ids], index }.
export function startHistory(id) {
  return { stack: [id], index: 0 };
}

export function pushHistory(history, id) {
  const h = validHistory(history, id);
  if (h.stack[h.index] === id) return h;
  const stack = [...h.stack.slice(0, h.index + 1), id].slice(-HISTORY_LIMIT);
  return { stack, index: stack.length - 1 };
}

// The next entry back (dir -1) or forward (+1) that still exists, or null.
export function stepHistory(history, dir, exists) {
  const h = validHistory(history);
  let index = h.index + dir;
  while (index >= 0 && index < h.stack.length && !exists(h.stack[index])) index += dir;
  if (index < 0 || index >= h.stack.length) return null;
  return { stack: h.stack, index };
}

export const canStep = (history, dir, exists) => stepHistory(history, dir, exists) !== null;

// Drops a note from a history (it was deleted), keeping the place.
export function forgetInHistory(history, id) {
  const h = validHistory(history);
  const before = h.stack.slice(0, h.index + 1).filter((other) => other !== id).length;
  const stack = h.stack.filter((other) => other !== id);
  return { stack, index: Math.max(0, Math.min(stack.length - 1, before - 1)) };
}

function validHistory(history, fallback) {
  if (history && Array.isArray(history.stack) && history.stack.length && Number.isInteger(history.index)) {
    return { stack: history.stack, index: Math.max(0, Math.min(history.stack.length - 1, history.index)) };
  }
  return fallback ? startHistory(fallback) : { stack: [], index: -1 };
}

let counter = 0;
export function notePanelId() {
  counter += 1;
  return `note-${Date.now().toString(36)}-${counter.toString(36)}${Math.random().toString(36).slice(2, 6)}`;
}

// The panels that aren't notes; each exists at most once.
export const TOOL_PANELS = {
  files: { title: 'Files' },
  outline: { title: 'Outline' },
  backlinks: { title: 'Linked mentions' },
  graph: { title: 'Graph' }
};

// A note's headings, for the outline: [{ level, text, line }] (line is
// 1-based). Skips fenced code and the front matter.
export function outlineOf(content) {
  const lines = String(content || '').split('\n');
  const items = [];
  let fence = null;
  let start = 0;
  if (lines[0] === '---') {
    const end = lines.indexOf('---', 1);
    if (end > 0) start = end + 1;
  }
  for (let i = start; i < lines.length; i += 1) {
    const line = lines[i];
    const marker = line.match(/^\s{0,3}(`{3,}|~{3,})/);
    if (marker) {
      if (!fence) fence = marker[1][0];
      else if (marker[1][0] === fence) fence = null;
      continue;
    }
    if (fence) continue;
    const heading = line.match(/^\s{0,3}(#{1,6})\s+(.*?)\s*#*\s*$/);
    if (heading && heading[2]) {
      const text = heading[2].replace(/\*\*|__|`|~~|==/g, '').replace(/\[\[([^\]|]+)\|([^\]]+)\]\]/g, '$2').replace(/\[\[([^\]]+)\]\]/g, '$1').replace(/\[([^\]]*)\]\([^)]*\)/g, '$1');
      items.push({ level: heading[1].length, text, line: i + 1 });
    }
  }
  return items;
}
