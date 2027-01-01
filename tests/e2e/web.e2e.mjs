// The web app as people get it: built, served by the real server, behind a
// login like umbrelOS's (gateway.mjs), in a big window and on a phone.
// Run with `npm run test:e2e` (builds the server and the app, needs Playwright).
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { startServer, KEY } from '../sync/harness.mjs';
import { startGateway } from './gateway.mjs';

const playwright = createRequire(import.meta.url)('playwright');
const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const pages = join(root, 'dist-web');
const engine = playwright[process.env.QN_BROWSER || 'chromium'];

let browser;
test.before(async () => {
  if (!process.env.QN_WEB_BUILT) {
    const built = spawnSync(process.execPath, [join(root, 'node_modules', 'vite', 'bin', 'vite.js'), 'build', '--mode', 'web'], { cwd: root, encoding: 'utf8' });
    assert.equal(built.status, 0, built.stderr);
  }
  browser = await engine.launch();
});
test.after(() => browser?.close());

async function start(t, { vault = 'Notes' } = {}) {
  const server = await startServer({ args: ['--web', pages, '--trust-proxy'] });
  const gateway = await startGateway(server.url);
  t.after(async () => {
    gateway.stop();
    await server.cleanup();
  });
  if (vault) await web(server, 'POST', '/web/vaults', { name: vault });
  const errors = [];
  const open = async (options) => {
    const context = await browser.newContext({ reducedMotion: 'reduce', ...options });
    t.after(() => context.close());
    context.setDefaultTimeout(15000);
    const page = await context.newPage();
    page.on('pageerror', (error) => errors.push(error.message));
    await page.goto(gateway.url);
    return page;
  };
  return {
    server,
    gateway,
    errors,
    desktop: () => open({ viewport: { width: 1280, height: 800 } }),
    phone: () => open({ viewport: { width: 390, height: 760 }, hasTouch: true, isMobile: true })
  };
}

