// What is typed stays in the note it was typed in, whatever tab it's in and
// however fast notes are switched; markers move inside their span; backups
// bring notes back. In the interface as it's released (see startBuilt).
// Run with `npm run test:e2e` (needs Playwright).
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { startBuilt } from './vite.mjs';

const playwright = createRequire(import.meta.url)('playwright');

let app;
let browser;
test.before(async () => {
  app = await startBuilt();
  browser = await playwright[process.env.QN_BROWSER || 'chromium'].launch();
});
test.after(async () => {
  await browser?.close();
  app?.stop();
});

async function start(t, options) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, ...options });
  t.after(() => context.close());
  context.setDefaultTimeout(15000);
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto(`${app.url}?demo&reset`);
  await page.locator('.cm-content').first().waitFor();
  return { page, errors };
}
const row = (page, name) => page.locator('.tree-row.is-note', { hasText: name }).first();
const editor = (page) => page.locator('.cm-content:visible').last();
const showing = (page, text) => editor(page).getByText(text).first().waitFor();
// A note's text on disk, once everything is saved.
async function saved(page, path) {
  await page.waitForTimeout(900);
  return page.evaluate((name) => JSON.parse(localStorage.getItem('quicknote-mock-backend')).files.vdemo[name]?.text.replace(/^<!--.*-->\n/, ''), path);
}
// Changes the files as another program does, and lets the app look again.
async function elsewhere(page, change) {
  await page.waitForTimeout(900); // nothing left to save
  await page.evaluate(async (text) => {
    const state = JSON.parse(localStorage.getItem('quicknote-mock-backend'));
    new Function('files', `(${text})(files)`)(state.files.vdemo);
    localStorage.setItem('quicknote-mock-backend', JSON.stringify(state));
    // Read again as they are, not started over.
    history.replaceState(null, '', '?demo');
    new BroadcastChannel('quicknote-windows').postMessage({});
    await new Promise((resolve) => setTimeout(resolve, 200));
    window.dispatchEvent(new Event('focus'));
  }, String(change));
}
async function typeAtEnd(page, text) {
  await editor(page).click({ position: { x: 5, y: 5 } });
  await page.keyboard.press('Control+End');
  await page.keyboard.type(text);
}

test('a note left in one tab and opened in another keeps its own text', async (t) => {
  const { page, errors } = await start(t);
  const reading = await saved(page, 'Reading list.md');
  await row(page, 'Ideas').click();
  await showing(page, 'Better tables');
  // A link followed in the same tab, then the first note again in a new one.
  await editor(page).locator('.cm-wikilink', { hasText: 'Reading list' }).click({ modifiers: ['Control'] });
  await showing(page, 'Thinking, Fast');
  await row(page, 'Ideas').click({ modifiers: ['Control'] });
  await showing(page, 'Better tables');
  await typeAtEnd(page, 'Hours of work');
  assert.match(await saved(page, 'Ideas.md'), /Better tables[^]*Hours of work$/);
  assert.equal(await saved(page, 'Reading list.md'), reading);
  assert.deepEqual(errors, []);
});

test('a key pressed while the next note opens goes to the note it was typed in', async (t) => {
  const { page, errors } = await start(t);
  const reading = await saved(page, 'Reading list.md');
  await row(page, 'Ideas').click();
  await showing(page, 'Better tables');
  await editor(page).click();
  await page.evaluate(() => {
    const view = [...document.querySelectorAll('.cm-content')].find((node) => node.offsetParent).cmTile.view;
    [...document.querySelectorAll('.tree-row.is-note')].find((node) => node.textContent.includes('Reading list')).click();
    view.dispatch({ changes: { from: view.state.doc.length, insert: 'last word' }, userEvent: 'input.type' });
  });
  await showing(page, 'Thinking, Fast');
  assert.match(await saved(page, 'Ideas.md'), /Better tables[^]*last word$/);
  assert.equal(await saved(page, 'Reading list.md'), reading);
  assert.deepEqual(errors, []);
});

test('typing on while a new note is made empties nothing', async (t) => {
  const { page, errors } = await start(t);
  await row(page, 'Ideas').click();
  await showing(page, 'Better tables');
  for (let round = 0; round < 3; round += 1) {
    await typeAtEnd(page, `before${round} `);
    await page.keyboard.press('Control+n');
    await page.keyboard.type('during');
    await page.waitForTimeout(400);
    await row(page, 'Ideas').click();
    await showing(page, 'Better tables');
  }
  assert.match(await saved(page, 'Ideas.md'), /Better tables[^]*before0 [^]*before1 [^]*before2 /);
  assert.deepEqual(errors, []);
});

