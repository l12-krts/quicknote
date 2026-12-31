// The phone's lists: notes (all of them, or folder by folder), search, and
// the tasks in them. PhoneWorkspace.jsx has the state and the actions.
import React, { memo, useDeferredValue, useMemo, useState } from 'react';
import { baseName, noteTimestamp } from '../lib/noteFile.js';
import { plainText, searchNotes } from '../lib/search.js';
import { taskLabel, tasksIn } from '../lib/tasks.js';
import { HighlightIndices, HighlightRanges } from '../ui/Highlight.jsx';
import { IconCheck, IconChevronRight, IconFolder, IconPin } from '../ui/icons.js';

const PAGE = 150; // rows shown at once, and added by "Show more"

const snippets = new WeakMap(); // notes are immutable: read once each
function snippetOf(note) {
  if (!snippets.has(note)) snippets.set(note, plainText(note.content.slice(0, 1200)).replace(/\s+/g, ' ').trim().slice(0, 140));
  return snippets.get(note);
}
const taskLists = new WeakMap();
function tasksOf(note) {
  if (!taskLists.has(note)) taskLists.set(note, tasksIn(note.content));
  return taskLists.get(note);
}

// Today as a time, this year without the year.
function shortDate(time) {
  if (!time) return '';
  const date = new Date(time);
  const now = new Date();
  if (date.toDateString() === now.toDateString()) return date.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
  return date.toLocaleDateString(undefined, { month: 'short', day: 'numeric', ...(date.getFullYear() === now.getFullYear() ? {} : { year: 'numeric' }) });
}

const NoteRow = memo(function NoteRow({ note, showFolder, titleIndices, snippet, onOpen, onMenu }) {
  return (
    <button type="button" className="phone-row is-note" onClick={() => onOpen(note.id)} onContextMenu={(event) => onMenu(event, note)}>
      <span className="phone-row-text">
        <span className="phone-row-title">
          {note.pinned && <IconPin className="phone-row-pin" aria-label="Pinned" />}
          <span>{titleIndices ? <HighlightIndices text={note.title} indices={titleIndices} /> : note.title}</span>
        </span>
        <span className="phone-row-snippet">
          {snippet ? <HighlightRanges text={snippet.text} ranges={snippet.ranges} /> : snippetOf(note) || 'Empty note'}
        </span>
        <span className="phone-row-meta">
          {shortDate(noteTimestamp(note))}
          {showFolder && note.folder ? ` · ${note.folder}` : ''}
        </span>
      </span>
    </button>
  );
});

function FolderRow({ folder, count, onOpen, onMenu }) {
  return (
    <button type="button" className="phone-row" onClick={() => onOpen(folder)} onContextMenu={(event) => onMenu(event, folder)}>
      <IconFolder className="phone-row-icon" aria-hidden="true" />
      <span className="phone-row-title"><span>{baseName(folder)}</span></span>
      <span className="phone-row-count">{count}</span>
      <IconChevronRight className="phone-row-more" aria-hidden="true" />
    </button>
  );
}

function NoteRows({ notes, ...props }) {
  const [limit, setLimit] = useState(PAGE);
  return (
    <>
      {notes.slice(0, limit).map((note) => <NoteRow key={note.id} note={note} {...props} />)}
      {notes.length > limit && <button type="button" className="phone-more" onClick={() => setLimit(limit + PAGE)}>Show more</button>}
    </>
  );
}

export function RecentNotes({ store, onOpen, onMenu }) {
  const notes = store.list.filter((note) => !note.scratch);
  const pinned = notes.filter((note) => note.pinned);
  const others = notes.filter((note) => !note.pinned);
  if (!notes.length) return <Empty title="No notes yet" text="Tap + to write the first one." />;
  return (
    <>
      {pinned.length > 0 && <h2 className="phone-heading">Pinned</h2>}
      <NoteRows notes={pinned} showFolder onOpen={onOpen} onMenu={onMenu} />
      {pinned.length > 0 && others.length > 0 && <h2 className="phone-heading">Notes</h2>}
      <NoteRows notes={others} showFolder onOpen={onOpen} onMenu={onMenu} />
    </>
  );
}

