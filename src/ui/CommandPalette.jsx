// The command palette: find a note (by title or text, with a preview), run a
// command, insert a block, or go one level down into a page (Switch vault ›,
// Move note ›, Theme ›…) — Backspace on an empty field goes back up. It opens
// and closes instantly: it's used too often to animate.
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Command } from 'cmdk';
import { fuzzyMatch, isWordAnchored, plainText } from '../lib/search.js';
import Keys from './Keys.jsx';
import { HighlightIndices, HighlightRanges } from './Highlight.jsx';
import { IconChevronRight, IconNote } from './icons.js';

// The footer's key hints show until the palette has been used once.
const USED_KEY = 'quicknote:palette-used';
const paletteUsed = () => {
  try {
    return localStorage.getItem(USED_KEY) === '1';
  } catch {
    return false;
  }
};
const markPaletteUsed = () => {
  try {
    localStorage.setItem(USED_KEY, '1');
  } catch {
    // No storage: the hints keep showing.
  }
};

// Items matching `query` (label, then keywords), best first. A label matches
// as a substring or by letters that each continue a run or start a word.
export function filterItems(items, query, limit = Infinity) {
  const q = query.trim();
  if (!q) return items.slice(0, limit);
  const scored = [];
  for (const item of items) {
    const match = fuzzyMatch(q, item.label);
    const label = match && isWordAnchored(item.label, match.indices) ? match : null;
    // Keywords count only as whole-word prefixes ("tab" finds Table via
    // "table"), not as scattered letters.
    const words = q.toLowerCase().split(/\s+/);
    const keywordHit = !label && item.keywords
      && words.every((word) => String(item.keywords).toLowerCase().split(/\s+/).some((key) => key.startsWith(word)));
    if (!label && !keywordHit) continue;
    scored.push({ ...item, indices: label?.indices, score: label ? label.score + 10 : 5 });
  }
  scored.sort((a, b) => b.score - a.score);
  return scored.slice(0, limit);
}

function Preview({ item }) {
  const note = item?.note;
  const text = useMemo(() => (note ? plainText(note.content).trim().slice(0, 900) : ''), [note]);
  if (!note) {
    return (
      <div className="palette-preview is-empty">
        <IconNote aria-hidden="true" />
        <span>Notes you select show here</span>
      </div>
    );
  }
  return (
    <div className="palette-preview">
      <div className="palette-preview-folder">{note.folder || 'Vault root'}</div>
      <div className="palette-preview-title">{note.title}</div>
      {item.snippet ? (
        <p className="palette-preview-snippet"><HighlightRanges text={item.snippet.text} ranges={item.snippet.ranges} /></p>
      ) : null}
      <div className="palette-preview-text">{text || <span className="muted">Empty note</span>}</div>
    </div>
  );
}

export default function CommandPalette({ initialPages, initialQuery = '', buildGroups, onClose, vimKeys }) {
  const [pages, setPages] = useState(initialPages || []);
  const [query, setQuery] = useState(initialQuery);
  const [selected, setSelected] = useState('');
  const [showHints] = useState(() => !paletteUsed());
  const inputRef = useRef(null);
  const listRef = useRef(null);
  const page = pages[pages.length - 1] || null;

  const groups = useMemo(() => buildGroups(page, query), [page, query, buildGroups]);
  const flat = useMemo(() => groups.flatMap((group) => group.items), [groups]);
  const byValue = useMemo(() => new Map(flat.map((item) => [item.id, item])), [flat]);
  const showPreview = !page || page.preview;
  const current = byValue.get(selected) || null;

  useEffect(() => {
    inputRef.current?.focus();
  }, [page]);

  // The first item is selected whenever the list changes under the query.
  useEffect(() => {
    setSelected(flat[0]?.id || '');
    if (listRef.current) listRef.current.scrollTop = 0;
  }, [groups]);

  const choose = (item) => {
    if (!item || item.disabled) return;
    if (showHints) markPaletteUsed();
    if (item.page) {
      setPages((stack) => [...stack, item.page]);
      setQuery('');
      return;
    }
    if (!item.keepOpen) onClose();
    item.run?.();
  };

  const onKeyDown = (event) => {
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      onClose();
    } else if (event.key === 'Backspace' && !query && pages.length) {
      event.preventDefault();
      setPages((stack) => stack.slice(0, -1));
    } else if (event.key === 'Tab' && current?.page) {
      event.preventDefault();
      choose(current);
    }
  };

  return (
    <div className="palette-backdrop" onPointerDown={(event) => event.target === event.currentTarget && onClose()}>
      <Command
        className={`palette${showPreview ? ' has-preview' : ''}`}
        label="Command palette"
        shouldFilter={false}
        loop
        vimBindings={vimKeys}
        value={selected}
        onValueChange={setSelected}
        onKeyDown={onKeyDown}
      >
        <div className="palette-head">
          {pages.map((item, index) => (
            <button
              key={`${item.id}-${index}`}
              type="button"
              className="palette-crumb"
              onClick={() => {
                setPages((stack) => stack.slice(0, index + 1 === pages.length ? index : index + 1));
                setQuery('');
              }}
            >
              {item.title}
            </button>
          ))}
          <Command.Input
            ref={inputRef}
            className="palette-input"
            value={query}
            onValueChange={setQuery}
            placeholder={page?.placeholder || 'Search notes, or type > for commands'}
          />
        </div>
        <div className="palette-body">
          <Command.List ref={listRef} className="palette-list">
            <Command.Empty className="palette-empty">{page?.empty || 'No results'}</Command.Empty>
            {groups.map((group) => (
              group.items.length ? (
                <Command.Group key={group.heading || 'items'} heading={group.heading} className="palette-group">
                  {group.items.map((item) => {
                    const Icon = item.icon;
                    return (
                      <Command.Item
                        key={item.id}
                        value={item.id}
                        disabled={item.disabled}
                        className={`palette-item${item.danger ? ' is-danger' : ''}${item.checked ? ' is-checked' : ''}`}
                        onSelect={() => choose(item)}
                      >
                        <span className="palette-item-icon">
                          {item.swatch ? <span className="palette-swatch" style={{ background: item.swatch }} /> : Icon ? <Icon /> : null}
                        </span>
                        <span className="palette-item-label">
                          {item.indices ? <HighlightIndices text={item.label} indices={item.indices} /> : item.label}
                        </span>
                        {item.detail && <span className="palette-item-detail">{item.detail}</span>}
                        {item.checked && <span className="palette-item-check" aria-label="Current" />}
                        <Keys spec={item.shortcut} />
                        {item.page && <IconChevronRight className="palette-item-more" aria-hidden="true" />}
                      </Command.Item>
                    );
                  })}
                </Command.Group>
              ) : null
            ))}
          </Command.List>
          {showPreview && <Preview item={current} />}
        </div>
        {showHints && (
          <div className="palette-footer">
            <span><kbd>↑</kbd><kbd>↓</kbd> move</span>
            <span><kbd>↵</kbd> {current?.page ? 'open' : current?.note ? 'open note' : 'run'}</span>
            {pages.length > 0 && <span><kbd>⌫</kbd> back</span>}
            <span><kbd>Esc</kbd> close</span>
          </div>
        )}
      </Command>
    </div>
  );
}
