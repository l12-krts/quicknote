// What goes wrong between devices in real life: answers that get lost, a
// server restored from a backup, a vault folder that isn't there, names
// changed on both sides. Run with `npm run test:sync`.
import test from 'node:test';
import assert from 'node:assert/strict';
import { cp, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SyncError } from '../../src/lib/sync/client.js';
import { parseNoteFile } from '../../src/lib/noteFile.js';
import { createVault, Device, lines, note, startServer } from './harness.mjs';

let server;
const cleanups = [];

test.before(async () => {
  server = await startServer();
});

test.after(async () => {
  for (const cleanup of cleanups) await cleanup();
  await server?.cleanup();
});

async function devicesOn(target, ...names) {
  const vaultId = await createVault(target);
  const out = [];
  for (const name of names) {
    const device = await new Device(name, target, vaultId).init();
    cleanups.push(() => device.cleanup());
    out.push(device);
  }
  return out;
}

const devices = (...names) => devicesOn(server, ...names);

async function settle(...all) {
  for (let round = 0; round < 2; round += 1) for (const device of all) await device.sync();
}

async function assertSame(...all) {
  const first = await all[0].files();
  for (const device of all.slice(1)) assert.deepEqual(await device.files(), first, `${device.name} differs from ${all[0].name}`);
  return first;
}

const body = (text) => parseNoteFile(text).content;
const isNetwork = (error) => error instanceof SyncError && error.kind === 'network';
const isWrite = (init) => init?.method === 'PUT' || init?.method === 'DELETE';

// The next write reaches the server, but its answer never comes back.
function loseNextAnswer(device) {
  let lost = false;
  device.intercept = async (send, url, init) => {
    const response = await send();
    if (lost || !isWrite(init)) return response;
    lost = true;
    await response.arrayBuffer();
    throw new TypeError('Failed to fetch');
  };
}

test('an upload whose answer got lost is no conflict with oneself', async () => {
  const [a, b] = await devices('A', 'B');
  await a.vault.put('X.md', note('n-x', lines('one', 'two')));
  await settle(a, b);
  await a.vault.put('X.md', note('n-x', lines('one', 'first try')));
  loseNextAnswer(a);
  await assert.rejects(a.sync(), isNetwork);
  // The very line that was sent is edited again before the connection is back.
  await a.vault.put('X.md', note('n-x', lines('one', 'second try')));
  await a.sync();
  assert.equal(a.conflicts.length, 0);
  await b.sync();
  assert.equal(body((await assertSame(a, b))['X.md']), lines('one', 'second try'));
});

test('… nor when another device wrote on top of it, or the app was closed meanwhile', async () => {
  const [a, b] = await devices('A', 'B');
  await a.vault.put('X.md', note('n-x', lines('one', 'two', 'three', 'four')));
  await settle(a, b);
  await a.vault.put('X.md', note('n-x', lines('one', 'first try', 'three', 'four')));
  loseNextAnswer(a);
  await assert.rejects(a.sync(), isNetwork);
  await b.sync();
  for (const word of ['4', 'FOUR']) {
    await b.vault.put('X.md', note('n-x', lines('one', 'first try', 'three', word)));
    await b.sync();
  }
  await a.vault.put('X.md', note('n-x', lines('one', 'second try', 'three', 'four')));
  a.intercept = null;
  a.connect(); // a fresh engine, from what was saved
  await a.sync();
  assert.equal(a.conflicts.length, 0);
  await b.sync();
  assert.equal(body((await assertSame(a, b))['X.md']), lines('one', 'second try', 'three', 'FOUR'));
});

test('lost answers to a rename and a delete are picked up', async () => {
  const [a, b] = await devices('A', 'B');
  await a.vault.put('Old.md', note('n-o', 'text\n'));
  await a.vault.put('Gone.md', note('n-g', 'gone\n'));
  await settle(a, b);
  await a.vault.rename('Old.md', 'New.md');
  loseNextAnswer(a);
  await assert.rejects(a.sync(), isNetwork);
  await a.sync();
  await a.vault.trash('Gone.md');
  loseNextAnswer(a);
  await assert.rejects(a.sync(), isNetwork);
  await settle(a, b);
  assert.deepEqual(Object.keys(await assertSame(a, b)), ['New.md']);
});