test('a table cell being written is saved in its own note', async (t) => {
  const { page, errors } = await start(t);
  const ideas = await saved(page, 'Ideas.md');
  await row(page, 'Welcome').click();
  await editor(page).locator('td', { hasText: 'Coffee' }).click();
  await page.keyboard.type(' beans');
  // By the keyboard's way: the cell isn't left first.
  await page.evaluate(() => [...document.querySelectorAll('.tree-row.is-note')].find((node) => node.textContent.includes('Ideas')).click());
  await showing(page, 'Better tables');
  assert.match(await saved(page, 'Welcome.md'), /\| Coffee beans/);
  assert.equal(await saved(page, 'Ideas.md'), ideas);
  assert.deepEqual(errors, []);
});

test('a title being written is kept when another note opens', async (t) => {
  const { page, errors } = await start(t);
  await row(page, 'Ideas').click();
  await showing(page, 'Better tables');
  await page.locator('textarea.note-title:visible').click();
  await page.keyboard.press('End');
  await page.keyboard.type(' for later');
  // By the keyboard's way: the title isn't left first.
  await page.evaluate(() => [...document.querySelectorAll('.tree-row.is-note')].find((node) => node.textContent.includes('Reading list')).click());
  await showing(page, 'Thinking, Fast');
  await row(page, 'Ideas for later').waitFor();
  assert.match(await saved(page, 'Ideas for later.md'), /Better tables/);
  assert.match(await saved(page, 'Reading list.md'), /Thinking, Fast/);
  assert.deepEqual(errors, []);
});

test('a title changed elsewhere stays changed when the title is only looked at', async (t) => {
  const { page, errors } = await start(t);
  await row(page, 'Ideas').click();
  await showing(page, 'Better tables');
  await page.locator('textarea.note-title:visible').click();
  await elsewhere(page, (files) => {
    files['Plans.md'] = files['Ideas.md'];
    delete files['Ideas.md'];
  });
  await row(page, 'Plans').waitFor();
  await editor(page).click();
  await page.waitForTimeout(500);
  assert.match(await saved(page, 'Plans.md'), /Better tables/);
  assert.equal(await page.locator('textarea.note-title:visible').inputValue(), 'Plans');
  assert.deepEqual(errors, []);
});

test('a change from elsewhere leaves the cell being written alone', async (t) => {
  const { page, errors } = await start(t);
  await row(page, 'Welcome').click();
  await editor(page).locator('td', { hasText: 'Coffee' }).click();
  await page.keyboard.type(' and ');
  await page.waitForTimeout(800); // a cell is written into its note after a pause
  await elsewhere(page, (files) => {
    const file = files['Welcome.md'];
    file.text = file.text.replace(/$/, '\nfrom elsewhere');
    file.text = file.text.replace(/\| Coffee and( *)\|([^|]*)\|/, '| Coffee and$1| 99 |');
    file.mtime += 5000;
  });
  await page.waitForTimeout(500);
  const cell = page.locator('.cm-cell-input:visible');
  assert.equal(await cell.inputValue(), 'Coffee and ');
  await page.keyboard.type('tea');
  await page.waitForTimeout(800);
  const text = await saved(page, 'Welcome.md');
  assert.match(text, /\| Coffee and tea +\| +99 +\|/);
  assert.match(text, /from elsewhere/);
  assert.deepEqual(errors, []);
});

test('a picture shows once it’s there', async (t) => {
  const { page, errors } = await start(t);
  await row(page, 'Ideas').click();
  await showing(page, 'Better tables');
  await typeAtEnd(page, '\n\n![New](attachments/new.png)\n\n');
  await page.locator('.cm-embed.is-missing:visible').waitFor();
  await elsewhere(page, (files) => {
    files['attachments/new.png'] = { text: 'x', size: 1, mtime: 5 };
  });
  await page.locator('.cm-embed.is-missing:visible').waitFor({ state: 'detached' });
  await page.locator('.cm-embed-image:visible').last().waitFor();
  assert.deepEqual(errors, []);
});

test('a note fills its tab, whatever size it was given', async (t) => {
  const { page, errors } = await start(t);
  for (const name of ['Ideas', 'Reading list']) {
    await row(page, name).click();
    await page.waitForTimeout(500);
    // Measured too early, as on a busy computer.
    const heights = await page.evaluate(async () => {
      const page = [...document.querySelectorAll('.dv-render-overlay')].find((el) => el.style.visibility !== 'hidden');
      page.style.height = '60px';
      await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      return [page.getBoundingClientRect().height, document.querySelector('.dv-content-container').getBoundingClientRect().height];
    });
    assert.ok(heights[1] > 300);
    assert.equal(heights[0], heights[1]);
  }
  assert.deepEqual(errors, []);
});

