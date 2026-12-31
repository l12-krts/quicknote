// One note: its title (renaming it renames the file), the editor, the notes
// that link here, a quiet status line (save state, word count), and the
// handles that copy or drag the whole note out (NoteHandles.jsx).
import React, { forwardRef, useCallback, useDeferredValue, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import Editor from '../editor/Editor.jsx';
import NoteHandles from './NoteHandles.jsx';
import { countWords, plainText } from '../lib/search.js';
import { styleNotePage } from '../lib/settings.js';
import { extractLinks } from '../lib/wikiLinks.js';
import { IconChevronRight, IconScratch } from './icons.js';

function TitleField({ note, onRename, onFocusEditor, titleRef }) {
  const [value, setValue] = useState(note.title);
  const editing = useRef(false);
  // The title the field was given: only another one was written here. The note
  // may get a new one from elsewhere while the caret is in the field.
  const given = useRef(note.title);

  useEffect(() => {
    if (editing.current) return;
    given.current = note.title;
    setValue(note.title);
  }, [note.title, note.id]);

  useLayoutEffect(() => {
    const el = titleRef.current;
    if (!el) return;
    el.style.height = '0px';
    el.style.height = `${el.scrollHeight}px`;
  }, [value]);

  const inFlight = useRef(null);
  const commit = async () => {
    editing.current = false;
    const clean = value.replace(/\s+/g, ' ').trim();
    if (inFlight.current === clean) return;
    if (!clean || clean === note.title || clean === given.current) {
      given.current = note.title;
      setValue(note.title);
      return;
    }
    given.current = clean;
    inFlight.current = clean;
    const ok = await onRename(clean);
    inFlight.current = null;
    if (!ok) {
      given.current = note.title;
      setValue(note.title);
    }
  };

  // Another note opens while the caret is still here (by a shortcut): the
  // field goes without being left.
  const latest = useRef(null);
  latest.current = { value, note, onRename };
  useEffect(() => () => {
    const { value: written, note: left, onRename: rename } = latest.current;
    const clean = written.replace(/\s+/g, ' ').trim();
    if (editing.current && clean && clean !== given.current && clean !== left.title) rename(clean);
  }, []);

  return (
    <textarea
      ref={titleRef}
      className="note-title"
      rows={1}
      value={value}
      placeholder="Untitled"
      spellCheck={false}
      aria-label="Note title"
      onFocus={() => {
        editing.current = true;
      }}
      onChange={(event) => setValue(event.target.value.replace(/[\r\n]+/g, ''))}
      onBlur={commit}
      onKeyDown={(event) => {
        const el = event.currentTarget;
        // Keys that pick a character (Japanese, Chinese…) aren't for the title.
        if (event.nativeEvent.isComposing) return;
        if (event.key === 'Enter') {
          event.preventDefault();
          commit();
          onFocusEditor('start');
        } else if (event.key === 'Escape') {
          event.preventDefault();
          event.stopPropagation();
          editing.current = false;
          given.current = note.title;
          setValue(note.title);
          requestAnimationFrame(() => onFocusEditor());
        } else if ((event.key === 'ArrowDown' && el.selectionStart === el.value.length) || (event.key === 'ArrowRight' && el.selectionStart === el.value.length && el.selectionEnd === el.value.length)) {
          event.preventDefault();
          commit();
          onFocusEditor('start');
        }
      }}
    />
  );
}

function backlinkContext(source, target) {
  for (const link of extractLinks(source.content)) {
    if (!target(link.ref)) continue;
    const start = source.content.lastIndexOf('\n', link.from - 1) + 1;
    let end = source.content.indexOf('\n', link.to);
    if (end === -1) end = source.content.length;
    const text = plainText(source.content.slice(start, end)).trim();
    return text.length > 180 ? `${text.slice(0, 180)}…` : text;
  }
  return '';
}

function Backlinks({ note, store, onOpen }) {
  const [open, setOpen] = useState(true);
  const links = store.backlinks(note.id);
  if (!links.length || note.scratch) return null;
  const isTarget = (target) => store.resolve(target)?.id === note.id;
  return (
    <section className={`backlinks${open ? ' is-open' : ''}`}>
      <button type="button" className="backlinks-toggle" onClick={() => setOpen(!open)} aria-expanded={open}>
        <IconChevronRight className="backlinks-chevron" aria-hidden="true" />
        {links.length} linked {links.length === 1 ? 'mention' : 'mentions'}
      </button>
      <div className="backlinks-body">
        <ul className="backlinks-list">
          {links.map((source) => (
            <li key={source.id}>
              <button type="button" className="backlink" onClick={() => onOpen(source.id)}>
                <span className="backlink-title">{source.title}</span>
                <span className="backlink-context">{backlinkContext(source, isTarget)}</span>
              </button>
            </li>
          ))}
        </ul>
      </div>
    </section>
  );
}

// Follows the saves on its own: a save changes nothing else on screen.
export function SaveState({ store, scratch = false, onKeep }) {
  const saveState = useSyncExternalStore(useCallback((listener) => store.subscribe(listener), [store]), () => store.saveState);
  if (scratch) {
    return (
      <span className="status-item">
        <IconScratch aria-hidden="true" /> Scratchpad · not saved
        <button type="button" className="status-link" onClick={onKeep}>Keep as note</button>
      </span>
    );
  }
  if (saveState.error) return <span className="status-item is-error">Couldn’t save · retrying</span>;
  if (saveState.pending) return <span className="status-item">Saving…</span>;
  return <span className="status-item is-quiet">Saved</span>;
}

// `parts`: which of them show ({ title, status, mentions, handles }, each on
// unless it's false).
const ALL_PARTS = {};

const NoteView = forwardRef(function NoteView({ note, store, settings, context, parts = ALL_PARTS, onDocChange, onRename, onOpen, onKeepScratch }, ref) {
  const editorRef = useRef(null);
  const titleRef = useRef(null);
  const scrollRef = useRef(null);
  const rootRef = useRef(null);
  const pageRef = useRef(null);
  useLayoutEffect(() => styleNotePage(pageRef.current), []);
  const deferred = useDeferredValue(note.content);
  const counts = useMemo(() => countWords(deferred), [deferred]);

  useImperativeHandle(ref, () => ({
    focusEditor(where) {
      editorRef.current?.focus(where);
    },
    focusTitle(select = false) {
      const el = titleRef.current;
      if (!el) return false;
      el.focus();
      if (select) el.select();
      else el.setSelectionRange(el.value.length, el.value.length);
      return true;
    },
    get editor() {
      return editorRef.current;
    },
    forget(id) {
      editorRef.current?.forget(id);
    }
  }));

  return (
    <div className="note-view" ref={rootRef}>
      <div className="note-scroll" ref={scrollRef}>
        <article className="note-column" ref={pageRef}>
          {parts.title === false ? null : note.scratch ? (
            <div className="note-title is-static">{note.title}</div>
          ) : (
            <TitleField key={note.id} note={note} onRename={onRename} titleRef={titleRef} onFocusEditor={(where) => editorRef.current?.focus(where)} />
          )}
          <Editor ref={editorRef} note={note} settings={settings} context={context} onDocChange={onDocChange} />
          {parts.mentions !== false && <Backlinks note={note} store={store} onOpen={onOpen} />}
        </article>
      </div>
      {parts.handles !== false && (
        <NoteHandles
          // A scratch note's name isn't a title.
          title={note.scratch ? '' : note.title}
          // The editor's text is ahead of the store's by up to a beat.
          getContent={() => editorRef.current?.view?.state.doc.toString() ?? note.content}
          getView={() => editorRef.current?.view ?? null}
          rootRef={rootRef}
        />
      )}
      {/* A scratchpad can only be kept from here. */}
      {(parts.status !== false || note.scratch) && (
        <footer className="status-bar">
          <SaveState store={store} scratch={note.scratch} onKeep={onKeepScratch} />
          <span className="status-spacer" />
          <span className="status-item is-quiet">
            {counts.words.toLocaleString()} {counts.words === 1 ? 'word' : 'words'} · {counts.chars.toLocaleString()} characters
          </span>
        </footer>
      )}
    </div>
  );
});

export default NoteView;
