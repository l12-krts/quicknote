// The open note's copy and drag handles, at its top-left corner. Out of sight
// until the pointer comes near (ui/proximity.js) or one has keyboard focus.
//
// Copy puts the whole note on the clipboard as Markdown, or with Shift as
// rich text (HTML, and readable plain text for apps that take only text).
// Drag carries it the other way round: rich text, or with Shift held as the
// drag starts, Markdown. Into another note either way it drops as Markdown
// (editor/interactions.js). While it's carried the note's page lifts into a
// card (`is-lifted` on the note view, styled in app.css).
import React, { useEffect, useRef, useState } from 'react';
import { writeClipboard } from '../lib/clipboard.js';
import { NOTE_DRAG_TYPE, noteMarkdown, noteTransfer } from '../lib/noteExport.js';
import { plainText } from '../lib/search.js';
import { setNoteDragSource } from '../editor/interactions.js';
import { useProximity } from './proximity.js';
import { IconCheck, IconCopyNote, IconDragNote, IconWarning } from './icons.js';

const FORMAT_LABEL = { markdown: 'Markdown', rich: 'Rich text' };
const COPIED_MS = 1600;

// The picture under the pointer while the note is dragged: a small card
// with its title and first lines. It has to be in the document, shown, when
// the drag starts (WebKit draws it from the page), so it sits under the
// pointer, where the drag image covers it, until the next task.
function dragImage(title, content, format, event) {
  const card = document.createElement('div');
  card.className = 'note-drag-image';
  const head = document.createElement('div');
  head.className = 'note-drag-image-head';
  const name = document.createElement('span');
  name.className = 'note-drag-image-title';
  name.textContent = title || 'Untitled';
  const tag = document.createElement('span');
  tag.className = 'note-drag-image-tag';
  tag.textContent = FORMAT_LABEL[format];
  head.append(name, tag);
  const body = document.createElement('div');
  body.className = 'note-drag-image-body';
  body.textContent = plainText(content.slice(0, 600)).replace(/\s+/g, ' ').trim().slice(0, 180) || 'Empty note';
  card.append(head, body);
  card.style.left = `${event.clientX - 18}px`;
  card.style.top = `${event.clientY - 18}px`;
  document.body.append(card);
  setTimeout(() => card.remove(), 0);
  return card;
}

export default function NoteHandles({ title, getContent, getView, rootRef }) {
  const ref = useRef(null);
  const timer = useRef(0);
  // The last copy ('markdown', 'rich' or 'error'), and whether it's still
  // being confirmed (its words stay while they fade).
  const [copied, setCopied] = useState({ result: null, shown: false });
  const [carried, setCarried] = useState('rich'); // the format being dragged
  useProximity(ref, 56);
  useEffect(() => () => clearTimeout(timer.current), []);

  const copy = async (event) => {
    const format = event.shiftKey ? 'rich' : 'markdown';
    const ok = await writeClipboard(noteTransfer(title, getContent(), format));
    clearTimeout(timer.current);
    setCopied({ result: ok ? format : 'error', shown: true });
    timer.current = setTimeout(() => setCopied((last) => ({ ...last, shown: false })), COPIED_MS);
  };

  const lift = (on) => {
    const root = rootRef.current;
    if (!root) return;
    if (on) {
      // Lift around the middle of what's in view, not the top of the note.
      const scroll = root.querySelector('.note-scroll');
      if (scroll) root.style.setProperty('--lift-y', `${scroll.scrollTop + scroll.clientHeight / 2}px`);
    }
    root.classList.toggle('is-lifted', on);
  };

  const onDragStart = (event) => {
    const format = event.shiftKey ? 'markdown' : 'rich';
    const content = getContent();
    const transfer = event.dataTransfer;
    transfer.effectAllowed = 'copy';
    for (const [type, value] of Object.entries(noteTransfer(title, content, format))) transfer.setData(type, value);
    transfer.setData(NOTE_DRAG_TYPE, noteMarkdown(title, content));
    transfer.setDragImage(dragImage(title, content, format, event), 18, 18);
    setNoteDragSource(getView());
    setCarried(format);
    lift(true);
  };

  const onDragEnd = () => {
    setNoteDragSource(null);
    lift(false);
  };

  const { result, shown } = copied;
  const feedback = result === 'error' ? 'Couldn’t copy' : result ? `Copied as ${FORMAT_LABEL[result].replace('Rich', 'rich')}` : '';
  return (
    <>
      <div className="note-lift" aria-hidden="true">
        <span className="note-lift-tag">
          <IconDragNote /> Drop anywhere · {FORMAT_LABEL[carried]}
        </span>
      </div>
      <div className="note-handles" ref={ref}>
        <button
          type="button"
          className={`icon-button is-small note-handle${shown ? ` is-${result === 'error' ? 'error' : 'done'}` : ''}`}
          aria-label="Copy note as Markdown (Shift: rich text)"
          data-tip="Copy as Markdown · Shift: rich text"
          data-tip-side="bottom"
          onClick={copy}
        >
          <span className="note-handle-icon" data-shown={!shown}>
            <IconCopyNote />
          </span>
          <span className="note-handle-icon" data-shown={shown}>
            {result === 'error' ? <IconWarning /> : <IconCheck />}
          </span>
        </button>
        <div
          className="icon-button is-small note-handle is-drag"
          draggable="true"
          aria-label="Drag note out as rich text (Shift: Markdown)"
          role="img"
          data-tip="Drag out as rich text · Shift: Markdown"
          data-tip-side="bottom"
          onDragStart={onDragStart}
          onDragEnd={onDragEnd}
        >
          <IconDragNote />
        </div>
        <span className={`note-handles-status${shown ? ' is-shown' : ''}`} role="status" aria-live="polite">
          {feedback}
        </span>
      </div>
    </>
  );
}
