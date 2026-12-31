// What a backup says about the notes there are now. Pure.
import { noteLocation, parseNoteFile } from './noteFile.js';

// `saved`: the files in a backup, [{ path, text }]. Each with its title,
// folder and content, and its `state`: 'same', 'changed' or 'gone' (its note
// isn't in the vault). A note moved or renamed since is still that note.
export function compareBackup(store, saved) {
  return saved.map(({ path, text }) => {
    const { meta, content } = parseNoteFile(text);
    const note = store.backedUp(path, meta);
    const state = !note ? 'gone' : note.content === content ? 'same' : 'changed';
    return { path, text, meta, content, state, ...(note ? { title: note.title, folder: note.folder } : noteLocation(path)) };
  }).sort((a, b) => a.path.localeCompare(b.path));
}
