// One of the user's windows as a window of its own on the desktop: its
// pieces under a small title bar. It reads the vault itself, and writes what
// its pieces change (a ticked task, a captured line, a note shown in it) like
// the main window does. Everything else a piece can do, such as opening a
// note, it asks the main window for, by message; both say when they've
// written, so the other reads again. It never writes the layout or settings.
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { backend } from '../lib/backend.js';
import { loadSettings } from '../lib/settings.js';
import { toast } from '../lib/toast.js';
import { VaultStore } from '../state/vaultStore.js';
import { interfaceStore, useInterface } from '../state/interfaceStore.js';
import { createEditorContext } from '../ui/editorContext.js';
import { useLook } from '../ui/look.js';
import { DialogHost } from '../ui/Dialog.jsx';
import { MenuHost } from '../ui/Menu.jsx';
import { detectPlatform, MinimalBar, ResizeEdges, setShellPlatform } from '../ui/TitleBar.jsx';
import Toaster from '../ui/Toaster.jsx';
import Tooltip from '../ui/Tooltip.jsx';
import { IconCustomize } from '../ui/icons.js';
import { Canvas, PieceContext } from './pieces.jsx';
import { captureText, dailyPath, tickTask } from './noteActions.js';

const DOC_SYNC_MS = 120;
const CLOSE_FLUSH_MS = 1500;
const errorText = (error) => String(error?.message || error);

const params = new URLSearchParams(location.search);
const windowId = params.get('canvas');
const vaultId = params.get('vault');

