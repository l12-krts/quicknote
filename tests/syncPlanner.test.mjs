import test from 'node:test';
import assert from 'node:assert/strict';
import { idsNeeded, planSync } from '../src/lib/sync/planner.js';

// Hashes are stand-ins ('h1', 'h2', …): the planner only compares them.
const rec = (path, hash, rev, extra = {}) => ({ path, hash, rev, deleted: hash === null, ...extra });
const tomb = (path, rev) => ({ path, hash: null, rev, deleted: true });
const loc = (path, hash) => ({ path, hash, size: 1, mtime: 1 });
const agreed = (path, hash, rev) => ({ path, hash, rev });

function plan({ base = {}, remote = {}, local = {}, conflicts = {}, ids, skip } = {}) {
  return planSync({ base, remote, local, conflicts, ids, skip }).map(({ type, key, ...rest }) => ({ type, key, ...rest }));
}

// One file, every combination of what happened on each side.
// base: agreed hash (null = agreed deleted, undefined = never agreed)
// local: hash on disk now (null = not there)
// remote: { hash (null = tombstone), rev } or null (no record)
const TABLE = [
  // name, base, local, remote, expected type, extra expectations
  ['nothing changed', 'h1', 'h1', { hash: 'h1', rev: 3 }, null],
  ['edited here', 'h1', 'h2', { hash: 'h1', rev: 3 }, 'upload', { base: 3 }],
  ['added here', undefined, 'h1', null, 'upload', { base: 0 }],
  ['added here over an old tombstone', null, 'h1', { hash: null, rev: 5 }, 'upload', { base: 5 }],
  ['deleted here', 'h1', null, { hash: 'h1', rev: 3 }, 'delete-remote', { base: 3 }],
  ['edited there', 'h1', 'h1', { hash: 'h2', rev: 4 }, 'download', { expect: 'h1' }],
  ['added there', undefined, null, { hash: 'h1', rev: 1 }, 'download', { expect: null }],
  ['deleted there', 'h1', 'h1', { hash: null, rev: 4 }, 'delete-local', { expect: 'h1' }],
  ['the same edit on both sides', 'h1', 'h2', { hash: 'h2', rev: 4 }, 'adopt'],
  ['added on both sides, identical', undefined, 'h1', { hash: 'h1', rev: 1 }, 'adopt'],
  ['deleted on both sides', 'h1', null, { hash: null, rev: 4 }, 'adopt'],
  ['deleted here, edited there: the edit wins', 'h1', null, { hash: 'h2', rev: 4 }, 'download', { expect: null }],
  ['edited here, deleted there: the edit wins', 'h1', 'h2', { hash: null, rev: 4 }, 'upload', { base: 4 }],
  ['edited on both sides (note)', 'h1', 'h2', { hash: 'h3', rev: 4 }, 'merge', { baseHash: 'h1', localHash: 'h2' }],
  ['added on both sides, different (note)', undefined, 'h2', { hash: 'h3', rev: 1 }, 'merge', { baseHash: null }],
  ['agreed deleted, nothing happened', null, null, { hash: null, rev: 4 }, null],
  ['nothing anywhere', undefined, null, null, null]
];

for (const [name, base, local, remote, type, extra = {}] of TABLE) {
  test(`planner: ${name}`, () => {
    const key = 'note.md';
    // Agreed at the server's rev when it still holds that content, else at
    // an older one (rev 3: the server moved on since).
    const baseRev = remote && remote.hash === base ? remote.rev : 3;
    const input = {
      base: base === undefined ? {} : { [key]: agreed('Note.md', base, baseRev) },
      local: local === null ? {} : { [key]: loc('Note.md', local) },
      remote: remote === null ? {} : { [key]: rec('Note.md', remote.hash, remote.rev) }
    };
    const actions = plan(input);
    if (!type) {
      assert.deepEqual(actions, []);
      return;
    }
    assert.equal(actions.length, 1, JSON.stringify(actions));
    assert.equal(actions[0].type, type);
    assert.equal(actions[0].key, key);
    for (const [field, value] of Object.entries(extra)) assert.deepEqual(actions[0][field], value, field);
  });
}

test('planner: binary files changed on both sides are both kept', () => {
  const actions = plan({
    base: { 'a.png': agreed('a.png', 'h1', 1) },
    local: { 'a.png': loc('a.png', 'h2') },
    remote: { 'a.png': rec('a.png', 'h3', 2) }
  });
  assert.deepEqual(actions.map((a) => a.type), ['keep-both']);
  assert.equal(actions[0].localHash, 'h2');
});

test('planner: a newer rev of the same content is adopted', () => {
  const actions = plan({
    base: { 'a.md': agreed('a.md', 'h1', 1) },
    local: { 'a.md': loc('a.md', 'h1') },
    remote: { 'a.md': rec('A.md', 'h1', 7) }
  });
  assert.deepEqual(actions.map((a) => [a.type, a.record.rev]), [['adopt', 7]]);
});

test('planner: an upload names the server’s current rev (after a 409 refresh)', () => {
  // The base still says rev 1, the server is at 9 with the content we agreed on.
  const actions = plan({
    base: { 'a.md': agreed('a.md', 'h1', 1) },
    local: { 'a.md': loc('a.md', 'h2') },
    remote: { 'a.md': rec('a.md', 'h1', 9) }
  });
  assert.deepEqual(actions.map((a) => [a.type, a.base]), [['upload', 9]]);
  // The 409 brought new content: now it's a merge.
  const merged = plan({
    base: { 'a.md': agreed('a.md', 'h1', 1) },
    local: { 'a.md': loc('a.md', 'h2') },
    remote: { 'a.md': rec('a.md', 'h5', 10) }
  });
  assert.equal(merged[0].type, 'merge');
});

