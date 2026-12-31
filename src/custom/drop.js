// Where a dragged piece would land, and what the document is then. Pure, so
// Node can test it; Customize.jsx measures the page and draws the result.
import { columnShownIn, insertPiece, movePiece } from '../lib/interface.js';
import { slotFor } from '../lib/placing.js';

const BOTTOM_REACH = 24; // the strip that stands for an empty bottom bar
const SIDE_REACH = 44; // and for an empty or closed column

// The zone of the shell at (x, y). `shell`: { W, H, bar (the top bar's
// height), startRight, endLeft (where its two ends stop), center (its
// middle's box or null), bottom (the bottom bar's height, 0 without one),
// left, right (the columns' widths, 0 when closed) }.
export function shellZoneAt({ x, y }, shell) {
  const { W, H } = shell;
  if (x < 0 || y < 0 || x > W || y > H) return null;
  if (y <= shell.bar + 6) {
    if (shell.center && x >= shell.center.x - 12 && x <= shell.center.x + shell.center.w + 12) return 'center';
    if (x <= Math.max(shell.startRight + 24, W * 0.36)) return 'start';
    return x >= Math.min(shell.endLeft - 24, W * 0.64) ? 'end' : 'center';
  }
  if (y >= H - Math.max(BOTTOM_REACH, shell.bottom + 4)) return x < W / 3 ? 'bottomStart' : x > (W * 2) / 3 ? 'bottomEnd' : 'bottomCenter';
  if (x <= (shell.left || SIDE_REACH)) return 'left';
  if (x >= W - (shell.right || SIDE_REACH)) return 'right';
  return 'float';
}

// The deepest stack at (x, y), a few pixels inside its edge, so that a piece
// can still go beside it. `stacks`: [{ zone, box, row }], outer ones first.
export function stackAt({ x, y }, stacks, margin = 5) {
  let hit = null;
  for (const stack of stacks) {
    const { box } = stack;
    const inset = Math.min(margin, box.w / 4, box.h / 4);
    if (x >= box.x + inset && x <= box.x + box.w - inset && y >= box.y + inset && y <= box.y + box.h - inset) hit = stack;
  }
  return hit;
}

// The place in a list: `boxes` are its other pieces' boxes, in order.
export const indexIn = (boxes, { x, y }, row) => slotFor(boxes.map((box) => (row ? { start: box.x, size: box.w } : { start: box.y, size: box.h })), row ? x : y);

const COLUMNS = ['left', 'right'];

// A column something is dropped into opens.
export function openFor(doc, zone) {
  if (!COLUMNS.includes(zone) || !doc.columns || columnShownIn(doc, zone)) return doc;
  return { ...doc, columns: { ...doc.columns, [zone]: { ...doc.columns[zone], open: true } } };
}

// The document with the piece at its target ({ zone, index } or { zone,
// place }): a new one goes in, one that's there moves.
export function dropped(doc, piece, isNew, target) {
  const next = isNew ? insertPiece(doc, piece, target) : movePiece(doc, piece.id, target);
  return next === doc ? doc : openFor(next, target.zone);
}
