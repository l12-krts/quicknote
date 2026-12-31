// Sync end to end: the real server, several devices with real folders.
// Run with `npm run test:sync` (builds the server first).
import test from 'node:test';
import assert from 'node:assert/strict';
import { createClient, SyncError } from '../../src/lib/sync/client.js';
import { MARKERS } from '../../src/lib/merge3.js';
import { parseNoteFile } from '../../src/lib/noteFile.js';
import { createVault, Device, KEY, lines, note, startServer } from './harness.mjs';

let server;
const cleanups = [];

test.before(async () => {
  server = await startServer();
});

test.after(async () => {
  for (const cleanup of cleanups) await cleanup();
  await server?.cleanup();
});

async function devices(...names) {
  const vaultId = await createVault(server);
  const out = [];
  for (const name of names) {
    const device = await new Device(name, server, vaultId).init();
    cleanups.push(() => device.cleanup());
    out.push(device);
  }
  return out;
}

// Sync everyone until nothing moves (each device twice round is plenty).
async function settle(...all) {
  for (let round = 0; round < 2; round += 1) for (const device of all) await device.sync();
}

async function assertSame(...all) {
  const first = await all[0].files();
  for (const device of all.slice(1)) assert.deepEqual(await device.files(), first, `${device.name} differs from ${all[0].name}`);
  return first;
}

const body = (text) => parseNoteFile(text).content;

test('notes written on one device appear on the other, both ways', async () => {
  const [a, b] = await devices('A', 'B');
  await a.vault.put('Welcome.md', note('n-w', 'Hello\n'));
  await a.vault.put('Projects/Plan.md', note('n-p', lines('one', 'two')));
  await a.vault.put('attachments/pic.png', 'PNG\u0000\u0001binary');
  await a.sync();
  await b.sync();
  await assertSame(a, b);
  await b.vault.put('Projects/Plan.md', note('n-p', lines('one', 'two', 'three'), '2026-12-02T00:00:00.000Z'));
  await b.sync();
  await a.sync();
  const files = await assertSame(a, b);
  assert.equal(body(files['Projects/Plan.md']), lines('one', 'two', 'three'));
});

test('the user’s scenario: offline edits merge with edits made meanwhile, nothing lost', async () => {
  const [a, b] = await devices('A', 'B');
  const x = (lineFive, lineNine) => note('n-x', lines('# Plan', 'intro', 'one', 'two', lineFive, 'six', 'seven', 'eight', lineNine, 'ten'));
  await a.vault.put('X.md', x('five', 'nine'));
  await a.vault.put('Y.md', note('n-y', 'Y body\n'));
  await a.vault.put('Z.md', note('n-z', 'Z body\n'));
  await settle(a, b);
  await assertSame(a, b);

  // A goes offline and works: edits X near the top, adds N, deletes Y.
  a.online = false;
  await a.vault.put('X.md', x('FIVE (from A)', 'nine').replace('2026-12-01T10:00:00.000Z', '2026-12-03T08:00:00.000Z'));
  await a.vault.put('N.md', note('n-n', 'New on A\n'));
  await a.vault.trash('Y.md');
  await assert.rejects(a.sync(), (error) => error instanceof SyncError && error.kind === 'network');

  // Meanwhile B edits other lines of X and another note, and syncs.
  await b.vault.put('X.md', x('five', 'NINE (from B)').replace('2026-12-01T10:00:00.000Z', '2026-12-03T09:00:00.000Z'));
  await b.vault.put('Z.md', note('n-z', 'Z body, edited on B\n'));
  await b.sync();

  // A comes back.
  a.online = true;
  await a.sync();
  await b.sync();
  const files = await assertSame(a, b);
  assert.deepEqual(Object.keys(files).sort(), ['N.md', 'X.md', 'Z.md']);
  const merged = parseNoteFile(files['X.md']);
  assert.equal(merged.content, lines('# Plan', 'intro', 'one', 'two', 'FIVE (from A)', 'six', 'seven', 'eight', 'NINE (from B)', 'ten'));
  assert.equal(merged.meta.updatedAt, '2026-12-03T09:00:00.000Z');
  assert.equal(merged.meta.id, 'n-x');
  assert.equal(body(files['Z.md']), 'Z body, edited on B\n');
  assert.equal(body(files['N.md']), 'New on A\n');
  assert.equal(a.conflicts.length + b.conflicts.length, 0);
  // Y went to B's trash, not into thin air.
  assert.ok((await b.vault.trashed()).some((item) => item.path === 'Y.md'));
});

