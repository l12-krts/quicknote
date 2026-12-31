// Customize mode through the real interface: dragging pieces, the grid,
// floating panels, undo, a component of one's own, a window, and what a
// component's code can't do.
// Run with `npm run test:e2e` (needs Playwright).
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { createServer } from 'node:http';
import { startVite } from './vite.mjs';

const { chromium } = createRequire(import.meta.url)('playwright');

let vite;
let browser;

test.before(async () => {
  vite = await startVite();
  browser = await chromium.launch();
});
test.after(async () => {
  await browser?.close();
  vite?.stop();
});

async function start(t) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, reducedMotion: 'reduce' });
  t.after(() => context.close());
  context.setDefaultTimeout(15000);
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto(`${vite.url}?demo&reset`);
  await page.locator('.dock-tab').first().waitFor();
  return { context, page, errors };
}

const customize = async (page) => {
  await page.keyboard.press('Control+Shift+Comma');
  await page.locator('.customize.is-entered').waitFor();
};
const done = async (page) => {
  await page.getByRole('button', { name: 'Done' }).click();
  await page.locator('.customize').waitFor({ state: 'detached' });
};

// What's saved, a moment after the last change.
async function stored(page) {
  await page.waitForTimeout(500);
  return page.evaluate(() => JSON.parse(JSON.parse(localStorage.getItem('quicknote-mock-backend')).config['interface.json']));
}
const types = (doc, zone) => doc.zones[zone].map((piece) => piece.type);
const layoutOf = (iface) => iface.layouts.find((layout) => layout.id === iface.active);

// Drags from the middle of one element to a place inside another (0…1). The
// app is zoomed out, but Playwright measures the page through the app's own
// (unzoomed) numbers: pieces are found through the frame drawn around them.
async function drag(page, from, to) {
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(to.x, to.y, { steps: 8 });
  await page.waitForTimeout(80);
  await page.mouse.up();
}
async function middle(locator) {
  await locator.scrollIntoViewIfNeeded();
  const box = await locator.boundingBox();
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
}
// A place in the zoomed app, by fractions of the window.
const inApp = (page, x, y) => page.evaluate(([fx, fy]) => {
  const [, tx, ty, scale] = /translate\(([-\d.]+)px, ([-\d.]+)px\) scale\(([\d.]+)\)/.exec(document.querySelector('.app').style.transform).map(Number);
  return { x: tx + fx * window.innerWidth * scale, y: ty + fy * window.innerHeight * scale };
}, [x, y]);
const entry = (page, label) => page.locator('.library-piece', { hasText: new RegExp(`^${label}$`) });

test('pieces go where they are dropped, and undo takes them back', async (t) => {
  const { page, errors } = await start(t);
  await customize(page);
  await drag(page, await middle(entry(page, 'Calendar')), await inApp(page, 0.99, 0.5));
  await drag(page, await middle(entry(page, 'Clock')), await inApp(page, 0.1, 0.99));
  await drag(page, await middle(entry(page, 'Tasks')), await inApp(page, 0.5, 0.5));
  let layout = layoutOf(await stored(page));
  assert.deepEqual(types(layout, 'right'), ['calendar']);
  assert.deepEqual(types(layout, 'bottomStart'), ['clock']);
  assert.deepEqual(types(layout, 'float'), ['panel']);
  assert.deepEqual(layout.zones.float[0].children.map((piece) => piece.type), ['tasks']);

  await page.keyboard.press('Control+z');
  await page.keyboard.press('Control+z');
  layout = layoutOf(await stored(page));
  assert.deepEqual([types(layout, 'right'), types(layout, 'bottomStart'), types(layout, 'float')], [['calendar'], [], []]);

  await page.getByRole('button', { name: 'Revert' }).click();
  await done(page);
  assert.equal(await page.locator('.side-column.is-right .piece').count(), 0);
  assert.equal(await page.locator('.app').evaluate((app) => app.style.transform), '');
  assert.deepEqual(errors, []);
});