const web = async (server, method, path, body) => {
  const response = await fetch(server.url + path, { method, headers: { 'X-Quicknote-Web': '1', 'Content-Type': 'application/json' }, body: body && JSON.stringify(body) });
  assert.ok(response.ok, `${method} ${path}: ${response.status}`);
  return response.json();
};
async function filesOf(server) {
  const { vaults } = await web(server, 'GET', '/web/vaults');
  const { changes } = await web(server, 'GET', `/web/vaults/${vaults[0].id}/changes`);
  const live = changes.filter((record) => !record.deleted);
  const { texts } = await web(server, 'POST', '/web/texts', { hashes: live.map((record) => record.hash) });
  return Object.fromEntries(live.map((record) => [record.path, texts[record.hash]]));
}
async function until(check, what) {
  for (let i = 0; i < 100; i += 1) {
    if (await check()) return;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  assert.fail(`Never happened: ${what}`);
}
const editor = (page) => page.locator('.cm-content').first();
const writeNote = async (page, title, text) => {
  await page.getByRole('button', { name: 'New note' }).tap();
  await page.waitForFunction(() => document.activeElement?.classList.contains('note-title'));
  await page.keyboard.type(title);
  await page.keyboard.press('Enter');
  await page.keyboard.type(text);
};

test('a first visit makes a vault, and a phone and a computer share it live', async (t) => {
  const { server, desktop, phone, errors } = await start(t, { vault: null });
  const small = await phone();
  await small.getByRole('button', { name: 'Get started' }).tap();
  await small.getByLabel('Vault name').fill('Home');
  await small.getByRole('button', { name: 'Continue' }).tap();
  await small.getByText('Pick a look').waitFor();
  await small.getByRole('button', { name: 'Continue' }).tap();
  await writeNote(small, 'Groceries', 'For the weekend\n');
  await small.getByRole('button', { name: 'Task', exact: true }).tap();
  await small.keyboard.type('Bread');
  await until(async () => (await filesOf(server))['Groceries.md']?.endsWith('For the weekend\n- [ ] Bread'), 'the note is on the server');

  // Someone else's first visit goes straight to the notes.
  const big = await desktop();
  await big.locator('.tree-label', { hasText: 'Groceries' }).first().click();
  await editor(big).getByText('Bread').waitFor();
  await editor(big).click();
  await big.keyboard.press('Control+Home');
  await big.keyboard.type('From the computer. ');
  await editor(small).getByText('From the computer.').waitFor();

  // Both at once: neither loses anything.
  await Promise.all([small.keyboard.type(' and butter'), big.keyboard.type('Now! ')]);
  await until(async () => /Now! For the weekend\n- \[ \] Bread and butter$/.test((await filesOf(server))['Groceries.md']), 'both edits are saved');
  await editor(small).getByText('Now!').waitFor();
  await editor(big).getByText('and butter').waitFor();

  await small.reload();
  await editor(small).getByText('and butter').waitFor();
  await small.goBack();
  await small.locator('.phone-row', { hasText: 'Groceries' }).waitFor();
  assert.deepEqual(errors, []);
});

test('nothing typed is lost to a server that is away or a login that ran out', async (t) => {
  const { server, gateway, phone, errors } = await start(t);
  const page = await phone();
  await writeNote(page, 'Plan', 'one');
  await until(async () => (await filesOf(server))['Plan.md']?.endsWith('one'), 'saved');

  gateway.down = true;
  await page.keyboard.type(' two');
  await page.getByText('Can’t reach the server').waitFor();
  gateway.down = false;
  await until(async () => (await filesOf(server))['Plan.md']?.endsWith('one two'), 'saved once the server is back');
  await page.getByText('Can’t reach the server').waitFor({ state: 'detached' });

  await page.context().clearCookies();
  await page.keyboard.type(' three');
  const [login] = await Promise.all([page.waitForEvent('popup'), page.getByRole('button', { name: 'Sign in' }).tap()]);
  await login.getByText('Plan').first().waitFor();
  await login.close();
  await until(async () => (await filesOf(server))['Plan.md']?.endsWith('one two three'), 'saved after signing in');
  assert.deepEqual(errors, []);
});

test('an agent and a sync device get in with their keys, and only with them', async (t) => {
  const { server, gateway, desktop, errors } = await start(t);
  const page = await desktop();
  const { config } = await web(server, 'GET', '/web/mcp');
  const mcp = (key, method, params) => fetch(`${gateway.url}/mcp`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', ...(key ? { Authorization: `Bearer ${key}` } : {}) },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params })
  });
  assert.equal((await mcp(null, 'tools/list', {})).status, 401);
  assert.equal((await mcp(KEY, 'tools/list', {})).status, 401);
  const made = await mcp(config.key, 'tools/call', { name: 'create_note', arguments: { title: 'From Claude', content: 'Hello from an agent' } });
  assert.match(await made.text(), /From Claude/);
  await page.locator('.tree-label', { hasText: 'From Claude' }).first().waitFor();

  assert.equal((await fetch(`${gateway.url}/v1/vaults`)).status, 401);
  assert.equal((await fetch(`${gateway.url}/v1/vaults`, { headers: { Authorization: `Bearer ${KEY}` } })).status, 200);
  // The web app's own endpoints need the login.
  assert.equal((await fetch(`${gateway.url}/web/sync`, { redirect: 'manual', headers: { 'X-Quicknote-Web': '1' } })).status, 302);

  // Its settings say how: the address is the page's own.
  await page.keyboard.press('Control+Comma');
  await page.locator('.settings-nav-item', { hasText: 'Agents' }).click();
  await page.getByText(`claude mcp add --transport http quicknote ${gateway.url}/mcp`).waitFor();
  await page.getByRole('switch', { name: 'Read-only' }).click();
  await until(async () => (await web(server, 'GET', '/web/mcp')).config.readOnly, 'agents can only read');
  const refused = await mcp(config.key, 'tools/call', { name: 'create_note', arguments: { title: 'Another', content: 'x' } });
  assert.doesNotMatch(await refused.text(), /"isError":false/);
  assert.equal((await filesOf(server))['Another.md'], undefined);
  assert.deepEqual(errors, []);
});

test('a second tap on Back doesn’t leave the app', async (t) => {
  const { phone, errors } = await start(t);
  const page = await phone();
  await writeNote(page, 'Errands', 'Post office');
  const address = page.url();
  await page.getByRole('button', { name: 'Back' }).evaluate((button) => {
    button.click();
    button.click();
  });
  await page.waitForTimeout(700);
  assert.equal(page.url(), address);
  await page.locator('.phone-row', { hasText: 'Errands' }).waitFor();
  assert.deepEqual(errors, []);
});

