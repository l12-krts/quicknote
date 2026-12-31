import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  addDoc, clonePiece, defaultInterface, duplicateDoc, exportDoc, find, getDoc, importDoc, insertPiece, layoutFor, layoutFromPreset, movePiece,
  normalizeInterface, normalizeLayout, normalizeStyle, normalizeComponent, piece, piecesIn, removeDoc, removePiece, setDoc, stackZone, updatePiece, usedIn, walk, wouldLoop
} from '../src/lib/interface.js';

const types = (doc, zone) => piecesIn(doc, zone).map((item) => item.type);

test('nothing stored gives the presets, the default one looking as before', () => {
  const iface = normalizeInterface(null, { sidebarOpen: false, sidebarWidth: 300 });
  assert.deepEqual(iface.layouts.map((layout) => layout.id), ['default', 'focus', 'planner', 'dashboard']);
  const layout = layoutFor(iface, 'v1');
  assert.deepEqual(types(layout, 'start'), ['sideToggle', 'nav']);
  assert.deepEqual(types(layout, 'end'), ['search']);
  assert.deepEqual(types(layout, 'left'), ['files']);
  assert.deepEqual(layout.columns.left, { open: false, width: 300 });
  assert.equal(layout.ownBar, false);
  assert.ok(getDoc(iface, 'window', iface.layouts[3].opens), 'the dashboard opens a window that exists');
});

test('what is stored survives a round trip, and broken parts are repaired', () => {
  const iface = defaultInterface();
  assert.deepEqual(normalizeInterface(JSON.parse(JSON.stringify(iface))), iface);
  const odd = normalizeInterface({ layouts: [{ id: 'a', name: '', zones: { start: 'x', left: [null, 5, { type: 'files' }, { type: '<b>' }] } }], active: 'gone', vaults: { v: 'gone', w: 'a' } });
  assert.equal(odd.active, 'a');
  assert.deepEqual(odd.vaults, { w: 'a' });
  assert.deepEqual(types(odd.layouts[0], 'left'), ['files']);
  assert.equal(normalizeInterface({ layouts: [] }).layouts.length, 4);
});

test('two pieces never share an id', () => {
  const layout = normalizeLayout({ zones: { left: [{ id: 'x', type: 'files' }], right: [{ id: 'x', type: 'tasks' }] } });
  assert.notEqual(layout.zones.left[0].id, layout.zones.right[0].id);
});

test('styles keep only known, safe values', () => {
  assert.deepEqual(normalizeStyle({ color: 'accent', background: 'url(https://x)', radius: 900, size: 'big', position: 'fixed', borderColor: '#abc' }), { color: 'accent', radius: 200, borderColor: '#abc' });
  assert.equal(normalizeStyle({ color: 'red; }' }), undefined);
});

test('nesting and size have limits', () => {
  let deep = { type: 'stack', children: [] };
  for (let i = 0; i < 30; i += 1) deep = { type: 'stack', children: [deep] };
  const layout = normalizeLayout({ zones: { left: [deep, ...Array.from({ length: 900 }, () => ({ type: 'text' }))] } });
  const all = [...walk(layout)];
  assert.ok(all.length <= 400);
  assert.ok(Math.max(...all.map((found) => found.parents.length)) <= 7);
});

test('pieces move between zones and inside one', () => {
  let doc = normalizeLayout({ zones: { left: [{ id: 'a', type: 'files' }, { id: 'b', type: 'tasks' }, { id: 'c', type: 'clock' }] } });
  doc = movePiece(doc, 'a', { zone: 'left', index: 2 });
  assert.deepEqual(piecesIn(doc, 'left').map((item) => item.id), ['b', 'c', 'a']);
  doc = movePiece(doc, 'c', { zone: 'float', place: { h: 'right', v: 'top', x: 10, y: 20 } });
  assert.deepEqual(find(doc, 'c').piece.place, { h: 'right', v: 'top', x: 10, y: 20 });
  doc = movePiece(doc, 'c', { zone: 'bottomEnd', index: 0 });
  assert.equal(find(doc, 'c').piece.place, undefined);
  assert.equal(find(removePiece(doc, 'c'), 'c'), null);
});

test('stacks hold pieces, but never themselves', () => {
  let doc = normalizeLayout({ zones: { left: [{ id: 's', type: 'stack', children: [{ id: 't', type: 'stack', children: [] }] }, { id: 'a', type: 'text' }] } });
  doc = movePiece(doc, 'a', { zone: stackZone('t'), index: 0 });
  assert.deepEqual(find(doc, 'a').parents.map((item) => item.id), ['s', 't']);
  assert.equal(movePiece(doc, 's', { zone: stackZone('t'), index: 0 }), doc);
  assert.equal(movePiece(doc, 's', { zone: stackZone('s'), index: 0 }), doc);
  const copy = clonePiece(find(doc, 's').piece);
  assert.notEqual(copy.children[0].id, 't');
});

