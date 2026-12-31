// The grid that windows, components and floating panels are arranged on.
import test from 'node:test';
import assert from 'node:assert/strict';
import { boxOfCell, cellsFromBoxes, colsFor, freeCell, gridOf, heightOf, makeRoom, normalizeCell, overlap, pitchOf, reflow, rowsIn, untangle } from '../src/lib/grid.js';
import { dropped, gridTarget } from '../src/custom/drop.js';
import { find, normalizeComponent, normalizeInterface, normalizeLayout, normalizeWindow, piecesIn, walk } from '../src/lib/interface.js';

const cell = (x, y, w, h) => ({ x, y, w, h });
const item = (id, ...at) => ({ id, cell: cell(...at) });
const clear = (cells) => {
  const all = [...cells.values()];
  return all.every((a, i) => all.every((b, j) => i === j || !overlap(a, b)));
};

test('a piece put on another trades places with it', () => {
  const items = [item('a', 0, 0, 4, 2), item('b', 4, 0, 4, 2)];
  const cells = makeRoom(items, 'a', cell(4, 0, 4, 2), { cols: 8, rows: 2 });
  assert.deepEqual(cells.get('b'), cell(0, 0, 4, 2));
});

test('pieces go back when the dragged one moves on', () => {
  const items = [item('a', 0, 0, 4, 2), item('b', 4, 0, 4, 2), item('c', 0, 2, 8, 2)];
  makeRoom(items, 'a', cell(4, 0, 4, 2), { cols: 8, rows: 6 });
  const cells = makeRoom(items, 'a', cell(0, 4, 4, 2), { cols: 8, rows: 6 });
  assert.deepEqual([cells.get('b'), cells.get('c')], [cell(4, 0, 4, 2), cell(0, 2, 8, 2)]);
});

test('without room beside it, everything moves down, whatever is under it too', () => {
  const items = [item('b', 0, 0, 12, 2), item('c', 0, 2, 12, 2), item('d', 0, 4, 6, 2)];
  const cells = makeRoom([...items, item('new', 0, 0, 12, 3)], 'new', cell(0, 0, 12, 3), { cols: 12, rows: 6 });
  assert.deepEqual([cells.get('b').y, cells.get('c').y, cells.get('d').y], [3, 5, 7]);
  assert.ok(clear(cells));
});

test('nothing ever overlaps, whatever is put where', () => {
  let seed = 7;
  const random = (n) => { seed = (seed * 16807) % 2147483647; return seed % n; };
  for (let round = 0; round < 300; round += 1) {
    const loose = Array.from({ length: 2 + random(8) }, (_, i) => item(`p${i}`, random(9), random(8), 1 + random(6), 1 + random(4))).map((one) => ({ ...one, cell: normalizeCell(one.cell, 12) }));
    const start = untangle(loose);
    assert.ok(clear(start));
    const items = loose.map((one) => ({ ...one, cell: start.get(one.id) }));
    const cells = makeRoom(items, 'p0', normalizeCell(cell(random(12), random(10), 1 + random(8), 1 + random(5)), 12), { cols: 12, rows: 12 });
    assert.ok(clear(cells), JSON.stringify([...cells]));
    for (const cols of [6, 3]) {
      const narrow = reflow(items, cols);
      assert.ok(clear(narrow));
      assert.ok([...narrow.values()].every((one) => one.x + one.w <= cols));
    }
  }
});

test('a background takes no room', () => {
  const items = [{ ...item('box', 0, 0, 6, 6), under: true }, item('a', 0, 0, 2, 2)];
  assert.deepEqual(makeRoom(items, 'a', cell(2, 2, 2, 2), { cols: 6, rows: 6 }).get('box'), cell(0, 0, 6, 6));
  assert.deepEqual(makeRoom(items, 'box', cell(0, 0, 4, 4), { cols: 6, rows: 6 }).get('a'), cell(0, 0, 2, 2));
});

test('a new piece takes the first free place, or goes under everything', () => {
  assert.deepEqual(freeCell([cell(0, 0, 6, 2)], 6, 2, 12, 4), cell(6, 0, 6, 2));
  assert.deepEqual(freeCell([cell(0, 0, 12, 4)], 3, 2, 12, 4), cell(0, 4, 3, 2));
});

