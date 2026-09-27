// storage.js against an in-memory fake of the Tauri FS (tests/helpers/fakeTauri.mjs).
// Nothing here touches a real disk or the user's vault.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { isVaultFile, resolveMediaSrc } from '../src/lib/assetPaths.js';
import { formatBlockToken } from '../src/lib/blockTokens.js';
import { encodeNoteFile } from '../src/lib/vaultFormat.js';
import { createScratchNote, keepScratchNote, splitNotesForSave } from '../src/lib/scratchNotes.js';

const FAKE_TAURI_URL = new URL('./helpers/fakeTauri.mjs', import.meta.url).href;

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === '@tauri-apps/plugin-fs' || specifier === '@tauri-apps/api/path') {
      return { url: FAKE_TAURI_URL, shortCircuit: true };
    }
    // storage.js uses Vite-style extensionless imports.
    if (specifier === './vaultFormat' && context.parentURL?.includes('/src/lib/storage.js')) {
      return nextResolve('./vaultFormat.js', context);
    }
    return nextResolve(specifier, context);
  }
});

const { fake, listFake, putFile, readFake, resetFakeFs } = await import('./helpers/fakeTauri.mjs');

const memoryStorage = new Map();
Object.defineProperty(globalThis, 'localStorage', {
  configurable: true,
  value: {
    getItem: (key) => (memoryStorage.has(key) ? memoryStorage.get(key) : null),
    setItem: (key, value) => memoryStorage.set(key, String(value)),
    removeItem: (key) => memoryStorage.delete(key)
  }
});
globalThis.window = new EventTarget();

const T0 = '2024-01-01T00:00:00.000Z';
const T1 = '2024-01-02T00:00:00.000Z';
const T2 = '2024-01-03T00:00:00.000Z';
const TMP_WRITE = /\.qn-tmp$/;

let instance = 0;
// A fresh storage.js module (its own save queue and maps) over an empty fake vault.
async function freshStorage(options) {
  resetFakeFs(options);
  memoryStorage.clear();
  instance += 1;
  return import(`../src/lib/storage.js?instance=${instance}`);
}

function note(id, title, content, extra = {}) {
  return { id, title, folder: '', content, createdAt: T0, updatedAt: T0, ...extra };
}

function seed(...notes) {
  for (const item of notes) putFile(`vault/notes/${item.title}.md`, encodeNoteFile(item, ''));
}

function captureStatus(t) {
  const events = [];
  const handler = (event) => events.push(event.detail);
  window.addEventListener('quicknote:save-status', handler);
  t.after(() => window.removeEventListener('quicknote:save-status', handler));
  return events;
}

// For tests that exercise failure paths: keep the expected logs out of the output.
function quietConsole(t) {
  return {
    error: t.mock.method(console, 'error', () => {}),
    warn: t.mock.method(console, 'warn', () => {})
  };
}

const fallbackNotes = () => JSON.parse(memoryStorage.get('quicknote-notes-fallback')).notes;
const syncedIds = () => JSON.parse(memoryStorage.get('quicknote-notes-synced'));
const settle = () => new Promise((resolve) => setImmediate(resolve));

async function loadAndSettle(storage) {
  const notes = await storage.loadNotesFromDisk();
  await storage.saveNotesToDisk(notes);
  fake.calls.length = 0;
  return notes;
}

test('an edit rewrites only that note, via a temp file + rename, without walking the vault', async () => {
  const storage = await freshStorage();
  seed(note('note-a', 'Alpha', '# Alpha\none'), note('note-b', 'Beta', 'beta'), note('note-c', 'Gamma', 'gamma'));
  const notes = await loadAndSettle(storage);

  const edited = notes.map((item) => (item.id === 'note-a' ? { ...item, content: '# Alpha\ntwo', updatedAt: T1 } : item));
  await storage.saveNotesToDisk(edited);

  const writes = fake.calls.filter((call) => call.op === 'writeTextFile');
  const renames = fake.calls.filter((call) => call.op === 'rename');
  assert.deepEqual(writes.map((call) => call.path), ['vault/notes/Alpha.md.qn-tmp']);
  assert.deepEqual(renames.map((call) => [call.path, call.extra.newPath]), [['vault/notes/Alpha.md.qn-tmp', 'vault/notes/Alpha.md']]);
  assert.deepEqual(renames[0].extra.options, { oldPathBaseDir: 14, newPathBaseDir: 14 });
  assert.equal(fake.calls.some((call) => call.op === 'readDir' || call.op === 'remove'), false);
  assert.ok(readFake('vault/notes/Alpha.md').endsWith('# Alpha\ntwo'));
  assert.deepEqual(listFake(), ['vault/notes/Alpha.md', 'vault/notes/Beta.md', 'vault/notes/Gamma.md']);
});

