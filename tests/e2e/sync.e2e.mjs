// Sync through the real interface: two browser contexts are two devices
// (each with its own in-browser vault), the real sync server between them.
// Run with `npm run test:e2e` (builds the server, needs Playwright).
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { createServer } from 'node:net';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { startServer, KEY } from '../sync/harness.mjs';
import { createClient } from '../../src/lib/sync/client.js';

const { chromium } = createRequire(import.meta.url)('playwright');
const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const SETTLE = 20000;

function freePort() {
  return new Promise((resolve) => {
    const probe = createServer().listen(0, '127.0.0.1', () => {
      const { port } = probe.address();
      probe.close(() => resolve(port));
    });
  });
}

async function startVite() {
  const port = await freePort();
  const child = spawn(process.execPath, [join(root, 'node_modules', 'vite', 'bin', 'vite.js'), '--port', String(port), '--strictPort'], { cwd: root, stdio: ['ignore', 'pipe', 'pipe'] });
  await new Promise((resolve, reject) => {
    let output = '';
    const timer = setTimeout(() => reject(new Error(`Vite didn't start:\n${output}`)), 30000);
    const onData = (chunk) => {
      output += chunk;
      if (output.includes(`localhost:${port}`)) {
        clearTimeout(timer);
        resolve();
      }
    };
    child.stdout.on('data', onData);
    child.stderr.on('data', onData);
  });
  return { url: `http://localhost:${port}/`, stop: () => child.kill() };
}

let server;
let vite;
let browser;

test.before(async () => {
  [server, vite] = await Promise.all([startServer(), startVite()]);
  browser = await chromium.launch();
});

test.after(async () => {
  await browser?.close();
  vite?.stop();
  await server?.cleanup();
});

async function device(query) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const page = await context.newPage();
  page.on('pageerror', (error) => console.error('[page]', error.message));
  await page.goto(`${vite.url}${query}`);
  return { context, page };
}

// Settings → Sync: turn it on, enter the server, test it.
async function connect(page) {
  await page.locator('.settings-nav-item', { hasText: 'Sync' }).click();
  await page.getByRole('switch', { name: 'Sync', exact: true }).click();
  await page.getByLabel('Server address', { exact: true }).fill(server.url);
  await page.getByLabel('Access key', { exact: true }).fill(KEY);
  await page.getByRole('button', { name: 'Test connection' }).click();
  await page.locator('.badge', { hasText: 'Connected' }).waitFor();
}

async function linkVault(page, vaultName, menuItem) {
  await page.locator('.sync-vaults .vault-item', { hasText: vaultName }).getByRole('button', { name: 'Sync…' }).click();
  await page.locator('.menu-item', { hasText: menuItem }).click();
  await page.locator('.sync-vaults .vault-item', { hasText: vaultName }).locator('.sync-status.is-ok').waitFor({ timeout: SETTLE });
}

async function closeSettings(page) {
  await page.getByRole('button', { name: 'Close settings' }).click();
  await page.locator('.settings').waitFor({ state: 'detached' });
}

async function openNote(page, title) {
  await page.locator('.tree-row.is-note .tree-label', { hasText: new RegExp(`^${title}$`) }).first().click();
  await page.locator('.note-title').first().waitFor();
}

const editor = (page) => page.locator('.cm-content').first();

async function typeAtEnd(page, text) {
  await editor(page).click();
  await page.keyboard.press('Control+End');
  await page.keyboard.type(text);
}

async function typeAtStart(page, text) {
  await editor(page).click();
  await page.keyboard.press('Control+Home');
  await page.keyboard.type(text);
}

async function replaceFirstLine(page, text) {
  await editor(page).click();
  await page.keyboard.press('Control+Home');
  await page.keyboard.press('Shift+End');
  await page.keyboard.type(text);
}

// A note file as the device's (in-browser) vault holds it.
const fileText = (page, path) => page.evaluate((file) => {
  const state = JSON.parse(localStorage.getItem('quicknote-mock-backend'));
  const vault = state.registry.vaults.find((item) => item.name === 'Notes');
  return state.files[vault.id][file]?.text ?? null;
}, path);