test('a narrow window shows fewer columns, filled up', () => {
  assert.equal(colsFor(1400, 960), 12);
  assert.equal(colsFor(500, 960), 6);
  assert.equal(colsFor(200, 960), 3);
  assert.equal(colsFor(360, 360), 12);
  const cells = reflow([item('a', 0, 0, 5, 2), item('b', 5, 0, 7, 2)], 6);
  assert.deepEqual([cells.get('a'), cells.get('b')], [cell(0, 0, 6, 2), cell(0, 2, 6, 2)]);
});

test('cells and pixels agree', () => {
  const doc = normalizeWindow({ width: 960, height: heightOf('window', 14) });
  const grid = gridOf(doc, 'window');
  assert.equal(grid.rows, 14);
  assert.equal(rowsIn('window', heightOf('window', 9)), 9);
  assert.ok(Math.abs(pitchOf(grid, 960, doc.height).y - 44) < 0.01);
  const box = boxOfCell(cell(0, 0, 12, 14), grid, 960, doc.height);
  assert.deepEqual([box.x, box.y, Math.round(box.w), Math.round(box.h)], [16, 16, 928, doc.height - 32]);
  assert.deepEqual(cellsFromBoxes([{ id: 'a', box }], grid, 960, doc.height).get('a'), cell(0, 0, 12, 14));
});

// ---- What was stored before there were grids

test('a freely arranged window becomes a grid that looks about the same', () => {
  const at = (x, y, w, h, type, place = {}) => ({ type, w, h, place: { h: 'left', v: 'top', x, y, ...place } });
  const doc = normalizeWindow({
    width: 960,
    height: 640,
    zones: { canvas: [at(32, 28, 560, 44, 'text'), at(32, 72, 560, 24, 'text'), at(32, 120, 432, 336, 'tasks'), at(32, 472, 432, 136, 'capture'), at(480, 120, 448, 212, 'notes', { h: 'both', x2: 32 }), at(480, 348, 216, 260, 'calendar'), at(712, 348, 216, 260, 'timer', { h: 'both', x2: 32 })] }
  });
  const cells = doc.zones.canvas.map((one) => one.cell);
  assert.ok(clear(new Map(cells.map((one, i) => [i, one]))));
  assert.ok(doc.zones.canvas.every((one) => !one.place && one.w === undefined));
  const [, , tasks, , notes, calendar, timer] = cells;
  assert.ok(tasks.x === 0 && notes.x === 6 && calendar.x === 6 && timer.x === 9);
  assert.equal(notes.x + notes.w, 12);
  assert.deepEqual(normalizeWindow(JSON.parse(JSON.stringify(doc))), doc);
});

test('a piece that floated gets a panel, and a column its lines', () => {
  const iface = normalizeInterface({
    version: 1,
    layouts: [{ id: 'a', columns: { left: { open: true, width: 264 } }, zones: { left: [{ type: 'files' }], right: [{ type: 'calendar' }, { type: 'tasks' }], float: [{ id: 't', type: 'tasks', props: { plain: true }, w: 300, h: 200, place: { h: 'left', v: 'top', x: 400, y: 100 } }] } }]
  });
  const [layout] = iface.layouts;
  assert.deepEqual(layout.zones.right.map((one) => one.type), ['calendar', 'divider', 'tasks']);
  const [panel] = layout.zones.float;
  assert.deepEqual([panel.type, panel.w, panel.h, panel.place.x, panel.place.y], ['panel', 300, 200, 136, 60]);
  assert.equal(panel.children[0].id, 't');
  assert.equal(panel.children[0].props.look, 'ghost');
  const again = normalizeInterface(JSON.parse(JSON.stringify(iface)));
  assert.deepEqual(again, iface);
});

test('old names of settings are read', () => {
  const { zones } = normalizeLayout({ zones: { end: [{ type: 'button', props: { look: 'primary' } }, { type: 'button', props: { look: 'normal' } }, { type: 'search', props: { icon: true } }, { type: 'spacer' }, { type: 'spacer', w: 20 }] } });
  assert.deepEqual(zones.end.map((one) => one.props), [{ look: 'accent' }, { look: 'secondary' }, { show: 'icon' }, { fill: true }, { fill: false }]);
});