test('the local copy is written synchronously, before any disk work', async () => {
  const storage = await freshStorage();
  const pending = storage.saveNotesToDisk([note('note-a', 'Alpha', 'typed')]);
  assert.equal(fake.calls.length, 0);
  assert.equal(fallbackNotes()[0].content, 'typed');
  await pending;
  assert.deepEqual(syncedIds(), ['note-a']);
});

test('the local copy is exactly JSON.stringify of the list, edits included', async () => {
  const storage = await freshStorage();
  const alpha = note('note-a', 'Alpha', 'one "quoted" \\ line\nnext');
  const beta = note('note-b', 'Beta', 'beta', { manuallyRenamed: true, extra: { nested: [1, null] } });
  await storage.saveNotesToDisk([alpha, beta]);
  assert.equal(memoryStorage.get('quicknote-notes-fallback'), JSON.stringify({ version: 2, notes: [alpha, beta] }));

  const edited = { ...alpha, content: 'two', updatedAt: T1 };
  await storage.saveNotesToDisk([edited, beta]);
  assert.equal(memoryStorage.get('quicknote-notes-fallback'), JSON.stringify({ version: 2, notes: [edited, beta] }));
  assert.ok(readFake('vault/notes/Alpha.md').endsWith('\ntwo'));
  await storage.saveNotesToDisk([]);
  assert.equal(memoryStorage.get('quicknote-notes-fallback'), JSON.stringify({ version: 2, notes: [] }));
});

test('an interrupted temp-file write leaves the note intact and its leftover is cleaned up', async (t) => {
  const storage = await freshStorage();
  const original = note('note-a', 'Alpha', 'original body');
  seed(original);
  const notes = await loadAndSettle(storage);
  const status = captureStatus(t);
  const logs = quietConsole(t);
  const before = readFake('vault/notes/Alpha.md');

  fake.hooks.writeTextFile = (path, text) => {
    if (TMP_WRITE.test(path)) {
      putFile(path, text.slice(0, 20)); // truncated, then the disk gives up
      throw new Error('disk full');
    }
  };
  await storage.saveNotesToDisk([{ ...notes[0], content: 'edited body', updatedAt: T1 }]);

  assert.equal(readFake('vault/notes/Alpha.md'), before);
  assert.deepEqual(listFake(), ['vault/notes/Alpha.md']); // leftover .qn-tmp removed
  assert.deepEqual(status.at(-1), { ok: false, failed: 1, message: 'disk full' });
  assert.equal(fallbackNotes()[0].content, 'edited body');
  assert.deepEqual(syncedIds(), []);
  assert.ok(logs.error.mock.callCount() > 0);

  delete fake.hooks.writeTextFile;
  await storage.saveNotesToDisk([{ ...notes[0], content: 'edited body', updatedAt: T1 }]);
  assert.ok(readFake('vault/notes/Alpha.md').endsWith('edited body'));
  assert.deepEqual(status.at(-1), { ok: true, failed: 0, message: '' });
});

test('a retitled note whose write fails keeps its old file', async (t) => {
  const storage = await freshStorage();
  seed(note('note-a', 'Alpha', 'Alpha\nbody'));
  const notes = await loadAndSettle(storage);
  const status = captureStatus(t);
  quietConsole(t);
  const before = readFake('vault/notes/Alpha.md');

  fake.hooks.writeTextFile = () => {
    throw new Error('access denied');
  };
  await storage.saveNotesToDisk([{ ...notes[0], title: 'Alpha v2', content: 'Alpha v2\nbody', updatedAt: T1 }]);

  assert.deepEqual(listFake(), ['vault/notes/Alpha.md']);
  assert.equal(readFake('vault/notes/Alpha.md'), before);
  assert.equal(status.at(-1).ok, false);
});

