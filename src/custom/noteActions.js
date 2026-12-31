// What pieces do to notes: capture boxes, inputs and ticked tasks. The same
// in the main window and in a window of its own (CanvasWindow.jsx).
import { appendLine, setTaskDone } from '../lib/tasks.js';
import { isoDay } from '../lib/dates.js';
import { notePathFor } from '../lib/noteFile.js';

// The day's own note, `Journal/2026-12-31` (Settings → Editor has the folder).
export const dailyPath = (settings, day = isoDay(new Date())) => notePathFor(settings.dailyFolder, day);

export async function dailyNote(store, settings, day = isoDay(new Date())) {
  return store.byPath(dailyPath(settings, day)) || store.createNote({ folder: settings.dailyFolder, title: day });
}

// Text to the end of a note (`target`: 'daily', or 'note' with its id), or as
// a new one in `folder`. Answers the note, null when it's gone.
export async function captureText(store, settings, { target, note: id, as, text, folder = '' }) {
  const lines = text.split('\n').map((line) => line.trimEnd());
  if (target === 'new') {
    const title = lines[0].replace(/[\\/:*?"<>|#[\]]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80) || 'Untitled';
    return store.createNote({ folder: settings.newNoteLocation === 'root' ? '' : folder, title, content: lines.slice(1).join('\n').trim() });
  }
  const note = target === 'note' ? store.get(id) : await dailyNote(store, settings);
  if (!note) return null;
  const mark = { task: '- [ ] ', item: '- ' }[as] || '';
  const added = lines.filter((line) => !mark || line.trim()).map((line) => mark + (mark ? line.trim() : line)).join('\n');
  store.updateContent(note.id, appendLine(store.get(note.id).content, added));
  return note;
}

// False when the task isn't there (that way) anymore.
export function tickTask(store, id, task, done) {
  const note = store.get(id);
  const content = note && setTaskDone(note.content, task, done);
  if (content == null) return false;
  store.updateContent(id, content);
  return true;
}