test('overlapping offline edits become a conflict; resolving it converges everywhere', async () => {
  const [a, b] = await devices('A', 'B');
  await a.vault.put('X.md', note('n-x', lines('title', 'the same line', 'end')));
  await settle(a, b);

  a.online = false;
  await a.vault.put('X.md', note('n-x', lines('title', 'A wrote this', 'end')));
  await b.vault.put('X.md', note('n-x', lines('title', 'B wrote this', 'end')));
  await b.sync();
  a.online = true;
  await a.sync();

  // A keeps its own text in the file; B's is kept in the conflict.
  assert.equal(a.conflicts.length, 1);
  const [conflict] = a.conflicts;
  assert.equal(conflict.path, 'X.md');
  assert.equal(body(conflict.theirs.text), lines('title', 'B wrote this', 'end'));
  assert.equal(conflict.theirs.deviceName, 'B');
  assert.equal(body(await a.vault.text('X.md')), lines('title', 'A wrote this', 'end'));
  assert.deepEqual(a.conflictEvents, ['x.md']);
  // Until it's resolved, A's version isn't pushed: B still has its own.
  await a.sync();
  await b.sync();
  assert.equal(body(await b.vault.text('X.md')), lines('title', 'B wrote this', 'end'));

  // Resolve with an edited merge.
  const merged = note('n-x', lines('title', 'A wrote this', 'B wrote this', 'end'));
  await a.engine.resolve(conflict.key, 'text', merged);
  assert.equal(a.conflicts.length, 0);
  await settle(a, b);
  const files = await assertSame(a, b);
  assert.equal(files['X.md'], merged);
});

test('resolving: keep the other device’s, or keep both', async () => {
  const [a, b] = await devices('A', 'B');
  await a.vault.put('K.md', note('n-k', 'base\n'));
  await a.vault.put('L.md', note('n-l', 'base\n'));
  await settle(a, b);
  a.online = false;
  await a.vault.put('K.md', note('n-k', 'A\n'));
  await a.vault.put('L.md', note('n-l', 'A\n'));
  await b.vault.put('K.md', note('n-k', 'B\n'));
  await b.vault.put('L.md', note('n-l', 'B\n'));
  await b.sync();
  a.online = true;
  await a.sync();
  assert.equal(a.conflicts.length, 2);
  await a.engine.resolve('k.md', 'theirs');
  await a.engine.resolve('l.md', 'both');
  await settle(a, b);
  const files = await assertSame(a, b);
  assert.equal(body(files['K.md']), 'B\n');
  assert.equal(body(files['L.md']), 'A\n');
  assert.equal(body(files['L (conflict).md']), 'B\n');
  // The copy is a note of its own.
  assert.notEqual(parseNoteFile(files['L (conflict).md']).meta.id, 'n-l');
});

test('a conflict the other device changes again is merged anew', async () => {
  const [a, b] = await devices('A', 'B');
  await a.vault.put('M.md', note('n-m', lines('1', '2', '3', '4', '5')));
  await settle(a, b);
  a.online = false;
  await a.vault.put('M.md', note('n-m', lines('1', 'A', '3', '4', '5')));
  await b.vault.put('M.md', note('n-m', lines('1', 'B', '3', '4', '5')));
  await b.sync();
  a.online = true;
  await a.sync();
  assert.equal(a.conflicts.length, 1);
  // B goes back on its change of line 2 and edits line 5 instead.
  await b.vault.put('M.md', note('n-m', lines('1', '2', '3', '4', 'five')));
  await b.sync();
  await a.sync();
  assert.equal(a.conflicts.length, 0);
  await b.sync();
  const files = await assertSame(a, b);
  assert.equal(body(files['M.md']), lines('1', 'A', '3', '4', 'five'));
});