const vaultPaths = (page) => page.evaluate(() => {
  const state = JSON.parse(localStorage.getItem('quicknote-mock-backend'));
  const vault = state.registry.vaults.find((item) => item.name === 'Notes');
  return Object.keys(state.files[vault.id]).filter((path) => !path.startsWith('.')).sort();
});

// Both devices hold the same file (once both have saved and synced).
async function sameFile(a, b, path) {
  let last = null;
  for (let i = 0; i < 40; i += 1) {
    const [x, y] = await Promise.all([fileText(a, path), fileText(b, path)]);
    if (x !== null && x === y) return x;
    last = [x, y];
    await a.waitForTimeout(500);
  }
  assert.fail(`${path} differs:\n${last[0]}\n---\n${last[1]}`);
}

// Wait until the server's copy of `path` contains `text`.
async function onServer(path, text) {
  const client = createClient({ url: server.url, key: KEY });
  for (let i = 0; i < 40; i += 1) {
    const [vault] = await client.vaults();
    const api = client.vault(vault.id, { id: 'test', name: 'test' });
    const { changes } = await api.changes(0);
    const record = changes.find((item) => item.path === path && !item.deleted);
    if (record && new TextDecoder().decode(await api.blob(record.hash)).includes(text)) return;
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  assert.fail(`The server never got “${text}” in ${path}`);
}

const waitForText = (page, text) => page.locator('.cm-content', { hasText: text }).first().waitFor({ timeout: SETTLE });

test('two devices set up sync in the interface and stay in step, offline included', async () => {
  // Device A: the demo vault, synced to a new server vault.
  const a = await device('?demo&reset');
  await a.page.locator('.sidebar').waitFor();
  await a.page.getByRole('button', { name: 'Settings', exact: true }).click();
  await connect(a.page);
  await linkVault(a.page, 'Notes', 'New vault on the server');
  await closeSettings(a.page);
  await a.page.locator('.sync-indicator.is-ok').waitFor({ timeout: SETTLE });

  // Device B: first run. Onboarding recommends sync; "Set up sync" opens it.
  const b = await device('?reset');
  await b.page.getByRole('button', { name: 'Get started' }).click();
  await b.page.getByRole('button', { name: 'Continue' }).click();
  await b.page.getByRole('button', { name: 'Continue' }).click();
  await b.page.getByText('Sync your notes across devices').waitFor();
  await b.page.getByRole('button', { name: 'Set up sync' }).click();
  await b.page.locator('.settings').waitFor();
  await connect(b.page);
  await linkVault(b.page, 'Notes', 'Notes');
  await closeSettings(b.page);
  await b.page.locator('.tree-label', { hasText: 'Ideas' }).waitFor({ timeout: SETTLE });

  // An edit on A shows up on B.
  await openNote(a.page, 'Ideas');
  await openNote(b.page, 'Ideas');
  await typeAtEnd(a.page, '\n- Typed on device A');
  await waitForText(b.page, 'Typed on device A');

  // The user's scenario: A goes offline and edits; B edits other lines
  // and syncs; A comes back: both edits everywhere.
  await a.context.setOffline(true);
  await a.page.locator('.sync-indicator[aria-label^="Sync: Offline"]').waitFor({ timeout: SETTLE });
  await typeAtStart(a.page, 'Offline line from A\n');
  await openNote(a.page, 'Reading list');
  await typeAtEnd(b.page, '\n- From B while A was away');
  await onServer('Ideas.md', 'From B while A was away');
  await a.context.setOffline(false);
  await openNote(a.page, 'Ideas');
  await waitForText(a.page, 'From B while A was away');
  await waitForText(a.page, 'Offline line from A');
  await waitForText(b.page, 'Offline line from A');
  const ideas = await sameFile(a.page, b.page, 'Ideas.md');
  assert.match(ideas, /Offline line from A/);
  assert.match(ideas, /From B while A was away/);
  assert.match(ideas, /Typed on device A/);
  assert.equal(await a.page.locator('.sync-indicator-count').count(), 0);

  // Overlapping offline edits: a conflict, resolved in the resolver.
  await a.context.setOffline(true);
  await a.page.locator('.sync-indicator[aria-label^="Sync: Offline"]').waitFor({ timeout: SETTLE });
  await replaceFirstLine(a.page, 'A says left');
  await openNote(a.page, 'Reading list');
  await replaceFirstLine(b.page, 'B says right');
  await onServer('Ideas.md', 'B says right');
  await a.context.setOffline(false);
  await a.page.locator('.sync-indicator-count').waitFor({ timeout: SETTLE });
  await a.page.locator('.sync-indicator').click();
  await a.page.locator('.menu-item', { hasText: 'Resolve conflict' }).click();
  await a.page.locator('.resolver').waitFor();
  await a.page.locator('.diff-line.is-ours', { hasText: 'A says left' }).waitFor();
  await a.page.locator('.diff-line.is-theirs', { hasText: 'B says right' }).waitFor();
  await a.page.getByRole('button', { name: 'Edit merged' }).click();
  const merged = await a.page.getByLabel('Merged text').inputValue();
  assert.match(merged, /<<<<<<< This device/);
  const resolved = merged
    .replace(/<<<<<<< This device\n([^\n]*)\n=======\n([^\n]*)\n>>>>>>> Other device\n/, (_, mine, theirs) => `${mine}\n${theirs}\n`);
  assert.doesNotMatch(resolved, /<<<<<<<|>>>>>>>/);
  await a.page.getByLabel('Merged text').fill(resolved);
  await a.page.getByRole('button', { name: 'Save merged' }).click();
  await a.page.locator('.resolver').waitFor({ state: 'detached', timeout: SETTLE });
  await openNote(a.page, 'Ideas');
  await waitForText(a.page, 'A says left');
  await waitForText(a.page, 'B says right');
  await waitForText(b.page, 'A says left');
  await waitForText(b.page, 'B says right');
  const final = await sameFile(a.page, b.page, 'Ideas.md');
  assert.match(final, /A says left/);
  assert.match(final, /B says right/);
  assert.doesNotMatch(final, /<<<<<<<|>>>>>>>/);

  // B's vault folder comes up empty (a drive that isn't connected): nothing
  // is deleted elsewhere, and B is asked what it means.
  const before = await vaultPaths(a.page);
  await b.page.goto('about:blank');
  await b.page.goto(`${vite.url}favicon.ico`);
  await b.page.evaluate(() => {
    const state = JSON.parse(localStorage.getItem('quicknote-mock-backend'));
    const vault = state.registry.vaults.find((item) => item.name === 'Notes');
    state.files[vault.id] = {};
    localStorage.setItem('quicknote-mock-backend', JSON.stringify(state));
  });
  await b.page.goto(vite.url);
  await b.page.locator('.sync-indicator[aria-label*="deletes on hold"]').waitFor({ timeout: SETTLE });
  assert.deepEqual(await vaultPaths(a.page), before);
  await b.page.locator('.sync-indicator').click();
  await b.page.locator('.menu-item', { hasText: 'Review' }).click();
  await b.page.getByRole('button', { name: 'Delete everywhere' }).waitFor();
  if (process.env.QN_E2E_SHOTS) await b.page.screenshot({ path: join(process.env.QN_E2E_SHOTS, 'held-deletes.png') });
  await b.page.getByRole('button', { name: 'Bring them back' }).click();
  await b.page.locator('.sync-indicator.is-ok').waitFor({ timeout: SETTLE });
  await b.page.locator('.tree-label', { hasText: 'Ideas' }).waitFor({ timeout: SETTLE });
  assert.equal(await sameFile(a.page, b.page, 'Ideas.md'), final);
  assert.deepEqual(await vaultPaths(b.page), before);
});
