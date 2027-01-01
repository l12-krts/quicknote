// The sidebar: the vault switcher, search (titles and text, with snippets),
// pinned notes and the folder tree. The tree is one keyboard-driven list
// (arrows, or j/k/h/l with vim keys; Enter opens, F2 renames, Delete trashes),
// rows drag onto folders to move them, and every row has a context menu.
import React, { forwardRef, memo, useEffect, useImperativeHandle, useMemo, useRef, useState } from 'react';
import { hosted } from '../lib/backend.js';
import { noteTimestamp, parentPath, pathKey } from '../lib/noteFile.js';
import { searchNotes } from '../lib/search.js';
import { keyLabel, SHORTCUTS } from '../lib/shortcuts.js';
import { showMenu } from './Menu.jsx';
import Keys from './Keys.jsx';
import { HighlightIndices, HighlightRanges } from './Highlight.jsx';
import VaultIcon from './VaultIcon.jsx';
import { vaultMenuItems } from './vaultMenu.js';
import SyncIndicator from './SyncIndicator.jsx';
import {
  IconChevronRight,
  IconChevrons,
  IconClose,
  IconCopy,
  IconExport,
  IconFolder,
  IconGraph,
  IconMove,
  IconNewFolder,
  IconNewNote,
  IconPin,
  IconRename,
  IconSearch,
  IconSettings,
  IconSort,
  IconTrash,
  IconUnpin,
  IconExternal,
  IconScratch,
  IconNewTab,
  IconSplit,
  IconSplitDown
} from './icons.js';

const SORTS = [
  { id: 'modified', label: 'Last edited' },
  { id: 'created', label: 'Date created' },
  { id: 'title', label: 'Name' }
];

const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });

function sortNotes(notes, sort) {
  const list = [...notes];
  if (sort === 'title') list.sort((a, b) => collator.compare(a.title, b.title));
  else if (sort === 'created') list.sort((a, b) => Date.parse(b.createdAt || 0) - Date.parse(a.createdAt || 0) || collator.compare(a.title, b.title));
  else list.sort((a, b) => noteTimestamp(b) - noteTimestamp(a));
  return list;
}

const DRAG_TYPE = 'application/x-quicknote-item';
let dragItem = null; // what is being dragged (dataTransfer can't be read during dragover)
// For the dock: a note dragged out of the tree opens where it's dropped.
export const draggedItem = () => dragItem;

// Ctrl/⌘-click opens a note in a new tab.
const newTabClick = (event) => (event.ctrlKey || event.metaKey ? 'tab' : undefined);

function InlineRename({ value, onDone, className = '' }) {
  const ref = useRef(null);
  const done = useRef(false);
  useEffect(() => {
    const input = ref.current;
    input.focus();
    input.select();
  }, []);
  const finish = (commit) => {
    if (done.current) return;
    done.current = true;
    onDone(commit ? ref.current.value.trim() : null);
  };
  return (
    <input
      ref={ref}
      className={`tree-rename ${className}`}
      defaultValue={value}
      spellCheck={false}
      onKeyDown={(event) => {
        event.stopPropagation();
        // The Enter that ends writing a character (Japanese, Chinese…) isn't one.
        if (event.nativeEvent.isComposing) return;
        if (event.key === 'Enter') finish(true);
        if (event.key === 'Escape') finish(false);
      }}
      onBlur={() => finish(true)}
      onClick={(event) => event.stopPropagation()}
      onPointerDown={(event) => event.stopPropagation()}
    />
  );
}

