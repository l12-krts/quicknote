import { test } from 'node:test';
import assert from 'node:assert/strict';
import { backend } from '../src/lib/backend.js';
import { VaultStore } from '../src/state/vaultStore.js';

const header = (id) => `<!-- quicknote: {"id":"${id}","createdAt":"2026-01-01T00:00:00.000Z","updatedAt":"2026-01-01T00:00:00.000Z"} -->\n`;

test('refresh keeps a note that was renamed or moved outside the app', async () => {
  const vault = { id: 'vstore', name: 'Store', path: '/store' };
  await backend.writeText(vault.id, 'Plan.md', `${header('n-plan')}Body`);
  await backend.writeText(vault.id, 'Other.md', `${header('n-other')}Other`);
  const store = new VaultStore(vault);
  await store.load();
  assert.equal(store.get('n-plan').path, 'Plan.md');

  // What an agent's move_note does: the file moves, its header stays.
  await backend.move(vault.id, 'Plan.md', 'Archive/Roadmap.md');
  await store.refresh();
  const moved = store.get('n-plan');
  assert.equal(moved?.path, 'Archive/Roadmap.md');
  assert.equal(moved.title, 'Roadmap');
  assert.equal(moved.content, 'Body');
  assert.equal(store.list.length, 2);
  assert.equal(store.dirty.size, 0);

  // A deleted file still leaves.
  await backend.trash(vault.id, 'Other.md');
  await store.refresh();
  assert.equal(store.get('n-other'), null);
});