test('planner: first link of a vault is a union', () => {
  const actions = plan({
    base: {},
    local: { 'same.md': loc('same.md', 'h1'), 'differs.md': loc('differs.md', 'h2'), 'mine.md': loc('mine.md', 'h3'), 'pic.png': loc('pic.png', 'p1') },
    remote: { 'same.md': rec('same.md', 'h1', 1), 'differs.md': rec('differs.md', 'h9', 2), 'theirs.md': rec('theirs.md', 'h4', 3), 'pic.png': rec('pic.png', 'p2', 4), 'gone.md': tomb('gone.md', 5) }
  });
  const byKey = Object.fromEntries(actions.map((a) => [a.key, a.type]));
  assert.deepEqual(byKey, { 'same.md': 'adopt', 'differs.md': 'merge', 'mine.md': 'upload', 'pic.png': 'keep-both', 'theirs.md': 'download', 'gone.md': 'adopt' });
  // Nothing is ever deleted on a first link.
  assert.ok(!actions.some((a) => a.type.startsWith('delete')));
});

test('planner: renamed here, edited there → the edit follows the rename', () => {
  const input = {
    base: { 'old.md': agreed('Old.md', 'h1', 1) },
    local: { 'new.md': loc('New.md', 'h1') },
    remote: { 'old.md': rec('Old.md', 'h2', 2) }
  };
  assert.deepEqual(idsNeeded({ ...input, conflicts: {} }), { local: ['new.md'], remote: ['old.md'] });
  const actions = plan({ ...input, ids: { local: { 'new.md': 'n-1' }, remote: { 'old.md': 'n-1' } } });
  assert.deepEqual(actions.map((a) => [a.type, a.key, a.to, a.path]), [['rename-local', 'old.md', 'new.md', 'New.md']]);
  assert.equal(actions[0].baseHash, 'h1');
  assert.equal(actions[0].toRev, 0);
  // Without matching ids it's a plain delete-vs-edit and a new file.
  const unrelated = plan({ ...input, ids: { local: { 'new.md': 'n-2' }, remote: { 'old.md': 'n-1' } } });
  assert.deepEqual(unrelated.map((a) => a.type).sort(), ['download', 'upload']);
});

test('planner: renamed there, edited here → this edit moves to the new name', () => {
  const input = {
    base: { 'old.md': agreed('Old.md', 'h1', 1) },
    local: { 'old.md': loc('Old.md', 'h2') },
    remote: { 'old.md': tomb('Old.md', 3), 'new.md': rec('New.md', 'h1', 2) }
  };
  assert.deepEqual(idsNeeded({ ...input, conflicts: {} }), { local: ['old.md'], remote: ['new.md'] });
  const actions = plan({ ...input, ids: { local: { 'old.md': 'n-1' }, remote: { 'new.md': 'n-1' } } });
  assert.deepEqual(actions.map((a) => [a.type, a.key, a.to]), [['rename-remote', 'old.md', 'new.md']]);
  assert.equal(actions[0].fromRev, 3);
  assert.equal(actions[0].record.path, 'New.md');
});

test('planner: no ids are needed when nothing could be a rename', () => {
  assert.equal(idsNeeded({ base: {}, local: { 'a.md': loc('a.md', 'h1') }, remote: {}, conflicts: {} }), null);
  // Attachments are never paired by id.
  assert.equal(idsNeeded({ base: { 'a.png': agreed('a.png', 'h1', 1) }, local: { 'b.png': loc('b.png', 'h1') }, remote: { 'a.png': rec('a.png', 'h2', 2) }, conflicts: {} }), null);
});

test('planner: a conflicted file waits for the user', () => {
  const conflicts = { 'a.md': { path: 'a.md', theirs: { hash: 'h3', rev: 2 } } };
  const input = { base: { 'a.md': agreed('a.md', 'h1', 1) }, local: { 'a.md': loc('a.md', 'h2') }, remote: { 'a.md': rec('a.md', 'h3', 2) }, conflicts };
  assert.deepEqual(plan(input), []);
  // The other device changed it again.
  assert.deepEqual(plan({ ...input, remote: { 'a.md': rec('a.md', 'h4', 5) } }).map((a) => a.type), ['conflict-update']);
  // This device's file now matches theirs (settled by hand).
  assert.deepEqual(plan({ ...input, local: { 'a.md': loc('a.md', 'h3') } }).map((a) => a.type), ['conflict-settled']);
});

test('planner: skipped files are left alone, never taken for deleted', () => {
  const input = {
    base: { 'big.bin': agreed('big.bin', 'h1', 1) },
    local: {},
    remote: { 'big.bin': rec('big.bin', 'h1', 1) },
    skip: new Set(['big.bin'])
  };
  assert.deepEqual(plan(input), []);
});

test('planner: case-only differences are one file', () => {
  const actions = plan({
    base: { 'plan.md': agreed('Plan.md', 'h1', 1) },
    local: { 'plan.md': loc('plan.md', 'h1') },
    remote: { 'plan.md': rec('Plan.md', 'h1', 1) }
  });
  assert.deepEqual(actions, []);
});
