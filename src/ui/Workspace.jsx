// An open vault: the shell drawn from the chosen layout (custom/Shell.jsx:
// bars, side columns, floating pieces), the dock in the middle of it (notes,
// outline, linked mentions, graph, settings and the user's windows as panels
// you can tab, split, drag, float and dock; its top tab bars are the
// window's top bar), and the overlays (command palette, Customize mode).
// Owns navigation (each note tab keeps its own back/forward history), the
// actions every part of the interface shares, and the global shortcuts. In
// scratchpad mode it is only a scratch note under a small bar.
import React, { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { VaultStore } from '../state/vaultStore.js';
import { backend } from '../lib/backend.js';
import { loadWorkspace, saveWorkspace } from '../lib/settings.js';
import { joinPath, baseName, noteLocation, parentPath } from '../lib/noteFile.js';
import { linkTextFor } from '../lib/noteLinks.js';
import { createScratchNote } from '../lib/scratchNotes.js';
import { canStep, forgetInHistory, notePanelId, pushHistory, startHistory, stepHistory, TOOL_PANELS } from '../lib/layout.js';
import { isBound, matches, SHORTCUTS } from '../lib/shortcuts.js';
import { toast } from '../lib/toast.js';
import { writeClipboard } from '../lib/clipboard.js';
import { attachFiles } from '../editor/interactions.js';
import { MinimalBar } from './TitleBar.jsx';
import Dock, { isNotePanel, leaveTab, placeOverlays } from './Dock.jsx';
import { useColumns } from './columns.js';
import NoteView from './NoteView.jsx';
import Sidebar, { draggedItem } from './Sidebar.jsx';
import CommandPalette from './CommandPalette.jsx';
import { SettingsContext } from './Settings.jsx';
import ConflictResolver from './ConflictResolver.jsx';
import { syncManager } from '../lib/sync/manager.js';
import { askHeldDeletes } from './heldDeletes.js';
import { promptDialog } from './Dialog.jsx';
import { createPaletteSource } from './paletteCommands.js';
import Shell, { columnShown, hasOwnBar } from '../custom/Shell.jsx';
import { FilesContext, PieceContext } from '../custom/pieces.jsx';
import Customize from '../custom/Customize.jsx';
import { interfaceStore, useInterface } from '../state/interfaceStore.js';
import { chooseLayout, getDoc, setDoc, walk } from '../lib/interface.js';
import { captureText, dailyNote, dailyPath, tickTask } from '../custom/noteActions.js';
import { createEditorContext } from './editorContext.js';
import { useNoteEdits, useOutsideChanges } from './useNoteEdits.js';

const LAYOUT_VERSION = 1;
const BACKUP_NOTICE_MS = 4000;
const errorText = (error) => String(error?.message || error);

// What a window on the desktop asked for while its vault wasn't open.
let asked = null;

// Settings that only change how things look reach the page through CSS (see
// applySettings), not through React.
const LOOK_SETTINGS = new Set(['theme', 'accent', 'customThemes', 'uiFont', 'editorFont', 'monoFont', 'monospaceNotes', 'aStyle', 'fontSize', 'lineHeight', 'readableWidth', 'reducedMotion', 'shape']);

// The settings for the dock and the shell's pieces: the same object until one
// of the others changes, so that picking a theme doesn't render every panel
// and note again.
function useShellSettings(settings) {
  const shell = useRef(settings);
  if (Object.keys(settings).some((key) => !LOOK_SETTINGS.has(key) && settings[key] !== shell.current[key])) shell.current = settings;
  return shell.current;
}

export default function Workspace({ vault, vaults, settings, update, app, platform, scratchRequests, foreground = true, scratchMode = false, onExitScratch, onReady: onShellReady, openSettingsAt = null, onSettingsOpened }) {
  const store = useMemo(() => new VaultStore(vault), [vault.id]);
  useSyncExternalStore(useCallback((listener) => store.subscribe(listener), [store]), () => store.version);
  const [loaded, setLoaded] = useState(false);
  const [expanded, setExpanded] = useState(() => new Set());
  const [recent, setRecent] = useState([]);
  const [palette, setPalette] = useState(null); // { pages }
  const [customizing, setCustomizing] = useState(null); // what Customize mode shows: { kind, id }
  const [resolving, setResolving] = useState(null); // vault id whose sync conflicts are shown
  const [dockTick, setDockTick] = useState(0);
  const bump = useCallback(() => setDockTick((n) => n + 1), []);

  const dockRef = useRef(null); // the dock's API
  const currentPanelRef = useRef(null); // the note tab in charge (the last one used)
  const views = useRef(new Map()); // note panel id -> NoteView handle
  const sidebarRef = useRef(null);
  const fileInputRef = useRef(null);
  const attachView = useRef(null);
  const saved = useRef(null); // the workspace as loaded
  const [dockReady, setDockReady] = useState(false);
  const settingsRef = useRef(settings);
  settingsRef.current = settings;
  const activeRef = useRef(foreground);
  activeRef.current = foreground;
  const scratchModeRef = useRef(scratchMode);
  scratchModeRef.current = scratchMode;

  // ---- The shell ----------------------------------------------------------------

  // Its pieces draw themselves; this only has what else is in it.
  const layout = useInterface((iface) => iface.frame(vault.id));
  const layoutRef = useRef(layout);
  layoutRef.current = layout;
  const ownBar = hasOwnBar(layout);
  const leftShown = columnShown(layout, 'left');
  const rightShown = columnShown(layout, 'right');
  const columnsShown = useMemo(() => ({ left: leftShown, right: rightShown }), [leftShown, rightShown]);
  // Changes to the layout the user made with the shell itself (a column's
  // edge, its toggle) rather than in Customize mode.
  const changeColumn = useCallback((side, patch) => {
    const id = layoutRef.current.id;
    interfaceStore.update((iface) => setDoc(iface, 'layout', id, (doc) => ({ ...doc, columns: { ...doc.columns, [side]: { ...doc.columns[side], ...patch } } })));
  }, []);
  const columns = useColumns({
    columns: { left: { shown: leftShown, width: layout.columns.left.width }, right: { shown: rightShown, width: layout.columns.right.width } },
    ownBar,
    active: !scratchMode,
    layoutId: layout.id,
    dockRef,
    placeOverlays,
    onResize: (side, width) => changeColumn(side, { width })
  });
  const { layoutDock, settleDock } = columns;
  // How wide the top-right tab bar is (see sizeOf in Dock.jsx): search
  // shrinks to an icon when it's narrow.
  const [endSize, setEndSize] = useState(3);
  const filesSide = ['left', 'right'].find((side) => layout.zones[side].some((item) => item.type === 'files')) || null;

  // ---- The current note tab ----------------------------------------------------------

  const currentNotePanel = () => {
    const dock = dockRef.current;
    if (!dock) return null;
    const current = currentPanelRef.current && dock.getPanel(currentPanelRef.current);
    if (current) return current;
    const fallback = dock.panels.find(isNotePanel) || null;
    currentPanelRef.current = fallback?.id || null;
    return fallback;
  };
  const currentPanel = currentNotePanel();
  const activeId = currentPanel?.params?.noteId || null;
  const active = activeId ? store.get(activeId) : null;
  const history = currentPanel?.params?.history || null;
  const exists = (id) => Boolean(store.get(id));
  const canBack = Boolean(history && canStep(history, -1, exists));
  const canForward = Boolean(history && canStep(history, 1, exists));
  const currentView = () => {
    const panel = currentNotePanel();
    return panel ? views.current.get(panel.id) : null;
  };

  const latest = useRef({});
  latest.current = { store, activeId, settings, vault, vaults, recent };

  // ---- Edits from the editor -------------------------------------------------------

  const { flushPending, onDocChange } = useNoteEdits(store);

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
      saved.current = workspace;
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
    }, store);
    return () => {
      flushPending();
      store.flush();
    };
  }, [store]);

  // Sync: this vault syncs through its store (saves are flushed first, and
  // a save brings a sync). A conflict found in it is announced.
  useEffect(() => {
    if (!loaded || scratchMode) return undefined;
    const detach = syncManager.attach(vault.id, store, async () => {
      flushPending();
      await store.flush();
    }, flushPending);
    const unlistenHeld = syncManager.onHeld((vaultId, held) => {
      if (vaultId !== vault.id) return;
      toast(`${held.count} of ${held.total} files are gone here. They’re kept on your other devices until you decide.`, {
        duration: 15000,
        action: { label: 'Review', run: () => askHeldDeletes(vaultId, held) }
      });
    });
    const unlisten = syncManager.onConflict((vaultId, conflict) => {
      if (vaultId !== vault.id) return;
      toast(`Sync conflict in “${noteLocation(conflict.path).title}”`, {
        duration: 10000,
        action: { label: 'Resolve', run: () => openResolver(vault.id) }
      });
    });
    return () => {
      detach();
      unlistenHeld();
      unlisten();
    };
  }, [store, loaded, scratchMode]);

  // Backups: said once that they can be set up, and whenever a daily one fails.
  useEffect(() => {
    if (!loaded || scratchMode || !foreground || !backend.backups) return undefined;
    let alive = true;
    const told = new Set();
    const settingsAction = (label) => ({ label, run: () => actionsRef.current.openSettings('backups') });
    const check = (info) => {
      const error = info?.folder && info.vaults[vault.id]?.error;
      if (!alive || !error || told.has(error)) return;
      told.add(error);
      toast(`Backup problem: ${error}`, { tone: 'error', duration: 12000, action: settingsAction('Open settings') });
    };
    const timer = setTimeout(async () => {
      const info = await backend.backups.get().catch(() => null);
      if (!alive || !info) return;
      check(info);
      if (info.folder || info.asked || !store.list.some((note) => !note.scratch)) return;
      backend.backups.update({ asked: true }).catch(() => {});
      toast('Quicknote can back up your notes every day, to a folder you choose.', { duration: 20000, action: settingsAction('Set up') });
    }, BACKUP_NOTICE_MS);
    const listening = backend.backups.onChanged(check);
    return () => {
      alive = false;
      clearTimeout(timer);
      listening.then((stop) => stop?.());
    };
  }, [store, loaded, scratchMode, foreground]);

  // Onboarding's "Set up sync" opens its settings once the vault is up.
  useEffect(() => {
    if (!loaded || !openSettingsAt) return;
    if (!dockReady) return;
    actionsRef.current.openSettings(openSettingsAt);
    onSettingsOpened?.();
  }, [loaded, dockReady, openSettingsAt]);

  const openResolver = useCallback(async (vaultId = vault.id) => {
    flushPending();
    await store.flush().catch(() => {});
    setResolving(vaultId);
  }, [store]);

  useOutsideChanges(store, flushPending);

  const expandedRef = useRef(expanded);
  expandedRef.current = expanded;
  const persist = useCallback(() => {
    const dock = dockRef.current;
    if (!dock) return;
    const { activeId: id, store: s, recent: list } = latest.current;
    const note = id && s.get(id);
    let layout = null;
    try {
      layout = dock.toJSON();
    } catch {
      layout = null;
    }
    saveWorkspace(vault.id, {
      openNote: note && !note.scratch ? id : null,
      expanded: [...expandedRef.current],
      recent: list.slice(0, 20),
      layout,
      layoutVersion: LAYOUT_VERSION,
      currentPanel: currentPanelRef.current
    });
  }, [vault.id]);

  useEffect(() => {
    if (loaded) persist();
  }, [loaded, activeId, expanded, recent]);

  // ---- Panels -----------------------------------------------------------------------

  const notePanelsShowing = (id) => (dockRef.current?.panels || []).filter((panel) => isNotePanel(panel) && panel.params?.noteId === id);

  // A new note tab. Without a position it joins the other note tabs (or an
  // empty group).
  const addNotePanel = (id, position) => {
    const dock = dockRef.current;
    const note = store.get(id);
    let where = position;
    if (!where) {
      const host = currentNotePanel()?.group
        || dock.groups.find((group) => group.api.location.type === 'grid' && !group.panels.length)
        || dock.groups.find((group) => group.api.location.type === 'grid' && group.panels.some(isNotePanel));
      if (host) where = { referenceGroup: host };
      else if (dock.groups.length) where = { direction: 'left' };
    }
    const panel = dock.addPanel({
      id: notePanelId(),
      component: 'note',
      title: note?.title || 'Untitled',
      params: { noteId: id, history: startHistory(id) },
      ...(where ? { position: where } : {})
    });
    return panel;
  };

  // Shows a note in an existing note tab.
  const showNote = (panel, id, push) => {
    const h = panel.params?.history;
    panel.api.updateParameters({ noteId: id, history: push ? pushHistory(h, id) : (h?.stack?.includes(id) ? h : startHistory(id)) });
    panel.api.setTitle(store.get(id)?.title || 'Untitled');
  };

  const pendingFocus = useRef(null);
  const setCurrent = (panel) => {
    currentPanelRef.current = panel?.id || null;
  };

  // Opens a note in the current note tab, or `where`: 'tab' for a new tab,
  // 'right' / 'below' for a split beside it.
  const open = useCallback((id, { focus = false, push = true, select = false, where } = {}) => {
    const dock = dockRef.current;
    const { store: s } = latest.current;
    if (!dock || !s.get(id)) return;
    flushPending();
    let panel = currentNotePanel();
    if (!where) {
      const sibling = panel?.group.panels.find((other) => isNotePanel(other) && other.params?.noteId === id);
      if (sibling) panel = sibling;
      else if (panel) showNote(panel, id, push);
      else panel = addNotePanel(id);
    } else if (where === 'tab') {
      panel = addNotePanel(id, panel ? { referenceGroup: panel.group } : undefined);
    } else {
      panel = addNotePanel(id, panel ? { referencePanel: panel.id, direction: where } : undefined);
    }
    if (!panel.api.isActive) panel.api.setActive();
    setCurrent(panel);
    setRecent((list) => [id, ...list.filter((other) => other !== id)].slice(0, 20));
    // Carried out once the note has rendered (see below): a frame isn't
    // always enough, and a title selected before React puts the new title in
    // loses its selection.
    if (focus || select) pendingFocus.current = { panelId: panel.id, select };
    bump();
  }, [flushPending]);

  useEffect(() => {
    const target = pendingFocus.current;
    if (!target) return undefined;
    let tries = 0;
    let frame = 0;
    const attempt = () => {
      if (pendingFocus.current !== target) return;
      const view = views.current.get(target.panelId);
      if (view) {
        pendingFocus.current = null;
        if (target.select) view.focusTitle(true);
        else view.focusEditor();
        if (target.line) actionsRef.current.jumpToLine(target.line);
        return;
      }
      tries += 1;
      if (tries < 30) frame = requestAnimationFrame(attempt);
      else pendingFocus.current = null;
    };
    frame = requestAnimationFrame(attempt);
    return () => cancelAnimationFrame(frame);
  });

  const go = useCallback((dir) => {
    const panel = currentNotePanel();
    if (!panel) return false;
    const next = stepHistory(panel.params?.history, dir, (id) => Boolean(latest.current.store.get(id)));
    if (!next) return false;
    flushPending();
    const id = next.stack[next.index];
    panel.api.updateParameters({ noteId: id, history: next });
    panel.api.setTitle(latest.current.store.get(id)?.title || 'Untitled');
    if (!panel.api.isActive) panel.api.setActive();
    pendingFocus.current = { panelId: panel.id, select: false };
    bump();
    return true;
  }, [flushPending]);

  // Before a note goes away: each tab showing it steps back (or forward) to
  // another note, or closes when it has nowhere to go (the last note tab
  // shows any other note instead).
  const leave = (id) => {
    const dock = dockRef.current;
    if (!dock) return;
    const s = latest.current.store;
    const other = (candidate) => candidate !== id && Boolean(s.get(candidate));
    for (const panel of notePanelsShowing(id)) {
      const before = panel.params?.history;
      const next = stepHistory(before, -1, other) || stepHistory(before, 1, other);
      if (next) {
        const target = next.stack[next.index];
        const h = forgetInHistory(next, id);
        panel.api.updateParameters({ noteId: target, history: { ...h, index: Math.max(0, h.stack.lastIndexOf(target, next.index)) } });
        panel.api.setTitle(s.get(target)?.title || 'Untitled');
      } else if (dock.panels.filter(isNotePanel).length > 1) {
        panel.api.close();
      } else {
        const fallback = s.list.find((note) => note.id !== id && !note.scratch);
        if (fallback) panel.api.updateParameters({ noteId: fallback.id, history: startHistory(fallback.id) });
        else panel.api.close();
      }
    }
    bump();
  };

  // ---- The side columns --------------------------------------------------------------

  // The layout is the state; the column follows it (see useColumns).
  const setColumnOpen = (side, open) => {
    const now = layoutRef.current;
    if (open && !now.zones[side].length) {
      toast(`Nothing is in the ${side} column yet`, { action: { label: 'Customize', run: () => actionsRef.current.customize() } });
      return;
    }
    if (now.columns[side].open !== open) changeColumn(side, { open });
  };
  // The files sit in a column, float, or aren't in this layout at all.
  const filesPlace = () => {
    for (const { piece, zone } of walk(interfaceStore.layout(vault.id))) if (piece.type === 'files') return zone;
    return null;
  };
  const revealFiles = () => {
    const zone = filesPlace();
    if (zone === 'left' || zone === 'right') setColumnOpen(zone, true);
    return Boolean(zone);
  };
  const filesShown = () => {
    const zone = filesPlace();
    return zone === 'left' || zone === 'right' ? columnShown(layoutRef.current, zone) : Boolean(zone);
  };
  const setFilesOpen = (open) => {
    const zone = filesPlace();
    if (zone === 'left' || zone === 'right') setColumnOpen(zone, open);
    else if (!zone) toast('This layout has no files list', { action: { label: 'Customize', run: () => actionsRef.current.customize() } });
  };

  // Outline, linked mentions, graph: toggled. The graph opens among the
  // notes; the others at the right edge, together.
  const togglePanel = (kind) => {
    const dock = dockRef.current;
    if (!dock) return;
    if (kind === 'files') {
      setFilesOpen(!filesShown());
      return;
    }
    const existing = dock.getPanel(kind);
    if (existing) {
      flushPending();
      if (existing.api.isActive) existing.api.close();
      else existing.api.setActive();
      bump();
      return;
    }
    let position;
    if (kind === 'graph') {
      const host = currentNotePanel()?.group;
      position = host ? { referenceGroup: host } : undefined;
    } else {
      const sibling = dock.getPanel(kind === 'outline' ? 'backlinks' : 'outline');
      position = sibling ? { referenceGroup: sibling.group } : { direction: 'right' };
    }
    dock.addPanel({
      id: kind,
      component: kind,
      title: TOOL_PANELS[kind].title,
      // Tool panels come and go under the same id; the always-mounted
      // renderer would keep a stale overlay for a reused id.
      renderer: 'onlyWhenVisible',
      ...(position ? { position } : {}),
      ...(kind === 'graph' ? {} : { initialWidth: 260 })
    });
    bump();
  };

  // Another kind of panel (settings, a window of the user's), as a tab beside
  // the open ones or floating.
  const addToolPanel = (kind, { title, params, float = null }) => {
    const dock = dockRef.current;
    const host = float ? null : dock.activeGroup?.api.location.type === 'grid' ? dock.activeGroup : currentNotePanel()?.group;
    const box = document.querySelector('.dock')?.getBoundingClientRect();
    const width = Math.min(float?.width || 0, (box?.width || 900) - 32);
    const height = Math.min((float?.height || 0) + 40, (box?.height || 600) - 32);
    const panel = dock.addPanel({
      // A new id each time: the always-mounted renderer keeps a closed
      // panel's place under its id.
      id: `${kind}-${notePanelId().slice(5)}`,
      component: kind,
      title,
      params,
      ...(float
        ? { floating: { width, height, x: Math.max(16, ((box?.width || 900) - width) / 2), y: Math.max(16, ((box?.height || 600) - height) / 2) } }
        : host ? { position: { referenceGroup: host } } : {})
    });
    if (!panel.api.isActive) panel.api.setActive();
    bump();
    return panel;
  };

  const openSettings = (section = null) => {
    const dock = dockRef.current;
    if (!dock) return;
    const existing = dock.panels.find((panel) => panel.id.startsWith('settings-'));
    if (existing) {
      // `at`: asked again for the section it was opened at before.
      if (section) existing.api.updateParameters({ section, at: Date.now() });
      if (!existing.api.isActive) existing.api.setActive();
      bump();
      return;
    }
    flushPending();
    addToolPanel('settings', { title: 'Settings', params: { section: section || 'appearance' } });
  };

  // A window of the user's: `how` is 'tab', 'float' or 'desktop' (a window
  // of its own on the desktop); without one, as it was made to open.
  const openWindow = (id, how) => {
    const dock = dockRef.current;
    const doc = getDoc(interfaceStore.value, 'window', id);
    if (!doc || !dock) return;
    const as = how || doc.opensAs;
    if (as === 'desktop') {
      backend.openCanvasWindow({ id, vault: vault.id, title: doc.name, width: doc.width, height: doc.height, onTop: doc.onTop })
        .catch((error) => toast(`Couldn’t open the window: ${errorText(error)}`, { tone: 'error' }));
      return;
    }
    const existing = !how && dock.panels.find((panel) => panel.id.startsWith('canvas-') && panel.params?.windowId === id);
    if (existing) {
      if (!existing.api.isActive) existing.api.setActive();
      bump();
      return;
    }
    flushPending();
    addToolPanel('canvas', { title: doc.name, params: { windowId: id }, float: as === 'float' ? doc : null });
  };

  // Another layout for this vault. Opened with it: its window, if it has one.
  const chooseLayoutHere = (id) => {
    const chosen = getDoc(interfaceStore.value, 'layout', id);
    if (!chosen || layoutRef.current.id === id) return;
    interfaceStore.update((iface) => chooseLayout(iface, vault.id, id));
    if (chosen.opens) openWindow(chosen.opens);
  };

  const floatGroup = (group) => {
    const dock = dockRef.current;
    if (!dock) return;
    const rect = document.querySelector('.dock')?.getBoundingClientRect();
    const width = Math.min(560, Math.max(320, Math.round((rect?.width || 900) * 0.45)));
    const height = Math.min(520, Math.max(260, Math.round((rect?.height || 600) * 0.7)));
    dock.addFloatingGroup(group, { width, height, position: { top: 48, right: 48 } });
    bump();
  };

  // Back into the grid, to the right of the notes.
  const dockGroup = (group) => {
    const dock = dockRef.current;
    if (!dock) return;
    const grid = dock.groups.filter((other) => other !== group && other.api.location.type === 'grid');
    if (!grid.length) return;
    const notes = currentNotePanel()?.group;
    const target = notes && notes !== group && notes.api.location.type === 'grid' ? notes : grid[grid.length - 1];
    group.api.moveTo({ group: target, position: 'right' });
    bump();
  };

  const closePanel = (panelId) => {
    const panel = dockRef.current?.getPanel(panelId);
    if (!panel) return;
    flushPending();
    leaveTab(panel);
    panel.api.close();
  };

  const split = (panelId, direction) => {
    const dock = dockRef.current;
    const panel = panelId ? dock?.getPanel(panelId) : currentNotePanel();
    if (!panel || !isNotePanel(panel)) return;
    flushPending();
    const added = addNotePanel(panel.params.noteId, { referencePanel: panel.id, direction });
    added.api.setActive();
    setCurrent(added);
    pendingFocus.current = { panelId: added.id, select: false };
    bump();
  };

  // ---- The dock's life --------------------------------------------------------------

  // With no note open there is still a place for notes, showing the empty
  // state, so a tool panel never takes the whole dock.
  const ensureNoteArea = (dock) => {
    if (dock.panels.some(isNotePanel)) return;
    if (dock.groups.some((group) => !group.panels.length && group.api.location.type === 'grid')) return;
    const grid = dock.groups.filter((group) => group.api.location.type === 'grid');
    if (grid.length) dock.addGroup({ referenceGroup: grid[0], direction: 'left' });
    else dock.addGroup();
  };

  // Layouts saved before the files panel left the dock carry it as a panel
  // (and maybe a group of its own): it goes, and the column takes over.
  const dropLegacyFiles = (dock) => {
    const files = dock.getPanel('files');
    if (!files) return;
    const group = files.group;
    files.api.close();
    if (group && !group.panels.length && dock.groups.includes(group)) dock.removeGroup(group);
  };

  // A scratch note from scratchpad mode, carried into the full window.
  const scratchIdRef = useRef(null);
  const openCarriedScratch = (dock) => {
    const id = scratchIdRef.current;
    if (!id || !latest.current.store.get(id)) return;
    if (dock.panels.some((panel) => isNotePanel(panel) && panel.params?.noteId === id)) return;
    const host = currentNotePanel();
    setCurrent(addNotePanel(id, host ? { referenceGroup: host.group } : undefined));
  };

  const defaultLayout = (dock) => {
    dock.clear();
    const { store: s } = latest.current;
    const first = (saved.current?.openNote && s.get(saved.current.openNote)?.id) || s.list.find((note) => !note.scratch)?.id;
    if (first) setCurrent(addNotePanel(first));
    ensureNoteArea(dock);
  };

  const onReady = (dock) => {
    dockRef.current = dock;
    if (import.meta.env?.DEV) window.qnDock = dock; // for poking at in devtools
    layoutDock();
    const s = latest.current.store;
    const layout = saved.current?.layoutVersion === LAYOUT_VERSION ? saved.current.layout : null;
    let restored = false;
    if (layout) {
      try {
        dock.fromJSON(layout);
        restored = true;
      } catch (error) {
        console.warn('[Workspace] Could not restore the layout:', error);
      }
    }
    if (restored) {
      dropLegacyFiles(dock);
      // Notes that went away while the app was closed (and scratchpads,
      // which aren't kept): their tabs move on or close.
      for (const panel of dock.panels.filter(isNotePanel)) {
        if (s.get(panel.params?.noteId)) continue;
        const h = panel.params?.history;
        const next = stepHistory(h, -1, (id) => Boolean(s.get(id))) || stepHistory(h, 1, (id) => Boolean(s.get(id)));
        if (next) {
          panel.api.updateParameters({ noteId: next.stack[next.index], history: next });
          panel.api.setTitle(s.get(next.stack[next.index]).title || 'Untitled');
        } else panel.api.close();
      }
      for (const group of [...dock.groups]) {
        if (!group.panels.length) dock.removeGroup(group);
      }
      const current = saved.current?.currentPanel && dock.getPanel(saved.current.currentPanel);
      if (current && isNotePanel(current)) setCurrent(current);
      if (!dock.panels.some(isNotePanel)) {
        const first = s.list.find((note) => !note.scratch);
        if (first) setCurrent(addNotePanel(first.id));
      }
      ensureNoteArea(dock);
    } else {
      defaultLayout(dock);
    }
    // A tab of a window that has been deleted since.
    for (const panel of dock.panels.filter((item) => item.id.startsWith('canvas-'))) {
      if (!getDoc(interfaceStore.value, 'window', panel.params?.windowId)) panel.api.close();
    }
    openCarriedScratch(dock);
    currentNotePanel()?.api.setActive();

    dock.onDidActivePanelChange((event) => {
      const panel = event?.panel ?? event;
      if (isNotePanel(panel)) setCurrent(panel);
      bump();
    });
    // Emptied groups go, except one place for notes when none is open (it
    // shows the empty state).
    const tidyGroups = () => {
      const anyNotes = dock.panels.some(isNotePanel);
      let kept = false;
      for (const group of [...dock.groups]) {
        if (group.panels.length) continue;
        if (!anyNotes && !kept && group.api.location.type === 'grid') {
          kept = true;
          continue;
        }
        dock.removeGroup(group);
      }
      if (!anyNotes && !kept) ensureNoteArea(dock);
    };
    dock.onDidRemovePanel((panel) => {
      views.current.delete(panel.id);
      queueMicrotask(tidyGroups);
      if (panel.id === currentPanelRef.current) {
        currentPanelRef.current = null;
        currentNotePanel();
      }
      bump();
    });
    dock.onDidMovePanel(() => queueMicrotask(tidyGroups));
    dock.onDidAddPanel(() => {
      queueMicrotask(tidyGroups);
      bump();
    });
    let timer = 0;
    dock.onDidLayoutChange(() => {
      settleDock();
      clearTimeout(timer);
      timer = setTimeout(persist, 400);
    });
    const first = currentNotePanel();
    if (first) pendingFocus.current = { panelId: first.id, select: false };
    // Laid out at the columns' current widths before it's first shown.
    layoutDock();
    setDockReady(true);
    bump();
  };

  // A note dragged from the files panel: a new tab where it's dropped (or a
  // split, at a group's edge).
  // Over a note's text it stays a link to drop in, so only the tab bars
  // and the edges take it.
  const onUnhandledDragOver = (event) => {
    if (draggedItem()?.kind !== 'note') return;
    if (event.target === 'content' && event.position === 'center') return;
    event.accept();
  };
  const onDidDrop = (event) => {
    const item = draggedItem();
    if (item?.kind !== 'note' || !store.get(item.id)) return;
    const dock = dockRef.current;
    flushPending();
    let position;
    if (event.group) position = event.position === 'center' ? { referenceGroup: event.group } : { referenceGroup: event.group, direction: event.position };
    else if (event.position && event.position !== 'center') position = { direction: event.position };
    const panel = dock.addPanel({
      id: notePanelId(),
      component: 'note',
      title: store.get(item.id).title || 'Untitled',
      params: { noteId: item.id, history: startHistory(item.id) },
      ...(position ? { position } : {})
    });
    panel.api.setActive();
    setCurrent(panel);
    bump();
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
    focusEditor: () => currentView()?.focusEditor(),
    focusTitle: (select) => currentView()?.focusTitle(select),
    focusSidebar: () => {
      if (revealFiles()) requestAnimationFrame(() => sidebarRef.current?.focusTree());
    },
    // Without the files list, the palette searches.
    focusSearch: (text) => {
      if (revealFiles()) requestAnimationFrame(() => sidebarRef.current?.focusSearch(text));
      else setPalette({ pages: [], query: typeof text === 'string' ? text : '' });
    },
    async newNote(folder = null, title = 'Untitled', where) {
      flushPending();
      const at = folder ?? (latest.current.settings.newNoteLocation === 'root' ? '' : currentFolder());
      try {
        const note = await store.createNote({ folder: at, title });
        if (at) setExpanded((current) => new Set([...current, ...at.split('/').map((_, i, parts) => parts.slice(0, i + 1).join('/'))]));
        open(note.id, title === 'Untitled' ? { select: true, where } : { focus: true, where });
        return note;
      } catch (error) {
        toast(`Couldn’t create the note: ${errorText(error)}`, { tone: 'error' });
        return null;
      }
    },
    newScratch() {
      const note = createScratchNote();
      store.addScratch({ ...note, path: '' });
      open(note.id, { focus: true, where: currentNotePanel() ? 'tab' : undefined });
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
      revealFiles();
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
      writeClipboard({ 'text/plain': text }).then((copied) => (copied ? toast(`Copied ${text}`) : toast('Couldn’t copy', { tone: 'error' })));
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
    // Everything typed is in the files, or it throws.
    async saveAll() {
      flushPending();
      await store.flush();
      if (store.saveState.error) throw new Error('a note couldn’t be saved yet');
    },
    // Notes of a backup (lib/backups.js) in place of what's there now, which is
    // backed up first.
    async restoreNotes(items) {
      await actions.saveAll();
      const { unread } = await backend.backups.run(vault.id, 'restore');
      const missed = items.find((item) => unread.includes(store.backedUp(item.path, item.meta)?.path));
      if (missed) throw new Error(`“${missed.title}” can’t be backed up first`);
      const undos = [];
      for (const { path, text } of items) {
        flushPending();
        undos.push((await store.restoreNote(path, text)).undo);
      }
      toast(items.length === 1 ? `Restored “${items[0].title}”` : `Restored ${items.length} notes`, {
        duration: 10000,
        action: {
          label: 'Undo',
          run: async () => {
            flushPending();
            try {
              for (const undo of undos) await undo();
            } catch (error) {
              toast(errorText(error), { tone: 'error', duration: 8000 });
            }
          }
        }
      });
    },
    async deleteNote(id) {
      flushPending();
      const note = store.get(id);
      if (!note) return;
      leave(id);
      for (const view of views.current.values()) view?.forget(id);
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
      for (const note of inside) if (notePanelsShowing(note.id).length) leave(note.id);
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
      const view = currentView()?.editor?.view;
      if (!view) return;
      block.run(view, editorContext);
      view.focus();
    },
    jumpToLine(line) {
      const panel = currentNotePanel();
      const view = panel && views.current.get(panel.id)?.editor?.view;
      if (!view) return;
      const target = view.state.doc.line(Math.max(1, Math.min(view.state.doc.lines, line)));
      if (!panel.api.isActive) panel.api.setActive();
      view.dispatch({ selection: { anchor: target.from }, scrollIntoView: true });
      view.focus();
    },
    // To a line of a note, opening it first.
    openAt(id, line, options = {}) {
      open(id, { focus: true, ...options });
      if (pendingFocus.current) pendingFocus.current = { ...pendingFocus.current, line };
    },
    dailyPath: (day) => dailyPath(settingsRef.current, day),
    async openDaily(day, { where } = {}) {
      flushPending();
      try {
        const note = await dailyNote(store, settingsRef.current, day);
        open(note.id, { focus: true, where });
      } catch (error) {
        toast(`Couldn’t open the note: ${errorText(error)}`, { tone: 'error' });
      }
    },
    // Text from a capture box or an input: to the end of a note, or a new
    // one. Answers whether it was kept.
    async capture({ target, note: id, as, text }) {
      flushPending();
      try {
        const note = await captureText(store, settingsRef.current, { target, note: id, as, text, folder: currentFolder() });
        if (!note) {
          toast('That note is gone. Choose another in Customize.', { tone: 'error' });
          return false;
        }
        toast(target === 'new' ? `Created “${note.title}”` : `Added to “${note.title}”`, { action: { label: 'Open', run: () => open(note.id, { focus: true }) } });
        return true;
      } catch (error) {
        toast(`Couldn’t save that: ${errorText(error)}`, { tone: 'error' });
        return false;
      }
    },
    setTask(id, task, done) {
      flushPending();
      if (!tickTask(store, id, task, done)) toast('That task has changed since', { tone: 'error' });
    },
    openUrl: (url) => editorContext.openUrl(url),
    async reload() {
      flushPending();
      await store.refresh();
      toast('Notes reloaded');
    },
    switchVault: (id) => app.openVault(id),
    addVault: () => app.addVault(),
    openSettings,
    openWindow,
    useLayout: chooseLayoutHere,
    // Customize mode, at the layout or at a component or window.
    customize: (target = null) => {
      if (scratchModeRef.current) return;
      flushPending();
      setPalette(null);
      setCustomizing(target || { kind: 'layout', id: layoutRef.current.id });
    },
    toggleColumn: (side) => setColumnOpen(side, !columnShown(layoutRef.current, side)),
    resolveConflicts: (vaultId) => openResolver(vaultId),
    openGraph: () => togglePanel('graph'),
    togglePanel,
    toggleFiles: () => setFilesOpen(!filesShown()),
    split,
    closePanel,
    closeActive() {
      const panel = dockRef.current?.activePanel || currentNotePanel();
      if (panel) closePanel(panel.id);
    },
    floatGroup,
    dockGroup,
    floatActive() {
      const group = dockRef.current?.activeGroup;
      if (!group) return;
      if (group.api.location.type === 'floating') dockGroup(group);
      else floatGroup(group);
    },
    resetLayout() {
      const dock = dockRef.current;
      if (!dock) return;
      flushPending();
      const id = latest.current.activeId;
      dock.clear();
      revealFiles();
      const first = (id && store.get(id) && id) || store.list.find((note) => !note.scratch)?.id;
      if (first) setCurrent(addNotePanel(first));
      ensureNoteArea(dock);
      bump();
    },
    panelOpen: (kind) => (kind === 'files' ? filesShown() : Boolean(dockRef.current?.getPanel(kind))),
    activeIsFloating: () => dockRef.current?.activeGroup?.api.location.type === 'floating',
    openPalette: (pages = []) => setPalette({ pages })
  };
  const actionsRef = useRef(actions);
  actionsRef.current = actions;
  // The same actions as one object that never changes, for the parts that
  // render only when what they show does (the dock, the files column).
  const steadyActions = useMemo(
    () => Object.fromEntries(Object.keys(actions).map((name) => [name, (...args) => actionsRef.current[name](...args)])),
    []
  );

  // ---- The editor's view of the app ----------------------------------------------

  const editorContext = useMemo(() => createEditorContext({
    store: () => latest.current.store,
    vaultId: () => latest.current.vault.id,
    activeId: () => latest.current.activeId,
    settings: () => latest.current.settings,
    actions: () => actionsRef.current,
    attach(view) {
      attachView.current = view;
      fileInputRef.current?.click();
    },
    flush: flushPending
  }), []);

  // ---- Global shortcuts -----------------------------------------------------------

  useEffect(() => {
    const blocked = () => document.querySelector('.dialog-backdrop, .modal-backdrop, .palette-backdrop, .customize, .shortcut-binding.is-recording');
    // App shortcuts win over the editor's (CodeMirror binds Alt+arrows and
    // Ctrl+G itself), so they're handled on the way down.
    const onShortcut = (event) => {
      // Not while another vault's workspace takes over, nor in scratchpad
      // mode (no shell to drive).
      if (!activeRef.current || scratchModeRef.current || blocked()) return;
      const a = actionsRef.current;
      const run = (fn) => {
        event.preventDefault();
        event.stopPropagation();
        fn();
      };
      // SHORTCUTS is live: it holds the user's bindings from Settings.
      if (matches(event, SHORTCUTS.palette) || (matches(event, 'Mod-o') && !isBound('Mod-o'))) run(() => setPalette({ pages: [] }));
      else if (matches(event, SHORTCUTS.commands)) run(() => setPalette({ pages: [{ id: 'commands', title: 'Commands', placeholder: 'Run a command…' }] }));
      else if (matches(event, SHORTCUTS.newNote)) run(() => a.newNote(null));
      else if (matches(event, SHORTCUTS.newTab)) run(() => a.newNote(null, 'Untitled', 'tab'));
      else if (matches(event, SHORTCUTS.newFolder)) run(() => a.newFolderAndRename(a.currentFolder()));
      else if (matches(event, SHORTCUTS.search)) run(() => a.focusSearch());
      else if (matches(event, SHORTCUTS.toggleSidebar)) run(() => a.toggleFiles());
      else if (matches(event, SHORTCUTS.graph)) run(() => a.togglePanel('graph'));
      else if (matches(event, SHORTCUTS.outline)) run(() => a.togglePanel('outline'));
      else if (matches(event, SHORTCUTS.settings)) run(() => a.openSettings());
      else if (matches(event, SHORTCUTS.customize)) run(() => a.customize());
      else if (matches(event, SHORTCUTS.back)) run(() => a.back());
      else if (matches(event, SHORTCUTS.forward)) run(() => a.forward());
      else if (matches(event, SHORTCUTS.closeTab)) run(() => a.closeActive());
      else if (matches(event, SHORTCUTS.splitRight)) run(() => a.split(null, 'right'));
      else if (matches(event, SHORTCUTS.nextTab) || (event.ctrlKey && !event.shiftKey && event.key === 'Tab')) run(() => dockRef.current?.activateNext());
      else if (matches(event, SHORTCUTS.previousTab) || (event.ctrlKey && event.shiftKey && event.key === 'Tab')) run(() => dockRef.current?.activatePrevious());
      else if (matches(event, SHORTCUTS.pin) && latest.current.activeId) {
        const note = latest.current.store.get(latest.current.activeId);
        if (note && !note.scratch) run(() => a.pin(note.id, !note.pinned));
      } else if (matches(event, SHORTCUTS.rename) && !event.target.closest?.('.tree') && latest.current.activeId) run(() => a.focusTitle(true));
    };
    // Escape outside the editor and sidebar (which handle their own): back,
    // or to the sidebar when there's nowhere to go back to.
    const onEscape = (event) => {
      if (!activeRef.current || scratchModeRef.current) return;
      if (event.key !== 'Escape' || event.defaultPrevented || blocked()) return;
      if (event.target.closest?.('.cm-editor, .sidebar, input, textarea, .graph-view, .menu, .dv-dockview')) return;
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
      if (!activeRef.current || scratchModeRef.current) return;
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

  // `quicknote --scratchpad` while running: a new scratch note (in
  // scratchpad mode the window simply comes to the front).
  useEffect(() => scratchRequests?.subscribe(() => {
    if (activeRef.current && !scratchModeRef.current) actionsRef.current.newScratch();
  }), [scratchRequests]);

  // The user's windows on the desktop (custom/CanvasWindow.jsx): they ask for
  // what only this window can do, and say when they changed a note; this one
  // says when it did.
  const runAsked = ({ name, args }) => {
    flushPending();
    // It may be about a note that window just made.
    store.refresh().catch(() => {}).then(() => actionsRef.current[name](...(Array.isArray(args) ? args : [])));
  };
  useEffect(() => {
    let alive = true;
    let unlisten = null;
    backend.onWindowMessage?.((message) => {
      if (!activeRef.current || !message) return;
      if (message.kind === 'vault' && message.vault === store.vault.id) {
        flushPending();
        store.refresh().catch(() => {});
      } else if (message.kind === 'action' && Object.hasOwn(actionsRef.current, message.name)) {
        backend.window.focus?.().catch(() => {});
        if (message.vault === store.vault.id) runAsked(message);
        else {
          // A window of another vault: that vault first (see below).
          asked = message;
          app.openVault(message.vault);
        }
      }
    })?.then?.((fn) => {
      if (alive) unlisten = fn;
      else fn?.();
    });
    let wasPending = false;
    const unsubscribe = store.subscribe(() => {
      const { pending: now } = store.saveState;
      if (wasPending && !now) backend.tellWindows?.({ kind: 'vault', vault: store.vault.id });
      wasPending = Boolean(now);
    });
    return () => {
      alive = false;
      unlisten?.();
      unsubscribe();
    };
  }, [store]);

  // ---- Scratchpad mode -------------------------------------------------------------
  // One scratch note fills the window. Kept as a note, or when the app is
  // launched again without --scratchpad, the whole app takes over (the note
  // comes along as a tab).

  const [scratchId, setScratchId] = useState(null);
  useEffect(() => {
    if (!scratchMode || !loaded || scratchId) return;
    const note = createScratchNote();
    store.addScratch({ ...note, path: '' });
    scratchIdRef.current = note.id;
    setScratchId(note.id);
  }, [scratchMode, loaded]);
  const scratchNote = scratchId ? store.get(scratchId) : null;
  useEffect(() => {
    if (scratchMode && scratchNote && !scratchNote.scratch) onExitScratch?.();
  }, [scratchMode, scratchNote?.scratch]);
  useEffect(() => {
    if (!scratchMode && scratchId && dockRef.current) openCarriedScratch(dockRef.current);
  }, [scratchMode]);

  // Ready to be shown: the dock laid out, or the scratch note in place.
  const shellReady = loaded && (scratchMode ? Boolean(scratchNote) : dockReady);
  useEffect(() => {
    if (!shellReady) return;
    onShellReady?.();
    if (asked?.vault !== vault.id) return;
    const message = asked;
    asked = null;
    runAsked(message);
  }, [shellReady]);

  // ---- Render ---------------------------------------------------------------------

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
    layoutId: layout.id,
    actions
  }), [store.version, active, settings, vaults, recent, canBack, canForward, layout]);

  const registerView = useCallback((panelId, handle) => {
    if (handle) views.current.set(panelId, handle);
    else views.current.delete(panelId);
  }, []);

  // What the dock's panels show. It stays the same object until some of that
  // changes, so opening Settings or the palette renders no panel again.
  const shellSettings = useShellSettings(settings);
  const editorSettings = layout.note;
  const dockValue = useMemo(() => ({
    store,
    settings: shellSettings,
    parts: editorSettings,
    actions: steadyActions,
    editorContext,
    onDocChange,
    registerView,
    activeId,
    // The top-right tab bar carries the top bar's end over it.
    corner: !ownBar && !rightShown,
    hasSearch: layout.zones.end.some((item) => item.type === 'search'),
    reportEnd: setEndSize
  }), [store, store.version, shellSettings, editorSettings, onDocChange, activeId, dockTick, ownBar, rightShown, layout.zones.end]);

  // What the shell's pieces work with. They follow the notes on their own.
  const env = useMemo(() => ({
    store,
    vault,
    vaults,
    settings: shellSettings,
    actions: steadyActions,
    activeId,
    editorContext,
    onDocChange,
    canBack,
    canForward,
    columns: columnsShown,
    filesSide,
    searchSize: ownBar || rightShown ? 3 : endSize
  }), [store, vault, vaults, shellSettings, activeId, onDocChange, canBack, canForward, columnsShown, filesSide, ownBar, rightShown, endSize]);
  const files = useMemo(() => loaded && (
    <Sidebar
      ref={sidebarRef}
      store={store}
      version={store.version}
      vault={vault}
      vaults={vaults}
      activeId={activeId}
      settings={shellSettings}
      updateSettings={update}
      expanded={expanded}
      setExpanded={setExpanded}
      actions={steadyActions}
    />
  ), [loaded, store, store.version, vault, vaults, activeId, shellSettings, update, expanded]);

  const settingsValue = useMemo(() => ({
    settings,
    update,
    vaults,
    currentVaultId: vault.id,
    vaultActions: app.vaultActions,
    onResolveConflicts: steadyActions.resolveConflicts,
    onCustomize: steadyActions.customize,
    notes: { store, flush: steadyActions.saveAll, restore: steadyActions.restoreNotes }
  }), [store, settings, update, vaults, vault.id, app]);

  const dockHandlers = useRef({});
  dockHandlers.current = { onReady, onDidDrop, onUnhandledDragOver };
  const dock = useMemo(() => (
    <Dock
      value={dockValue}
      onReady={(api) => dockHandlers.current.onReady(api)}
      onDidDrop={(event) => dockHandlers.current.onDidDrop(event)}
      onUnhandledDragOver={(event) => dockHandlers.current.onUnhandledDragOver(event)}
    />
  ), [dockValue]);

  const registerScratchView = useCallback((handle) => registerView('scratch', handle), []);
  useEffect(() => {
    if (scratchMode && scratchNote) requestAnimationFrame(() => views.current.get('scratch')?.focusEditor());
  }, [scratchMode, Boolean(scratchNote)]);

  if (scratchMode) {
    return (
      <div className="app is-scratchpad">
        <MinimalBar title="Scratchpad Note" />
        <div className="main">
          {scratchNote ? (
            <NoteView
              ref={registerScratchView}
              note={scratchNote}
              store={store}
              settings={settings}
              context={editorContext}
              onDocChange={onDocChange}
              onRename={() => Promise.resolve(false)}
              onOpen={() => {}}
              onKeepScratch={() => actions.keepScratch(scratchNote.id)}
            />
          ) : (
            <div className="loading" />
          )}
        </div>
      </div>
    );
  }

  return (
    <SettingsContext.Provider value={settingsValue}>
      <PieceContext.Provider value={env}>
        <FilesContext.Provider value={files}>
          <Shell layout={layout} vaultId={vault.id} columns={columns} loaded={loaded} {...(customizing ? { inert: '' } : {})}>
            {loaded ? dock : <div className="dock-placeholder" data-tauri-drag-region />}
          </Shell>
          {customizing && (
            <Customize
              target={customizing}
              vault={vault}
              vaults={vaults}
              appRef={columns.appRef}
              settings={settings}
              update={update}
              onClose={() => {
                setCustomizing(null);
                requestAnimationFrame(() => currentView()?.focusEditor());
              }}
            />
          )}
        </FilesContext.Provider>
      </PieceContext.Provider>
      {palette && (
        <CommandPalette
          initialPages={palette.pages}
          initialQuery={palette.query}
          buildGroups={paletteSource}
          vimKeys={settings.vimKeys}
          onClose={() => {
            setPalette(null);
            requestAnimationFrame(() => {
              if (!document.activeElement || document.activeElement === document.body) currentView()?.focusEditor();
            });
          }}
        />
      )}
      {resolving && (
        <ConflictResolver
          vaultId={resolving}
          vaultName={vaults.find((item) => item.id === resolving)?.name}
          onClose={() => setResolving(null)}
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
          const view = attachView.current || currentView()?.editor?.view;
          if (view && files.length) attachFiles(view, files);
        }}
      />
    </SettingsContext.Provider>
  );
}
