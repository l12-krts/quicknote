// The open vault on a phone: lists to find a note in, a screen to write in,
// and a bar at the bottom. The notes, the editor and the settings are the
// same as in Workspace.jsx; tabs, panels and layouts have no place here.
import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { VaultStore } from '../state/vaultStore.js';
import { backend } from '../lib/backend.js';
import { writeClipboard } from '../lib/clipboard.js';
import { baseName, joinPath, noteTimestamp, parentPath, pathKey } from '../lib/noteFile.js';
import { linkTextFor } from '../lib/noteLinks.js';
import { countWords } from '../lib/search.js';
import { timeAgo } from '../lib/sync/statusText.js';
import { toast } from '../lib/toast.js';
import { captureText, dailyNote, tickTask } from '../custom/noteActions.js';
import { Segmented } from '../ui/controls.jsx';
import { promptDialog } from '../ui/Dialog.jsx';
import { createEditorContext } from '../ui/editorContext.js';
import { closeMenu, showMenu } from '../ui/Menu.jsx';
import NoteView, { SaveState } from '../ui/NoteView.jsx';
import SettingsTab, { sectionLabel, SettingsContext } from '../ui/Settings.jsx';
import { useNoteEdits, useOutsideChanges } from '../ui/useNoteEdits.js';
import { vaultMenuItems } from '../ui/vaultMenu.js';
import VaultIcon from '../ui/VaultIcon.jsx';
import { IconChevronLeft, IconChevrons, IconClose, IconCopy, IconExport, IconFolder, IconImport, IconLink, IconMore, IconMove, IconNewFolder, IconNote, IconPin, IconPlus, IconRename, IconSearch, IconSettings, IconTask, IconToday, IconTrash, IconUnpin } from '../ui/icons.js';
import FormatBar, { useAttach } from './FormatBar.jsx';
import { holdKeyboard } from './keyboard.js';
import { Empty, FolderNotes, RecentNotes, SearchResults, Tasks } from './screens.jsx';
import { useSeenArea } from './usePhone.js';
import { useRoute } from './useRoute.js';
import '../styles/phone.css';

const LISTS = [{ value: 'recent', label: 'Recent' }, { value: 'folders', label: 'Folders' }];
const LIST_KEY = 'quicknote:phone-list';
const NOTE_PARTS = { status: false, handles: false };
const errorText = (error) => String(error?.message || error);
const failed = (what) => (error) => toast(`Couldn’t ${what}: ${errorText(error)}`, { tone: 'error' });

const savedList = () => {
  try {
    return localStorage.getItem(LIST_KEY) === 'folders' ? 'folders' : 'recent';
  } catch {
    return 'recent';
  }
};