test('a small component keeps its size', () => {
  const doc = normalizeComponent({ width: 200, height: 28, zones: { canvas: [{ type: 'stack', children: [{ type: 'text' }], w: 200, h: 28, place: { h: 'both', v: 'both', x: 0, y: 0, x2: 0, y2: 0 } }] } });
  assert.equal(doc.height, 28);
  assert.deepEqual(doc.zones.canvas[0].cell, cell(0, 0, 12, gridOf(doc, 'component').rows));
});

// ---- Dropping

const layoutWith = (zones) => normalizeLayout({ zones });
const panelOf = (doc) => doc.zones.float[0];

test('a piece dropped over the notes gets a panel, which moves with it', () => {
  const place = { h: 'right', v: 'top', x: 16, y: 16 };
  let doc = dropped(layoutWith({ right: [{ id: 'a', type: 'tasks' }] }), 'layout', { id: 'a', type: 'tasks', props: {} }, false, { zone: 'float', w: 320, h: 240, place });
  assert.equal(doc.zones.right.length, 0);
  const panel = panelOf(doc);
  assert.deepEqual([panel.w, panel.h, panel.props.cols, panel.props.rows], [320, 240, 8, 6]);
  doc = dropped(doc, 'layout', panel.children[0], false, { zone: 'float', panel: panel.id, place: { ...place, y: 64 } });
  assert.equal(panelOf(doc).id, panel.id);
  assert.equal(panelOf(doc).place.y, 64);
});

test('a second piece joins a panel, beside or below; the last to leave closes it', () => {
  const start = layoutWith({ left: [{ id: 'b', type: 'calendar' }], float: [{ id: 'p', type: 'panel', w: 328, h: 248, children: [{ id: 'a', type: 'tasks' }] }] });
  const calendar = find(start, 'b').piece;
  const beside = dropped(start, 'layout', calendar, false, gridTarget(start, 'layout', 'in:p', calendar, cell(0, 0, 6, 6), 'right'));
  assert.equal(panelOf(beside).props.cols, 14);
  assert.equal(panelOf(beside).w, 568);
  assert.deepEqual(find(beside, 'b').piece.cell, cell(8, 0, 6, 6));
  const left = dropped(start, 'layout', calendar, false, gridTarget(start, 'layout', 'in:p', calendar, cell(0, 0, 6, 6), 'left'));
  assert.deepEqual([find(left, 'b').piece.cell.x, find(left, 'a').piece.cell.x], [0, 6]);
  const over = dropped(start, 'layout', calendar, false, gridTarget(start, 'layout', 'in:p', calendar, cell(1, 0, 6, 6)));
  assert.deepEqual([find(over, 'a').piece.cell.y, panelOf(over).props.rows], [6, 12]);

  const tasks = find(beside, 'a').piece;
  const alone = dropped(beside, 'layout', tasks, false, { zone: 'right', index: 0 });
  assert.deepEqual([panelOf(alone).props.cols, panelOf(alone).props.rows, panelOf(alone).w], [6, 6, 248]);
  assert.deepEqual(find(alone, 'b').piece.cell, cell(0, 0, 6, 6));
  assert.equal(find(alone, 'a').piece.cell, undefined);
  const none = dropped(alone, 'layout', find(alone, 'b').piece, false, { zone: 'left', index: 0 });
  assert.equal(none.zones.float.length, 0);
});

test('a window grows when what is in it needs more rows', () => {
  const doc = normalizeWindow({ width: 720, height: heightOf('window', 4), zones: { canvas: [{ id: 'a', type: 'tasks', cell: cell(0, 0, 12, 4) }] } });
  const next = dropped(doc, 'window', { id: 'n', type: 'notes', props: {} }, true, gridTarget(doc, 'window', 'canvas', { id: 'n', type: 'notes' }, cell(0, 0, 12, 3)));
  assert.equal(gridOf(next, 'window').rows, 7);
  assert.deepEqual(piecesIn(next, 'canvas').map((one) => one.cell.y), [3, 0]);
});

test('panels stay in the float zone, and never inside each other', () => {
  const doc = layoutWith({ left: [{ type: 'panel', children: [{ type: 'text' }] }], float: [{ type: 'panel', children: [{ type: 'panel', children: [{ type: 'text' }] }, { type: 'clock' }] }, { type: 'panel', children: [] }] });
  assert.deepEqual([...walk(doc)].map((one) => one.piece.type), ['panel', 'clock']);
});
