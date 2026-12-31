import { test } from 'node:test';
import assert from 'node:assert/strict';
import { backend } from '../src/lib/backend.js';
import { compareBackup } from '../src/lib/backups.js';
import { VaultStore } from '../src/state/vaultStore.js';

const header = (id) => `<!-- quicknote: {"id":"${id}","createdAt":"2026-01-01T00:00:00.000Z","updatedAt":"2026-01-01T00:00:00.000Z"} -->\n`;
const open = async (id, files) => {
  for (const [path, text] of Object.entries(files)) await backend.writeText(id, path, text);
  const store = new VaultStore({ id, name: id, path: `/${id}` });
  await store.load();
  return store;
};

test('a backup is compared with the notes as they are now', async () => {
  const store = await open('vcompare', { 'Same.md': `${header('s')}x`, 'New name.md': `${header('m')}moved`, 'Edited.md': 'now' });
  const items = compareBackup(store, [
    { path: 'Same.md', text: `${header('s')}x` },
    { path: 'Old/Old name.md', text: `${header('m')}moved, but longer` },
    { path: 'Edited.md', text: 'before' }, // a file without an id
    { path: 'Deleted.md', text: `${header('d')}gone` }
  ]);
  assert.deepEqual(items.map(({ title, folder, state }) => [title, folder, state]), [
    ['Deleted', '', 'gone'],
    ['Edited', '', 'changed'],
    ['New name', '', 'changed'],
    ['Same', '', 'same']
  ]);
});

test('restoring replaces a note’s text, and can be undone', async () => {
  const store = await open('vrestore', { 'Plan.md': `${header('p')}emptied` });
  const { note, undo } = await store.restoreNote('Was elsewhere.md', `${header('p')}hours of work`);
  assert.equal(note.path, 'Plan.md');
  assert.match(await backend.readText('vrestore', 'Plan.md'), /\nhours of work$/);
  await undo();
  assert.match(await backend.readText('vrestore', 'Plan.md'), /\nemptied$/);

  const again = await store.restoreNote('Plan.md', `${header('p')}hours of work`);
  store.updateContent('p', 'hours of work, and more');
  await assert.rejects(again.undo(), /has changed since/);
  assert.equal(store.get('p').content, 'hours of work, and more');
});

test('restoring a deleted note makes it again, the same note', async () => {
  const store = await open('vback', { 'Other.md': `${header('o')}o` });
  const { note, undo } = await store.restoreNote('Work/Plan.md', `${header('p')}back`);
  assert.deepEqual([note.id, note.path, note.createdAt], ['p', 'Work/Plan.md', '2026-01-01T00:00:00.000Z']);
  assert.match(await backend.readText('vback', 'Work/Plan.md'), /\nback$/);
  await undo();
  assert.equal(await backend.exists('vback', 'Work/Plan.md'), false);
});