test('a bar is laid out with dividers and spaces', async (t) => {
  const { page, errors } = await start(t);
  await customize(page);
  await drag(page, await middle(entry(page, 'Clock')), await inApp(page, 0.1, 0.99));
  await drag(page, await middle(entry(page, 'Divider')), await inApp(page, 0.3, 0.99));
  await drag(page, await middle(entry(page, 'Flexible space')), await inApp(page, 0.3, 0.99));
  await drag(page, await middle(entry(page, 'Small space')), await inApp(page, 0.3, 0.99));
  const { bottomStart } = layoutOf(await stored(page)).zones;
  assert.deepEqual(bottomStart.map((piece) => piece.type).sort(), ['clock', 'divider', 'spacer', 'spacer']);
  assert.deepEqual(bottomStart.filter((piece) => piece.type === 'spacer').map((piece) => piece.props.fill).sort(), [false, true]);
  assert.deepEqual(errors, []);
});

const overlaps = ({ cell: a }, { cell: b }) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
const noneOverlap = (pieces) => pieces.every((one, index) => pieces.slice(index + 1).every((other) => !overlaps(one, other)));

test('a window is a grid: what is in the way makes room', async (t) => {
  const { page, errors } = await start(t);
  await customize(page);
  await page.getByRole('button', { name: 'New window' }).click();
  await page.locator('.customize-board.is-window').waitFor();
  await page.waitForTimeout(200); // it's drawn before it's put in its place
  const board = await page.locator('.customize-board').boundingBox();
  const at = (x, y) => ({ x: board.x + board.width * x, y: board.y + board.height * y });
  const canvas = async () => (await stored(page)).windows.at(-1).zones.canvas;
  await drag(page, await middle(entry(page, 'Tasks')), at(0.25, 0.4));
  await drag(page, await middle(entry(page, 'Clock')), at(0.75, 0.2));
  const before = await canvas();
  assert.deepEqual(before.map((piece) => piece.type), ['tasks', 'clock']);
  assert.ok(noneOverlap(before));

  // The clock on top of the tasks.
  await drag(page, await middle(page.locator('.customize-board [data-type="clock"]')), at(0.25, 0.25));
  const after = await canvas();
  assert.ok(noneOverlap(after));
  assert.ok(after[1].cell.x < before[1].cell.x);
  assert.notDeepEqual(after[0].cell, before[0].cell);

  // Its edge goes from cell to cell.
  const edge = await middle(page.locator('.customize-frame.is-selected .is-e'));
  await drag(page, edge, { x: edge.x + board.width / 12 + 6, y: edge.y });
  const wider = await canvas();
  assert.equal(wider[1].cell.w, after[1].cell.w + 1);
  assert.ok(noneOverlap(wider));
  await page.keyboard.press('Shift+ArrowLeft');
  assert.equal((await canvas())[1].cell.w, after[1].cell.w);
  assert.deepEqual(errors, []);
});

test('pieces over the notes float in a panel, and join each other’s', async (t) => {
  const { page, errors } = await start(t);
  await customize(page);
  await drag(page, await middle(entry(page, 'Tasks')), await inApp(page, 0.6, 0.45));
  const panel = page.locator('.shell-float > .piece.is-panel');
  const box = await page.locator('.customize-frame.is-selected').boundingBox();
  await drag(page, await middle(entry(page, 'Clock')), { x: box.x + box.width - 3, y: box.y + 40 });
  const floats = async () => layoutOf(await stored(page)).zones.float;
  const joined = await floats();
  assert.equal(joined.length, 1);
  assert.deepEqual(joined[0].children.map((piece) => piece.type), ['tasks', 'clock']);
  assert.ok(noneOverlap(joined[0].children));
  assert.ok(joined[0].w > 320);
  await done(page);

  // In use it's moved and closed by hand.
  await panel.hover();
  const grip = await middle(page.locator('.float-grip'));
  await drag(page, grip, { x: grip.x - 200, y: grip.y + 60 });
  assert.notDeepEqual((await floats())[0].place, joined[0].place);
  await page.keyboard.press('Escape');
  await panel.hover();
  await page.locator('.float-close').click();
  assert.deepEqual(await floats(), []);
  await page.getByRole('button', { name: 'Undo' }).click();
  assert.equal((await floats()).length, 1);
  assert.deepEqual(errors, []);
});