test('two devices adding to the same place, and to one paragraph: all of it stays', async () => {
  const [a, b] = await devices('A', 'B');
  await a.vault.put('Log.md', note('n-l', '# Log\n\nWe meet on Monday in the small room.\n\n- first'));
  await settle(a, b);
  await a.vault.put('Log.md', note('n-l', '# Log\n\nWe meet on Tuesday in the small room.\n\n- first\n- from A'));
  await b.vault.put('Log.md', note('n-l', '# Log\n\nWe meet on Monday in the big room.\n\n- first\n- from B'));
  await b.sync();
  await settle(a, b);
  assert.equal(a.conflicts.length, 0);
  assert.equal(body((await assertSame(a, b))['Log.md']), '# Log\n\nWe meet on Tuesday in the big room.\n\n- first\n- from B\n- from A');
});

test('a rename arrives as one step, without downloading the file again', async () => {
  const [a, b] = await devices('A', 'B');
  await a.vault.put('Old.md', note('n-o', 'text\n'));
  await a.vault.put('pic.png', 'PNG \u0000');
  await settle(a, b);
  await a.vault.rename('Old.md', 'Folder/New.md');
  await a.vault.rename('pic.png', 'attachments/pic.png');
  await a.sync();
  const requests = [];
  b.intercept = (send, url) => {
    requests.push(new URL(url).pathname);
    return send();
  };
  await b.sync();
  assert.deepEqual(Object.keys(await assertSame(a, b)).sort(), ['Folder/New.md', 'attachments/pic.png']);
  assert.ok(!requests.some((path) => path.includes('/blobs/')), requests.join('\n'));
  assert.deepEqual(await b.vault.trashed(), []);
});

test('renamed differently on two devices: one note, with both edits', async () => {
  const [a, b] = await devices('A', 'B');
  await a.vault.put('Old.md', note('n-o', lines('a', 'b', 'c')));
  await settle(a, b);
  await a.vault.rename('Old.md', 'Name A.md');
  await a.vault.put('Name A.md', note('n-o', lines('A', 'b', 'c')));
  await b.vault.rename('Old.md', 'Name B.md');
  await b.vault.put('Name B.md', note('n-o', lines('a', 'b', 'C')));
  await b.sync();
  await settle(a, b);
  const files = await assertSame(a, b);
  assert.deepEqual(Object.keys(files), ['Name B.md']);
  assert.equal(body(files['Name B.md']), lines('A', 'b', 'C'));
});

test('a change of letter case in a name reaches the other device', async () => {
  const [a, b] = await devices('A', 'B');
  await a.vault.put('Notes/my plan.md', note('n-p', 'text\n'));
  await settle(a, b);
  await a.vault.rename('Notes/my plan.md', 'Notes/My Plan.md');
  await a.sync();
  await b.sync();
  assert.deepEqual(Object.keys(await assertSame(a, b)), ['Notes/My Plan.md']);
  // Nothing goes back and forth afterwards.
  await settle(a, b);
  const { cursor } = a.engine.state;
  await settle(a, b);
  assert.equal(a.engine.state.cursor, cursor);
  // Together with an edit, too.
  await b.vault.rename('Notes/My Plan.md', 'Notes/MY PLAN.md');
  await b.vault.put('Notes/MY PLAN.md', note('n-p', 'text two\n'));
  await b.sync();
  await a.sync();
  assert.deepEqual(Object.keys(await assertSame(a, b)), ['Notes/MY PLAN.md']);
});

test('a folder spelled differently here takes the other device’s files', async () => {
  const [a, b] = await devices('A', 'B');
  await a.vault.put('Projects/one.md', note('n-1', 'one\n'));
  await b.vault.put('projects/two.md', note('n-2', 'two\n'));
  await settle(a, b);
  assert.deepEqual(Object.keys(await a.files()).sort(), ['Projects/one.md', 'Projects/two.md']);
  assert.deepEqual(Object.keys(await b.files()).sort(), ['projects/one.md', 'projects/two.md']);
});