export default function PhoneWorkspace({ vault, vaults, settings, update, app }) {
  const store = useMemo(() => new VaultStore(vault), [vault.id]);
  useSyncExternalStore(useCallback((listener) => store.subscribe(listener), [store]), () => store.version);
  const [state, setState] = useState('loading'); // 'loading' | 'ready' | 'failed'
  const [list, setList] = useState(savedList);
  const [query, setQuery] = useState('');
  const [writing, setWriting] = useState(false);
  const { route, go, back } = useRoute(vault.id);
  const { flushPending, onDocChange } = useNoteEdits(store);
  useOutsideChanges(store, flushPending);
  useSeenArea();

  const load = useCallback(async () => {
    setState('loading');
    try {
      await store.load();
      setState('ready');
    } catch (error) {
      setState('failed');
      failed(`open “${vault.name}”`)(error);
    }
  }, [store]);
  useEffect(() => {
    load();
    backend.setLastVault(vault.id).catch(() => {});
  }, [load]);

  useEffect(() => {
    app.registerFlush(async () => {
      flushPending();
      await store.flush();
    }, store);
    return () => {
      flushPending();
      store.flush();
    };
  }, [store]);

  const noteId = route.view === 'note' ? route.id : null;
  const note = noteId ? store.get(noteId) : null;
  const viewRef = useRef(null);
  const attach = useAttach();
  const latest = useRef({});
  latest.current = { settings, noteId, route };

  // A screen left hands over what was typed in it, and closes its menu.
  useLayoutEffect(() => () => {
    flushPending();
    closeMenu();
    setWriting(false);
  }, [route]);

  // Lists come back where they were.
  const scrollRef = useRef(null);
  const places = useRef(new Map());
  const place = `${route.view}:${route.folder || ''}:${route.section || ''}:${list}`;
  useLayoutEffect(() => {
    if (scrollRef.current) scrollRef.current.scrollTop = places.current.get(place) || 0;
  }, [place, state]);

  // A new note opens with its title ready to be typed.
  const naming = useRef(null);
  useEffect(() => {
    if (!note || naming.current !== note.id) return;
    naming.current = null;
    viewRef.current?.focusTitle(true);
  }, [note?.id]);

  // ---- Actions ---------------------------------------------------------------------

  const open = useCallback((id) => {
    if (store.get(id)) go({ view: 'note', id });
  }, [store, go]);

  const actions = {
    open,
    back: () => {
      back();
      return true;
    },
    focusSidebar: back,
    focusTitle: (select) => viewRef.current?.focusTitle(select),
    focusSearch(text) {
      setQuery(typeof text === 'string' ? text : '');
      go({ view: 'notes' });
    },
    reveal() {},
    async newNote(folder, title = 'Untitled') {
      const naming_ = title === 'Untitled';
      if (naming_) holdKeyboard();
      flushPending();
      try {
        const created = await store.createNote({ folder: folder ?? '', title });
        if (naming_) naming.current = created.id;
        open(created.id);
      } catch (error) {
        failed('create the note')(error);
      }
    },
    async today() {
      try {
        open((await dailyNote(store, settings)).id);
      } catch (error) {
        failed('open today’s note')(error);
      }
    },
    async newFolder(parent) {
      const name = await promptDialog({ title: 'New folder', placeholder: 'Name', confirm: 'Create' });
      if (!name) return null;
      return store.createFolder(parent, name).catch(failed('create the folder'));
    },
    async addTask(text) {
      try {
        const target = await captureText(store, settings, { target: 'daily', as: 'task', text });
        if (target) toast(`Added to “${target.title}”`, { action: { label: 'Open', run: () => open(target.id) } });
        return Boolean(target);
      } catch (error) {
        failed('add the task')(error);
        return false;
      }
    },
    // Where to: every folder, or a new one.
    moveMenu(from, exclude, move) {
      const inside = (path) => exclude && (pathKey(path) === pathKey(exclude) || pathKey(path).startsWith(`${pathKey(exclude)}/`));
      const folders = [...store.tree.keys()].filter((path) => path && !inside(path)).sort((a, b) => a.localeCompare(b));
      const to = (folder) => Promise.resolve(move(folder)).then(() => toast(`Moved to ${folder || 'the top level'}`), failed('move it'));
      showMenu({ x: 0, y: 0 }, [
        { heading: 'Move to' },
        {
          label: 'New folder…',
          icon: IconNewFolder,
          run: async () => {
            const made = await actions.newFolder('');
            if (made) to(made);
          }
        },
        ...['', ...folders].map((folder) => ({ label: folder || 'Top level', icon: IconFolder, checked: folder === from, run: () => folder !== from && to(folder) }))
      ]);
    },
    async renameNote(id, title) {
      flushPending();
      try {
        await store.renameNote(id, title);
        return true;
      } catch (error) {
        toast(errorText(error), { tone: 'error' });
        return false;
      }
    },
    async deleteNote(id) {
      flushPending();
      const { title } = store.get(id);
      viewRef.current?.forget(id);
      if (latest.current.noteId === id) back();
      try {
        const undo = await store.deleteNote(id);
        toast(`“${title}” deleted`, { duration: 6000, action: { label: 'Undo', run: () => undo().catch(failed('restore it')) } });
      } catch (error) {
        failed('delete the note')(error);
      }
    },
    async deleteFolder(path) {
      flushPending();
      const count = store.notesIn(path).length;
      if (latest.current.route.folder === path) back();
      try {
        const undo = await store.deleteFolder(path);
        toast(`“${baseName(path)}”${count ? ` and ${count} ${count === 1 ? 'note' : 'notes'}` : ''} deleted`, { duration: 6000, action: { label: 'Undo', run: () => undo().catch(failed('restore it')) } });
      } catch (error) {
        failed('delete the folder')(error);
      }
    },
    async copyLink(id) {
      const text = `[[${linkTextFor(store.get(id), store.list)}]]`;
      toast((await writeClipboard({ 'text/plain': text })) ? `Copied ${text}` : 'Couldn’t copy');
    },
    async importMarkdown(folder) {
      try {
        const file = await backend.markdownImport();
        if (file) open((await store.createNote({ folder, title: file.name, content: file.text })).id);
      } catch (error) {
        failed('import it')(error);
      }
    }
  };
  const actionsRef = useRef(actions);
  actionsRef.current = actions;

  const context = useMemo(() => createEditorContext({
    store: () => store,
    vaultId: () => vault.id,
    activeId: () => latest.current.noteId,
    settings: () => latest.current.settings,
    actions: () => actionsRef.current,
    attach: attach.open,
    flush: flushPending
  }), [store]);

  // ---- Menus -----------------------------------------------------------------------

  const noteItems = (item) => [
    { label: item.pinned ? 'Unpin' : 'Pin', icon: item.pinned ? IconUnpin : IconPin, run: () => store.setPinned(item.id, !item.pinned) },
    {
      label: 'Rename',
      icon: IconRename,
      run: async () => {
        const name = await promptDialog({ title: 'Rename note', value: item.title, confirm: 'Rename' });
        if (name) actions.renameNote(item.id, name);
      }
    },
    { label: 'Move to…', icon: IconMove, run: () => actions.moveMenu(item.folder, null, (folder) => store.moveNote(item.id, folder)) },
    { label: 'Duplicate', icon: IconCopy, run: () => store.duplicateNote(item.id).then((copy) => copy && open(copy.id), failed('duplicate it')) },
    { label: 'Copy link', icon: IconLink, run: () => actions.copyLink(item.id) },
    { label: 'Export as Markdown', icon: IconExport, run: () => backend.markdownExport(item.title, store.get(item.id).content).catch(failed('export it')) },
    'separator',
    { label: 'Delete', icon: IconTrash, danger: true, run: () => actions.deleteNote(item.id) }
  ];
  const folderItems = (path) => [
    {
      label: 'Rename',
      icon: IconRename,
      run: async () => {
        const name = await promptDialog({ title: 'Rename folder', value: baseName(path), confirm: 'Rename' });
        if (!name) return;
        flushPending();
        store.renameFolder(path, name).then((renamed) => latest.current.route.folder === path && go({ view: 'notes', folder: renamed }, { replace: true }), failed('rename it'));
      }
    },
    {
      label: 'Move to…',
      icon: IconMove,
      run: () => actions.moveMenu(parentPath(path), path, async (folder) => {
        flushPending();
        const moved = await store.moveFolder(path, joinPath(folder, baseName(path)));
        if (latest.current.route.folder === path) go({ view: 'notes', folder: moved }, { replace: true });
      })
    },
    'separator',
    { label: 'Delete folder', icon: IconTrash, danger: true, run: () => actions.deleteFolder(path) }
  ];
  const onNoteMenu = useCallback((event, item) => {
    event.preventDefault();
    showMenu({ x: event.clientX, y: event.clientY }, [{ heading: item.title }, ...menus.current.noteItems(item)]);
  }, []);
  const onFolderMenu = useCallback((event, path) => {
    event.preventDefault();
    showMenu({ x: event.clientX, y: event.clientY }, [{ heading: baseName(path) }, ...menus.current.folderItems(path)]);
  }, []);
  const menus = useRef(null);
  menus.current = { noteItems, folderItems };

  const anchor = (event) => event.currentTarget.getBoundingClientRect();
  const listMenu = (event) => showMenu(anchor(event), [
    { label: 'New folder…', icon: IconNewFolder, run: () => actions.newFolder(route.folder || '') },
    { label: 'Import a Markdown file…', icon: IconImport, run: () => actions.importMarkdown(route.folder || '') },
    ...(route.folder ? ['separator', ...folderItems(route.folder)] : [])
  ]);
  const noteMenu = (event) => {
    flushPending();
    const item = store.get(noteId);
    const { words } = countWords(item.content);
    showMenu(anchor(event), [
      { heading: `${words.toLocaleString()} ${words === 1 ? 'word' : 'words'} · changed ${timeAgo(noteTimestamp(item))}` },
      ...noteItems(item)
    ]);
  };
  const vaultMenu = (event) => showMenu(anchor(event), vaultMenuItems(vault, vaults, {
    switchVault: app.openVault,
    addVault: app.addVault,
    openSettings: (section) => go({ view: 'settings', section })
  }));

  // ---- Screens -----------------------------------------------------------------------

  const settingsValue = useMemo(() => ({ settings, update, vaults, currentVaultId: vault.id, vaultActions: app.vaultActions }), [settings, update, vaults, vault.id, app]);
  const chooseList = (value) => {
    setList(value);
    try {
      localStorage.setItem(LIST_KEY, value);
    } catch {
      // Not remembered, then.
    }
  };
  const tab = (view) => () => {
    setQuery('');
    if (route.view !== view || route.folder || route.section) go({ view }, { replace: true });
    else scrollRef.current?.scrollTo({ top: 0, behavior: 'smooth' });
  };

  if (state === 'ready' && noteId) {
    if (!note) {
      return (
        <div className="phone">
          <header className="phone-header"><BackButton onClick={back} /></header>
          <Empty title="This note is gone" text="It was deleted or moved away." />
        </div>
      );
    }
    return (
      <div className={`phone is-writing-screen${writing ? ' is-writing' : ''}`}>
        <header className="phone-header">
          <BackButton onClick={back} />
          <span className="phone-saved"><SaveState store={store} /></span>
          <button type="button" className="phone-button" aria-label="More" onClick={noteMenu}><IconMore /></button>
        </header>
        <div
          className="phone-note"
          onFocus={(event) => setWriting(Boolean(event.target.closest('.cm-editor')))}
          onBlur={(event) => !event.relatedTarget?.closest?.('.cm-editor') && setWriting(false)}
        >
          <NoteView
            ref={viewRef}
            note={note}
            store={store}
            settings={settings}
            context={context}
            parts={NOTE_PARTS}
            onDocChange={onDocChange}
            onRename={(title) => actions.renameNote(note.id, title)}
            onOpen={open}
          />
        </div>
        {writing && <FormatBar getView={() => viewRef.current?.editor?.view} context={context} />}
        {attach.element}
      </div>
    );
  }

  const { folder, section } = route;
  const searching = route.view === 'notes' && query.trim();
  let body = null;
  if (route.view === 'settings') {
    body = (
      <SettingsContext.Provider value={settingsValue}>
        <SettingsTab phone={{ section: section || null, open: (id) => go({ view: 'settings', section: id }) }} />
      </SettingsContext.Provider>
    );
  } else if (state === 'failed') {
    body = <Empty title="Couldn’t load the notes" text="Check the connection to the server."><button type="button" className="button button-large" onClick={load}>Try again</button></Empty>;
  } else if (state === 'loading') {
    body = <p className="phone-loading" role="status">Loading notes…</p>;
  } else if (route.view === 'tasks') {
    body = <Tasks store={store} onOpen={open} onTick={(id, task, done) => tickTask(store, id, task, done)} onAdd={actions.addTask} />;
  } else if (searching) {
    body = <SearchResults store={store} query={query} onOpen={open} onMenu={onNoteMenu} />;
  } else if (folder || list === 'folders') {
    body = <FolderNotes store={store} folder={folder || ''} onOpen={open} onOpenFolder={(path) => go({ view: 'notes', folder: path })} onMenu={onNoteMenu} onFolderMenu={onFolderMenu} />;
  } else {
    body = <RecentNotes store={store} onOpen={open} onMenu={onNoteMenu} />;
  }

  return (
    <div className="phone">
      <header className="phone-header">
        {folder || section ? (
          <>
            <BackButton onClick={back} />
            <h1 className="phone-title">{folder ? baseName(folder) : sectionLabel(section)}</h1>
          </>
        ) : route.view === 'notes' ? (
          <button type="button" className="phone-vault" aria-haspopup="menu" onClick={vaultMenu}>
            <VaultIcon vault={vault} size={26} />
            <span>{vault.name}</span>
            <IconChevrons aria-hidden="true" />
          </button>
        ) : (
          <h1 className="phone-title">{route.view === 'tasks' ? 'Tasks' : 'Settings'}</h1>
        )}
        {route.view === 'notes' && state === 'ready' && <button type="button" className="phone-button" aria-label="More" onClick={listMenu}><IconMore /></button>}
      </header>
      <main className={`phone-scroll is-${route.view}`} ref={scrollRef} onScroll={(event) => places.current.set(place, event.currentTarget.scrollTop)}>
        {route.view === 'notes' && !folder && state === 'ready' && (
          <div className="phone-find">
            <label className="phone-search">
              <IconSearch aria-hidden="true" />
              <input type="search" value={query} placeholder="Search notes" aria-label="Search notes" enterKeyHint="search" autoCapitalize="none" autoComplete="off" onChange={(event) => setQuery(event.target.value)} onKeyDown={(event) => event.key === 'Enter' && event.currentTarget.blur()} />
              {query && <button type="button" aria-label="Clear" onClick={() => setQuery('')}><IconClose /></button>}
            </label>
            {!searching && <Segmented label="Show" value={list} options={LISTS} onChange={chooseList} className="phone-lists" />}
          </div>
        )}
        {body}
      </main>
      <nav className="phone-tabs" aria-label="Quicknote">
        <button type="button" aria-current={route.view === 'notes' ? 'page' : undefined} onClick={tab('notes')}><IconNote /><span>Notes</span></button>
        <button type="button" disabled={state !== 'ready'} onClick={actions.today}><IconToday /><span>Today</span></button>
        <button type="button" className="phone-new" aria-label="New note" disabled={state !== 'ready'} onClick={() => actions.newNote(route.view === 'notes' ? folder : '')}><IconPlus /></button>
        <button type="button" aria-current={route.view === 'tasks' ? 'page' : undefined} onClick={tab('tasks')}><IconTask /><span>Tasks</span></button>
        <button type="button" aria-current={route.view === 'settings' ? 'page' : undefined} onClick={tab('settings')}><IconSettings /><span>Settings</span></button>
      </nav>
    </div>
  );
}

function BackButton({ onClick }) {
  return <button type="button" className="phone-button" aria-label="Back" onClick={onClick}><IconChevronLeft /></button>;
}
