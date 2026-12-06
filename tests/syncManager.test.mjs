import test from 'node:test';
import assert from 'node:assert/strict';
import { backoffDelay, normalizeSyncConfig } from '../src/lib/sync/manager.js';
import { describeStatus, timeAgo } from '../src/lib/sync/statusText.js';
import { isUnencrypted, normalizeServerUrl } from '../src/lib/sync/client.js';

test('backoff doubles up to five minutes, with jitter', () => {
  const mid = () => 0.5;
  assert.equal(backoffDelay(1, mid), 2000);
  assert.equal(backoffDelay(2, mid), 4000);
  assert.equal(backoffDelay(5, mid), 32000);
  assert.equal(backoffDelay(30, mid), 300000);
  assert.ok(backoffDelay(3, () => 0) >= 8000 * 0.85);
  assert.ok(backoffDelay(3, () => 0.999) <= 8000 * 1.15);
});

test('sync settings start off and are cleaned when read', () => {
  const fresh = normalizeSyncConfig(null);
  assert.equal(fresh.enabled, false);
  assert.match(fresh.deviceId, /^d-[0-9a-f]{24}$/);
  assert.deepEqual(fresh.vaults, {});
  const odd = normalizeSyncConfig({ enabled: 1, url: 5, deviceId: '../x', vaults: { a: { remoteId: 'nope' }, b: { remoteId: 'ab'.repeat(16), remoteName: 'Notes' } } });
  assert.equal(odd.enabled, true);
  assert.equal(odd.url, '');
  assert.notEqual(odd.deviceId, '../x');
  assert.deepEqual(odd.vaults, { b: { remoteId: 'ab'.repeat(16), remoteName: 'Notes' } });
});

test('server addresses are cleaned', () => {
  assert.equal(normalizeServerUrl(' https://notes.tail1234.ts.net/ '), 'https://notes.tail1234.ts.net');
  assert.equal(normalizeServerUrl('localhost:8787'), 'http://localhost:8787');
  assert.equal(normalizeServerUrl('192.168.1.20:8787'), 'http://192.168.1.20:8787');
  assert.equal(normalizeServerUrl('100.101.102.103:8787'), 'http://100.101.102.103:8787');
  assert.equal(normalizeServerUrl('sync.example.com'), 'https://sync.example.com');
  assert.equal(normalizeServerUrl('https://x.example.com/sync/?q=1#h'), 'https://x.example.com/sync');
  for (const bad of ['', 'ftp://x', 'https://user:pass@x.com', 'http://']) assert.throws(() => normalizeServerUrl(bad), bad);
  assert.equal(isUnencrypted('http://sync.example.com'), true);
  assert.equal(isUnencrypted('http://127.0.0.1:8787'), false);
  assert.equal(isUnencrypted('https://sync.example.com'), false);
});

test('status in words', () => {
  const now = Date.UTC(2026, 11, 6, 12);
  assert.equal(timeAgo(now - 10000, now), 'just now');
  assert.equal(timeAgo(now - 5 * 60000, now), '5 min ago');
  assert.equal(timeAgo(now - 3 * 3600000, now), '3 h ago');
  assert.deepEqual(describeStatus(null), { tone: 'muted', label: 'Not synced', detail: '' });
  assert.equal(describeStatus({ state: 'synced', at: now - 1000, conflicts: 0 }, now).label, 'Synced · just now');
  assert.equal(describeStatus({ state: 'synced', at: now, conflicts: 2 }, now).label, '2 conflicts');
  assert.equal(describeStatus({ state: 'error', error: 'Wrong access key' }).detail, 'Wrong access key');
  assert.equal(describeStatus({ state: 'offline' }).label, 'Offline');
  assert.equal(describeStatus({ state: 'synced', at: now, skipped: [{}, {}] }, now).detail, '2 files can’t sync');
});