test('a failed rename falls back to writing in place and removes the temp file', async (t) => {
  const storage = await freshStorage();
  seed(note('note-a', 'Alpha', 'one'));
  const notes = await loadAndSettle(storage);
  const status = captureStatus(t);
  const logs = quietConsole(t);

  fake.hooks.rename = () => {
    throw new Error('sharing violation');
  };
  await storage.saveNotesToDisk([{ ...notes[0], content: 'two', updatedAt: T1 }]);
  assert.equal(logs.warn.mock.callCount(), 1);

  assert.deepEqual(listFake(), ['vault/notes/Alpha.md']);
  assert.ok(readFake('vault/notes/Alpha.md').endsWith('two'));
  assert.deepEqual(status.at(-1), { ok: true, failed: 0, message: '' });
});

test('a partial in-place write is kept, then rewritten on the next pass', async (t) => {
  const storage = await freshStorage();
  seed(note('note-a', 'Alpha', 'one'));
  const notes = await loadAndSettle(storage);
  const status = captureStatus(t);
  quietConsole(t);

  fake.hooks.rename = () => {
    throw new Error('sharing violation');
  };
  fake.hooks.writeTextFile = (path, text) => {
    if (!TMP_WRITE.test(path)) {
      putFile(path, text.slice(0, 10));
      throw new Error('disk full');
    }
  };
  const edited = [{ ...notes[0], content: 'two', updatedAt: T1 }];
  await storage.saveNotesToDisk(edited);
  assert.deepEqual(listFake(), ['vault/notes/Alpha.md']); // protected, and the temp file removed
  assert.equal(status.at(-1).ok, false);

  fake.hooks = {};
  await storage.saveNotesToDisk(edited); // same text as the failed attempt: must still be rewritten
  assert.ok(readFake('vault/notes/Alpha.md').endsWith('two'));
  assert.equal(status.at(-1).ok, true);
});

test('stale temp files are not notes, not external notes, and get removed', async () => {
  const storage = await freshStorage();
  seed(note('note-a', 'Alpha', 'body'));
  putFile('vault/notes/Beta.md.qn-tmp', '<!-- quicknote: {"id":"note-b"} -->\nhalf');
  putFile('vault/notes/Alpha.assets/1-unused.png', 'png');

  const notes = await storage.loadNotesFromDisk();
  assert.deepEqual(notes.map((item) => item.id), ['note-a']);

  await storage.saveNotesToDisk(notes);
  // The unreferenced asset was deleted too, so the temp file didn't count as an external note.
  assert.deepEqual(listFake(), ['vault/notes/Alpha.md']);
});

test('a hung pass: edits still reach localStorage, no pass overlaps, the watchdog reports once', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const storage = await freshStorage();
  seed(note('note-a', 'Alpha', 'one'));
  const notes = await loadAndSettle(storage);
  const status = captureStatus(t);

  fake.hooks.writeTextFile = () => new Promise(() => {}); // the IPC call never settles
  storage.saveNotesToDisk([{ ...notes[0], content: 'two', updatedAt: T1 }]);
  await settle();
  storage.saveNotesToDisk([{ ...notes[0], content: 'three', updatedAt: T2 }]);
  await settle();

  assert.equal(fallbackNotes()[0].content, 'three');
  assert.equal(fake.calls.filter((call) => call.op === 'writeTextFile').length, 1);
  assert.deepEqual(status, []);

  t.mock.timers.tick(10000);
  assert.deepEqual(status, [{ ok: false, failed: 1, message: 'Saving to the vault is taking unusually long' }]);
  t.mock.timers.tick(30000);
  assert.equal(status.length, 1);

  let drained = false;
  storage.flushNotes().then(() => {
    drained = true;
  });
  await settle();
  assert.equal(drained, false);
});