export default function CanvasWindow() {
  const [settings, setSettings] = useState(null);
  const [vaults, setVaults] = useState([]);
  const [store, setStore] = useState(null);
  const [activeId, setActiveId] = useState(null);
  const doc = useInterface((iface) => (iface.value ? iface.doc('window', windowId) : null));
  useLook(settings);

  const platform = useMemo(() => {
    const os = detectPlatform('');
    setShellPlatform(os);
    if (params.has('software')) document.documentElement.dataset.render = 'software';
    return os;
  }, []);

  const latest = useRef({});
  latest.current = { settings, store, activeId };

  useEffect(() => {
    let alive = true;
    (async () => {
      const [loaded, info] = await Promise.all([loadSettings(), backend.listVaults(), interfaceStore.load()]);
      const vault = info.vaults.find((item) => item.id === vaultId);
      if (!alive) return;
      setVaults(info.vaults);
      setSettings(loaded);
      if (!vault) return;
      const opened = new VaultStore(vault);
      await opened.load();
      if (alive) setStore(opened);
    })().catch((error) => toast(`Couldn’t open the notes: ${errorText(error)}`, { tone: 'error' }));
    return () => {
      alive = false;
    };
  }, []);

  // ---- Edits in a note it shows (as in Workspace.jsx) ------------------------------

  const pending = useRef(null);
  const flushPending = useCallback(() => {
    const item = pending.current;
    if (!item) return;
    clearTimeout(item.timer);
    pending.current = null;
    item.view.qnPendingChange = false;
    if (latest.current.store?.get(item.id)) latest.current.store.updateContent(item.id, item.view.state.doc.toString());
  }, []);
  const onDocChange = useCallback((id, view) => {
    if (!id) return;
    if (pending.current && (pending.current.id !== id || pending.current.view !== view)) flushPending();
    view.qnPendingChange = true;
    const item = pending.current || { id, view };
    clearTimeout(item.timer);
    item.timer = setTimeout(flushPending, DOC_SYNC_MS);
    pending.current = item;
    setActiveId(id);
  }, [flushPending]);

  useEffect(() => {
    if (!store) return undefined;
    const save = async () => {
      flushPending();
      await store.flush();
    };
    let alive = true;
    const undo = [];
    const keep = (promise) => promise?.then?.((fn) => (alive ? undo.push(fn) : fn?.()));
    keep(backend.window.onCloseRequested(() => Promise.race([save().catch(() => {}), new Promise((resolve) => setTimeout(resolve, CLOSE_FLUSH_MS))])));
    keep(backend.onWindowMessage((message) => {
      if (message?.kind === 'vault' && message.vault === store.vault.id) {
        flushPending();
        store.refresh().catch(() => {});
      } else if (message?.kind === 'interface') interfaceStore.load();
      else if (message?.kind === 'settings') loadSettings().then(setSettings);
    }));
    const onFocus = () => {
      flushPending();
      store.refresh().catch(() => {});
    };
    window.addEventListener('focus', onFocus);
    window.addEventListener('beforeunload', save);
    let wasPending = false;
    undo.push(store.subscribe(() => {
      const now = Boolean(store.saveState.pending);
      if (wasPending && !now) backend.tellWindows({ kind: 'vault', vault: store.vault.id });
      wasPending = now;
    }));
    return () => {
      alive = false;
      window.removeEventListener('focus', onFocus);
      window.removeEventListener('beforeunload', save);
      for (const fn of undo) fn?.();
    };
  }, [store]);

  // ---- What its pieces work with ------------------------------------------------------

  const actions = useMemo(() => {
    const here = {
      dailyPath: (day) => dailyPath(latest.current.settings, day),
      async capture(options) {
        const { store: notes, settings: now } = latest.current;
        flushPending();
        try {
          const note = await captureText(notes, now, options);
          if (!note) toast('That note is gone. Choose another in Customize.', { tone: 'error' });
          else toast(options.target === 'new' ? `Created “${note.title}”` : `Added to “${note.title}”`);
          return Boolean(note);
        } catch (error) {
          toast(`Couldn’t save that: ${errorText(error)}`, { tone: 'error' });
          return false;
        }
      },
      setTask(id, task, done) {
        flushPending();
        if (!tickTask(latest.current.store, id, task, done)) toast('That task has changed since', { tone: 'error' });
      },
      async renameNote(id, title) {
        flushPending();
        try {
          await latest.current.store.renameNote(id, title);
          return true;
        } catch (error) {
          toast(`Couldn’t rename: ${errorText(error)}`, { tone: 'error' });
          return false;
        }
      },
      openUrl: (url) => backend.openUrl(url).catch((error) => toast(errorText(error), { tone: 'error' })),
      back: () => false,
      forward: () => false,
      focusSidebar: () => {},
      focusTitle: () => {}
    };
    // The rest is the main window's to do.
    return new Proxy(here, {
      get: (own, name) => own[name] || (typeof name === 'string' ? async (...args) => {
        flushPending();
        await latest.current.store?.flush();
        await backend.tellWindows({ kind: 'action', vault: vaultId, name, args: JSON.parse(JSON.stringify(args)) });
      } : undefined)
    });
  }, []);

  const editorContext = useMemo(() => createEditorContext({
    store: () => latest.current.store,
    vaultId: () => vaultId,
    activeId: () => latest.current.activeId,
    settings: () => latest.current.settings,
    actions: () => actions,
    attach: () => toast('Attach files in the main window')
  }), []);

  const env = useMemo(() => store && settings && {
    store,
    vault: store.vault,
    vaults,
    settings,
    actions,
    activeId,
    editorContext,
    onDocChange,
    canBack: false,
    canForward: false,
    columns: { left: false, right: false },
    filesSide: null
  }, [store, vaults, settings, activeId, onDocChange]);

  const ready = settings && interfaceStore.value;
  const name = doc?.name || params.get('title') || 'Quicknote';
  useEffect(() => {
    document.title = name;
  }, [name]);
  return (
    <div className="window-page">
      <MinimalBar title={name}>
        {doc && <button type="button" className="icon-button" aria-label="Customize" data-tip="Customize" onClick={() => actions.customize({ kind: 'window', id: windowId })}><IconCustomize /></button>}
      </MinimalBar>
      {env && doc && <PieceContext.Provider value={env}><div className="canvas-scroll"><Canvas doc={doc} kind="window" fluid /></div></PieceContext.Provider>}
      {ready && !doc && <div className="dock-empty"><p>This window was deleted.</p></div>}
      <ResizeEdges platform={platform} />
      <Toaster />
      <Tooltip />
      <MenuHost />
      <DialogHost />
    </div>
  );
}
