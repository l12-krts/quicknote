// Scratch notes (`quicknote --scratchpad`) and which notes a save pass writes.
// A scratch note lives only in memory: it is never written to the vault until
// the `keep` command turns it into a regular note. Pure helpers, no Tauri or DOM
// imports, so Node can test them.
import { deriveNoteTitle } from './noteText.js';

export const SCRATCH_TITLE = 'Scratchpad';

const UNTITLED = 'Untitled Note';

function hasContent(note) {
  return String(note?.content || '').replace(/<[^>]*>/g, '').trim().length > 0;
}

// A regular note is saved once it has content or a title of its own.
export function shouldPersistNote(note) {
  const title = String(note?.title || '').trim();
  const hasCustomTitle = title.length > 0 && title !== UNTITLED;
  return hasCustomTitle || hasContent(note);
}

// Nothing worth keeping when the note is left. A scratch note's title is given,
// not written, so only its content counts.
export function isBlankNote(note) {
  return note?.scratch ? !hasContent(note) : !shouldPersistNote(note);
}

// `manuallyRenamed` so typing doesn't retitle it.
export function createScratchNote(now = Date.now()) {
  const stamp = new Date(now).toISOString();
  return {
    id: `scratch-${now}`,
    title: SCRATCH_TITLE,
    folder: '',
    content: '',
    manuallyRenamed: true,
    scratch: true,
    createdAt: stamp,
    updatedAt: stamp
  };
}

// Where `--scratchpad` requests go. Until init has put the loaded notes in
// place, every request (the relaunch event, or launch_options reporting the
// launch argument or a relaunch) folds into the one note init opens on; after
// that, each relaunch event opens a new scratch note.
export function createScratchRequests() {
  let placed = false;
  let pending = false;
  return {
    // A relaunch event: whether to open a scratch note now.
    request() {
      if (placed) return true;
      pending = true;
      return false;
    },
    // Init placing the notes: whether its fresh note is a scratch note. The
    // same answer if asked again (StrictMode runs init twice).
    place(scratchpad) {
      placed = true;
      return Boolean(scratchpad) || pending;
    }
  };
}

// shouldPersistNote per note object, for splitNotesForSave (every save):
// notes are replaced on each edit, never mutated, so identity is a valid key
// and only an edited note's content is scanned again.
const persistDecisions = new WeakMap();

function cachedShouldPersist(note) {
  if (!note || typeof note !== 'object') return shouldPersistNote(note);
  if (!persistDecisions.has(note)) persistDecisions.set(note, shouldPersistNote(note));
  return persistDecisions.get(note);
}

// What a save pass gets: the regular notes worth saving, and the scratch notes'
// contents, which are never written but whose assets must survive cleanup.
export function splitNotesForSave(notes) {
  const persisted = [];
  const referencedContent = [];
  for (const note of notes || []) {
    if (note?.scratch) {
      referencedContent.push(String(note.content || ''));
    } else if (cachedShouldPersist(note)) {
      persisted.push(note);
    }
  }
  return { notes: persisted, referencedContent };
}

// The list with `scratchNote` in front. The note being left (`activeNoteId`)
// is dropped if it's blank, as leaving it for the menu would.
export function withScratchNote(notes, activeNoteId, scratchNote) {
  const rest = notes.filter((note) => note.id !== activeNoteId || !isBlankNote(note));
  return [scratchNote, ...rest];
}

// `keep`: the scratch note becomes a regular note with a new id. Its title
// follows its content again, unless the user renamed (or moved) it.
export function keepScratchNote(note, now = Date.now()) {
  if (!note?.scratch) return note;
  const { scratch, ...rest } = note;
  const renamed = rest.title !== SCRATCH_TITLE || Boolean(rest.folder);
  return {
    ...rest,
    id: `note-${now}`,
    title: renamed ? rest.title : deriveNoteTitle(rest.content),
    manuallyRenamed: renamed,
    updatedAt: new Date(now).toISOString()
  };
}
