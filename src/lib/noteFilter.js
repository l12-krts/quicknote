// Pure note filtering for the menu's `/` filter input. No Tauri or DOM
// imports, so Node can test it.
import { notePreviewText } from './noteText.js';

function noteSearchText(note) {
  const path = note?.folder ? `${note.folder}/${note.title || ''}` : String(note?.title || '');
  // Untruncated preview so a substring match isn't limited by the menu's
  // 90-character display cutoff.
  const preview = notePreviewText(note?.content, Infinity);
  return `${path}\n${preview}`.toLowerCase();
}

// Case-insensitive substring match against `folder/title` or the note's
// preview text (its content with block tokens/markup stripped). Returns
// `notes` unchanged when the query is blank.
export function filterNotes(notes, query) {
  const needle = String(query || '').trim().toLowerCase();
  if (!needle) return notes;
  return notes.filter((note) => noteSearchText(note).includes(needle));
}
