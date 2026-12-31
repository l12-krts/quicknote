// Where a dragged piece would land, and what the document is then. Pure, so
// Node can test it; Customize.jsx measures the page and draws the result.
import {
  columnShownIn, find, gridIn, gridItems, growGrid, insertPiece, panelAround, piecesIn, removePiece, setCells, tidyPanels, updatePiece, zoneIsInside
} from '../lib/interface.js';
import { bottomOf, makeRoom, MAX_ROWS } from '../lib/grid.js';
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

// What a piece does to a grid when it's put at `cell`: { zone, cell, cells
// (everyone's), cols, rows (what the grid grows to) }. `side`: 'left' or
// 'right', to make a panel wider for it.
export function gridTarget(doc, kind, zone, item, cell, side = null) {
  const grid = gridIn(doc, kind, zone);
  const wide = side ? grid.cols + cell.w : grid.cols;
  const w = Math.min(cell.w, grid.cols);
  const at = {
    w: side ? cell.w : w,
    h: cell.h,
    x: side === 'left' ? 0 : side === 'right' ? grid.cols : Math.max(0, Math.min(grid.cols - w, cell.x)),
    y: Math.max(0, Math.min(MAX_ROWS - cell.h, cell.y))
  };
  let items = gridItems(piecesIn(doc, zone));
  if (side === 'left') items = items.map((other) => ({ ...other, cell: { ...other.cell, x: other.cell.x + cell.w } }));
  if (!items.some((other) => other.id === item.id)) items.push({ id: item.id, cell: at, under: item.type === 'box' });
  const cells = makeRoom(items, item.id, at, { cols: wide, rows: grid.rows });
  return { zone, cell: at, cells, side, cols: wide, rows: Math.max(grid.rows, bottomOf([...cells.values()])) };
}

// The document with the piece at its target: { zone, index } in a list, what
// gridTarget gives in a grid, or { zone: 'float', w, h, place, panel }: over
// the notes, where it gets a panel (`panel`: the one it's alone in moves).
export function dropped(doc, kind, item, isNew, target) {
  const from = isNew ? null : find(doc, item.id);
  if ((!isNew && !from) || zoneIsInside(doc, target.zone, item.id)) return doc;
  const lost = from?.zone.startsWith('in:') && from.zone !== target.zone ? [from.zone.slice(3)] : [];
  const without = isNew ? doc : removePiece(doc, item.id);
  let next;
  if (target.zone === 'float') {
    if (target.panel) next = updatePiece(doc, target.panel, { place: target.place });
    else next = insertPiece(without, item.type === 'panel' ? item : panelAround(item, target), { zone: 'float', place: target.place });
  } else if (target.cells) {
    const grown = growGrid(from?.zone === target.zone ? doc : without, kind, target.zone, target);
    next = setCells(from?.zone === target.zone ? grown : insertPiece(grown, item, target), target.zone, target.cells);
  } else next = insertPiece(without, item, target);
  if (lost.length || target.cells) next = tidyPanels(next, lost);
  return openFor(next, target.zone);
}
