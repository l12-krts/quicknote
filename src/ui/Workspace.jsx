// An open vault: the files column at the left (a fixed part of the window,
// resized by its edge, sliding open and closed), the dock (notes, outline,
// linked mentions and graph as panels you can tab, split, drag, float and
// dock; its top tab bars are the window's top bar), and the overlays (command
// palette, settings). Owns navigation (each note tab keeps its own
// back/forward history), the actions every part of the interface shares, and
// the global shortcuts. In scratchpad mode it is only a scratch note under a
// small bar.
import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { VaultStore } from '../state/vaultStore.js';
import { backend } from '../lib/backend.js';
import { loadWorkspace, saveWorkspace } from '../lib/settings.js';
import { joinPath, baseName, encodeNoteFile, noteLocation, parentPath } from '../lib/noteFile.js';
import { linkTextFor, noteLinkSuggestions } from '../lib/noteLinks.js';
import { createScratchNote } from '../lib/scratchNotes.js';
import { canStep, forgetInHistory, notePanelId, pushHistory, startHistory, stepHistory, TOOL_PANELS } from '../lib/layout.js';
import { isBound, matches, SHORTCUTS } from '../lib/shortcuts.js';
import { drawsInSoftware, prefersReducedMotion } from '../lib/motion.js';
import { toast } from '../lib/toast.js';
import { attachFiles } from '../editor/interactions.js';
import { MinimalBar, WindowEnd, WindowStart } from './TitleBar.jsx';
import Dock, { isNotePanel, leaveTab, placeOverlays } from './Dock.jsx';
import NoteView from './NoteView.jsx';
import Sidebar, { draggedItem } from './Sidebar.jsx';
import CommandPalette from './CommandPalette.jsx';
import Settings from './Settings.jsx';
import ConflictResolver from './ConflictResolver.jsx';
import { syncManager } from '../lib/sync/manager.js';
import { askHeldDeletes } from './heldDeletes.js';
import { promptDialog } from './Dialog.jsx';
import { createPaletteSource } from './paletteCommands.js';

const DOC_SYNC_MS = 120;
const LAYOUT_VERSION = 1;
const errorText = (error) => String(error?.message || error);

// The files column: its width limits, and the slide.
const FILES_DEFAULT = 264;
const FILES_MIN = 180;
const FILES_MAX = 560;
const NOTES_MIN = 280; // room the column always leaves for the dock
const SLIDE_MS = 200;
const SLIDE_EASE = 'cubic-bezier(0.23, 1, 0.32, 1)'; // --ease-out
// What keeps its place on screen while the files column slides (see
// slideFiles): the tab strips, the header buttons, and each panel's page.
const SLIDE_ANCHORS = '.dv-tabs-and-actions-container > .dv-scrollable, .dock-header-end, .note-column, .status-bar > *, .tool-panel, .graph-view, .empty-state-inner';
const filesLimit = () => Math.max(FILES_MIN, Math.min(FILES_MAX, window.innerWidth - NOTES_MIN));
const clampFiles = (width) => Math.round(Math.max(FILES_MIN, Math.min(filesLimit(), width)));

// Settings that only change how things look reach the page through CSS (see
// applySettings), not through React.
const LOOK_SETTINGS = new Set(['theme', 'accent', 'customThemes', 'uiFont', 'editorFont', 'monoFont', 'monospaceNotes', 'aStyle', 'fontSize', 'lineHeight', 'readableWidth', 'reducedMotion', 'sidebarWidth']);