test('updating keeps what is not named and leaves other pieces alone', () => {
  const doc = normalizeLayout({ zones: { left: [{ id: 'a', type: 'text', props: { text: 'x' }, w: 50 }, { id: 'b', type: 'text' }] } });
  const next = updatePiece(doc, 'a', { props: { link: true }, style: { color: 'accent' }, w: null });
  assert.deepEqual(find(next, 'a').piece, { id: 'a', type: 'text', props: { text: 'x', link: true }, style: { color: 'accent' } });
  assert.equal(find(next, 'b').piece, find(doc, 'b').piece);
  assert.equal(updatePiece(next, 'a', { style: { color: null } }).zones.left[0].style, undefined);
  assert.equal(updatePiece(doc, 'gone', { w: 1 }), doc);
});

const withComponents = () => {
  let iface = defaultInterface();
  const inner = normalizeComponent({ id: 'inner', name: 'Inner', zones: { canvas: [{ type: 'code', props: { js: '1' } }] } });
  const outer = normalizeComponent({ id: 'outer', name: 'Outer', zones: { canvas: [{ type: 'custom', props: { component: 'inner' } }, { type: 'button', props: { action: { do: 'openWindow', arg: 'dashboard' } } }] } });
  iface = addDoc(addDoc(iface, 'component', inner), 'component', outer);
  return setDoc(iface, 'layout', 'default', (layout) => insertPiece(layout, piece('custom', { component: 'outer' }), { zone: 'right' }));
};

test('a component can not hold itself, at any depth', () => {
  const iface = withComponents();
  assert.ok(wouldLoop(iface, 'inner', 'outer'));
  assert.ok(wouldLoop(iface, 'inner', 'inner'));
  assert.ok(!wouldLoop(iface, 'outer', 'inner'));
});

test('deleting a component takes its copies along', () => {
  const iface = withComponents();
  assert.deepEqual(usedIn(iface, 'component', 'inner'), ['Outer']);
  const next = removeDoc(iface, 'component', 'inner');
  assert.deepEqual(types(getDoc(next, 'component', 'outer'), 'canvas'), ['button']);
  assert.equal(removeDoc(iface, 'window', 'dashboard').layouts[3].opens, null);
});

test('the last layout stays, and vaults follow a deleted one back', () => {
  let iface = { ...defaultInterface(), vaults: { v: 'focus' } };
  iface = removeDoc(iface, 'layout', 'focus');
  assert.equal(layoutFor(iface, 'v').id, 'default');
  for (const id of ['default', 'planner', 'dashboard']) iface = removeDoc(iface, 'layout', id);
  assert.equal(iface.layouts.length, 1);
  assert.equal(iface.active, iface.layouts[0].id);
});

test('copies get their own ids and names', () => {
  const { iface, id } = duplicateDoc(defaultInterface(), 'layout', 'planner');
  const copy = getDoc(iface, 'layout', id);
  assert.equal(copy.name, 'Planner 2');
  assert.equal(copy.preset, undefined);
  assert.notEqual(copy.zones.right[0].id, getDoc(iface, 'layout', 'planner').zones.right[0].id);
});

test('a file brings along what it uses, under new ids', () => {
  const file = JSON.parse(JSON.stringify(exportDoc(withComponents(), 'layout', 'default')));
  assert.deepEqual(file.components.map((item) => item.id).sort(), ['inner', 'outer']);
  assert.deepEqual(file.windows.map((item) => item.id), ['dashboard']);
  const result = importDoc(defaultInterface(), file);
  assert.equal(result.kind, 'layout');
  assert.equal(result.code, true);
  const layout = getDoc(result.iface, 'layout', result.id);
  assert.equal(layout.name, 'Default 2');
  const outer = getDoc(result.iface, 'component', layout.zones.right[0].props.component);
  assert.equal(outer.name, 'Outer');
  assert.notEqual(outer.id, 'outer');
  const [custom, button] = outer.zones.canvas;
  assert.equal(getDoc(result.iface, 'component', custom.props.component).name, 'Inner');
  assert.equal(getDoc(result.iface, 'window', button.props.action.arg).name, 'Dashboard 2');
});

test('files that are something else, or loop, are refused', () => {
  const iface = defaultInterface();
  assert.equal(importDoc(iface, null), null);
  assert.equal(importDoc(iface, { name: 'theme', bg: '#000' }), null);
  assert.equal(importDoc(iface, { quicknote: 'constructor', constructor: {} }), null);
  const loop = { id: 'a', name: 'A', zones: { canvas: [{ type: 'custom', props: { component: 'a' } }] } };
  assert.equal(importDoc(iface, { quicknote: 'component', component: loop }), null);
});

test('a preset can be put back', () => {
  const layout = layoutFromPreset('focus', { id: 'focus', name: 'Mine' });
  assert.equal(layout.name, 'Mine');
  assert.equal(layout.columns.left.open, false);
  assert.equal(layout.note.status, false);
});
