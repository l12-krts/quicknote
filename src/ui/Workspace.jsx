// An open vault: title bar, sidebar, the open note, and the overlays (command
// palette, graph, settings). Owns navigation (back/forward history), the
// actions every part of the interface shares, and the global shortcuts.
import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { VaultStore } from '../state/vaultStore.js';
import { backend } from '../lib/backend.js';
import { loadWorkspace, saveWorkspace } from '../lib/settings.js';
import { joinPath, baseName, pathKey, parentPath } from '../lib/noteFile.js';
import { linkTextFor, noteLinkSuggestions } from '../lib/noteLinks.js';
import { createScratchNote } from '../lib/scratchNotes.js';
import { matches, SHORTCUTS } from '../lib/shortcuts.js';
import { toast } from '../lib/toast.js';
import { attachFiles } from '../editor/interactions.js';
import TitleBar from './TitleBar.jsx';
import Sidebar from './Sidebar.jsx';
import NoteView from './NoteView.jsx';
import CommandPalette from './CommandPalette.jsx';
import GraphView from './GraphView.jsx';
import Settings from './Settings.jsx';
import { promptDialog } from './Dialog.jsx';
import { createPaletteSource } from './paletteCommands.js';
import { IconNewNote, IconSearch } from './icons.js';
import { keyLabel } from '../lib/shortcuts.js';

const DOC_SYNC_MS = 120;
const errorText = (error) => String(error?.message || error);