// The settings for the dock and the files column: the same object until one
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
  const [settingsOpen, setSettingsOpen] = useState(null); // section
  const [resolving, setResolving] = useState(null); // vault id whose sync conflicts are shown
  const [dockTick, setDockTick] = useState(0);
  const bump = useCallback(() => setDockTick((n) => n + 1), []);

  const dockRef = useRef(null); // the dock's API
  const currentPanelRef = useRef(null); // the note tab in charge (the last one used)
  const views = useRef(new Map()); // note panel id -> NoteView handle
  const sidebarRef = useRef(null);
  const fileInputRef = useRef(null);
  const pending = useRef(null); // { id, view, timer }
  const attachView = useRef(null);
  const saved = useRef(null); // the workspace as loaded
  const [dockReady, setDockReady] = useState(false);
  const settingsRef = useRef(settings);
  settingsRef.current = settings;
  const activeRef = useRef(foreground);
  activeRef.current = foreground;
  const scratchModeRef = useRef(scratchMode);
  scratchModeRef.current = scratchMode;

  // ---- The files column ---------------------------------------------------------
  // Its width is set straight on the element, and the dock is laid out in
  // the same frame (its own resize observer would lag a frame behind,
  // showing a seam).
  //
  // Showing or hiding it lays nothing out frame by frame: laying out every
  // editor again in every frame is far too slow in WebKitGTK. The dock takes
  // its new width at once; the column, and what the dock shows (tab strips,
  // note pages, status bars), start where they were on screen and glide into
  // place with transforms, which the compositor runs on its own.

  const appRef = useRef(null);
  const columnRef = useRef(null);
  const mainRef = useRef(null);
  const startRef = useRef(null);
  const endRef = useRef(null);
  // How wide the top-right tab bar is (see sizeOf in Dock.jsx): search
  // shrinks to an icon when it's narrow.
  const [endSize, setEndSize] = useState(3);
  // The width the column opens to (a stored width wider than the window
  // allows, e.g. saved by an earlier version, is clamped).
  const filesWidth = useRef(clampFiles(settings.sidebarWidth >= 120 ? settings.sidebarWidth : FILES_DEFAULT));
  const shownWidth = useRef(settings.sidebarOpen ? filesWidth.current : 0); // the room it takes now
  const startWidth = useRef(0); // the fixed top-left controls
  const slides = useRef([]); // the running slide animations

  const layoutDock = () => {
    const dock = dockRef.current;
    const el = mainRef.current;
    if (dock && el && el.clientWidth > 0) dock.layout(el.clientWidth, el.clientHeight);
  };

  // The top-left tab bar starts after the fixed controls: what the column
  // doesn't cover of them, it leaves as a gap (see .dock-start-inset). A
  // closed column (width 0) keeps its open width, out of the way.
  const applyFilesWidth = (width) => {
    shownWidth.current = width;
    const open = Math.min(filesWidth.current, filesLimit());
    const column = columnRef.current;
    // Only what's inside the column uses --files-w: set there, dragging the
    // edge doesn't restyle every note.
    if (column) {
      column.style.width = `${width || open}px`;
      column.style.setProperty('--files-w', `${Math.max(width, open)}px`);
    }
    const app = appRef.current;
    const gap = `${Math.max(0, startWidth.current - width)}px`;
    if (app && app.style.getPropertyValue('--start-gap') !== gap) app.style.setProperty('--start-gap', gap);
    layoutDock();
  };

  const slideFiles = (open) => {
    const column = columnRef.current;
    const main = mainRef.current;
    if (!column) {
      shownWidth.current = open ? Math.min(filesWidth.current, filesLimit()) : 0;
      return;
    }
    const animate = Boolean(main) && !prefersReducedMotion() && !drawsInSoftware();
    // Where everything is on screen now (midway, if a slide is running).
    const anchors = animate ? [...main.querySelectorAll(SLIDE_ANCHORS)].filter((el) => !el.parentElement.closest(SLIDE_ANCHORS)) : [];
    const before = anchors.map((el) => el.getBoundingClientRect());
    const columnFrom = column.getBoundingClientRect().left;
    for (const slide of slides.current) slide.cancel();
    slides.current = [];
    column.classList.toggle('is-closed', !open);
    applyFilesWidth(open ? Math.min(filesWidth.current, filesLimit()) : 0);
    const columnTo = open ? 0 : -column.offsetWidth;
    const distance = Math.abs(columnTo - columnFrom);
    if (!animate || distance < 1) {
      column.classList.remove('is-sliding');
      return;
    }
    placeOverlays(dockRef.current);
    const after = anchors.map((el) => el.getBoundingClientRect());
    // Interrupted midway, it carries on from where it is, in the time left.
    const options = { duration: SLIDE_MS * Math.min(1, distance / Math.max(1, column.offsetWidth)), easing: SLIDE_EASE };
    column.classList.add('is-sliding');
    const columnSlide = column.animate([{ transform: `translateX(${columnFrom}px)` }, { transform: `translateX(${columnTo}px)` }], options);
    columnSlide.onfinish = () => column.classList.remove('is-sliding');
    slides.current.push(columnSlide);
    anchors.forEach((el, i) => {
      const dx = before[i].left - after[i].left;
      // What doesn't move stays put, and what wasn't on screen before (or
      // isn't now) just appears.
      if (Math.abs(dx) < 0.5 || !before[i].width || !after[i].width) return;
      slides.current.push(el.animate([{ transform: `translateX(${dx}px)` }, { transform: 'none' }], options));
    });
  };
  useEffect(() => () => {
    for (const slide of slides.current) slide.cancel();
  }, []);

  // The fixed controls' widths (they differ by platform and font, and search
  // shrinks to an icon): the tab bars leave them room.
  useLayoutEffect(() => {
    const start = startRef.current;
    const end = endRef.current;
    if (!start || !end) return undefined;
    const measure = () => {
      startWidth.current = Math.round(start.getBoundingClientRect().width);
      const app = appRef.current;
      app?.style.setProperty('--start-w', `${startWidth.current}px`);
      app?.style.setProperty('--start-gap', `${Math.max(0, startWidth.current - shownWidth.current)}px`);
      app?.style.setProperty('--end-w', `${Math.round(end.getBoundingClientRect().width)}px`);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(start);
    observer.observe(end);
    return () => observer.disconnect();
  }, [scratchMode]);

  // The column's classes are slideFiles' to set, not React's.
  useLayoutEffect(() => {
    if (scratchMode) return;
    columnRef.current?.classList.toggle('is-closed', !shownWidth.current);
    applyFilesWidth(shownWidth.current);
  }, [scratchMode]);

  // The dock follows its area's size as soon as it changes (before the
  // frame is painted).
  useLayoutEffect(() => {
    const el = mainRef.current;
    if (!el || scratchMode) return undefined;
    const observer = new ResizeObserver(() => layoutDock());
    observer.observe(el);
    return () => observer.disconnect();
  }, [scratchMode, loaded]);

  // A narrower window narrows the column (the stored width stays).
  useEffect(() => {
    const onResize = () => {
      if (!settingsRef.current.sidebarOpen || columnRef.current?.classList.contains('is-sliding')) return;
      const width = Math.min(filesWidth.current, filesLimit());
      if (width !== shownWidth.current) applyFilesWidth(width);
    };
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  // Dragging the column's edge.
  const onSashDown = (event) => {
    if (event.button !== 0) return;
    event.preventDefault();
    const sash = event.currentTarget;
    sash.setPointerCapture(event.pointerId);
    const x = event.clientX;
    const from = shownWidth.current;
    columnRef.current?.classList.add('is-resizing');
    // The dock is laid out again at most once a frame.
    let frame = 0;
    let pointerX = x;
    const place = () => {
      frame = 0;
      const width = clampFiles(from + pointerX - x);
      if (width === filesWidth.current) return;
      filesWidth.current = width;
      applyFilesWidth(width);
    };
    const move = (e) => {
      pointerX = e.clientX;
      if (!frame) frame = requestAnimationFrame(place);
    };
    const up = () => {
      if (frame) {
        cancelAnimationFrame(frame);
        place();
      }
      sash.removeEventListener('pointermove', move);
      sash.removeEventListener('pointerup', up);
      sash.removeEventListener('pointercancel', up);
      columnRef.current?.classList.remove('is-resizing');
      if (filesWidth.current !== settingsRef.current.sidebarWidth) update({ sidebarWidth: filesWidth.current });
    };
    sash.addEventListener('pointermove', move);
    sash.addEventListener('pointerup', up);
    sash.addEventListener('pointercancel', up);
  };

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
    if (pending.current && (pending.current.id !== id || pending.current.view !== view)) flushPending();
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
    });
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

  // Onboarding's "Set up sync" opens its settings once the vault is up.
  useEffect(() => {
    if (!loaded || !openSettingsAt) return;
    setSettingsOpen(openSettingsAt);
    onSettingsOpened?.();
  }, [loaded, openSettingsAt]);

  const openResolver = useCallback(async (vaultId = vault.id) => {
    flushPending();
    await store.flush().catch(() => {});
    setSettingsOpen(null);
    setResolving(vaultId);
  }, [store]);

  // Changes made outside Quicknote, picked up when the window comes back.
  useEffect(() => {
    const onFocus = () => {
      flushPending();
      store.refresh().catch(() => {});
    };
    window.addEventListener('focus', onFocus);
    return () => window.removeEventListener('focus', onFocus);
  }, [store]);

  // Changes an agent made through the MCP server (Settings → Agents), shown
  // at once. A burst of them is one refresh at a time, plus one after.
  useEffect(() => {
    let alive = true;
    let unlisten = null;
    let running = false;
    let again = false;
    const refresh = async () => {
      if (running) {
        again = true;
        return;
      }
      running = true;
      flushPending();
      await store.refresh().catch(() => {});
      running = false;
      if (again && alive) {
        again = false;
        refresh();
      }
    };
    backend.onVaultChanged?.((change) => {
      if (change?.vault === store.vault.id) refresh();
    })?.then?.((fn) => {
      if (alive) unlisten = fn;
      else fn?.();
    });
    return () => {
      alive = false;
      unlisten?.();
    };
  }, [store]);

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

  const filesShown = () => Boolean(latest.current.settings?.sidebarOpen);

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

  // ---- The files column --------------------------------------------------------------

  // The setting is the state; the column follows it (see the effect below).
  const setFilesOpen = (open) => {
    if (latest.current.settings.sidebarOpen !== open) update({ sidebarOpen: open });
  };
  const revealFiles = () => setFilesOpen(true);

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
    if (panelId === 'files') {
      setFilesOpen(false);
      return;
    }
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
      clearTimeout(timer);
      timer = setTimeout(persist, 400);
    });
    const first = currentNotePanel();
    if (first) pendingFocus.current = { panelId: first.id, select: false };
    // Laid out at the column's current width before it's first shown.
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
      revealFiles();
      requestAnimationFrame(() => sidebarRef.current?.focusTree());
    },
    focusSearch: (text) => {
      revealFiles();
      requestAnimationFrame(() => sidebarRef.current?.focusSearch(text));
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
    async reload() {
      flushPending();
      await store.refresh();
      toast('Notes reloaded');
    },
    switchVault: (id) => app.openVault(id),
    addVault: () => app.addVault(),
    openSettings: (section = 'appearance') => setSettingsOpen(section),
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
      if (!latest.current.settings.sidebarOpen) update({ sidebarOpen: true });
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
      // The editor kept typing that clashed with a change from outside:
      // that change is kept (a sync conflict, or a note of its own).
      keepOtherVersion(noteId, content, base = '') {
        const note = s().get(noteId);
        if (note) s().keepOtherVersion({ path: note.path, base: base ? encodeNoteFile(note, base) : '', ours: '', theirs: encodeNoteFile(note, content) });
      },
      openLink(target, options = {}) {
        const found = s().resolve(target);
        if (found) a().open(found.id, { focus: true, where: options.newTab ? 'tab' : undefined });
        else {
          const title = target.split('#')[0].split('/').pop().trim();
          const folder = target.includes('/') ? parentPath(target.split('#')[0]) : '';
          if (title) a().newNote(folder, title, options.newTab ? 'tab' : undefined);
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
      // Changes whenever resolveLink's answers may.
      linksVersion: () => s().version,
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
      else if (matches(event, SHORTCUTS.settings)) run(() => setSettingsOpen('appearance'));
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

  // The files column follows the setting (the toggle, Settings, the palette).
  const firstSlide = useRef(true);
  useLayoutEffect(() => {
    if (firstSlide.current) {
      firstSlide.current = false;
      return;
    }
    slideFiles(settings.sidebarOpen);
  }, [settings.sidebarOpen]);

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
    if (shellReady) onShellReady?.();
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
    actions
  }), [store.version, active, settings, vaults, recent, canBack, canForward]);

  const registerView = useCallback((panelId, handle) => {
    if (handle) views.current.set(panelId, handle);
    else views.current.delete(panelId);
  }, []);

  // What the dock's panels show. It stays the same object until some of that
  // changes, so opening Settings or the palette renders no panel again.
  const shellSettings = useShellSettings(settings);
  const chrome = useMemo(() => ({
    sidebarOpen: settings.sidebarOpen,
    onToggleSidebar: steadyActions.toggleFiles,
    canBack,
    canForward,
    onBack: steadyActions.back,
    onForward: steadyActions.forward,
    onSearch: () => setPalette({ pages: [] })
  }), [settings.sidebarOpen, canBack, canForward]);

  const dockValue = useMemo(() => ({
    chrome,
    store,
    settings: shellSettings,
    actions: steadyActions,
    editorContext,
    onDocChange,
    registerView,
    activeId,
    reportEnd: setEndSize
  }), [chrome, store, store.version, shellSettings, onDocChange, activeId, dockTick]);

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
    <div className="app" ref={appRef}>
      <div className="shell-start" ref={startRef} data-tauri-drag-region>
        <WindowStart {...chrome} />
      </div>
      <aside ref={columnRef} className="files-column" aria-label="Files">
        <div className="files-column-inner">
          <div className="files-column-bar" data-tauri-drag-region />
          {loaded && (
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
          )}
        </div>
        <div className="files-sash" onPointerDown={onSashDown} onDoubleClick={() => {
          filesWidth.current = clampFiles(FILES_DEFAULT);
          applyFilesWidth(filesWidth.current);
          update({ sidebarWidth: filesWidth.current });
        }} />
      </aside>
      <div className="shell-end" ref={endRef}>
        <WindowEnd onSearch={endSize === 0 ? null : chrome.onSearch} compact={endSize <= 2} />
      </div>
      <div className="main" ref={mainRef}>
        {loaded ? (
          dock
        ) : (
          <div className="dock-placeholder" data-tauri-drag-region />
        )}
      </div>

      {palette && (
        <CommandPalette
          initialPages={palette.pages}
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
      {settingsOpen && (
        <Settings
          initialSection={settingsOpen}
          settings={settings}
          update={update}
          vaults={vaults}
          currentVaultId={vault.id}
          vaultActions={app.vaultActions}
          onResolveConflicts={(vaultId) => openResolver(vaultId)}
          onClose={() => setSettingsOpen(null)}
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
    </div>
  );
}