test('delete against edit: the edit wins, both ways round', async () => {
  const [a, b] = await devices('A', 'B');
  await a.vault.put('D1.md', note('n-d1', 'one\n'));
  await a.vault.put('D2.md', note('n-d2', 'two\n'));
  await settle(a, b);
  a.online = false;
  await a.vault.trash('D1.md');
  await a.vault.put('D2.md', note('n-d2', 'two, edited on A\n'));
  await b.vault.put('D1.md', note('n-d1', 'one, edited on B\n'));
  await b.vault.trash('D2.md');
  await b.sync();
  a.online = true;
  await settle(a, b);
  const files = await assertSame(a, b);
  assert.equal(body(files['D1.md']), 'one, edited on B\n');
  assert.equal(body(files['D2.md']), 'two, edited on A\n');
});

test('rename against edit: the edit follows the note, no duplicate comes back', async () => {
  const [a, b] = await devices('A', 'B');
  await a.vault.put('Old.md', note('n-r', lines('a', 'b', 'c')));
  await a.vault.put('Other.md', note('n-o', lines('x', 'y', 'z')));
  await settle(a, b);

  // Renamed on A while offline, edited on B.
  a.online = false;
  await a.vault.rename('Old.md', 'Folder/New name.md');
  await b.vault.put('Old.md', note('n-r', lines('a', 'B edited', 'c')));
  await b.sync();
  a.online = true;
  await settle(a, b);
  let files = await assertSame(a, b);
  assert.equal(files['Old.md'], undefined);
  assert.equal(body(files['Folder/New name.md']), lines('a', 'B edited', 'c'));

  // Renamed on B, edited on A while offline (and the rename edited too).
  a.online = false;
  await a.vault.put('Other.md', note('n-o', lines('x', 'A edited', 'z')));
  await b.vault.rename('Other.md', 'Renamed.md');
  await b.vault.put('Renamed.md', note('n-o', lines('x', 'y', 'z', 'B appended')));
  await b.sync();
  a.online = true;
  await settle(a, b);
  files = await assertSame(a, b);
  assert.equal(files['Other.md'], undefined);
  assert.equal(body(files['Renamed.md']), lines('x', 'A edited', 'z', 'B appended'));
  assert.equal(a.conflicts.length + b.conflicts.length, 0);
});

test('two devices create a note at the same path: both kept', async () => {
  const [a, b] = await devices('A', 'B');
  await a.vault.put('Untitled.md', note('n-a', 'from A\n'));
  await b.vault.put('Untitled.md', note('n-b', 'from B\n'));
  await a.sync();
  await settle(b, a);
  const files = await assertSame(a, b);
  const texts = Object.values(files).map(body).sort();
  assert.deepEqual(texts, ['from A\n', 'from B\n']);
  assert.deepEqual(Object.keys(files).sort(), ['Untitled 1.md', 'Untitled.md']);
});

test('the same note created on both devices with different text is a conflict', async () => {
  const [a, b] = await devices('A', 'B');
  await a.vault.put('Same.md', note('n-s', 'one\n'));
  await b.vault.put('Same.md', note('n-s', 'two\n'));
  await a.sync();
  await b.sync();
  assert.equal(b.conflicts.length, 1);
  assert.equal(body(await b.vault.text('Same.md')), 'two\n');
});

test('binary files changed on both sides: both kept', async () => {
  const [a, b] = await devices('A', 'B');
  await a.vault.put('attachments/pic.png', 'original \u0000');
  await settle(a, b);
  a.online = false;
  await a.vault.put('attachments/pic.png', 'A version \u0000');
  await b.vault.put('attachments/pic.png', 'B version \u0000');
  await b.sync();
  a.online = true;
  await settle(a, b);
  const files = await assertSame(a, b);
  assert.equal(files['attachments/pic.png'], 'B version \u0000');
  const copy = Object.keys(files).find((path) => path.startsWith('attachments/pic (conflict A '));
  assert.ok(copy, Object.keys(files).join(', '));
  assert.equal(files[copy], 'A version \u0000');
});