test('on a phone notes are found, ticked, moved, deleted and brought back', async (t) => {
  const { server, phone, errors } = await start(t);
  const page = await phone();
  await writeNote(page, 'Errands', '- [ ] Post office');
  await until(async () => (await filesOf(server))['Errands.md'], 'saved');
  await page.getByRole('button', { name: 'Back' }).tap();

  await page.getByRole('button', { name: 'Tasks', exact: true }).tap();
  await page.getByRole('checkbox', { name: 'Post office' }).tap();
  await until(async () => (await filesOf(server))['Errands.md'].endsWith('- [x] Post office'), 'the task is ticked');
  await page.getByRole('textbox', { name: 'New task' }).fill('Call home');
  await page.keyboard.press('Enter');
  await until(async () => Object.entries(await filesOf(server)).some(([path, text]) => /^Journal\/.*\.md$/.test(path) && text.endsWith('- [ ] Call home\n')), 'the task is in today’s note');

  await page.getByRole('button', { name: 'Notes', exact: true }).tap();
  await page.getByRole('searchbox').fill('post');
  await page.locator('.phone-row', { hasText: 'Errands' }).tap();
  await page.getByRole('button', { name: 'More' }).tap();
  await page.getByRole('menuitem', { name: 'Move to…' }).tap();
  await page.getByRole('menuitem', { name: 'New folder…' }).tap();
  await page.getByPlaceholder('Name').fill('Town');
  await page.getByRole('button', { name: 'Create' }).tap();
  await until(async () => (await filesOf(server))['Town/Errands.md'], 'moved');

  await page.getByRole('button', { name: 'More' }).tap();
  // A tap beside the menu only closes it.
  await page.locator('.menu-backdrop').tap({ position: { x: 20, y: 20 } });
  await page.locator('.menu').waitFor({ state: 'detached' });
  await page.locator('.note-title').waitFor();
  await page.getByRole('button', { name: 'More' }).tap();
  await page.getByRole('menuitem', { name: 'Delete' }).tap();
  await until(async () => !(await filesOf(server))['Town/Errands.md'], 'deleted');

  await page.getByRole('button', { name: 'Settings' }).tap();
  await page.getByRole('button', { name: 'Vaults' }).tap();
  await page.locator('.deleted-files li', { hasText: 'Errands' }).getByRole('button', { name: 'Restore' }).tap();
  await until(async () => (await filesOf(server))['Town/Errands.md'], 'brought back');
  await page.getByRole('button', { name: 'Notes', exact: true }).tap();
  await page.locator('.phone-row', { hasText: 'Errands' }).waitFor();
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth), false);
  assert.deepEqual(errors, []);
});

test('a file attached to a note gets there when the note is left meanwhile', async (t) => {
  const { server, desktop, phone, errors } = await start(t);
  // An upload that takes until `arrive`.
  const slowly = async (page) => {
    let arrive;
    const arrived = new Promise((resolve) => { arrive = resolve; });
    await page.route(/attachments/, async (route) => {
      if (route.request().method() === 'PUT') await arrived;
      await route.continue();
    });
    return arrive;
  };
  const file = (name) => ({ name, mimeType: 'application/pdf', buffer: Buffer.from('a file') });
  const uploading = (name) => until(async () => (await filesOf(server))['Trip.md']?.includes(`Uploading ${name}`), `${name} on its way`);
  const attached = (title, name) => until(async () => {
    const files = await filesOf(server);
    return files[`attachments/${name}`] !== undefined && files[`${title}.md`]?.includes(`[${name}](attachments/${name})`) && !files[`${title}.md`].includes('Uploading');
  }, `${name} in ${title}`);

  const small = await phone();
  await writeNote(small, 'Trip', 'Tickets: ');
  const sent = await slowly(small);
  const [chooser] = await Promise.all([small.waitForEvent('filechooser'), small.getByRole('button', { name: 'Attach a photo or file' }).tap()]);
  await chooser.setFiles(file('ticket.pdf'));
  await uploading('ticket.pdf');
  await small.getByRole('button', { name: 'Back' }).tap();
  await small.locator('.phone-row', { hasText: 'Trip' }).waitFor();
  sent();
  await attached('Trip', 'ticket.pdf');

  // A computer shows the next note in the same editor.
  await writeNote(small, 'Other', 'Something else');
  await until(async () => (await filesOf(server))['Other.md']?.includes('Something else'), 'the other note');
  const big = await desktop();
  await big.getByText('Trip', { exact: true }).first().click();
  await editor(big).getByText('Tickets').waitFor();
  const done = await slowly(big);
  await big.locator('input[type=file]').first().setInputFiles(file('map.pdf'));
  await uploading('map.pdf');
  await big.getByText('Other', { exact: true }).first().click();
  await editor(big).getByText('Something else').waitFor();
  done();
  await attached('Trip', 'map.pdf');
  assert.ok(!(await filesOf(server))['Other.md'].includes('map.pdf'));
  assert.deepEqual(errors, []);
});
