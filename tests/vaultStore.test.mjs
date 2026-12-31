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

test('refresh merges a change on disk into unsaved edits', async () => {
  const vault = { id: 'vmerge', name: 'Merge', path: '/merge' };
  await backend.writeText(vault.id, 'Plan.md', `${header('n-m')}one\ntwo\nthree\n`);
  const store = new VaultStore(vault);
  await store.load();
  // Typed here, not saved yet.
  store.updateContent('n-m', 'ONE\ntwo\nthree\n');
  assert.ok(store.hasUnsaved('n-m'));
  // Meanwhile another device's change lands on disk (other lines).
  await backend.writeText(vault.id, 'Plan.md', `${header('n-m')}one\ntwo\nthree\nfour\n`);
  await store.refresh();
  assert.equal(store.get('n-m').content, 'ONE\ntwo\nthree\nfour\n');
  await store.flush();
  assert.match(await backend.readText(vault.id, 'Plan.md'), /ONE\ntwo\nthree\nfour\n$/);
});

test('refresh keeps the user’s text when the change on disk clashes', async () => {
  const vault = { id: 'vclash', name: 'Clash', path: '/clash' };
  await backend.writeText(vault.id, 'Plan.md', `${header('n-c')}line\n`);
  const store = new VaultStore(vault);
  await store.load();
  const conflicts = [];
  store.onConflict = async (conflict) => conflicts.push(conflict);
  store.updateContent('n-c', 'mine\n');
  await backend.writeText(vault.id, 'Plan.md', `${header('n-c')}theirs\n`);
  await store.refresh();
  assert.equal(store.get('n-c').content, 'mine\n');
  assert.equal(conflicts.length, 1);
  assert.match(conflicts[0].theirs, /theirs\n$/);
  assert.match(conflicts[0].ours, /mine\n$/);
  assert.match(conflicts[0].base, /line\n$/);
});

test('without sync, a clashing change on disk is kept as a note of its own', async () => {
  const vault = { id: 'vcopy', name: 'Copy', path: '/copy' };
  await backend.writeText(vault.id, 'Plan.md', `${header('n-p')}line\n`);
  const store = new VaultStore(vault);
  await store.load();
  store.updateContent('n-p', 'mine\n');
  await backend.writeText(vault.id, 'Plan.md', `${header('n-p')}theirs\n`);
  await store.refresh();
  await store.flush();
  const copy = store.list.find((note) => note.title === 'Plan (conflict)');
  assert.equal(copy?.content, 'theirs\n');
  assert.notEqual(copy.id, 'n-p');
  assert.equal(store.get('n-p').content, 'mine\n');
  assert.match(await backend.readText(vault.id, 'Plan.md'), /mine\n$/);
});

test('a sync write follows into the open note, merged with unsaved edits', async () => {
  const vault = { id: 'vadopt', name: 'Adopt', path: '/adopt' };
  await backend.writeText(vault.id, 'A.md', `${header('n-a')}a\nb\nc\n`);
  const store = new VaultStore(vault);
  await store.load();
  await store.exclusive(() => store.adoptDiskText('A.md', `${header('n-a')}a\nb\nC\n`, Date.now()));
  assert.equal(store.get('n-a').content, 'a\nb\nC\n');
  assert.equal(store.hasUnsaved('n-a'), false);
  store.updateContent('n-a', 'A\nb\nC\n');
  await store.exclusive(() => store.adoptDiskText('A.md', `${header('n-a')}a\nb\nC\nd\n`, Date.now()));
  assert.equal(store.get('n-a').content, 'A\nb\nC\nd\n');
  await store.flush();
});

test('typing keeps the order and the links right without starting over', async () => {
  const added = await backend.addVault('Typing', true);
  const vault = added.vault || added;
  const store = new VaultStore(vault);
  await store.load();
  const target = await store.createNote({ title: 'Target' });
  const other = await store.createNote({ title: 'Other', content: 'see [[Target]]' });
  assert.deepEqual([...store.linkIndex.outgoing.get(other.id)], [target.id]);
  await new Promise((resolve) => setTimeout(resolve, 5));

  store.updateContent(target.id, 'first'); // moves to the top
  assert.equal(store.list[0].id, target.id);
  store.updateContent(target.id, 'back to [[Other]]'); // stays there
  assert.equal(store.list[0].content, 'back to [[Other]]');
  assert.equal(store.list.length, 2);
  assert.equal(store.resolve('Target').content, 'back to [[Other]]');
  assert.deepEqual(store.backlinks(other.id).map((note) => note.id), [target.id]);

  // A save tells its listeners, but nothing on screen depends on it.
  const { version } = store;
  let heard = 0;
  store.subscribe(() => { heard += 1; });
  await store.flush();
  assert.ok(heard > 0);
  assert.equal(store.version, version);
});