test('linking a non-empty vault to a non-empty server vault: a union', async () => {
  const [a, c] = await devices('A', 'C');
  await a.vault.put('Shared.md', note('n-sh', 'same\n'));
  await a.vault.put('Diff.md', note('n-df', 'server version\n'));
  await a.vault.put('OnlyServer.md', note('n-os', 'server\n'));
  await a.sync();
  await c.vault.put('Shared.md', note('n-sh', 'same\n'));
  await c.vault.put('Diff.md', note('n-df', 'local version\n'));
  await c.vault.put('OnlyLocal.md', note('n-ol', 'local\n'));
  await c.sync();
  assert.deepEqual(Object.keys(await c.files()).sort(), ['Diff.md', 'OnlyLocal.md', 'OnlyServer.md', 'Shared.md']);
  assert.deepEqual(c.conflicts.map((item) => item.path), ['Diff.md']);
  assert.equal(body(await c.vault.text('Diff.md')), 'local version\n');
  await a.sync();
  assert.ok(await a.vault.text('OnlyLocal.md'));
});

test('three devices editing different notes converge', async () => {
  const [a, b, c] = await devices('A', 'B', 'C');
  for (let i = 0; i < 6; i += 1) await a.vault.put(`n${i}.md`, note(`n-${i}`, lines('a', 'b', 'c', 'd')));
  await settle(a, b, c);
  a.online = false;
  b.online = false;
  await a.vault.put('n0.md', note('n-0', lines('A', 'b', 'c', 'd')));
  await b.vault.put('n0.md', note('n-0', lines('a', 'b', 'c', 'B')));
  await c.vault.put('n0.md', note('n-0', lines('a', 'b', 'C', 'd')));
  await a.vault.trash('n1.md');
  await b.vault.put('n2.md', note('n-2', lines('a', 'B', 'c', 'd')));
  await c.vault.rename('n3.md', 'renamed.md');
  await c.sync();
  a.online = true;
  b.online = true;
  await settle(a, b, c);
  const files = await assertSame(a, b, c);
  assert.equal(body(files['n0.md']), lines('A', 'b', 'C', 'B'));
  assert.equal(files['n1.md'], undefined);
  assert.equal(body(files['n2.md']), lines('a', 'B', 'c', 'd'));
  assert.ok(files['renamed.md'] && !files['n3.md']);
});

test('a server restart in the middle of a sync loses nothing', async () => {
  const own = await startServer();
  cleanups.push(() => own.cleanup());
  const vaultId = await createVault(own);
  const a = await new Device('A', own, vaultId).init();
  const b = await new Device('B', own, vaultId).init();
  cleanups.push(() => a.cleanup(), () => b.cleanup());
  for (let i = 0; i < 120; i += 1) await a.vault.put(`bulk/${i}.md`, note(`n-${i}`, `note ${i}\n`.repeat(200)));
  // Expected from the start: it may fail before the server is seen to exit.
  const failed = assert.rejects(a.sync(), (error) => error instanceof SyncError);
  await new Promise((resolve) => setTimeout(resolve, 60));
  await own.stop();
  await failed;
  const restarted = await startServer({ dataDir: own.dataDir, port: own.port });
  cleanups.push(() => restarted.stop());
  await a.sync();
  await b.sync();
  const files = await assertSame(a, b);
  assert.equal(Object.keys(files).length, 120);
});

test('a wrong key and an unreachable server fail clearly', async () => {
  const client = createClient({ url: server.url, key: 'not-the-key-0123456789' });
  await assert.rejects(client.vaults(), (error) => error.kind === 'auth');
  const health = await createClient({ url: server.url, key: '' }).health();
  assert.equal(health.service, 'quicknote-sync');
  const nowhere = createClient({ url: 'http://127.0.0.1:9', key: KEY });
  await assert.rejects(nowhere.vaults(), (error) => error.kind === 'network');
  // A device with the wrong key never touches its files.
  const [a] = await devices('A');
  await a.vault.put('keep.md', 'keep\n');
  a.connect('not-the-key-0123456789');
  await assert.rejects(a.sync(), (error) => error.kind === 'auth');
  assert.equal(await a.vault.text('keep.md'), 'keep\n');
});

test('files that can’t sync are reported and left alone', async () => {
  const [a, b] = await devices('A', 'B');
  await a.vault.put('fine.md', 'fine\n');
  await a.vault.put('bad?.md', 'question mark\n');
  await a.vault.put('.hidden/x.md', 'hidden\n');
  await a.vault.put('x.md.qn-tmp', 'temp\n');
  const report = await a.engine.cycle();
  assert.deepEqual(report.skipped.map((item) => item.path), ['bad?.md']);
  await b.sync();
  assert.deepEqual(Object.keys(await b.files()), ['fine.md']);
  assert.equal(await a.vault.text('bad?.md'), 'question mark\n');
});