export function FolderNotes({ store, folder, onOpen, onOpenFolder, onMenu, onFolderMenu }) {
  const node = store.tree.get(folder);
  const folders = node?.folders || [];
  const notes = (node?.notes || []).filter((note) => !note.scratch).sort((a, b) => b.pinned - a.pinned);
  if (!folders.length && !notes.length) return <Empty title="Nothing here yet" text="Tap + to write a note in this folder." />;
  return (
    <>
      {folders.map((item) => <FolderRow key={item.path} folder={item.path} count={store.notesIn(item.path).length} onOpen={onOpenFolder} onMenu={onFolderMenu} />)}
      <NoteRows notes={notes} onOpen={onOpen} onMenu={onMenu} />
    </>
  );
}

export function SearchResults({ store, query, onOpen, onMenu }) {
  const wanted = useDeferredValue(query);
  const results = useMemo(() => searchNotes(store.list, wanted, { limit: 60 }), [store.list, wanted]);
  if (!results.length) return <Empty title="No results" text="Try other words, or fewer of them." />;
  return results.map(({ note, titleIndices, snippet }) => (
    <NoteRow key={note.id} note={note} showFolder titleIndices={titleIndices} snippet={snippet} onOpen={onOpen} onMenu={onMenu} />
  ));
}

export function Tasks({ store, onOpen, onTick, onAdd }) {
  const [text, setText] = useState('');
  // Ticked here just now: they stay, to be unticked, until the list is left.
  const [ticked, setTicked] = useState(() => new Set());
  const keyOf = (note, task) => `${note.id}\n${task.text}`;
  const groups = store.list
    .filter((note) => !note.scratch)
    .map((note) => ({ note, tasks: tasksOf(note).filter((task) => !task.done || ticked.has(keyOf(note, task))) }))
    .filter((group) => group.tasks.length);
  const add = async (event) => {
    event.preventDefault();
    const line = text.trim();
    if (!line) return;
    setText('');
    if (!(await onAdd(line))) setText(line);
  };
  return (
    <>
      <form className="phone-add" onSubmit={add}>
        <input className="input" value={text} placeholder="Add a task to today’s note" aria-label="New task" enterKeyHint="done" onChange={(event) => setText(event.target.value)} />
        <button type="submit" className="button button-primary" disabled={!text.trim()}>Add</button>
      </form>
      {!groups.length && <Empty title="Nothing to do" text="Tasks in your notes (lines that start with - [ ]) are listed here." />}
      {groups.map(({ note, tasks }) => (
        <section key={note.id} className="phone-tasks">
          <button type="button" className="phone-tasks-note" onClick={() => onOpen(note.id)}>
            <span>{note.title}</span> <IconChevronRight aria-hidden="true" />
          </button>
          <ul>
            {tasks.map((task) => (
              <li key={`${task.line}:${task.text}`} style={task.depth ? { paddingLeft: `${Math.min(task.depth, 4) * 20}px` } : undefined}>
                <button
                  type="button"
                  role="checkbox"
                  aria-checked={task.done}
                  className="phone-task"
                  onClick={() => {
                    if (!task.done) setTicked((current) => new Set([...current, keyOf(note, task)]));
                    onTick(note.id, task, !task.done);
                  }}
                >
                  <span className="phone-task-box" aria-hidden="true">{task.done && <IconCheck />}</span>
                  <span className="phone-task-label">{taskLabel(task.text)}</span>
                </button>
              </li>
            ))}
          </ul>
        </section>
      ))}
    </>
  );
}

export function Empty({ title, text, children }) {
  return (
    <div className="phone-empty">
      <p className="phone-empty-title">{title}</p>
      <p>{text}</p>
      {children}
    </div>
  );
}
