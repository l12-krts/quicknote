// The web app's side of a vault (src/lib/web) against the real server: what
// two browsers and a desktop device do to the same notes.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApi } from '../../src/lib/web/api.js';
import { WebVault } from '../../src/lib/web/vault.js';
import { backend } from '../../src/lib/backend.js';
import { VaultStore } from '../../src/state/vaultStore.js';
import { createVault, Device, lines, note, startServer } from './harness.mjs';

let server;
let pages;

before(async () => {
  pages = await mkdtemp(join(tmpdir(), 'qn-pages-'));
  await writeFile(join(pages, 'index.html'), '<!doctype html><title>Quicknote</title>');
  server = await startServer({ args: ['--web', pages] });
});
after(async () => {
  await server?.cleanup();
  await rm(pages, { recursive: true, force: true });
});

let count = 0;
function browser(vaultId, options = {}) {
  const kept = new Map();
  count += 1;
  const states = [];
  const api = createApi({ base: server.url, onState: (state) => states.push(state), ...options });
  const vault = new WebVault(vaultId, {
    api,
    storage: { get: (name) => kept.get(name) ?? null, set: (name, value) => kept.set(name, value) },
    device: { id: `web-${count}`, name: 'Web' }
  });
  return Object.assign(vault, { states });
}

// The store the app runs on, with `vault` as its files.
async function openStore(vault) {
  Object.assign(backend, {
    rootPath: async () => `web:${vault.id}`,
    scan: async () => vault.scan(),
    readText: (id, path) => vault.readText(path),
    writeText: (id, path, text) => vault.writeText(path, text),
    mkdir: async (id, path) => vault.mkdir(path),
    move: (id, from, to) => vault.move(from, to),
    trash: (id, path) => vault.trash(path),
    restore: (id, token, to) => vault.restore(token, to)
  });
  await vault.ready();
  const store = new VaultStore({ id: vault.id, name: 'Notes', path: `web:${vault.id}` });
  await store.load();
  return store;
}

test('two browsers and a desktop device share a vault', async (t) => {
  const id = await createVault(server);
  const [a, b] = [browser(id), browser(id)];
  await Promise.all([a.ready(), b.ready()]);
  assert.deepEqual(a.scan(), []);

  await a.writeText('Projects/Plan.md', note('n1', 'one\n'));
  assert.deepEqual(await b.pull(), ['Projects/Plan.md']);
  assert.equal(await b.readText('projects/plan.md'), note('n1', 'one\n'));
  assert.deepEqual(b.scan().map((entry) => [entry.path, entry.dir]), [['Projects', true], ['Projects/Plan.md', false]]);
  assert.deepEqual(await b.pull(), []);

  const desktop = await new Device('desktop', server, id).init();
  t.after(() => desktop.cleanup());
  await desktop.sync();
  assert.equal((await desktop.files())['Projects/Plan.md'], note('n1', 'one\n'));
});

test('a write over someone else’s change is refused, then goes over what was read', async () => {
  const id = await createVault(server);
  const [a, b] = [browser(id), browser(id)];
  await Promise.all([a.ready(), b.ready()]);
  const first = await a.writeText('Note.md', 'one');
  await b.pull();
  await b.readText('Note.md');
  await a.writeText('Note.md', 'two');
  await assert.rejects(b.writeText('Note.md', 'mine'), { code: 'changed' });
  // Knowing of the change isn't having read it.
  await assert.rejects(b.writeText('Note.md', 'mine'), { code: 'changed' });
  assert.equal(await b.readText('Note.md'), 'two');
  assert.ok((await b.writeText('Note.md', 'mine')) !== first);
  await a.pull();
  assert.equal(await a.readText('Note.md'), 'mine');
  // A new file where there is one already.
  await assert.rejects(browser(id).ready().then(() => browser(id).writeText('Note.md', 'x')), { code: 'changed' });
});

test('edits made at the same time in two stores are merged', async () => {
  const id = await createVault(server);
  const other = browser(id);
  await other.ready();
  await other.writeText('Plan.md', note('n-m', lines('one', 'two', 'three')));
  const mine = browser(id);
  const store = await openStore(mine);
  store.updateContent('n-m', lines('ONE', 'two', 'three'));
  await other.writeText('Plan.md', note('n-m', lines('one', 'two', 'three', 'four')));
  await store.flush();
  for (let i = 0; i < 20 && store.hasUnsaved('n-m'); i += 1) await new Promise((resolve) => setTimeout(resolve, 100));
  assert.equal(store.get('n-m').content, lines('ONE', 'two', 'three', 'four'));
  assert.equal(store.saveState.error, null);
  await other.pull();
  assert.match(await other.readText('Plan.md'), /ONE\ntwo\nthree\nfour\n$/);

  // The same new title in both: both notes are kept.
  await other.writeText('Untitled.md', note('n-x', 'theirs\n'));
  await store.createNote({ title: 'Untitled', content: 'mine\n' });
  for (let i = 0; i < 20 && store.list.some((n) => store.hasUnsaved(n.id)); i += 1) await new Promise((resolve) => setTimeout(resolve, 100));
  await store.flush();
  await other.pull();
  const texts = await Promise.all(other.files().filter((f) => f.path.startsWith('Untitled')).map((f) => other.readText(f.path)));
  assert.equal(texts.length, 2);
  assert.ok(texts.some((text) => text.endsWith('mine\n')) && texts.some((text) => text.endsWith('theirs\n')));
});