test('a change on disk merged in by a save is shown', async () => {
  const vault = { id: 'vsavemerge', name: 'SaveMerge', path: '/savemerge' };
  await backend.writeText(vault.id, 'Plan.md', `${header('n-s')}one\ntwo\nthree\n`);
  const store = new VaultStore(vault);
  await store.load();
  store.updateContent('n-s', 'ONE\ntwo\nthree\n');
  assert.equal(store.list[0].content, 'ONE\ntwo\nthree\n');
  await backend.writeText(vault.id, 'Plan.md', `${header('n-s')}one\ntwo\nthree\nfour\n`);
  // What the window renders from: `list`, read again when `version` changes.
  let { version } = store;
  let shown = null;
  store.subscribe(() => {
    if (store.version === version) return;
    version = store.version;
    shown = store.list[0].content;
  });
  await store.flush();
  assert.equal(shown, 'ONE\ntwo\nthree\nfour\n');
  assert.match(await backend.readText(vault.id, 'Plan.md'), /ONE\ntwo\nthree\nfour\n$/);
});

test('a new note never replaces a file that wasn’t read', async () => {
  const vault = { id: 'vunread', name: 'Unread', path: '/unread' };
  const store = new VaultStore(vault);
  await store.load();
  // Another program put a note there since.
  await backend.writeText(vault.id, 'Untitled.md', `${header('n-theirs')}their words`);
  const note = await store.createNote({ content: 'my words' });
  await store.flush();
  await store.flush();
  const texts = store.list.map((item) => item.content).sort();
  assert.deepEqual(texts, ['my words', 'their words']);
  assert.equal(store.get(note.id).content, 'my words');
  assert.match(await backend.readText(vault.id, 'Untitled.md'), /my words$/);
  assert.match(await backend.readText(vault.id, 'Untitled (conflict).md'), /their words$/);

  // One that can't be read is left alone, and the save says so.
  const { readText } = backend;
  await backend.writeText(vault.id, 'Locked.md', 'secret');
  backend.readText = (id, path) => (path === 'Locked.md' ? Promise.reject(new Error('Permission denied')) : readText(id, path));
  const errors = console.error;
  console.error = () => {};
  try {
    const waiting = await store.createNote({ title: 'Locked', content: 'mine' });
    assert.match(store.saveState.error, /Permission denied/);
    assert.ok(store.hasUnsaved(waiting.id));
  } finally {
    backend.readText = readText;
    console.error = errors;
  }
  assert.equal(await backend.readText(vault.id, 'Locked.md'), 'secret');
});

test('deleting right after typing loses nothing: the trash and an undo have it', async () => {
  const vault = { id: 'vdel', name: 'Delete', path: '/delete' };
  await backend.writeText(vault.id, 'Plan.md', `${header('n-d')}one`);
  await backend.writeText(vault.id, 'Work/Deep.md', `${header('n-w')}one`);
  const store = new VaultStore(vault);
  await store.load();
  store.updateContent('n-d', 'one, and more');
  const undo = await store.deleteNote('n-d');
  assert.equal(store.get('n-d'), null);
  await undo();
  assert.match(await backend.readText(vault.id, 'Plan.md'), /one, and more$/);

  store.updateContent('n-w', 'one, and more');
  const undoFolder = await store.deleteFolder('Work');
  assert.equal(store.get('n-w'), null);
  await undoFolder();
  assert.equal(store.get('n-w').content, 'one, and more');
  assert.match(await backend.readText(vault.id, 'Work/Deep.md'), /one, and more$/);
});

test('a picture that arrives after its note is told of', async () => {
  const vault = { id: 'vpic', name: 'Pictures', path: '/pictures' };
  await backend.writeText(vault.id, 'Plan.md', `${header('n-p')}![](attachments/a.png)`);
  const store = new VaultStore(vault);
  await store.load();
  assert.equal(store.hasFile('attachments/a.png'), false);
  await backend.writeText(vault.id, 'attachments/a.png', 'x');
  const before = store.version;
  await store.refresh();
  assert.equal(store.hasFile('attachments/a.png'), true);
  assert.ok(store.version > before);
  const now = store.version;
  await store.refresh();
  assert.equal(store.version, now);
});

test('links to a title with a # in it are followed, by renames too', async () => {
  const vault = { id: 'vhash', name: 'Hash', path: '/hash' };
  await backend.writeText(vault.id, 'C.md', `${header('n-c')}The letter`);
  await backend.writeText(vault.id, 'C# notes.md', `${header('n-cs')}The language`);
  const text = '[[C# notes]], [[C# notes#Types|types]], [[C#History]] and [[Gone#x]]';
  await backend.writeText(vault.id, 'Index.md', `${header('n-i')}${text}`);
  const store = new VaultStore(vault);
  await store.load();
  assert.deepEqual(store.backlinks('n-cs').map((note) => note.id), ['n-i']);
  assert.deepEqual(store.backlinks('n-c').map((note) => note.id), ['n-i']);

  // The note called "C" moves: links to the other one stay.
  await store.renameNote('n-c', 'Letter C');
  assert.equal(store.get('n-i').content, '[[C# notes]], [[C# notes#Types|types]], [[Letter C#History]] and [[Gone#x]]');
  await store.renameNote('n-cs', 'F# notes');
  assert.equal(store.get('n-i').content, '[[F# notes]], [[F# notes#Types|types]], [[Letter C#History]] and [[Gone#x]]');
  assert.equal(store.resolve('F# notes#Types').id, 'n-cs');
  await store.renameNote('n-cs', 'Languages');
  assert.equal(store.get('n-i').content, '[[Languages]], [[Languages#Types|types]], [[Letter C#History]] and [[Gone#x]]');
  assert.deepEqual(store.backlinks('n-cs').map((note) => note.id), ['n-i']);
  await store.flush();
});
