import test from 'node:test';
import assert from 'node:assert/strict';
import { createClient, SyncError } from '../src/lib/sync/client.js';
import { sha256Hex, utf8 } from '../src/lib/sync/hash.js';
import { describeStatus } from '../src/lib/sync/statusText.js';

const json = (body, init) => new Response(JSON.stringify(body), init);
const client = (fetch, url = 'http://127.0.0.1:1') => createClient({ url, key: 'k', fetch });
const tick = () => new Promise((resolve) => setImmediate(resolve));

test('an answer that stops halfway times out instead of hanging', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const stalled = (_, { signal }) => Promise.resolve(new Response(new ReadableStream({
    start(controller) {
      controller.enqueue(utf8('{"vaults":'));
      signal.addEventListener('abort', () => controller.error(signal.reason));
    }
  })));
  for (const ask of [(c) => c.vaults(), (c) => c.vault('v', { id: 'd' }).blob('0'.repeat(64))]) {
    const failed = assert.rejects(ask(client(stalled)), (error) => error instanceof SyncError && error.kind === 'network');
    for (let i = 0; i < 5; i += 1) await tick();
    t.mock.timers.tick(31000);
    await failed;
  }
});

test('errors from a tunnel say nothing about the vault or the key', async () => {
  const from = (status, body) => client(async () => new Response(body, { status })).vaults().then(() => null, (error) => error.kind);
  assert.equal(await from(404, '<h1>Tunnel not found</h1>'), 'server');
  assert.equal(await from(502, 'Bad gateway'), 'server');
  assert.equal(await from(404, JSON.stringify({ error: 'not_found', message: 'No such vault' })), 'not_found');
  assert.equal(await from(401, JSON.stringify({ error: 'unauthorized', message: 'Wrong' })), 'auth');
  assert.equal(await from(200, '<h1>Log in</h1>'), 'protocol');
});

test('four requests at a time, a long-poll besides', async () => {
  const open = [];
  const c = client((url) => new Promise((resolve) => open.push({ url, answer: () => resolve(json({ vaults: [], changes: [] })) })), 'http://127.0.0.1:2');
  const vault = c.vault('v', { id: 'd' });
  const asked = Array.from({ length: 6 }, () => c.vaults());
  const poll = vault.changes(0, { wait: 25 });
  await tick();
  assert.equal(open.length, 5);
  assert.ok(open.some(({ url }) => url.includes('wait=25')));
  open.splice(0).forEach(({ answer }) => answer());
  await poll;
  await tick();
  assert.equal(open.length, 2);
  open.forEach(({ answer }) => answer());
  await Promise.all(asked);
});

test('stopping a vault’s requests ends those waiting, too', async () => {
  const stop = new AbortController();
  const hang = (_, { signal }) => new Promise((_resolve, reject) => signal.addEventListener('abort', () => reject(signal.reason)));
  const vault = client(hang, 'http://127.0.0.1:3').vault('v', { id: 'd' }, { signal: stop.signal });
  const all = Array.from({ length: 6 }, () => assert.rejects(vault.changes(0), (error) => error.kind === 'aborted'));
  await tick();
  stop.abort();
  await Promise.all(all);
});

test('a download is checked against its hash', async () => {
  const bytes = utf8('content');
  const vault = client(async () => new Response(bytes)).vault('v', { id: 'd' });
  assert.deepEqual(await vault.blob(await sha256Hex(bytes)), bytes);
  await assert.rejects(vault.blob('0'.repeat(64)), (error) => error.kind === 'protocol');
});

test('status says when something isn’t synced', () => {
  const at = Date.now();
  assert.equal(describeStatus({ state: 'synced', at, errors: [{}] }).label, '1 file not synced');
  assert.equal(describeStatus({ state: 'synced', at, held: { count: 12, total: 14 } }).label, '12 deletes on hold');
  assert.equal(describeStatus({ state: 'syncing', progress: { done: 3, total: 40 } }).label, 'Syncing 3 of 40…');
});