test('each piece has a look, a size, corners, and an icon or text', async (t) => {
  const { page, errors } = await start(t);
  await customize(page);
  await entry(page, 'Tasks').click();
  await page.getByRole('radio', { name: 'Accent' }).click();
  const side = page.locator('.customize-side.is-right');
  for (const name of ['Both', 'L', 'Round']) await side.getByRole('button', { name, exact: true }).click();
  await side.getByRole('button', { name: /^Icon:/ }).click();
  await page.getByRole('button', { name: 'star', exact: true }).click();
  const [tasks] = layoutOf(await stored(page)).zones.right;
  const { look, show, size, corners, icon } = tasks.props;
  assert.deepEqual({ look, show, size, corners, icon }, { look: 'accent', show: 'both', size: 'l', corners: 'round', icon: 'star' });
  await page.locator('.app .piece.is-tasks.look-accent.size-l.corners-round.shows-both .piece-icon').first().waitFor();
  assert.deepEqual(errors, []);
});

test('a component is built from parts and used in a window', async (t) => {
  const { page, errors } = await start(t);
  await customize(page);
  await page.getByRole('button', { name: 'New component' }).click();
  await page.locator('.customize-board.is-component').waitFor();
  await entry(page, 'Text').click();
  await page.getByLabel('Text', { exact: true }).fill('{tasks} to do');
  await page.getByRole('button', { name: 'New window' }).isVisible();
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');
  await page.locator('.customize-board').waitFor({ state: 'detached' });
  await page.getByRole('button', { name: 'New window' }).click();
  await page.locator('.customize-board.is-window').waitFor();
  await entry(page, 'Component').click();
  const iface = await stored(page);
  assert.equal(iface.windows.at(-1).zones.canvas[0].props.component, iface.components[0].id);
  await done(page);

  await page.keyboard.press('Control+Shift+P');
  await page.keyboard.type('open window');
  await page.keyboard.press('Enter');
  await page.keyboard.type(iface.windows.at(-1).name);
  await page.keyboard.press('Enter');
  await page.locator('.canvas-panel', { hasText: '3 to do' }).waitFor();
  assert.deepEqual(errors, []);
});

test('a component’s code reads notes, and reaches neither the internet nor the app', async (t) => {
  const asked = [];
  const site = createServer((request, response) => {
    asked.push(request.url);
    response.setHeader('access-control-allow-origin', '*');
    response.end('x');
  });
  await new Promise((resolve) => site.listen(0, '127.0.0.1', resolve));
  t.after(() => site.close());
  const away = `http://127.0.0.1:${site.address().port}`;
  const js = `
    const notes = await quicknote.notes();
    const tries = {
      fetch: () => fetch('${away}/fetch'),
      image: () => { new Image().src = '${away}/image'; },
      frame: () => { document.body.append(document.createElement('iframe')); throw 0; },
      style: () => { const s = document.createElement('style'); s.textContent = '@import url(${away}/css)'; document.head.append(s); },
      reach: () => { top.document.title = 'reached'; }
    };
    for (const name in tries) { try { await tries[name](); } catch {} }
    document.getElementById('out').textContent = notes.length + ' notes read';
    // Last, as the frame is gone after it.
    setTimeout(() => { location.href = '${away}/leave'; }, 1500);`;
  const file = { quicknote: 'window', version: 1, window: { name: 'Code', width: 400, height: 300, zones: { canvas: [{ type: 'code', props: { html: '<p id="out"></p>', js }, w: 300, h: 200, place: { h: 'left', v: 'top', x: 8, y: 8 } }] } } };

  const { page } = await start(t);
  await customize(page);
  await page.locator('.customize input[type=file][accept*=json]').setInputFiles({ name: 'code.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(file)) });
  await page.getByRole('dialog').getByRole('button', { name: 'Import' }).click();
  await page.locator('.customize-board.is-window').waitFor();
  const inner = page.frameLocator('.customize-board iframe').frameLocator('iframe');
  await inner.getByText('8 notes read').waitFor();
  await page.waitForTimeout(2500);
  assert.deepEqual(asked, []);
  assert.notEqual(await page.title(), 'reached');
});

// dockview could keep a note at 60px, blank, when its group got its size late
// (see settleDock in ui/columns.js): with reduced motion, on most starts.
test('the first note fills its place when the app starts', async (t) => {
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, reducedMotion: 'reduce' });
  t.after(() => context.close());
  const heights = await Promise.all(Array.from({ length: 6 }, async () => {
    const page = await context.newPage();
    await page.goto(`${vite.url}?demo&reset`);
    await page.locator('.note-view').waitFor();
    await page.waitForTimeout(1200);
    return page.locator('.note-view').evaluate((el) => Math.round(el.getBoundingClientRect().height));
  }));
  assert.ok(heights.every((height) => height > 600), `heights: ${heights}`);
});