test('a note found by search, or pinned, is renamed where it is in the tree', async (t) => {
  const { page, errors } = await start(t);
  const found = page.locator('.search-result').first();
  await page.locator('.sidebar-search-input').fill('launch plan');
  await found.waitFor();
  const old = (await found.locator('.search-result-title').textContent()).trim();
  await found.click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Rename' }).click();
  await page.locator('.tree-rename').waitFor();
  assert.equal(await page.locator('.tree-rename').inputValue(), old);
  await page.keyboard.type('Money plan');
  await page.keyboard.press('Enter');
  await row(page, 'Money plan').waitFor();
  // The keyboard still works in the tree.
  await page.keyboard.press('Home');
  await page.keyboard.press('ArrowDown');
  assert.equal(await page.locator('.tree-row').nth(1).evaluate((el) => el.classList.contains('is-focused')), true);

  // A letter in a menu with a heading picks its item.
  await page.getByLabel('Sort', { exact: true }).click();
  await page.keyboard.press('n');
  assert.equal(await page.locator('.menu-item.is-active').textContent(), 'Name');
  assert.deepEqual(errors, []);
});

test('markers open and close inside their code, highlight and bold', async (t) => {
  const { page } = await start(t);
  await row(page, 'Reading list').click();
  await showing(page, 'Thinking, Fast');
  await editor(page).click();
  await page.keyboard.press('Control+a');
  await page.keyboard.insertText('some `inline code` and ==lit up== and **heavy** text\n\nlast');
  await page.waitForTimeout(400);
  for (const mark of ['.cm-inline-code', '.cm-highlight', '.cm-strong']) {
    for (const way of ['in', 'out']) {
      const frames = page.evaluate((selector) => new Promise((resolve) => {
        const line = [...document.querySelectorAll('.cm-line')].find((node) => node.offsetParent);
        const out = [];
        const began = performance.now();
        const look = () => {
          const boxes = [...line.querySelectorAll(selector)];
          out.push({ boxes: boxes.length, width: boxes.reduce((sum, box) => sum + box.getBoundingClientRect().width, 0), moving: Boolean(line.querySelector('.cm-fmt-anim')) });
          if (performance.now() - began < 700) requestAnimationFrame(look);
          else resolve(out);
        };
        look();
      }), mark);
      if (way === 'in') await editor(page).locator(mark).click();
      else await page.keyboard.press('Control+End');
      const seen = await frames;
      assert.ok(seen.some((frame) => frame.moving), `${mark} ${way}: it moves`);
      assert.deepEqual([...new Set(seen.map((frame) => frame.boxes))], [1], `${mark} ${way}: one box all along`);
      // No wider on the way than at either end: nothing to jump back from.
      // (A pixel per mark aside: letters round up at some sizes.)
      const ends = Math.max(seen[0].width, seen.at(-1).width);
      assert.ok(Math.max(...seen.map((frame) => frame.width)) <= ends + 4, `${mark} ${way}: no overshoot: ${seen.map((frame) => frame.width.toFixed(1)).join(' ')}`);
    }
  }
});

test('a note is restored from a backup, and back again', async (t) => {
  const { page, errors } = await start(t, { reducedMotion: 'reduce' });
  // Said once, a moment after the start.
  await page.getByText('Quicknote can back up your notes every day').waitFor();
  page.on('dialog', (dialog) => dialog.accept('/mnt/drive/Backups'));
  await page.getByRole('button', { name: 'Set up' }).click();
  await page.getByText('Nothing is backed up until you choose a folder').waitFor();
  await page.getByRole('button', { name: 'Choose folder…' }).click();
  await page.getByText('/mnt/drive/Backups').waitFor();
  assert.equal(await page.getByRole('switch', { name: 'Automatic backups' }).getAttribute('aria-checked'), 'true');
  await page.getByRole('button', { name: 'Back up', exact: true }).click();
  await page.getByText(/All \d+ notes in this backup are the same now/).waitFor();

  const before = await saved(page, 'Ideas.md');
  await row(page, 'Ideas').click();
  await showing(page, 'Better tables');
  await editor(page).click();
  await page.keyboard.press('Control+a');
  await page.keyboard.type('oops');
  assert.equal(await saved(page, 'Ideas.md'), 'oops');

  await page.locator('.dock-tab', { hasText: 'Settings' }).click();
  await page.getByRole('button', { name: 'Show the text of Ideas' }).click();
  await page.locator('.backup-note-text', { hasText: 'Better tables' }).waitFor();
  await page.getByRole('button', { name: 'Restore Ideas' }).click();
  await page.getByText('Restored “Ideas”').waitFor();
  assert.equal(await saved(page, 'Ideas.md'), before);
  // What it said until then is in a backup of its own.
  const kinds = await page.evaluate(() => JSON.parse(localStorage.getItem('quicknote-mock-backend')).backups.made.vdemo.map((item) => [item.kind, item.notes.find((note) => note.path === 'Ideas.md').text.endsWith('oops')]));
  assert.deepEqual(kinds, [['restore', true], ['manual', false]]);
  await page.getByRole('button', { name: 'Undo' }).click();
  await page.waitForTimeout(300);
  assert.equal(await saved(page, 'Ideas.md'), 'oops');
  await page.locator('.dock-tab', { hasText: 'Ideas' }).click();
  await showing(page, 'oops');
  assert.deepEqual(errors, []);
});
