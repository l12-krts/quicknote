// The app's side of sync (manager.js, vaultIO.js, the note store) against the
// real server, with the in-memory backend. Two vaults of one app linked to
// one server vault stand in for two devices. Run with `npm run test:sync`.
import test from 'node:test';
import assert from 'node:assert/strict';
import { backend } from '../../src/lib/backend.js';
import { SyncManager } from '../../src/lib/sync/manager.js';
import { VaultStore } from '../../src/state/vaultStore.js';
import { KEY, lines, note, startServer } from './harness.mjs';

let server;
let count = 0;
const cleanups = [];
// What the in-memory backend reads files with, which Node doesn't have.
globalThis.FileReader ??= class {
  async readAsDataURL(blob) {
    this.result = `data:${blob.type};base64,${Buffer.from(await blob.arrayBuffer()).toString('base64')}`;
    this.onload?.();
  }
};
// Well under the 25 s a long-poll waits: what's slower missed its cue.
const SOON = 6000;

test.before(async () => {
  server = await startServer();
});

test.after(async () => {
  for (const cleanup of cleanups) await cleanup();
  await server?.cleanup();
});

async function until(check, what, ms = SOON) {
  const end = Date.now() + ms;
  for (;;) {
    const value = await check();
    if (value) return value;
    if (Date.now() > end) assert.fail(`Not in time: ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
}

const read = (id, path) => backend.readText(id, path).catch(() => null);

// { manager, a, b }: a and b are { id, store }, both open and synced.
async function pair(files = {}, target = server) {
  count += 1;
  const [a, b] = ['a', 'b'].map((side) => ({ id: `m${count}${side}` }));
  for (const [path, text] of Object.entries(files)) await backend.writeText(a.id, path, text);
  const manager = new SyncManager();
  await manager.init();
  await manager.update({ enabled: true, url: target.url, key: KEY, vaults: {} });
  const remote = await manager.createRemoteVault('Notes');
  cleanups.push(() => manager.update({ enabled: false, vaults: {} }));
  for (const side of [a, b]) {
    side.store = new VaultStore({ id: side.id, name: side.id, path: `/${side.id}` });
    await side.store.load();
    manager.attach(side.id, side.store, () => side.store.flush());
    await manager.link(side.id, remote);
    await until(() => manager.status(side.id)?.state === 'synced', `${side.id} synced`);
  }
  for (const path of Object.keys(files)) await until(() => b.store.byPath(path), `${path} on b`);
  return { manager, a, b };
}

test('saves, renames and deletes all reach the other device by themselves', async () => {
  const { a, b } = await pair({ 'One.md': note('n-1', 'one\n'), 'Two.md': note('n-2', 'two\n') });
  a.store.updateContent('n-1', 'one, edited\n');
  await until(() => b.store.get('n-1')?.content === 'one, edited\n', 'the edit');
  await a.store.renameNote('n-1', 'Uno');
  // The same note under its new name (an open tab stays), not a new one.
  await until(() => b.store.get('n-1')?.path === 'Uno.md', 'the rename');
  assert.equal(b.store.list.length, 2);
  await a.store.moveNote('n-1', 'Folder');
  await until(() => b.store.get('n-1')?.path === 'Folder/Uno.md', 'the move');
  await a.store.deleteNote('n-2');
  await until(() => !b.store.get('n-2'), 'the delete');
  // An agent's or another program's edit.
  await backend.writeText(a.id, 'Folder/Uno.md', note('n-1', 'from outside\n'));
  await a.store.refresh();
  a.store.touched();
  await until(() => b.store.get('n-1')?.content === 'from outside\n', 'the outside edit');
});

test('an attached file reaches the other device, whatever its name', async () => {
  const { a, b, manager } = await pair({ 'A.md': note('n-a', 'text\n') });
  const bytes = crypto.getRandomValues(new Uint8Array(50000));
  const paths = [];
  for (const name of ['pic.png', '~$Report.docx', 'Thumbs.db', `${'日'.repeat(119)}.png`, 'a\u0085b.pdf']) paths.push(await a.store.saveAttachment(name, bytes));
  a.store.updateContent('n-a', paths.map((path) => `![](<${path}>)`).join('\n'));
  await until(() => b.store.get('n-a').content === a.store.get('n-a').content, 'the links');
  for (const path of paths) {
    await until(() => b.store.files.has(path), path);
    assert.deepEqual(new Uint8Array(await backend.syncReadFile(b.id, path)), bytes, path);
  }
  assert.equal(manager.status(a.id).state, 'synced');
});

test('a change arrives in a note that is being typed in', async () => {
  const { a, b, manager } = await pair({ 'T.md': note('n-t', lines('top', 'middle', 'bottom')) });
  // b types without a pause in the first line.
  let typed = 'top';
  const typing = setInterval(() => {
    typed += 'x';
    b.store.updateContent('n-t', b.store.get('n-t').content.replace(/^topx*/, typed));
  }, 60);
  try {
    a.store.updateContent('n-t', lines('top', 'middle', 'bottom, from a'));
    await until(() => b.store.get('n-t').content.includes('from a'), 'a’s line while typing');
  } finally {
    clearInterval(typing);
  }
  const whole = lines(typed, 'middle', 'bottom, from a');
  await until(() => a.store.get('n-t').content === whole && b.store.get('n-t').content === whole, 'both edits everywhere');
  assert.equal(manager.status(a.id).conflicts + manager.status(b.id).conflicts, 0);
});

test('a note edited here while it’s renamed there keeps both', async () => {
  const { a, b } = await pair({ 'Old.md': note('n-o', 'text\n') });
  b.store.updateContent('n-o', 'text, more\n');
  await a.store.renameNote('n-o', 'New');
  for (const side of [a, b]) await until(() => side.store.get('n-o')?.path === 'New.md' && side.store.get('n-o').content === 'text, more\n', `on ${side.id}`);
  assert.equal(await read(b.id, 'Old.md'), null);
});

test('changes made while a sync runs don’t wait for the next one', async () => {
  const { a, b, manager } = await pair({ 'S.md': note('n-s', '0\n') });
  const runner = manager.runners.get(a.id);
  const { cycle } = runner;
  let during = false;
  runner.cycle = async function slow() {
    const ok = await cycle.call(this);
    if (!during) {
      during = true;
      // Saved and asked for after the files were looked at.
      a.store.updateContent('n-s', '1\n');
      await a.store.flush();
      this.request();
    }
    return ok;
  };
  runner.request();
  await until(() => b.store.get('n-s').content === '1\n', 'the late change');
});

test('finish() sends the last edits before the app closes', async () => {
  const { a, b, manager } = await pair({ 'F.md': note('n-f', 'before\n') });
  a.store.updateContent('n-f', 'last words\n');
  await a.store.flush();
  const started = Date.now();
  await manager.finish();
  assert.ok(Date.now() - started < 1000, 'takes no longer than it needs');
  const api = manager.client().vault(manager.linkOf(a.id).remoteId, { id: 'x', name: 'x' });
  const { changes } = await api.changes(0);
  assert.match(new TextDecoder().decode(await api.blob(changes.find((record) => record.path === 'F.md').hash)), /last words/);
  await until(() => b.store.get('n-f').content === 'last words\n', 'b');
  // With nothing to send there's nothing to wait for.
  await manager.finish();
});

test('a server that goes away and comes back', async () => {
  const own = await startServer();
  cleanups.push(() => own.cleanup());
  const { a, b, manager } = await pair({ 'R.md': note('n-r', 'x\n') }, own);
  await own.stop();
  await until(() => manager.status(a.id).state === 'offline', 'offline');
  a.store.updateContent('n-r', 'written offline\n');
  await a.store.flush();
  // It gives up at once instead of holding up the window.
  await manager.finish();
  const back = await startServer({ dataDir: own.dataDir, port: own.port });
  cleanups.unshift(() => back.stop());
  await until(() => b.store.get('n-r').content === 'written offline\n', 'the offline edit', 12000);
});

test('changing the settings in the middle of a sync, over and over', async () => {
  const files = Object.fromEntries(Array.from({ length: 30 }, (_, i) => [`bulk/${i}.md`, note(`n-${i}`, `${i}\n`)]));
  const { a, b, manager } = await pair({ 'C.md': note('n-c', 'x\n') });
  for (const [path, text] of Object.entries(files)) await backend.writeText(a.id, path, text);
  await a.store.refresh();
  for (let i = 0; i < 5; i += 1) {
    manager.syncNow(a.id);
    await manager.update({ deviceName: `Laptop ${i}` });
  }
  await until(() => b.store.list.length === 31, 'all notes on b');
  await until(() => manager.status(a.id).state === 'synced' && manager.status(b.id).state === 'synced', 'settled');
  assert.equal(a.store.list.length, 31);
  assert.equal(manager.status(a.id).conflicts + manager.status(b.id).conflicts, 0);
});

test('a wrong key isn’t tried over and over (the server would lock this address out)', async () => {
  const { a, manager } = await pair({ 'K.md': note('n-k', 'x\n') });
  await manager.update({ key: 'wrong-key-0123456789' });
  await until(() => manager.status(a.id)?.state === 'error', 'the error');
  assert.equal(manager.status(a.id).error, 'Wrong access key');
  const runner = manager.runners.get(a.id);
  const { failures } = runner;
  for (let i = 0; i < 5; i += 1) {
    manager.requestAll();
    a.store.updateContent('n-k', `edit ${i}\n`);
    await a.store.flush();
  }
  await new Promise((resolve) => setTimeout(resolve, 1500));
  assert.equal(runner.failures, failures);
  await manager.update({ key: KEY });
  await until(() => manager.status(a.id)?.state === 'synced', 'synced with the right key');
});
