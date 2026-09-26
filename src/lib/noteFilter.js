// Pure note filtering for the menu's `/` filter input. No Tauri or DOM
// imports, so Node can test it.
import { notePreviewText } from './noteText.js';

// How much of a note's preview text (its content after the title line) the
// filter searches: well past the menu's 90-character cutoff, but bounded, so a
// keystroke in the filter never scans whole long notes.
export const SEARCH_PREVIEW_CHARS = 400;

// Per note object: notes are replaced on every edit, never mutated, so each
// note's search text is built once.
const searchTextByNote = new WeakMap();

function buildSearchText(note) {
  const path = note?.folder ? `${note.folder}/${note.title || ''}` : String(note?.title || '');
  const preview = notePreviewText(note?.content, SEARCH_PREVIEW_CHARS);
  return `${path}\n${preview}`.toLowerCase();
}

function noteSearchText(note) {
  if (!note || typeof note !== 'object') return buildSearchText(note);
  if (!searchTextByNote.has(note)) searchTextByNote.set(note, buildSearchText(note));
  return searchTextByNote.get(note);
}

// Case-insensitive substring match against `folder/title` or the start of the
// note's preview text (its content with block tokens/markup stripped, first
// SEARCH_PREVIEW_CHARS characters). Returns `notes` unchanged when the query
// is blank.
export function filterNotes(notes, query) {
  const needle = String(query || '').trim().toLowerCase();
  if (!needle) return notes;
  return notes.filter((note) => noteSearchText(note).includes(needle));
}