test('notes and folders are renamed, moved, deleted and brought back', async () => {
  const id = await createVault(server);
  const vault = browser(id);
  const store = await openStore(vault);
  const plan = await store.createNote({ folder: 'Work', title: 'Plan', content: 'see [[Ideas]]\n' });
  const ideas = await store.createNote({ folder: 'Work/Later', title: 'Ideas', content: 'x\n' });
  await store.renameNote(ideas.id, 'Thoughts');
  await store.flush();
  await vault.readText('Work/Plan.md').then((text) => assert.match(text, /\[\[Thoughts\]\]/));
  await store.renameNote(plan.id, 'PLAN');
  assert.ok(vault.live('Work/PLAN.md').path === 'Work/PLAN.md');

  await store.moveFolder('Work', 'Archive/2026');
  assert.deepEqual(vault.files().map((f) => f.path).sort(), ['Archive/2026/Later/Thoughts.md', 'Archive/2026/PLAN.md']);
  store.updateContent(plan.id, 'edited after the move\n');
  await store.flush();
  assert.match(await vault.readText('Archive/2026/PLAN.md'), /edited after/);

  const undo = await store.deleteFolder('Archive/2026');
  assert.deepEqual(vault.files(), []);
  assert.deepEqual(vault.folders(), ['Archive']);
  assert.equal((await vault.deleted()).length, 2);
  await undo();
  assert.equal(vault.files().length, 2);

  // The folder a note leaves stays, an empty one can be renamed and deleted.
  await store.moveNote(ideas.id, '');
  assert.ok(vault.exists('Archive/2026/Later'));
  await vault.move('Archive/2026/Later', 'Archive/2026/Sooner');
  assert.ok(vault.exists('Archive/2026/Sooner') && !vault.exists('Archive/2026/Later'));
  await vault.trash('Archive/2026/Sooner');
  assert.ok(!vault.exists('Archive/2026/Sooner'));
  await assert.rejects(vault.move('Thoughts.md', 'Archive/2026/plan.md'), { code: 'exists' });
});

test('moving and deleting win over a change that came in between', async () => {
  const id = await createVault(server);
  const [a, b] = [browser(id), browser(id)];
  await Promise.all([a.ready(), b.ready()]);
  await a.writeText('Note.md', 'one');
  await b.pull();
  await a.writeText('Note.md', 'two');
  await b.move('Note.md', 'Moved.md');
  assert.equal(await b.readText('Moved.md'), 'two');
  await a.pull();
  await a.readText('Moved.md');
  await a.writeText('Moved.md', 'three');
  const token = await b.trash('Moved.md');
  assert.deepEqual(token.files.map((file) => file.path), ['Moved.md']);
  await b.restore(token, 'Back.md');
  assert.equal(await b.readText('Back.md'), 'three');
});

test('attachments get a free name and deleted files come back', async () => {
  const id = await createVault(server);
  const vault = browser(id);
  await vault.ready();
  const bytes = new Uint8Array(200000).map((_, i) => i % 251);
  assert.equal(await vault.writeBytes('attachments/photo.jpg', bytes), 'attachments/photo.jpg');
  assert.equal(await vault.writeBytes('attachments/photo.jpg', bytes), 'attachments/photo 1.jpg');
  // Taken meanwhile by someone else.
  const other = browser(id);
  await other.ready();
  await vault.writeBytes('attachments/photo.jpg', bytes);
  assert.equal(await other.writeBytes('attachments/photo.jpg', bytes), 'attachments/photo 3.jpg');

  await vault.trash('attachments/photo.jpg');
  const [file] = await other.deleted();
  assert.equal(file.path, 'attachments/photo.jpg');
  assert.equal(await other.undelete(file), 'attachments/photo.jpg');
  assert.deepEqual(await other.deleted(), []);
});

test('a login that ran out, and a server that is gone, are told apart', async () => {
  const id = await createVault(server);
  let answer = null;
  const vault = browser(id, { fetch: (...args) => (answer ? answer() : fetch(...args)) });
  await vault.ready();
  await vault.writeText('Note.md', 'one');
  answer = () => ({ type: 'opaqueredirect', status: 0, ok: false });
  await assert.rejects(vault.writeText('Note.md', 'two'), { code: 'signed_out' });
  answer = () => Promise.reject(new TypeError('Failed to fetch'));
  await assert.rejects(vault.writeText('Note.md', 'two'), { code: 'offline' });
  answer = () => new Response('<html>Bad gateway</html>', { status: 502 });
  await assert.rejects(vault.writeText('Note.md', 'two'), { code: 'offline' });
  answer = () => new Response('<html>Please sign in</html>', { status: 200 });
  await assert.rejects(vault.pull(), { code: 'signed_out' });
  answer = null;
  await vault.writeText('Note.md', 'two');
  assert.deepEqual(vault.states, ['signedOut', 'offline', 'signedOut', 'ok']);
});

test('many notes load a batch at a time, and a waiting look hears of a change', async () => {
  const id = await createVault(server);
  const [a, b] = [browser(id), browser(id)];
  await a.ready();
  for (let i = 0; i < 230; i += 1) await a.writeText(`Note ${i}.md`, `text ${i}`);
  await b.ready();
  assert.equal(b.texts.size, 230);
  const heard = b.pull({ wait: 20 });
  await a.writeText('Note 7.md', 'new');
  assert.deepEqual(await heard, ['Note 7.md']);
  await b.prefetch();
  assert.equal(b.texts.size, 230);
});