// Rendered again only when a prop changes; the store changes in place, so the
// workspace passes its `version` along.
const Sidebar = memo(forwardRef(function Sidebar(props, ref) {
  const {
    store,
    vault,
    vaults,
    activeId,
    settings,
    updateSettings,
    expanded,
    setExpanded,
    actions
  } = props;
  const [query, setQuery] = useState('');
  const [focusKey, setFocusKey] = useState(null);
  const [renaming, setRenaming] = useState(null); // 'n:<id>' | 'f:<path>'
  const [dropTarget, setDropTarget] = useState(null); // folder path or '' (root)
  const searchRef = useRef(null);
  const treeRef = useRef(null);
  const hoverTimer = useRef(null);
  const vim = settings.vimKeys;

  const tree = store.tree;
  const searching = query.trim().length > 0;
  const results = useMemo(
    () => (searching ? searchNotes(store.list.filter((note) => !note.scratch), query) : []),
    [searching, query, store.version]
  );
  const pinned = useMemo(() => sortNotes(store.list.filter((note) => note.pinned && !note.scratch), 'title'), [store.version]);
  const scratch = useMemo(() => store.list.filter((note) => note.scratch), [store.version]);

  // Visible rows, in order.
  const rows = useMemo(() => {
    if (searching) return results.map((result) => ({ key: `r:${result.note.id}`, kind: 'result', note: result.note, result }));
    const out = [];
    for (const note of scratch) out.push({ key: `s:${note.id}`, kind: 'note', note, depth: 0, section: 'scratch' });
    for (const note of pinned) out.push({ key: `p:${note.id}`, kind: 'note', note, depth: 0, section: 'pinned' });
    const walk = (node, depth) => {
      const folders = [...node.folders].sort((a, b) => collator.compare(a.name, b.name));
      for (const folder of folders) {
        if (depth === 0 && folder.path.startsWith('.')) continue;
        const open = expanded.has(folder.path);
        out.push({ key: `f:${folder.path}`, kind: 'folder', folder, depth, open, count: folder.notes.length });
        if (open) walk(folder, depth + 1);
      }
      for (const note of sortNotes(node.notes.filter((n) => !n.scratch), settings.sort)) {
        out.push({ key: `n:${note.id}`, kind: 'note', note, depth });
      }
    };
    const root = tree.get('');
    if (root) walk(root, 0);
    return out;
  }, [searching, results, tree, expanded, settings.sort, pinned, scratch]);

  const firstPinnedIndex = rows.findIndex((row) => row.section === 'pinned');
  const firstTreeIndex = rows.findIndex((row) => !row.section && row.kind !== 'result');

  // Keep a focus target that exists.
  const focusIndex = Math.max(0, rows.findIndex((row) => row.key === focusKey));

  const reveal = (path) => {
    const parts = path.split('/');
    setExpanded((current) => {
      const next = new Set(current);
      for (let i = 1; i < parts.length; i += 1) next.add(parts.slice(0, i).join('/'));
      return next;
    });
  };

  // The field shows in the tree: out of the search, with the folders above open.
  const startRename = (key) => {
    const path = key.startsWith('f:') ? key.slice(2) : `${store.get(key.slice(2))?.folder || ''}/x`;
    setQuery('');
    reveal(path);
    setRenaming(key);
    setFocusKey(key);
  };

  useImperativeHandle(ref, () => ({
    focusSearch(text) {
      if (typeof text === 'string') setQuery(text);
      requestAnimationFrame(() => {
        searchRef.current?.focus();
        searchRef.current?.select();
      });
    },
    focusTree() {
      setQuery('');
      const active = activeId ? `n:${activeId}` : null;
      setFocusKey((current) => active || current);
      requestAnimationFrame(() => treeRef.current?.focus({ preventScroll: true }));
    },
    revealFolder(path) {
      reveal(`${path}/x`);
      setQuery('');
      setFocusKey(`f:${path}`);
      requestAnimationFrame(() => treeRef.current?.focus({ preventScroll: true }));
    },
    rename: startRename
  }));

  // Show the open note in the tree.
  useEffect(() => {
    const note = activeId && store.get(activeId);
    if (note?.folder) reveal(`${note.folder}/x`);
    if (note) setFocusKey(`n:${note.id}`);
  }, [activeId]);

  useEffect(() => {
    const row = treeRef.current?.querySelector(`[data-key="${CSS.escape(rows[focusIndex]?.key || '')}"]`);
    row?.scrollIntoView({ block: 'nearest' });
  }, [focusIndex, rows.length]);

  const toggleFolder = (path, open) => {
    setExpanded((current) => {
      const next = new Set(current);
      const want = open ?? !next.has(path);
      if (want) next.add(path);
      else next.delete(path);
      return next;
    });
  };

  // ---- Menus --------------------------------------------------------------------

  const noteMenu = (note) => [
    { label: 'Open', icon: IconExternal, run: () => actions.open(note.id) },
    { label: 'Open in new tab', icon: IconNewTab, shortcut: 'Mod-Click', run: () => actions.open(note.id, { where: 'tab' }) },
    { label: 'Open to the right', icon: IconSplit, run: () => actions.open(note.id, { where: 'right' }) },
    { label: 'Open below', icon: IconSplitDown, run: () => actions.open(note.id, { where: 'below' }) },
    'separator',
    note.scratch
      ? { label: 'Keep as a note', icon: IconScratch, run: () => actions.keepScratch(note.id) }
      : { label: 'Rename', icon: IconRename, shortcut: 'F2', run: () => startRename(`n:${note.id}`) },
    !note.scratch && { label: note.pinned ? 'Unpin' : 'Pin', icon: note.pinned ? IconUnpin : IconPin, run: () => actions.pin(note.id, !note.pinned) },
    !note.scratch && { label: 'Duplicate', icon: IconCopy, run: () => actions.duplicate(note.id) },
    !note.scratch && { label: 'Move to…', icon: IconMove, run: () => actions.moveNote(note.id) },
    'separator',
    !note.scratch && { label: 'Copy link', icon: IconCopy, run: () => actions.copyLink(note.id) },
    !note.scratch && !hosted && { label: 'Show in folder', icon: IconFolder, run: () => actions.reveal(note.path) },
    { label: 'Export as Markdown…', icon: IconExport, run: () => actions.exportNote(note.id) },
    'separator',
    { label: note.scratch ? 'Discard' : 'Delete', icon: IconTrash, danger: true, shortcut: 'Del', run: () => actions.deleteNote(note.id) }
  ].filter(Boolean);

  const folderMenu = (folder) => [
    { label: 'New note', icon: IconNewNote, run: () => actions.newNote(folder.path) },
    { label: 'New folder', icon: IconNewFolder, run: () => newFolder(folder.path) },
    'separator',
    { label: 'Rename', icon: IconRename, shortcut: 'F2', run: () => setRenaming(`f:${folder.path}`) },
    { label: 'Move to…', icon: IconMove, run: () => actions.moveFolder(folder.path) },
    !hosted && { label: 'Show in folder', icon: IconFolder, run: () => actions.reveal(folder.path) },
    'separator',
    { label: 'Delete folder', icon: IconTrash, danger: true, run: () => actions.deleteFolder(folder.path) }
  ].filter(Boolean);

  const rootMenu = () => [
    { label: 'New note', icon: IconNewNote, shortcut: keyLabel(SHORTCUTS.newNote), run: () => actions.newNote('') },
    { label: 'New folder', icon: IconNewFolder, shortcut: keyLabel(SHORTCUTS.newFolder), run: () => newFolder('') },
    ...(hosted ? [] : ['separator', { label: 'Show vault in folder', icon: IconFolder, run: () => actions.reveal('') }])
  ];

  const sortMenu = (event) => {
    showMenu(event.currentTarget.getBoundingClientRect(), [
      { heading: 'Sort Notes By' },
      ...SORTS.map((sort) => ({ label: sort.label, checked: settings.sort === sort.id, run: () => updateSettings({ sort: sort.id }) })),
      'separator',
      { label: 'Collapse all folders', run: () => setExpanded(new Set()) }
    ], { align: 'end' });
  };

  const vaultMenu = (event) => {
    showMenu(event.currentTarget.getBoundingClientRect(), vaultMenuItems(vault, vaults, actions), { trigger: event.currentTarget, minWidth: event.currentTarget.getBoundingClientRect().width });
  };

  const newFolder = async (parent) => {
    const path = await actions.newFolder(parent);
    if (!path) return;
    if (parent) toggleFolder(parent, true);
    setRenaming(`f:${path}`);
    setFocusKey(`f:${path}`);
  };

  const finishRename = async (key, value) => {
    setRenaming(null);
    if (value == null) {
      treeRef.current?.focus({ preventScroll: true });
      return;
    }
    if (key.startsWith('n:')) await actions.renameNote(key.slice(2), value);
    else {
      const path = key.slice(2);
      const next = await actions.renameFolder(path, value);
      if (next && next !== path) {
        setExpanded((current) => {
          const out = new Set();
          for (const item of current) out.add(item === path || item.startsWith(`${path}/`) ? next + item.slice(path.length) : item);
          return out;
        });
        setFocusKey(`f:${next}`);
      }
    }
    treeRef.current?.focus({ preventScroll: true });
  };

  // ---- Keyboard -----------------------------------------------------------------

  const onTreeKey = (event) => {
    if (renaming) return;
    const row = rows[focusIndex];
    const move = (to) => {
      event.preventDefault();
      const next = rows[Math.max(0, Math.min(rows.length - 1, to))];
      if (next) setFocusKey(next.key);
    };
    const key = event.key;
    if (key === 'ArrowDown' || (vim && key === 'j')) move(focusIndex + 1);
    else if (key === 'ArrowUp' || (vim && key === 'k')) {
      if (focusIndex === 0 && searching) {
        event.preventDefault();
        searchRef.current?.focus();
      } else move(focusIndex - 1);
    } else if (key === 'Home' || (vim && key === 'g')) move(0);
    else if (key === 'End' || (vim && key === 'G')) move(rows.length - 1);
    else if (key === 'ArrowRight' || (vim && key === 'l')) {
      if (row?.kind === 'folder') {
        event.preventDefault();
        if (!row.open) toggleFolder(row.folder.path, true);
        else move(focusIndex + 1);
      }
    } else if (key === 'ArrowLeft' || (vim && key === 'h')) {
      event.preventDefault();
      if (row?.kind === 'folder' && row.open) toggleFolder(row.folder.path, false);
      else {
        const parent = row?.kind === 'folder' ? parentPath(row.folder.path) : row?.note?.folder;
        if (parent && !row.section) setFocusKey(`f:${parent}`);
      }
    } else if (key === 'Enter' || key === ' ' || (vim && key === 'o')) {
      event.preventDefault();
      if (!row) return;
      if (row.kind === 'folder') toggleFolder(row.folder.path);
      else actions.open(row.note.id, { focus: key === 'Enter' });
    } else if (key === 'F2' && row) {
      event.preventDefault();
      if (row.kind === 'folder') startRename(row.key);
      else if (!row.note.scratch) startRename(`n:${row.note.id}`);
    } else if ((key === 'Delete' || (key === 'Backspace' && (event.metaKey || event.ctrlKey))) && row) {
      event.preventDefault();
      if (row.kind === 'folder') actions.deleteFolder(row.folder.path);
      else actions.deleteNote(row.note.id);
    } else if (key === 'ContextMenu' || (key === 'F10' && event.shiftKey)) {
      event.preventDefault();
      const el = treeRef.current?.querySelector(`[data-key="${CSS.escape(row?.key || '')}"]`);
      if (!el || !row) return;
      const rect = el.getBoundingClientRect();
      showMenu({ x: rect.left + 24, y: rect.bottom }, row.kind === 'folder' ? folderMenu(row.folder) : noteMenu(row.note), { keyboard: true });
    } else if (key === 'Escape') {
      event.preventDefault();
      if (searching) {
        setQuery('');
        searchRef.current?.focus();
      } else actions.focusEditor();
    } else if (key === '/' && !event.ctrlKey && !event.metaKey) {
      event.preventDefault();
      searchRef.current?.focus();
    }
  };

  // ---- Drag & drop --------------------------------------------------------------

  const dragStart = (event, item) => {
    dragItem = item;
    event.dataTransfer.effectAllowed = 'copyMove';
    event.dataTransfer.setData(DRAG_TYPE, JSON.stringify(item));
    if (item.kind === 'note') {
      const note = store.get(item.id);
      // Dropped into a note, it becomes a link.
      if (note) event.dataTransfer.setData('text/plain', `[[${actions.linkText(note.id)}]]`);
    }
  };

  const canDrop = (folder) => {
    if (!dragItem) return false;
    if (dragItem.kind === 'note') {
      const note = store.get(dragItem.id);
      return Boolean(note) && !note.scratch && note.folder !== folder;
    }
    const from = dragItem.path;
    return parentPath(from) !== folder && pathKey(folder) !== pathKey(from) && !pathKey(folder).startsWith(`${pathKey(from)}/`);
  };

  const dragOver = (event, folder, expandPath = null) => {
    if (!dragItem || !canDrop(folder)) {
      if (dragItem) {
        event.stopPropagation();
        clearTimeout(hoverTimer.current);
        setDropTarget(null);
      }
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    event.dataTransfer.dropEffect = 'move';
    if (dropTarget !== folder) {
      setDropTarget(folder);
      clearTimeout(hoverTimer.current);
      if (expandPath && !expanded.has(expandPath)) {
        hoverTimer.current = setTimeout(() => toggleFolder(expandPath, true), 650);
      }
    }
  };

  const drop = (event, folder) => {
    event.preventDefault();
    event.stopPropagation();
    clearTimeout(hoverTimer.current);
    setDropTarget(null);
    const item = dragItem;
    dragItem = null;
    if (!item || !canDropItem(item, folder)) return;
    if (item.kind === 'note') actions.moveNoteTo(item.id, folder);
    else actions.moveFolderTo(item.path, folder);
  };
  const canDropItem = (item, folder) => {
    const saved = dragItem;
    dragItem = item;
    const ok = canDrop(folder);
    dragItem = saved;
    return ok;
  };

  const dragEnd = () => {
    dragItem = null;
    clearTimeout(hoverTimer.current);
    setDropTarget(null);
  };

  // ---- Render -------------------------------------------------------------------

  const renderRow = (row, index) => {
    const focused = index === focusIndex;
    const common = {
      'data-key': row.key,
      role: 'treeitem',
      'aria-selected': row.kind !== 'folder' && row.note.id === activeId,
      className: '',
      onPointerDown: () => setFocusKey(row.key)
    };

    if (row.kind === 'folder') {
      const { folder } = row;
      const isRenaming = renaming === row.key;
      const target = dropTarget === folder.path;
      return (
        <div
          {...common}
          aria-expanded={row.open}
          className={`tree-row is-folder${focused ? ' is-focused' : ''}${target ? ' is-drop-target' : ''}`}
          style={{ '--depth': row.depth }}
          draggable={!isRenaming}
          onDragStart={(event) => dragStart(event, { kind: 'folder', path: folder.path })}
          onDragEnd={dragEnd}
          onDragOver={(event) => dragOver(event, folder.path, folder.path)}
          onDrop={(event) => drop(event, folder.path)}
          onClick={() => toggleFolder(folder.path)}
          onContextMenu={(event) => {
            event.preventDefault();
            setFocusKey(row.key);
            showMenu({ x: event.clientX, y: event.clientY }, folderMenu(folder));
          }}
        >
          <IconChevronRight className={`tree-chevron${row.open ? ' is-open' : ''}`} aria-hidden="true" />
          {isRenaming ? (
            <InlineRename value={folder.name} onDone={(value) => finishRename(row.key, value)} />
          ) : (
            <span className="tree-label">{folder.name}</span>
          )}
        </div>
      );
    }

    if (row.kind === 'result') {
      const { note, result } = row;
      return (
        <div
          {...common}
          className={`search-result${focused ? ' is-focused' : ''}${note.id === activeId ? ' is-active' : ''}`}
          onClick={(event) => actions.open(note.id, { where: newTabClick(event) })}
          onAuxClick={(event) => event.button === 1 && actions.open(note.id, { where: 'tab' })}
          onContextMenu={(event) => {
            event.preventDefault();
            showMenu({ x: event.clientX, y: event.clientY }, noteMenu(note));
          }}
        >
          <div className="search-result-title">
            <HighlightIndices text={note.title} indices={result.titleIndices} />
          </div>
          {result.snippet && (
            <div className="search-result-snippet">
              <HighlightRanges text={result.snippet.text} ranges={result.snippet.ranges} />
            </div>
          )}
          {note.folder && <div className="search-result-folder">{note.folder}</div>}
        </div>
      );
    }

    const { note } = row;
    const isRenaming = renaming === `n:${note.id}` && !row.section;
    return (
      <div
        {...common}
        className={`tree-row is-note${focused ? ' is-focused' : ''}${note.id === activeId ? ' is-active' : ''}${row.section ? ` is-${row.section}` : ''}`}
        style={{ '--depth': row.depth }}
        draggable={!isRenaming && !note.scratch}
        onDragStart={(event) => dragStart(event, { kind: 'note', id: note.id })}
        onDragEnd={dragEnd}
        onDragOver={(event) => !row.section && dragOver(event, note.folder)}
        onDrop={(event) => !row.section && drop(event, note.folder)}
        onClick={(event) => actions.open(note.id, { where: newTabClick(event) })}
        onAuxClick={(event) => event.button === 1 && actions.open(note.id, { where: 'tab' })}
        onContextMenu={(event) => {
          event.preventDefault();
          setFocusKey(row.key);
          showMenu({ x: event.clientX, y: event.clientY }, noteMenu(note));
        }}
      >
        {row.section === 'pinned' && <IconPin className="tree-icon" aria-hidden="true" />}
        {row.section === 'scratch' && <IconScratch className="tree-icon" aria-hidden="true" />}
        {isRenaming ? (
          <InlineRename value={note.title} onDone={(value) => finishRename(`n:${note.id}`, value)} />
        ) : (
          <span className="tree-label">{note.title || 'Untitled'}</span>
        )}
        {row.section === 'pinned' && note.folder && <span className="tree-hint">{note.folder.split('/').pop()}</span>}
      </div>
    );
  };

  const noteCount = store.list.filter((note) => !note.scratch).length;

  return (
    <aside className="sidebar" aria-label="Notes">
      <div className="sidebar-header">
        <button type="button" className="vault-switcher" onClick={vaultMenu} data-tip={hosted ? undefined : vault.path} data-tip-side="bottom">
          <VaultIcon vault={vault} size={22} className="vault-mark" />
          <span className="vault-name">{vault.name}</span>
          <IconChevrons className="vault-chevrons" aria-hidden="true" />
        </button>
        <div className="sidebar-actions">
          <button type="button" className="icon-button" aria-label="New note" data-tip="New note" data-tip-key={keyLabel(SHORTCUTS.newNote)} onClick={() => actions.newNote(null)}>
            <IconNewNote />
          </button>
          <button type="button" className="icon-button" aria-label="New folder" data-tip="New folder" data-tip-key={keyLabel(SHORTCUTS.newFolder)} onClick={() => newFolder(actions.currentFolder())}>
            <IconNewFolder />
          </button>
          <button type="button" className="icon-button" aria-label="Sort" data-tip="Sort" onClick={sortMenu}>
            <IconSort />
          </button>
        </div>
      </div>

      <div className="sidebar-search">
        <IconSearch className="sidebar-search-icon" aria-hidden="true" />
        <input
          ref={searchRef}
          className="sidebar-search-input"
          placeholder="Search notes"
          value={query}
          spellCheck={false}
          onChange={(event) => {
            setQuery(event.target.value);
            setFocusKey(null);
          }}
          onKeyDown={(event) => {
            if (event.nativeEvent.isComposing) return;
            if (event.key === 'ArrowDown' || (event.key === 'Enter' && results.length)) {
              event.preventDefault();
              if (event.key === 'Enter' && results[0]) {
                actions.open(results[focusIndex]?.note.id || results[0].note.id, { focus: true });
                return;
              }
              if (rows[0]) {
                setFocusKey(rows[searching ? 0 : 0].key);
                treeRef.current?.focus();
              }
            } else if (event.key === 'Escape') {
              event.preventDefault();
              event.stopPropagation();
              if (query) setQuery('');
              else actions.focusEditor();
            }
          }}
        />
        {query ? (
          <button type="button" className="icon-button is-small sidebar-search-clear" aria-label="Clear search" onClick={() => { setQuery(''); searchRef.current?.focus(); }}>
            <IconClose />
          </button>
        ) : (
          <Keys spec={SHORTCUTS.search} small className="sidebar-search-keys" />
        )}
      </div>

      <div
        ref={treeRef}
        className={`tree${dropTarget === '' ? ' is-drop-target' : ''}`}
        role="tree"
        tabIndex={0}
        aria-label={searching ? 'Search results' : 'Notes and folders'}
        aria-activedescendant={undefined}
        onKeyDown={onTreeKey}
        onDragOver={(event) => dragOver(event, '')}
        onDragLeave={(event) => {
          if (!event.currentTarget.contains(event.relatedTarget)) setDropTarget(null);
        }}
        onDrop={(event) => drop(event, '')}
        onContextMenu={(event) => {
          if (event.target !== event.currentTarget && !event.target.classList.contains('tree-section')) return;
          event.preventDefault();
          showMenu({ x: event.clientX, y: event.clientY }, rootMenu());
        }}
      >
        {searching && (
          <div className="tree-section">{results.length ? `${results.length} ${results.length === 1 ? 'Note' : 'Notes'}` : 'No Notes Found'}</div>
        )}
        {rows.map((row, index) => (
          <React.Fragment key={row.key}>
            {!searching && index === firstPinnedIndex && <div className="tree-section">Pinned</div>}
            {!searching && index === firstTreeIndex && (firstPinnedIndex !== -1 || rows[0]?.section === 'scratch') && <div className="tree-section">Notes</div>}
            {renderRow(row, index)}
          </React.Fragment>
        ))}
        {!searching && noteCount === 0 && !tree.get('')?.folders.length && (
          <div className="tree-empty">
            <p>No notes yet.</p>
            <button type="button" className="button" onClick={() => actions.newNote('')}>
              <IconNewNote /> New note
            </button>
          </div>
        )}
      </div>

      <div className="sidebar-footer">
        <button type="button" className="icon-button" aria-label="Graph" data-tip="Graph view" data-tip-key={keyLabel(SHORTCUTS.graph)} onClick={actions.openGraph}>
          <IconGraph />
        </button>
        <span className="sidebar-count">{noteCount} {noteCount === 1 ? 'note' : 'notes'}</span>
        <SyncIndicator vaultId={vault.id} onSettings={() => actions.openSettings('sync')} onResolve={() => actions.resolveConflicts()} />
        <button type="button" className="icon-button" aria-label="Settings" data-tip="Settings" data-tip-key={keyLabel(SHORTCUTS.settings)} onClick={() => actions.openSettings()}>
          <IconSettings />
        </button>
      </div>
    </aside>
  );
}));

export default Sidebar;