function EmptyState({ onNew, onSearch, hasNotes }) {
  return (
    <div className="empty-state">
      <div className="empty-state-inner">
        <h2>{hasNotes ? 'No note open' : 'Start your first note'}</h2>
        <p>{hasNotes ? 'Pick a note from the sidebar, or find one by name.' : 'Notes are saved as Markdown files in this vault’s folder.'}</p>
        <div className="empty-state-actions">
          <button type="button" className="button button-primary" onClick={onNew}>
            <IconNewNote /> New note <span className="keys">{keyLabel(SHORTCUTS.newNote)}</span>
          </button>
          {hasNotes && (
            <button type="button" className="button" onClick={onSearch}>
              <IconSearch /> Find a note <span className="keys">{keyLabel(SHORTCUTS.palette)}</span>
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

export default function Workspace({ vault, vaults, settings, update, app, platform, scratchRequests }) {
  const store = useMemo(() => new VaultStore(vault), [vault.id]);
  useSyncExternalStore(useCallback((listener) => store.subscribe(listener), [store]), () => store.version);
  const [loaded, setLoaded] = useState(false);
  const [activeId, setActiveId] = useState(null);
  const [history, setHistory] = useState({ stack: [], index: -1 });
  const [expanded, setExpanded] = useState(() => new Set());
  const [recent, setRecent] = useState([]);
  const [palette, setPalette] = useState(null); // { pages }
  const [graphOpen, setGraphOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(null); // section
  const [resizing, setResizing] = useState(false);

  const noteViewRef = useRef(null);
  const sidebarRef = useRef(null);
  const sidebarShellRef = useRef(null);
  const fileInputRef = useRef(null);
  const pending = useRef(null); // { id, view, timer }
  const attachView = useRef(null);

  const latest = useRef({});
  latest.current = { store, activeId, history, settings, vault, vaults, recent };

  const active = activeId ? store.get(activeId) : null;

  // ---- Edits from the editor -------------------------------------------------------

  const flushPending = useCallback(() => {
    const item = pending.current;
    if (!item) return;
    clearTimeout(item.timer);
    pending.current = null;
    item.view.qnPendingChange = false;
    store.updateContent(item.id, item.view.state.doc.toString());
  }, [store]);

  const onDocChange = useCallback((id, view) => {
    if (!id) return;
    if (pending.current && pending.current.id !== id) flushPending();
    view.qnPendingChange = true;
    const item = pending.current || { id, view };
    clearTimeout(item.timer);
    item.timer = setTimeout(flushPending, DOC_SYNC_MS);
    pending.current = item;
  }, [flushPending]);

  // ---- Loading ----------------------------------------------------------------------

  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        await store.load();
      } catch (error) {
        toast(`Couldn’t open “${vault.name}”: ${errorText(error)}`, { tone: 'error', duration: 8000 });
      }
      const workspace = await loadWorkspace(vault.id);
      if (!alive) return;
      setExpanded(new Set(workspace.expanded || []));
      setRecent((workspace.recent || []).filter((id) => store.get(id)));
      let first = workspace.openNote && store.get(workspace.openNote) ? workspace.openNote : null;
      if (scratchRequests?.takeInitial()) {
        const note = createScratchNote();
        store.addScratch({ ...note, path: '' });
        first = note.id;
      }
      if (!first) first = store.list.find((note) => !note.scratch)?.id || null;
      if (first) {
        setActiveId(first);
        setHistory({ stack: [first], index: 0 });
      }
      setLoaded(true);
    })();
    backend.setLastVault(vault.id).catch(() => {});
    return () => {
      alive = false;
    };
  }, [store]);

  // Save on the way out (switching vaults, closing the window).
  useEffect(() => {
    app.registerFlush(async () => {
      flushPending();
      await store.flush();
    });
    return () => {
      flushPending();
      store.flush();
    };
  }, [store]);

  // Changes made outside QuickNote, picked up when the window comes back.
  useEffect(() => {
    const onFocus = () => {
      flushPending();
      store.refresh().catch(() => {});
    };
    window.addEventListener('focus', onFocus);
    return () => window.removeEventListener('focus', onFocus);
  }, [store]);

  useEffect(() => {
    if (!loaded) return;
    saveWorkspace(vault.id, { openNote: active && !active.scratch ? activeId : null, expanded: [...expanded], recent: recent.slice(0, 20) });
  }, [loaded, activeId, expanded, recent]);

  // ---- Navigation -------------------------------------------------------------------

  const pendingFocus = useRef(null);
  const [focusTick, setFocusTick] = useState(0);
  const open = useCallback((id, { focus = false, push = true, select = false } = {}) => {
    const { store: s, activeId: current } = latest.current;
    if (!s.get(id)) return;
    flushPending();
    setGraphOpen(false);
    if (id !== current) {
      setActiveId(id);
      if (push) {
        setHistory((h) => {
          const stack = [...h.stack.slice(0, h.index + 1), id].slice(-100);
          return { stack, index: stack.length - 1 };
        });
      }
      setRecent((list) => [id, ...list.filter((other) => other !== id)].slice(0, 20));
    }
    if (focus || select) {
      // Carried out once the note has rendered (see the effect below): a
      // frame isn't always enough, and a title selected before React puts
      // the new title in loses its selection.
      pendingFocus.current = { id, select };
      if (id === current) setFocusTick((n) => n + 1);
    }
  }, [flushPending]);

  useEffect(() => {
    const pending = pendingFocus.current;
    if (!pending || pending.id !== activeId) return;
    pendingFocus.current = null;
    requestAnimationFrame(() => {
      if (pending.select) noteViewRef.current?.focusTitle(true);
      else noteViewRef.current?.focusEditor();
    });
  }, [activeId, focusTick]);

  const go = useCallback((dir) => {
    const { history: h, store: s } = latest.current;
    let index = h.index + dir;
    while (index >= 0 && index < h.stack.length && !s.get(h.stack[index])) index += dir;
    if (index < 0 || index >= h.stack.length) return false;
    flushPending();
    setHistory({ ...h, index });
    setActiveId(h.stack[index]);
    setGraphOpen(false);
    requestAnimationFrame(() => noteViewRef.current?.focusEditor());
    return true;
  }, [flushPending]);

  const canBack = history.stack.slice(0, history.index).some((id) => store.get(id));
  const canForward = history.stack.slice(history.index + 1).some((id) => store.get(id));

  // After a delete, leave the note for the previous one (or any).
  const leave = (id) => {
    const { history: h, store: s } = latest.current;
    if (latest.current.activeId !== id) return;
    const before = h.stack.slice(0, h.index).reverse().find((other) => other !== id && s.get(other));
    const next = before || s.list.find((note) => note.id !== id)?.id || null;
    setHistory((current) => ({ stack: current.stack.filter((other) => other !== id), index: Math.max(0, current.stack.slice(0, current.index + 1).filter((other) => other !== id).length - 1) }));
    setActiveId(next);
  };

  // ---- Actions ----------------------------------------------------------------------

  const currentFolder = () => {
    const note = latest.current.activeId && latest.current.store.get(latest.current.activeId);
    return note && !note.scratch ? note.folder : '';
  };

  const actions = {
    open,
    back: () => go(-1),
    forward: () => go(1),
    currentFolder,
    focusEditor: () => noteViewRef.current?.focusEditor(),
    focusTitle: (select) => noteViewRef.current?.focusTitle(select),
    focusSidebar: () => {
      if (!latest.current.settings.sidebarOpen) update({ sidebarOpen: true });
      requestAnimationFrame(() => sidebarRef.current?.focusTree());
    },
    focusSearch: (text) => {
      if (!latest.current.settings.sidebarOpen) update({ sidebarOpen: true });
      requestAnimationFrame(() => sidebarRef.current?.focusSearch(text));
    },
    async newNote(folder = null, title = 'Untitled') {
      flushPending();
      const where = folder ?? (latest.current.settings.newNoteLocation === 'root' ? '' : currentFolder());
      try {
        const note = await store.createNote({ folder: where, title });
        if (where) setExpanded((current) => new Set([...current, ...where.split('/').map((_, i, parts) => parts.slice(0, i + 1).join('/'))]));
        open(note.id, title === 'Untitled' ? { select: true } : { focus: true });
        return note;
      } catch (error) {
        toast(`Couldn’t create the note: ${errorText(error)}`, { tone: 'error' });
        return null;
      }
    },
    newScratch() {
      const note = createScratchNote();
      store.addScratch({ ...note, path: '' });
      open(note.id, { focus: true });
    },
    async keepScratch(id) {
      const name = await promptDialog({ title: 'Keep as a note', message: 'The scratchpad becomes a note in this vault.', value: 'Scratchpad', confirm: 'Keep' });
      if (!name) return;
      flushPending();
      try {
        await store.keepScratch(id, name);
        toast(`Saved as “${store.get(id)?.title}”`);
      } catch (error) {
        toast(errorText(error), { tone: 'error' });
      }
    },
    async newFolder(parent) {
      try {
        return await store.createFolder(parent, 'New folder');
      } catch (error) {
        toast(`Couldn’t create the folder: ${errorText(error)}`, { tone: 'error' });
        return null;
      }
    },
    async newFolderAndRename(parent) {
      if (!latest.current.settings.sidebarOpen) update({ sidebarOpen: true });
      const path = await actions.newFolder(parent);
      if (path) requestAnimationFrame(() => sidebarRef.current?.rename(`f:${path}`));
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
    async renameFolder(path, name) {
      flushPending();
      try {
        return await store.renameFolder(path, name);
      } catch (error) {
        toast(errorText(error), { tone: 'error' });
        return path;
      }
    },
    pin(id, pinned) {
      store.setPinned(id, pinned);
    },
    async duplicate(id) {
      flushPending();
      const copy = await store.duplicateNote(id);
      if (copy) open(copy.id, { select: true });
    },
    moveNote(id) {
      setPalette({ pages: [{ id: 'move', title: 'Move to', placeholder: 'Choose a folder…', data: id }] });
    },
    moveFolder(path) {
      setPalette({ pages: [{ id: 'move-folder', title: `Move “${baseName(path)}” to`, placeholder: 'Choose a folder…', data: path }] });
    },
    async moveNoteTo(id, folder, create = false) {
      flushPending();
      try {
        if (create) await store.createFolder(parentPath(folder), baseName(folder));
        await store.moveNote(id, folder);
        if (folder) setExpanded((current) => new Set([...current, ...folder.split('/').map((_, i, parts) => parts.slice(0, i + 1).join('/'))]));
        toast(`Moved to ${folder || 'the vault root'}`);
      } catch (error) {
        toast(`Couldn’t move the note: ${errorText(error)}`, { tone: 'error' });
      }
    },
    async moveFolderTo(path, folder, create = false) {
      flushPending();
      try {
        if (create) await store.createFolder(parentPath(folder), baseName(folder));
        const target = await store.moveFolder(path, joinPath(folder, baseName(path)));
        setExpanded((current) => {
          const next = new Set();
          for (const item of current) next.add(item === path || item.startsWith(`${path}/`) ? target + item.slice(path.length) : item);
          if (folder) next.add(folder);
          return next;
        });
      } catch (error) {
        toast(`Couldn’t move the folder: ${errorText(error)}`, { tone: 'error' });
      }
    },
    linkText: (id) => linkTextFor(store.get(id), store.list),
    copyLink(id) {
      const text = `[[${linkTextFor(store.get(id), store.list)}]]`;
      navigator.clipboard?.writeText(text).then(() => toast(`Copied ${text}`)).catch(() => toast('Couldn’t copy', { tone: 'error' }));
    },
    reveal(path) {
      backend.reveal(vault.id, path).catch((error) => toast(errorText(error), { tone: 'error' }));
    },
    async exportNote(id) {
      flushPending();
      const note = store.get(id);
      if (!note) return;
      try {
        if (await backend.markdownExport(note.title, note.content)) toast('Exported');
      } catch (error) {
        toast(`Couldn’t export: ${errorText(error)}`, { tone: 'error' });
      }
    },
    async importMarkdown() {
      try {
        const file = await backend.markdownImport();
        if (!file) return;
        const note = await store.createNote({ folder: currentFolder(), title: file.name, content: file.text });
        open(note.id, { focus: true });
      } catch (error) {
        toast(`Couldn’t import: ${errorText(error)}`, { tone: 'error' });
      }
    },
    async deleteNote(id) {
      flushPending();
      const note = store.get(id);
      if (!note) return;
      leave(id);
      noteViewRef.current?.forget(id);
      try {
        const undo = await store.deleteNote(id);
        toast(note.scratch ? 'Scratchpad discarded' : `“${note.title}” moved to trash`, {
          duration: 6000,
          action: undo && {
            label: 'Undo',
            run: async () => {
              try {
                const restored = await undo();
                if (restored?.id || note.scratch) open(note.id);
              } catch (error) {
                toast(`Couldn’t restore: ${errorText(error)}`, { tone: 'error' });
              }
            }
          }
        });
      } catch (error) {
        toast(`Couldn’t delete: ${errorText(error)}`, { tone: 'error' });
      }
    },
    async deleteFolder(path) {
      flushPending();
      const inside = store.notesIn(path);
      if (inside.some((note) => note.id === latest.current.activeId)) leave(latest.current.activeId);
      try {
        const undo = await store.deleteFolder(path);
        toast(`“${baseName(path)}”${inside.length ? ` and ${inside.length} ${inside.length === 1 ? 'note' : 'notes'}` : ''} moved to trash`, {
          duration: 6000,
          action: { label: 'Undo', run: () => undo().catch((error) => toast(errorText(error), { tone: 'error' })) }
        });
      } catch (error) {
        toast(`Couldn’t delete: ${errorText(error)}`, { tone: 'error' });
      }
    },
    insertBlock(block) {
      const view = noteViewRef.current?.editor?.view;
      if (!view) return;
      block.run(view, editorContext);
      view.focus();
    },
    async reload() {
      flushPending();
      await store.refresh();
      toast('Notes reloaded');
    },
    switchVault: (id) => app.openVault(id),
    addVault: () => app.addVault(),
    openSettings: (section = 'appearance') => setSettingsOpen(section),
    openGraph: () => setGraphOpen(true),
    openPalette: (pages = []) => setPalette({ pages })
  };
  const actionsRef = useRef(actions);
  actionsRef.current = actions;

  // ---- The editor's view of the app ----------------------------------------------

  const editorContext = useMemo(() => {
    const a = () => actionsRef.current;
    const s = () => latest.current.store;
    const resolveFile = (dest) => {
      if (!dest || /^[a-z][a-z0-9+.-]*:/i.test(dest)) return null;
      let path = dest;
      try {
        path = decodeURIComponent(dest);
      } catch {
        // Keep it as written.
      }
      path = path.replace(/^<|>$/g, '').replace(/\\/g, '/').replace(/^\.\//, '').split(/[?#]/)[0];
      const note = s().get(latest.current.activeId);
      const candidates = [];
      if (note?.folder && !path.startsWith('/')) candidates.push(joinPath(note.folder, path));
      candidates.push(path.replace(/^\/+/, ''));
      const normalize = (value) => {
        const parts = [];
        for (const part of value.split('/')) {
          if (!part || part === '.') continue;
          if (part === '..') parts.pop();
          else parts.push(part);
        }
        return parts.join('/');
      };
      for (const candidate of candidates.map(normalize)) {
        if (s().hasFile(candidate) || s().byPath(candidate)) return candidate;
      }
      return null;
    };
    return {
      openLink(target) {
        const found = s().resolve(target);
        if (found) a().open(found.id, { focus: true });
        else {
          const title = target.split('#')[0].split('/').pop().trim();
          const folder = target.includes('/') ? parentPath(target.split('#')[0]) : '';
          if (title) a().newNote(folder, title);
        }
      },
      openUrl(url) {
        if (!/^(https?:|mailto:)/i.test(url)) {
          const path = resolveFile(url);
          if (path) backend.open(latest.current.vault.id, path).catch((error) => toast(errorText(error), { tone: 'error' }));
          return;
        }
        backend.openUrl(url).catch((error) => toast(errorText(error), { tone: 'error' }));
      },
      openFile(path) {
        if (!path) return;
        const note = s().byPath(path);
        if (note) a().open(note.id);
        else backend.open(latest.current.vault.id, path).catch((error) => toast(errorText(error), { tone: 'error' }));
      },
      revealFile: (path) => a().reveal(path),
      resolveFile,
      assetUrl: (path) => backend.assetUrl(s().root, path),
      fileSize: () => 0,
      resolveLink: (target) => s().resolve(target),
      linkSuggestions: (query) => noteLinkSuggestions(s().list, query, { excludeId: latest.current.activeId, limit: 30 }),
      saveAttachment: (name, bytes) => s().saveAttachment(name, bytes),
      attachFiles(view) {
        attachView.current = view;
        fileInputRef.current?.click();
      },
      notify: (message, tone) => toast(message, { tone }),
      settings: () => latest.current.settings,
      onEscape() {
        if (a().back()) return true;
        a().focusSidebar();
        return true;
      },
      focusTitle: () => a().focusTitle(false),
      searchFor: (tag) => a().focusSearch(`#${tag}`)
    };
  }, []);

  // ---- Global shortcuts -----------------------------------------------------------

  useEffect(() => {
    const blocked = () => document.querySelector('.dialog-backdrop, .modal-backdrop, .palette-backdrop');
    // App shortcuts win over the editor's (CodeMirror binds Alt+arrows and
    // Ctrl+G itself), so they're handled on the way down.
    const onShortcut = (event) => {
      if (blocked()) return;
      const a = actionsRef.current;
      const run = (fn) => {
        event.preventDefault();
        event.stopPropagation();
        fn();
      };
      if (matches(event, SHORTCUTS.palette) || matches(event, 'Mod-o')) run(() => setPalette({ pages: [] }));
      else if (matches(event, SHORTCUTS.commands)) run(() => setPalette({ pages: [{ id: 'commands', title: 'Commands', placeholder: 'Run a command…' }] }));
      else if (matches(event, SHORTCUTS.newNote)) run(() => a.newNote(null));
      else if (matches(event, SHORTCUTS.newFolder)) run(() => a.newFolderAndRename(a.currentFolder()));
      else if (matches(event, SHORTCUTS.search)) run(() => a.focusSearch());
      else if (matches(event, SHORTCUTS.toggleSidebar)) run(() => update({ sidebarOpen: !latest.current.settings.sidebarOpen }));
      else if (matches(event, SHORTCUTS.graph)) run(() => setGraphOpen((value) => !value));
      else if (matches(event, SHORTCUTS.settings)) run(() => setSettingsOpen('appearance'));
      else if (matches(event, SHORTCUTS.back)) run(() => a.back());
      else if (matches(event, SHORTCUTS.forward)) run(() => a.forward());
      else if (matches(event, SHORTCUTS.pin) && latest.current.activeId) {
        const note = latest.current.store.get(latest.current.activeId);
        if (note && !note.scratch) run(() => a.pin(note.id, !note.pinned));
      } else if (event.key === 'F2' && !event.target.closest?.('.tree') && latest.current.activeId) run(() => a.focusTitle(true));
    };
    // Escape outside the editor and sidebar (which handle their own): back,
    // or to the sidebar when there's nowhere to go back to.
    const onEscape = (event) => {
      if (event.key !== 'Escape' || event.defaultPrevented || blocked()) return;
      if (event.target.closest?.('.cm-editor, .sidebar, input, textarea, .graph-view, .menu')) return;
      event.preventDefault();
      if (!actionsRef.current.back()) actionsRef.current.focusSidebar();
    };
    window.addEventListener('keydown', onShortcut, true);
    window.addEventListener('keydown', onEscape);
    return () => {
      window.removeEventListener('keydown', onShortcut, true);
      window.removeEventListener('keydown', onEscape);
    };
  }, []);

  // Mouse back/forward buttons.
  useEffect(() => {
    const onMouse = (event) => {
      if (event.button === 3) {
        event.preventDefault();
        actionsRef.current.back();
      } else if (event.button === 4) {
        event.preventDefault();
        actionsRef.current.forward();
      }
    };
    window.addEventListener('mouseup', onMouse);
    return () => window.removeEventListener('mouseup', onMouse);
  }, []);

  // `quicknote --scratchpad` while running: a new scratch note.
  useEffect(() => scratchRequests?.subscribe(() => actionsRef.current.newScratch()), [scratchRequests]);

  // ---- Sidebar resizing -----------------------------------------------------------

  const startResize = (event) => {
    event.preventDefault();
    const startX = event.clientX;
    const startWidth = settings.sidebarWidth;
    setResizing(true);
    const onMove = (move) => {
      const width = Math.round(Math.min(440, Math.max(200, startWidth + move.clientX - startX)));
      document.documentElement.style.setProperty('--sidebar-w', `${width}px`);
    };
    const onUp = (up) => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      setResizing(false);
      const width = Math.round(Math.min(440, Math.max(200, startWidth + up.clientX - startX)));
      update({ sidebarWidth: width });
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  };

  useEffect(() => {
    document.documentElement.style.setProperty('--sidebar-w', `${settings.sidebarWidth}px`);
  }, [settings.sidebarWidth]);

  // ---- Render ---------------------------------------------------------------------

  const crumbs = active
    ? {
        folders: active.scratch || !active.folder ? [] : active.folder.split('/').map((name, index, parts) => ({ name, path: parts.slice(0, index + 1).join('/') })),
        title: active.title || 'Untitled',
        badge: active.scratch ? 'Not saved' : null
      }
    : null;

  const paletteSource = useMemo(() => createPaletteSource({
    store,
    active,
    settings,
    update,
    vault,
    vaults,
    recent,
    canBack,
    canForward,
    actions
  }), [store.version, active, settings, vaults, recent, canBack, canForward]);

  // A layout effect, so the focusSearch/focusSidebar frames that follow an
  // open find the sidebar focusable.
  useLayoutEffect(() => {
    const shell = sidebarShellRef.current;
    if (!shell) return;
    shell.inert = !settings.sidebarOpen;
    // Closing with focus inside (say, in the search field) would strand it.
    if (!settings.sidebarOpen && shell.contains(document.activeElement)) noteViewRef.current?.focusEditor?.();
  }, [settings.sidebarOpen, loaded]);

  return (
    <div className={`app${settings.sidebarOpen ? '' : ' sidebar-hidden'}${resizing ? ' is-resizing' : ''}`}>
      <TitleBar
        sidebarOpen={settings.sidebarOpen}
        sidebarWidth="var(--sidebar-w)"
        onToggleSidebar={() => update({ sidebarOpen: !settings.sidebarOpen })}
        canBack={canBack}
        canForward={canForward}
        onBack={() => go(-1)}
        onForward={() => go(1)}
        crumbs={crumbs}
        onCrumb={(path) => {
          if (!settings.sidebarOpen) update({ sidebarOpen: true });
          requestAnimationFrame(() => sidebarRef.current?.revealFolder(path));
        }}
        onSearch={() => setPalette({ pages: [] })}
      />
      <div className="main">
        {loaded && (
          <>
            {/* Stays mounted while closed so it can slide; inert keeps it out of
                the tab order and away from the pointer. */}
            <div className="sidebar-shell" ref={sidebarShellRef}>
            <Sidebar
              ref={sidebarRef}
              store={store}
              vault={vault}
              vaults={vaults}
              activeId={activeId}
              settings={settings}
              updateSettings={update}
              expanded={expanded}
              setExpanded={setExpanded}
              actions={actions}
            />
            </div>
            <div className="sidebar-resizer" role="separator" aria-orientation="vertical" onPointerDown={startResize} onDoubleClick={() => update({ sidebarWidth: 264 })} />
          </>
        )}
        <main className="content">
          {!loaded ? (
            <div className="loading"><div className="spinner" /></div>
          ) : active ? (
            <NoteView
              ref={noteViewRef}
              note={active}
              store={store}
              settings={settings}
              context={editorContext}
              onDocChange={onDocChange}
              onRename={(title) => actions.renameNote(active.id, title)}
              onOpen={(id) => open(id, { focus: true })}
              onKeepScratch={() => actions.keepScratch(active.id)}
              saveState={store.saveState}
            />
          ) : (
            <EmptyState hasNotes={store.list.length > 0} onNew={() => actions.newNote(null)} onSearch={() => setPalette({ pages: [] })} />
          )}
          {graphOpen && loaded && <GraphView store={store} activeId={activeId} onOpen={(id) => open(id, { focus: true })} onClose={() => setGraphOpen(false)} />}
        </main>
      </div>

      {palette && (
        <CommandPalette
          initialPages={palette.pages}
          buildGroups={paletteSource}
          vimKeys={settings.vimKeys}
          onClose={() => {
            setPalette(null);
            requestAnimationFrame(() => {
              if (!document.activeElement || document.activeElement === document.body) noteViewRef.current?.focusEditor();
            });
          }}
        />
      )}
      {settingsOpen && (
        <Settings
          initialSection={settingsOpen}
          settings={settings}
          update={update}
          vaults={vaults}
          currentVaultId={vault.id}
          vaultActions={app.vaultActions}
          onClose={() => setSettingsOpen(null)}
        />
      )}
      <input
        ref={fileInputRef}
        type="file"
        multiple
        hidden
        onChange={(event) => {
          const files = [...(event.target.files || [])];
          event.target.value = '';
          const view = attachView.current || noteViewRef.current?.editor?.view;
          if (view && files.length) attachFiles(view, files);
        }}
      />
    </div>
  );
}