test('a folder emptied by the other device goes', async () => {
  const [a, b] = await devices('A', 'B');
  await a.vault.put('Old/Deep/one.md', note('n-1', 'one\n'));
  await a.vault.put('Keep/two.md', note('n-2', 'two\n'));
  await settle(a, b);
  await a.vault.rename('Old/Deep/one.md', 'New/one.md');
  await settle(a, b);
  const folders = (await b.vault.list()).filter((entry) => entry.dir).map((entry) => entry.path).sort();
  assert.deepEqual(folders, ['Keep', 'New']);
});

test('a vault folder that turns up empty deletes nothing elsewhere', async () => {
  const [a, b] = await devices('A', 'B');
  for (let i = 0; i < 3; i += 1) await a.vault.put(`n${i}.md`, note(`n-${i}`, `${i}\n`));
  await settle(a, b);
  const { list } = a.vault;
  a.vault.list = async () => [];
  const report = await a.sync();
  assert.equal(report.held.count, 3);
  await b.sync();
  assert.equal(Object.keys(await b.files()).length, 3);
  // The drive is back: nothing happened.
  a.vault.list = list;
  assert.equal((await a.sync()).held, null);
  assert.equal(Object.keys(await assertSame(a, b)).length, 3);
});

test('most of a vault deleted waits for the user, who can go either way', async () => {
  const [a, b] = await devices('A', 'B');
  for (let i = 0; i < 9; i += 1) await a.vault.put(`n${i}.md`, note(`n-${i}`, `${i}\n`));
  await settle(a, b);
  for (let i = 0; i < 7; i += 1) await a.vault.trash(`n${i}.md`);
  await a.vault.put('n8.md', note('n-8', 'edited\n'));
  assert.equal((await a.sync()).held.count, 7);
  await b.sync();
  // The rest goes on syncing.
  assert.equal(body((await b.files())['n8.md']), 'edited\n');
  assert.equal(Object.keys(await b.files()).length, 9);
  await a.engine.settleDeletes('restore');
  assert.equal((await a.sync()).held, null);
  assert.equal(Object.keys(await assertSame(a, b)).length, 9);

  for (let i = 0; i < 7; i += 1) await a.vault.trash(`n${i}.md`);
  await a.sync();
  await a.engine.settleDeletes('delete');
  await settle(a, b);
  assert.deepEqual(Object.keys(await assertSame(a, b)).sort(), ['n7.md', 'n8.md']);
  assert.equal(new Set((await b.vault.trashed()).map((item) => item.path)).size, 7);
});

test('moving a whole folder isn’t taken for deleting it', async () => {
  const [a, b] = await devices('A', 'B');
  for (let i = 0; i < 8; i += 1) await a.vault.put(`Old/n${i}.md`, note(`n-${i}`, `${i}\n`));
  await settle(a, b);
  for (let i = 0; i < 8; i += 1) await a.vault.rename(`Old/n${i}.md`, `New/n${i}.md`);
  assert.equal((await a.sync()).held, null);
  await b.sync();
  assert.ok(Object.keys(await assertSame(a, b)).every((path) => path.startsWith('New/')));
});

test('a folder that can’t be read isn’t taken for deleted', async () => {
  const [a, b] = await devices('A', 'B');
  await a.vault.put('Locked/x.md', note('n-x', 'x\n'));
  await a.vault.put('open.md', note('n-o', 'o\n'));
  await settle(a, b);
  const { list } = a.vault;
  a.vault.list = async () => (await list()).filter((entry) => entry.path !== 'Locked/x.md').map((entry) => (entry.path === 'Locked' ? { ...entry, unreadable: true } : entry));
  const report = await a.sync();
  assert.deepEqual(report.skipped.map((item) => item.path), ['Locked']);
  await b.sync();
  assert.equal(Object.keys(await b.files()).length, 2);
});

test('a device’s own writes coming back aren’t news', async () => {
  const [a, b] = await devices('A', 'B');
  await a.vault.put('X.md', note('n-x', 'x\n'));
  await a.sync();
  assert.equal(await a.engine.waitForChanges(undefined, 1), false);
  assert.equal(await b.engine.waitForChanges(undefined, 1), true);
  await b.sync();
  await b.vault.put('X.md', note('n-x', 'y\n'));
  await b.sync();
  assert.equal(await a.engine.waitForChanges(undefined, 1), true);
});