test('load recovers edits that only reached localStorage, without resurrecting deleted notes', async (t) => {
  const storage = await freshStorage();
  const logs = quietConsole(t);
  seed(note('note-a', 'Alpha', 'disk version'), note('note-d', 'Delta', 'delta'));
  memoryStorage.set('quicknote-notes-fallback', JSON.stringify({
    version: 2,
    notes: [
      note('note-a', 'Alpha', 'newer local version', { updatedAt: T2 }),
      note('note-b', 'Beta', 'never reached the disk', { updatedAt: T1 }),
      note('note-c', 'Gamma', 'deleted outside the app')
    ]
  }));
  memoryStorage.set('quicknote-notes-synced', JSON.stringify(['note-a', 'note-c', 'note-d']));

  const notes = await storage.loadNotesFromDisk();
  assert.deepEqual(notes.map((item) => item.id), ['note-a', 'note-b', 'note-d']);
  assert.equal(notes[0].content, 'newer local version');
  assert.equal(notes[0].path, 'Alpha.md');
  assert.match(String(logs.warn.mock.calls[0].arguments[0]), /Recovered newer local copy of 'Alpha'/);
});

test('renaming foo to Foo keeps the note on a case-insensitive filesystem', async () => {
  const storage = await freshStorage({ caseInsensitive: true });
  seed(note('note-a', 'foo', 'body', { manuallyRenamed: true }));
  const notes = await loadAndSettle(storage);

  await storage.saveNotesToDisk([{ ...notes[0], title: 'Foo' }]);
  const files = listFake();
  assert.equal(files.length, 1);
  assert.equal(files[0].toLowerCase(), 'vault/notes/foo.md');
  assert.ok(readFake('vault/notes/foo.md').includes('"title":"Foo"'));
});

test('on a case-sensitive filesystem a case-only rename removes just the old spelling', async () => {
  const storage = await freshStorage({ caseInsensitive: false });
  seed(note('note-a', 'foo', 'body', { manuallyRenamed: true }));
  const notes = await loadAndSettle(storage);
  putFile('vault/notes/FOO.md', 'an unrelated file added outside the app');

  await storage.saveNotesToDisk([{ ...notes[0], title: 'Foo' }]);
  assert.deepEqual(listFake(), ['vault/notes/FOO.md', 'vault/notes/Foo.md']);
  assert.equal(readFake('vault/notes/FOO.md'), 'an unrelated file added outside the app');
});

test('a .md file added outside the app survives, even when a note wants its name', async () => {
  const storage = await freshStorage();
  seed(note('note-a', 'Alpha', 'body'));
  const notes = await loadAndSettle(storage);
  putFile('vault/notes/Ideas.md', 'external notes');

  await storage.saveNotesToDisk([...notes, note('note-1700000000123', 'Ideas', 'Ideas\nmine')]);
  assert.equal(readFake('vault/notes/Ideas.md'), 'external notes');
  assert.ok(readFake('vault/notes/Ideas (000123).md').endsWith('Ideas\nmine'));
});

test('a note filed under a folder named *.assets is never deleted as an asset', async () => {
  const storage = await freshStorage();
  putFile('vault/notes/Refs.assets/Old paper.md', 'filed there by an older version');

  await storage.saveNotesToDisk([note('note-p', 'Paper', 'Paper\nbody', { folder: 'Refs.assets', manuallyRenamed: true })]);
  assert.deepEqual(listFake(), ['vault/notes/Refs.assets/Old paper.md', 'vault/notes/Refs.assets/Paper.md']);
});

// App.jsx saves through splitNotesForSave: scratch notes go in as referencedContent.
const SCRATCH_ASSET = 'vault/notes/Scratchpad.assets/1-sketch.png';
const scratchImage = `image+block{{"src":"x","relativePath":"${SCRATCH_ASSET}"\\}}`;
const saveSplit = (storage, notes) => {
  const { notes: persisted, referencedContent } = splitNotesForSave(notes);
  return storage.saveNotesToDisk(persisted, referencedContent);
};

