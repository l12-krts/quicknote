// Customize mode's own logic: where a dragged piece lands, undo, choosing
// layouts, and the colors and shape a theme can carry.
import test from 'node:test';
import assert from 'node:assert/strict';
import { dropped, indexIn, openFor, shellZoneAt, stackAt } from '../src/custom/drop.js';
import { createHistory } from '../src/custom/history.js';
import { cleanHex, contrast, hexToHsv, hsvToHex } from '../src/lib/color.js';
import { chooseLayout, columnShownIn, defaultInterface, find, layoutFor, layoutFromPreset, normalizeLayout, normalizeWindow, piece, pinLayout, removeDoc, walk } from '../src/lib/interface.js';
import { parseThemeFile, themeFile } from '../src/lib/themes.js';
import { sandboxPage } from '../src/lib/sandbox.js';
import { DEFAULT_SHAPE } from '../src/lib/shape.js';

const SHELL = { W: 1280, H: 800, bar: 40, startRight: 110, endLeft: 940, center: null, bottom: 0, left: 264, right: 0 };

test('every part of the window is some zone', () => {
  const at = (x, y, shell = SHELL) => shellZoneAt({ x, y }, shell);
  assert.equal(at(50, 20), 'start');
  assert.equal(at(640, 20), 'center');
  assert.equal(at(1200, 20), 'end');
  assert.equal(at(100, 400), 'left');
  assert.equal(at(700, 400), 'float');
  assert.equal(at(-5, 400), null);
  assert.equal(at(700, 801), null);
});

test('empty bars and closed columns are reached at the edge, and keep hold once they open', () => {
  const at = (x, y, shell) => shellZoneAt({ x, y }, { ...SHELL, ...shell });
  assert.equal(at(1260, 400), 'right');
  assert.equal(at(1100, 400), 'float');
  assert.equal(at(1100, 400, { right: 264 }), 'right');
  assert.equal(at(100, 400, { left: 0 }), 'float');
  assert.equal(at(100, 785), 'bottomStart');
  assert.equal(at(640, 785), 'bottomCenter');
  assert.equal(at(1200, 772), 'float');
  assert.equal(at(1200, 772, { bottom: 28 }), 'bottomEnd');
  assert.equal(at(500, 20, { center: { x: 480, w: 90 } }), 'center');
});

test('the innermost stack wins, its edge belongs to what is around it', () => {
  const stacks = [{ zone: 'in:a', box: { x: 0, y: 0, w: 200, h: 200 } }, { zone: 'in:b', box: { x: 20, y: 20, w: 100, h: 100 } }];
  assert.equal(stackAt({ x: 60, y: 60 }, stacks).zone, 'in:b');
  assert.equal(stackAt({ x: 22, y: 60 }, stacks).zone, 'in:a');
  assert.equal(stackAt({ x: 2, y: 60 }, stacks), null);
  assert.equal(stackAt({ x: 300, y: 60 }, stacks), null);
});

test('the place in a list goes by the middles', () => {
  const boxes = [{ x: 0, y: 0, w: 50, h: 100 }, { x: 50, y: 100, w: 50, h: 100 }];
  assert.equal(indexIn(boxes, { x: 0, y: 49 }, false), 0);
  assert.equal(indexIn(boxes, { x: 0, y: 51 }, false), 1);
  assert.equal(indexIn(boxes, { x: 0, y: 151 }, false), 2);
  assert.equal(indexIn(boxes, { x: 76, y: 0 }, true), 2);
  assert.equal(indexIn([], { x: 5, y: 5 }, true), 0);
});

test('dropping into a closed column opens it; a piece that moves keeps its id', () => {
  const layout = { ...layoutFromPreset('default'), columns: { left: { open: true, width: 264 }, right: { open: false, width: 264 } } };
  const clock = piece('clock');
  const added = dropped(layout, 'layout', clock, true, { zone: 'right', index: 0 });
  assert.equal(columnShownIn(added, 'right'), true);
  assert.equal(columnShownIn(layout, 'right'), false);
  const moved = dropped(added, 'layout', clock, false, { zone: 'bottomEnd', index: 0 });
  assert.equal(find(moved, clock.id).zone, 'bottomEnd');
  assert.equal(moved.zones.right.length, 0);
  assert.equal(openFor(layout, 'float'), layout);
});