test('a conflict marker never reaches a file by itself', async () => {
  // Overlapping edits leave this device's text in the file, not markers.
  const [a, b] = await devices('A', 'B');
  await a.vault.put('Q.md', note('n-q', 'base\n'));
  await settle(a, b);
  await a.vault.put('Q.md', note('n-q', 'A\n'));
  await b.vault.put('Q.md', note('n-q', 'B\n'));
  await a.sync();
  await b.sync();
  assert.ok(!(await b.vault.text('Q.md')).includes(MARKERS.ours));
});

// Random offline work on three devices, many rounds: afterwards every device
// has the same files, and every line ever written is still somewhere (in a
// note, or in a trash when its note was deleted) unless a device replaced
// that very line on purpose. QN_SYNC_SEED picks another sequence.
test('random offline edits on three devices: converge, lose nothing', async () => {
  let seed = Number(process.env.QN_SYNC_SEED) || 20261206;
  const rand = (n) => {
    seed = (seed * 1103515245 + 12345) % 2147483648;
    return seed % n;
  };
  const all = await devices('A', 'B', 'C');
  const [a] = all;
  let token = 0;
  const written = new Set();
  const replaced = new Set();
  const fresh = (who) => {
    const row = `${who}-${(token += 1)}`;
    written.add(row);
    return row;
  };
  let names = 0;
  const name = (who) => `${who}${(names += 1)}`;
  for (let i = 0; i < 5; i += 1) await a.vault.put(`n${i}.md`, note(`n-${i}`, lines(...Array.from({ length: 6 }, () => fresh('seed')))));
  await settle(...all);

  for (let round = 0; round < 8; round += 1) {
    for (const device of all) device.online = rand(3) !== 0;
    for (const device of all) {
      for (let op = rand(3) + 1; op > 0; op -= 1) {
        const files = Object.keys(await device.files()).filter((path) => path.endsWith('.md'));
        const path = files[rand(Math.max(1, files.length))];
        const kind = files.length ? rand(10) : 9;
        if (kind < 5) {
          const { meta, content } = parseNoteFile(await device.vault.text(path));
          const rows = content.split('\n').filter(Boolean);
          const at = rand(rows.length + 1);
          if (rows[at]) replaced.add(rows[at]);
          rows[at] = fresh(device.name);
          await device.vault.put(path, note(meta.id, lines(...rows.filter(Boolean))));
        } else if (kind < 7) {
          const { meta, content } = parseNoteFile(await device.vault.text(path));
          await device.vault.put(path, note(meta.id, `${content}${fresh(device.name)}\n`));
        } else if (kind === 7) {
          await device.vault.trash(path);
        } else if (kind === 8) {
          await device.vault.rename(path, `r${name(device.name)}.md`);
        } else {
          await device.vault.put(`new-${name(device.name)}.md`, note(`n-new-${names}`, lines(fresh(device.name))));
        }
      }
      if (device.online) await device.sync();
    }
  }

  for (const device of all) device.online = true;
  for (let pass = 0; pass < 6; pass += 1) {
    await settle(...all);
    // Settle conflicts by keeping both texts, line by line.
    let open = 0;
    for (const device of all) {
      for (const conflict of device.conflicts) {
        open += 1;
        const mine = parseNoteFile((await device.vault.text(conflict.path)) || '');
        const theirs = parseNoteFile(conflict.theirs.text);
        const rows = [...new Set([...mine.content.split('\n'), ...theirs.content.split('\n')].filter(Boolean))];
        await device.engine.resolve(conflict.key, 'text', note(mine.meta.id || theirs.meta.id, lines(...rows)));
      }
    }
    if (!open) break;
  }
  await settle(...all);
  const files = await assertSame(...all);
  const found = new Set();
  for (const text of Object.values(files)) for (const row of parseNoteFile(text).content.split('\n')) found.add(row);
  for (const device of all) for (const item of await device.vault.trashed()) for (const row of parseNoteFile(item.text).content.split('\n')) found.add(row);
  const lost = [...written].filter((row) => !replaced.has(row) && !found.has(row));
  assert.deepEqual(lost, []);
  for (const device of all) assert.equal(device.conflicts.length, 0);
});