test('a scratch note is never written, but its assets survive until it is discarded', async () => {
  const storage = await freshStorage();
  seed(note('note-a', 'Alpha', 'body'));
  const notes = await loadAndSettle(storage);
  putFile(SCRATCH_ASSET, 'png');
  const scratch = { ...createScratchNote(Date.parse(T1)), content: `sketch\n${scratchImage}` };
  // A new regular note too, so this pass walks the vault and runs the asset cleanup.
  const beta = note('note-b', 'Beta', 'beta');

  await saveSplit(storage, [scratch, ...notes, beta]);
  assert.deepEqual(listFake(), ['vault/notes/Alpha.md', 'vault/notes/Beta.md', SCRATCH_ASSET]);
  assert.deepEqual(fallbackNotes().map((item) => item.id), ['note-a', 'note-b']);

  await saveSplit(storage, [...notes, beta]); // discarded (quit, or deleted from the menu)
  assert.deepEqual(listFake(), ['vault/notes/Alpha.md', 'vault/notes/Beta.md']);
});

test('a kept scratch note is written under its own title and keeps its assets', async () => {
  const storage = await freshStorage();
  seed(note('note-a', 'Alpha', 'body'));
  const notes = await loadAndSettle(storage);
  putFile(SCRATCH_ASSET, 'png');
  const scratch = { ...createScratchNote(Date.parse(T1)), content: `# Sketches\n${scratchImage}` };
  await saveSplit(storage, [scratch, ...notes]);

  const kept = keepScratchNote(scratch, Date.parse(T2));
  await saveSplit(storage, [kept, ...notes]);
  assert.deepEqual(listFake(), ['vault/notes/Alpha.md', SCRATCH_ASSET, 'vault/notes/Sketches.md']);
  assert.ok(readFake('vault/notes/Sketches.md').endsWith(`# Sketches\n${scratchImage}`));
  assert.ok(!readFake('vault/notes/Sketches.md').includes('"scratch"'));
  assert.deepEqual(syncedIds().sort(), [kept.id, 'note-a'].sort());
});

// ---- load / cleanup edge cases ------------------------------------------------

test('first launch after upgrading (no synced ids) restores only local notes newer than the disk', async (t) => {
  const storage = await freshStorage();
  quietConsole(t);
  seed(note('note-a', 'Alpha', 'disk', { updatedAt: T1 }));
  memoryStorage.set('quicknote-notes-fallback', JSON.stringify({
    version: 2,
    notes: [
      note('note-a', 'Alpha', 'disk', { updatedAt: T1 }),
      note('note-old', 'Old', 'deleted outside the app', { updatedAt: T0 }),
      note('note-same', 'Same', 'as old as the newest disk note', { updatedAt: T1 }),
      note('note-new', 'New', 'written after the last disk save', { updatedAt: T2 })
    ]
  }));

  const notes = await storage.loadNotesFromDisk();
  assert.deepEqual(notes.map((item) => item.id), ['note-new', 'note-a']);
});

test('a note under a legacy junk folder moves to the vault root on the next save', async () => {
  const storage = await freshStorage();
  const junkOnDisk = 'vault/notes/table+block{{-rows-[[-Cost ';
  const asset = `${junkOnDisk}/Budget.assets/1-a.png`;
  const content = `# Budget\n${formatBlockToken('image', JSON.stringify({ src: 'x', relativePath: asset }))}`;
  putFile(`${junkOnDisk}/Budget.md`, encodeNoteFile(note('note-j', 'Budget', content, { manuallyRenamed: true }), 'table+block{{"rows":[["Cost '));
  putFile(asset, 'png');

  const notes = await storage.loadNotesFromDisk();
  assert.equal(notes[0].folder, '');
  await storage.saveNotesToDisk(notes);
  assert.deepEqual(listFake(), ['vault/notes/Budget.md', asset]);
  assert.ok(readFake('vault/notes/Budget.md').includes('"folder":""'));
});