test('undo and redo walk through whole snapshots', () => {
  let at = 0;
  const history = createHistory(() => at);
  assert.equal(history.undo('now'), null);
  history.push('a');
  at += 10;
  history.push('b');
  assert.equal(history.undo('c'), 'b');
  assert.equal(history.undo('b'), 'a');
  assert.equal(history.canUndo, false);
  assert.equal(history.redo('a'), 'b');
  assert.equal(history.redo('b'), 'c');
  assert.equal(history.canRedo, false);
  history.undo('c');
  history.push('b2');
  assert.equal(history.canRedo, false);
});

test('typing is one step, until there is a pause or something else changes', () => {
  let at = 0;
  const history = createHistory(() => at);
  for (const text of ['', 'h', 'he']) {
    history.push(text, 'name');
    at += 200;
  }
  assert.equal(history.undo('hel'), '');
  history.push('x', 'name');
  at += 5000;
  history.push('y', 'name');
  assert.equal(history.undo('z'), 'y');
  assert.equal(history.undo('y'), 'x');
});

test('a layout is shared by the vaults until one has its own', () => {
  const iface = defaultInterface();
  const shared = chooseLayout(iface, 'v1', 'focus');
  assert.equal(layoutFor(shared, 'v2').id, 'focus');
  const own = chooseLayout(pinLayout(shared, 'v1', 'focus'), 'v1', 'planner');
  assert.equal(layoutFor(own, 'v1').id, 'planner');
  assert.equal(layoutFor(own, 'v2').id, 'focus');
  assert.equal(layoutFor(pinLayout(own, 'v1', null), 'v1').id, 'focus');
  assert.equal(layoutFor(removeDoc(own, 'layout', 'planner'), 'v1').id, 'focus');
  assert.equal(chooseLayout(iface, 'v1', 'nope'), iface);
});

test('a window opens as a tab unless it says otherwise', () => {
  assert.equal(normalizeWindow({}).opensAs, 'tab');
  assert.equal(normalizeWindow({ opensAs: 'desktop' }).opensAs, 'desktop');
  assert.equal(normalizeWindow({ opensAs: 'javascript:' }).opensAs, 'tab');
});

test('the files list is in a layout once, never in a window or a stack', () => {
  const files = () => ({ type: 'files' });
  const layout = normalizeLayout({ zones: { left: [{ type: 'stack', children: [files()] }, files()], right: [files()] } });
  assert.deepEqual([...walk(layout)].map((item) => `${item.zone}:${item.piece.type}`), ['left:stack', 'left:files']);
  assert.equal([...walk(normalizeWindow({ zones: { canvas: [files(), { type: 'text' }] } }))].length, 1);
});

test('code can wait for its notes at the top', () => {
  assert.match(sandboxPage({ js: 'const n = await quicknote.notes()' }), /async \(\) => \{/);
  assert.doesNotMatch(sandboxPage({ js: 'go()' }), /async \(\) => \{/);
});

test('colors go through the picker and back unchanged', () => {
  for (const hex of ['#000000', '#ffffff', '#7c9cff', '#f87171', '#1c1c1f', '#00ff80']) assert.equal(hsvToHex(hexToHsv(hex)), hex);
  assert.equal(cleanHex('ABC'), '#aabbcc');
  assert.equal(cleanHex('#12345'), null);
  assert.ok(contrast('#000000', '#ffffff') > 20.9);
  assert.equal(contrast('#777777', '#777777'), 1);
});

test('an exported theme reads back the same, with its shape', () => {
  const theme = { name: 'Mine', scheme: 'dark', bg: '#101010', surface: '#181818', surface2: '#222222', text: '#eeeeee', textSoft: '#cccccc', muted: '#888888', border: '#333333', accent: '#ff8800', accentSoft: '#ffaa44', danger: '#ff4444' };
  const [back] = [parseThemeFile(themeFile(theme, { ...DEFAULT_SHAPE, radius: 0 }))].flat();
  assert.equal(back.name, 'Mine');
  assert.equal(back.bg, '#101010');
  assert.equal(back.shape.radius, 0);
  assert.equal([parseThemeFile(themeFile(theme, DEFAULT_SHAPE))].flat()[0].shape, undefined);
});