test('state agreed with another server vault, or unreadable, isn’t used', async () => {
  const [a] = await devices('A');
  const [b] = await devices('B');
  await a.vault.put('X.md', note('n-x', 'x\n'));
  await a.sync();
  // Moved to B's server vault with the old state: a union, no deletes.
  a.vaultId = b.vaultId;
  a.connect();
  await a.sync();
  await b.sync();
  assert.deepEqual(Object.keys(await assertSame(a, b)), ['X.md']);
  a.saved = '{"version":1,"cur';
  a.connect();
  await a.sync();
  assert.deepEqual(Object.keys(await assertSame(a, b)), ['X.md']);
});

test('a server restored from a backup gets back what it lost', async () => {
  const own = await startServer();
  const backup = await mkdtemp(join(tmpdir(), 'qn-sync-backup-'));
  cleanups.push(() => own.cleanup(), () => rm(backup, { recursive: true, force: true }));
  const [a, b] = await devicesOn(own, 'A', 'B');
  await a.vault.put('Edited.md', note('n-e', lines('one', 'two')));
  await a.vault.put('Deleted.md', note('n-d', 'delete me\n'));
  await a.vault.put('Same.md', note('n-s', 'same\n'));
  await settle(a, b);
  await own.stop();
  await cp(own.dataDir, backup, { recursive: true });

  let live = await startServer({ dataDir: own.dataDir, port: own.port });
  await a.vault.put('Edited.md', note('n-e', lines('one', 'two', 'three')));
  await a.vault.trash('Deleted.md');
  await a.vault.put('New.md', note('n-n', 'new\n'));
  await settle(a, b);
  const before = await assertSame(a, b);
  await live.stop();

  await rm(own.dataDir, { recursive: true });
  await cp(backup, own.dataDir, { recursive: true });
  live = await startServer({ dataDir: own.dataDir, port: own.port });
  cleanups.unshift(() => live.stop());
  // A comes first and brings the server past the numbers B has seen.
  await a.sync();
  for (let i = 0; i < 6; i += 1) {
    await a.vault.put('More.md', note('n-m', `more ${i}\n`));
    await a.sync();
  }
  await settle(b, a);
  const after = await assertSame(a, b);
  assert.deepEqual({ ...after, 'More.md': undefined }, { ...before, 'More.md': undefined });
  assert.equal(a.conflicts.length + b.conflicts.length, 0);
});

// Three devices on a bad connection: requests that never arrive and answers
// that get lost, while every line is only ever added. Whatever happens, all
// lines end up on all devices, once, and nobody has a conflict.
for (const start of [1, 2, 3]) {
  test(`a flaky connection loses, doubles and conflicts nothing (${start})`, async () => {
    let seed = (Number(process.env.QN_SYNC_SEED) || 0) + start * 7919;
    const rand = (n) => {
      seed = (seed * 1103515245 + 12345) % 2147483648;
      return (seed >> 8) % n;
    };
    const all = await devices('A', 'B', 'C');
    let flaky = false;
    for (const device of all) {
      device.intercept = async (send) => {
        const luck = flaky ? rand(5) : 9;
        if (luck === 0) throw new TypeError('Failed to fetch');
        const response = await send();
        if (luck !== 1) return response;
        await response.arrayBuffer();
        throw new TypeError('Failed to fetch');
      };
    }
    for (let i = 0; i < 3; i += 1) await all[0].vault.put(`n${i}.md`, note(`n-${i}`, lines(`start ${i}`)));
    await settle(...all);
    flaky = true;
    const added = new Map([['n0.md', []], ['n1.md', []], ['n2.md', []]]);
    let id = 0;
    for (let step = 0; step < 40; step += 1) {
      const device = all[rand(3)];
      const path = `n${rand(3)}.md`;
      const row = `${device.name}-${(id += 1)}`;
      added.get(path).push(row);
      const { meta, content } = parseNoteFile(await device.vault.text(path));
      await device.vault.put(path, note(meta.id, `${content}${row}\n`));
      await device.sync().catch((error) => assert.ok(isNetwork(error), error));
    }
    flaky = false;
    await settle(...all);
    const files = await assertSame(...all);
    for (const [path, rows] of added) assert.deepEqual(body(files[path]).split('\n').filter((row) => /^[ABC]-/.test(row)).sort(), [...rows].sort(), path);
    for (const device of all) assert.equal(device.conflicts.length, 0);
  });
}