test('a failing exists() check takes a suffixed name once instead of risking an overwrite', async (t) => {
  const storage = await freshStorage();
  quietConsole(t);
  putFile('vault/notes/Ideas.md', "maybe someone else's note");
  fake.hooks.exists = () => {
    throw new Error('IPC failed');
  };

  await storage.saveNotesToDisk([note('note-1700000000123', 'Ideas', 'Ideas\nmine')]);
  assert.equal(readFake('vault/notes/Ideas.md'), "maybe someone else's note");
  assert.ok(readFake('vault/notes/Ideas (000123).md').endsWith('Ideas\nmine'));
  assert.equal(fake.calls.filter((call) => call.op === 'exists').length, 1);
});

test('a cleanup removal that fails is retried by the next pass', async (t) => {
  const storage = await freshStorage();
  quietConsole(t);
  seed(note('note-a', 'Alpha', 'body'));
  putFile('vault/notes/Alpha.assets/1-unused.png', 'png');
  const notes = await storage.loadNotesFromDisk();

  fake.hooks.remove = (path) => {
    if (path.endsWith('1-unused.png')) throw new Error('file in use');
  };
  await storage.saveNotesToDisk(notes);
  assert.deepEqual(listFake(), ['vault/notes/Alpha.assets/1-unused.png', 'vault/notes/Alpha.md']);

  delete fake.hooks.remove;
  await storage.saveNotesToDisk(notes); // nothing changed, but the failed removal is retried
  assert.deepEqual(listFake(), ['vault/notes/Alpha.md']);
});

test('a folder that cannot be listed during cleanup blocks asset deletion until it can', async (t) => {
  const storage = await freshStorage();
  quietConsole(t);
  seed(note('note-a', 'Alpha', 'body'));
  putFile('vault/notes/Alpha.assets/1-unused.png', 'png');
  putFile('vault/notes/Locked/readme.txt', 'not a note');
  const notes = await storage.loadNotesFromDisk();

  fake.hooks.readDir = (path) => {
    if (path === 'vault/notes/Locked') throw new Error('access denied');
  };
  await storage.saveNotesToDisk(notes);
  assert.ok(listFake().includes('vault/notes/Alpha.assets/1-unused.png'));

  delete fake.hooks.readDir;
  await storage.saveNotesToDisk(notes);
  assert.deepEqual(listFake(), ['vault/notes/Alpha.md', 'vault/notes/Locked/readme.txt']);
});

test('a notes folder that cannot be listed at load is never written to or cleaned that session', async (t) => {
  const storage = await freshStorage();
  quietConsole(t);
  seed(note('note-a', 'Alpha', 'disk version'));
  memoryStorage.set('quicknote-notes-fallback', JSON.stringify({ version: 2, notes: [note('note-a', 'Alpha', 'local copy')] }));
  fake.hooks.readDir = (path) => {
    if (path === 'vault/notes') throw new Error('access denied');
  };

  const notes = await storage.loadNotesFromDisk();
  assert.deepEqual(notes.map((item) => item.content), ['local copy']);
  assert.equal(storage.areVaultWritesDisabled(), true);

  delete fake.hooks.readDir;
  fake.calls.length = 0;
  await storage.saveNotesToDisk([{ ...notes[0], content: 'edited', updatedAt: T1 }, note('note-b', 'Beta', 'new')]);
  await storage.flushNotes();
  assert.deepEqual(fake.calls, []);
  assert.deepEqual(listFake(), ['vault/notes/Alpha.md']);
  assert.deepEqual(fallbackNotes().map((item) => item.content), ['edited', 'new']);
});

// ---- the folder the editor loads local files from ------------------------------

test('the notes folder is known once notes load, and a copied asset is inside it', async () => {
  const storage = await freshStorage();
  assert.equal(storage.getVaultNotesDir(), null);
  await storage.loadNotesFromDisk();
  assert.equal(storage.getVaultNotesDir(), 'C:\\QuickNoteTest\\vault\\notes');

  const bytes = new TextEncoder().encode('png');
  const file = { name: 'cat.png', type: 'image/png', size: bytes.length, arrayBuffer: async () => bytes.buffer };
  const asset = await storage.copyAssetToNoteFolder(note('note-a', 'Alpha', ''), file);
  assert.equal(isVaultFile(asset.src, storage.getVaultNotesDir()), true, asset.src);
  assert.deepEqual(resolveMediaSrc(asset.src, storage.getVaultNotesDir()), { path: asset.src });
});