// An open vault: the title bar, the dock (notes, files, outline, linked
// mentions and graph as panels you can tab, split, drag, float and dock), and
// the overlays (command palette, settings). Owns navigation (each note tab
// keeps its own back/forward history), the actions every part of the
// interface shares, and the global shortcuts.
import React, { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { VaultStore } from '../state/vaultStore.js';
import { backend } from '../lib/backend.js';
import { loadWorkspace, saveWorkspace } from '../lib/settings.js';
import { joinPath, baseName, parentPath } from '../lib/noteFile.js';
import { linkTextFor, noteLinkSuggestions } from '../lib/noteLinks.js';
import { createScratchNote } from '../lib/scratchNotes.js';
import { canStep, forgetInHistory, notePanelId, pushHistory, startHistory, stepHistory, TOOL_PANELS } from '../lib/layout.js';
import { isBound, matches, SHORTCUTS } from '../lib/shortcuts.js';
import { toast } from '../lib/toast.js';
import { attachFiles } from '../editor/interactions.js';
import TitleBar from './TitleBar.jsx';
import Dock, { isNotePanel } from './Dock.jsx';
import { draggedItem } from './Sidebar.jsx';
import CommandPalette from './CommandPalette.jsx';
import Settings from './Settings.jsx';
import { promptDialog } from './Dialog.jsx';
import { createPaletteSource } from './paletteCommands.js';

const DOC_SYNC_MS = 120;
const LAYOUT_VERSION = 1;
const errorText = (error) => String(error?.message || error);
const reducedMotion = () => document.documentElement.dataset.motion === 'reduced' || window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

// Tweens a docked group's width (the files panel opening and closing). The
// dock lays out on every step, as a CSS width transition would.
function tweenWidth(group, from, to, done) {
  if (reducedMotion() || from === to) {
    group.api.setSize({ width: to });
    done?.();
    return;
  }
  const start = performance.now();
  const duration = 220;
  const ease = (t) => 1 - Math.pow(1 - t, 4);
  const step = (now) => {
    const t = Math.min(1, (now - start) / duration);
    group.api.setSize({ width: Math.round(from + (to - from) * ease(t)) });
    if (t < 1) requestAnimationFrame(step);
    else done?.();
  };
  requestAnimationFrame(step);
}

export default function Workspace({ vault, vaults, settings, update, app, platform, scratchRequests }) {
  const store = useMemo(() => new VaultStore(vault), [vault.id]);
  useSyncExternalStore(useCallback((listener) => store.subscribe(listener), [store]), () => store.version);
  const [loaded, setLoaded] = useState(false);
  const [expanded, setExpanded] = useState(() => new Set());
  const [recent, setRecent] = useState([]);
  const [palette, setPalette] = useState(null); // { pages }
  const [settingsOpen, setSettingsOpen] = useState(null); // section
  const [, setDockTick] = useState(0);
  const bump = useCallback(() => setDockTick((n) => n + 1), []);

  const dockRef = useRef(null); // the dock's API
  const currentPanelRef = useRef(null); // the note tab in charge (the last one used)
  const views = useRef(new Map()); // note panel id -> NoteView handle
  const sidebarRef = useRef(null);
  const fileInputRef = useRef(null);
  const pending = useRef(null); // { id, view, timer }
  const attachView = useRef(null);
  const saved = useRef(null); // the workspace as loaded
  // A stored width that would leave no room for notes (saved by an earlier
  // version) falls back to the default.
  const filesWidth = useRef(settings.sidebarWidth >= 160 && settings.sidebarWidth <= Math.max(320, window.innerWidth - 240) ? settings.sidebarWidth : 264);
  // A width is worth remembering when it leaves room for notes beside it
  // (with nothing else docked, the files panel briefly fills the window).
  const recordFilesWidth = (group) => {
    const total = dockRef.current?.width || 0;
    if (group.width > 80 && (!total || group.width <= total - 240)) filesWidth.current = group.width;
  };
  const sliding = useRef(false); // the files panel is opening or closing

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

  // Changes made outside QuickNote, picked up when the window comes back.
  useEffect(() => {
    const onFocus = () => {
      flushPending();
      store.refresh().catch(() => {});
    };
    window.addEventListener('focus', onFocus);
    return () => window.removeEventListener('focus', onFocus);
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

  const filesGroup = () => dockRef.current?.getPanel('files')?.group || null;
  const filesShown = () => {
    const group = filesGroup();
    return Boolean(group && group.api.isVisible);
  };

  // A docked files panel keeps its width when other panels come and go.
  const keepFilesWidth = () => {
    const group = filesGroup();
    if (sliding.current) return;
    if (group && group.api.location.type === 'grid' && group.api.isVisible && group.width !== filesWidth.current) {
      group.api.setSize({ width: filesWidth.current });
    }
  };

  // A new note tab. Without a position it joins the other note tabs (or takes
  // the place beside the files panel).
  const addNotePanel = (id, position) => {
    const dock = dockRef.current;
    const note = store.get(id);
    let where = position;
    if (!where) {
      const host = currentNotePanel()?.group
        || dock.groups.find((group) => group.api.location.type === 'grid' && !group.panels.some((panel) => panel.id === 'files'));
      if (host) where = { referenceGroup: host };
      else if (dock.getPanel('files')) where = { referencePanel: 'files', direction: 'right' };
    }
    const panel = dock.addPanel({
      id: notePanelId(),
      component: 'note',
      title: note?.title || 'Untitled',
      params: { noteId: id, history: startHistory(id) },
      ...(where ? { position: where } : {})
    });
    keepFilesWidth();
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

  // ---- The files panel --------------------------------------------------------------

  const addFilesPanel = () => {
    const dock = dockRef.current;
    const panel = dock.addPanel({
      id: 'files',
      component: 'files',
      title: TOOL_PANELS.files.title,
      renderer: 'onlyWhenVisible',
      position: { direction: 'left' },
      initialWidth: filesWidth.current
    });
    panel.group.api.setConstraints({ minimumWidth: 0 });
    // Shown in its group, but the note keeps the focus.
    const note = currentNotePanel();
    if (note && note.group !== panel.group) note.api.setActive();
    return panel;
  };

  // Opening and closing the files panel slides it (when it's docked alone
  // at an edge); otherwise it simply comes and goes.
  const setFilesOpen = (open) => {
    const dock = dockRef.current;
    if (!dock) return;
    const panel = dock.getPanel('files');
    if (open) {
      if (!panel) {
        const group = addFilesPanel().group;
        if (group.api.location.type === 'grid') slide(group, 0, filesWidth.current);
      } else if (!panel.group.api.isVisible) {
        const group = panel.group;
        group.api.setConstraints({ minimumWidth: 0 });
        group.api.setVisible(true);
        slide(group, 0, filesWidth.current);
      } else {
        panel.api.setActive();
      }
    } else if (panel) {
      const group = panel.group;
      const docked = group.api.location.type === 'grid' && dock.groups.filter((other) => other.api.location.type === 'grid').length > 1;
      if (docked && group.panels.length === 1) {
        if (!sliding.current) recordFilesWidth(group);
        group.api.setConstraints({ minimumWidth: 0 });
        slide(group, group.width, 0, () => {
          group.api.setVisible(false);
          currentNotePanel()?.api.setActive();
        });
      } else {
        panel.api.close();
      }
    }
    if (latest.current.settings.sidebarOpen !== open) update({ sidebarOpen: open });
    bump();
  };

  // The neighbour beside the files panel takes (or gives) the width, as
  // when its edge is dragged.
  const slide = (group, from, to, done) => {
    sliding.current = true;
    group.api.setSize({ width: from });
    tweenWidth(group, from, to, () => {
      sliding.current = false;
      done?.();
    });
  };

  const revealFiles = () => {
    if (!filesShown()) setFilesOpen(true);
    else dockRef.current?.getPanel('files')?.api.setActive();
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
    keepFilesWidth();
    bump();
  };

  const floatGroup = (group) => {
    const dock = dockRef.current;
    if (!dock) return;
    const rect = document.querySelector('.dock')?.getBoundingClientRect();
    const width = Math.min(560, Math.max(320, Math.round((rect?.width || 900) * 0.45)));
    const height = Math.min(520, Math.max(260, Math.round((rect?.height || 600) * 0.7)));
    dock.addFloatingGroup(group, { width, height, position: { top: 48, right: 48 } });
    keepFilesWidth();
    bump();
  };

  // Back into the grid: the files panel to the left edge, anything else to
  // the right of the notes.
  const dockGroup = (group) => {
    const dock = dockRef.current;
    if (!dock) return;
    const grid = dock.groups.filter((other) => other !== group && other.api.location.type === 'grid');
    if (!grid.length) return;
    const hasFiles = group.panels.some((panel) => panel.id === 'files');
    if (hasFiles) {
      const leftmost = [...grid].sort((a, b) => a.element.getBoundingClientRect().left - b.element.getBoundingClientRect().left)[0];
      group.api.moveTo({ group: leftmost, position: 'left' });
      requestAnimationFrame(keepFilesWidth);
    } else {
      const notes = currentNotePanel()?.group;
      const target = notes && notes !== group && notes.api.location.type === 'grid' ? notes : grid[grid.length - 1];
      group.api.moveTo({ group: target, position: 'right' });
    }
    bump();
  };

  const closePanel = (panelId) => {
    const panel = dockRef.current?.getPanel(panelId);
    if (!panel) return;
    if (panelId === 'files') {
      setFilesOpen(false);
      return;
    }
    flushPending();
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
  // state, so the files panel never takes the whole window.
  const ensureNoteArea = (dock) => {
    if (dock.panels.some(isNotePanel)) return;
    if (dock.groups.some((group) => !group.panels.length && group.api.location.type === 'grid')) return;
    const files = filesGroup();
    if (files && files.api.location.type === 'grid') dock.addGroup({ referenceGroup: files, direction: 'right' });
    else dock.addGroup({ direction: 'right' });
  };

  const defaultLayout = (dock) => {
    dock.clear();
    if (latest.current.settings.sidebarOpen) addFilesPanel();
    const { store: s } = latest.current;
    const first = (saved.current?.openNote && s.get(saved.current.openNote)?.id) || s.list.find((note) => !note.scratch)?.id;
    if (first) setCurrent(addNotePanel(first));
    ensureNoteArea(dock);
    keepFilesWidth();
  };

  const onReady = (dock) => {
    dockRef.current = dock;
    if (import.meta.env?.DEV) window.qnDock = dock; // for poking at in devtools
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
      const files = dock.getPanel('files');
      if (files) {
        files.group.api.setConstraints({ minimumWidth: 0 });
        if (files.group.api.isVisible) recordFilesWidth(files.group);
      }
      if (latest.current.settings.sidebarOpen && !files) addFilesPanel();
      if (latest.current.settings.sidebarOpen && files && !files.group.api.isVisible) files.group.api.setVisible(true);
      if (!latest.current.settings.sidebarOpen && files?.group.api.isVisible) {
        if (files.group.panels.length === 1 && files.group.api.location.type === 'grid') files.group.api.setVisible(false);
        else files.api.close();
      }
      const current = saved.current?.currentPanel && dock.getPanel(saved.current.currentPanel);
      if (current && isNotePanel(current)) setCurrent(current);
      if (!dock.panels.some(isNotePanel)) {
        const first = s.list.find((note) => !note.scratch);
        if (first) setCurrent(addNotePanel(first.id));
      }
      ensureNoteArea(dock);
      keepFilesWidth();
    } else {
      defaultLayout(dock);
    }
    if (scratchRequests?.takeInitial()) {
      const note = createScratchNote();
      s.addScratch({ ...note, path: '' });
      const host = currentNotePanel();
      setCurrent(addNotePanel(note.id, host ? { referenceGroup: host.group } : undefined));
    }
    currentNotePanel()?.api.setActive();

    dock.onDidActivePanelChange((event) => {
      const panel = event?.panel ?? event;
      if (isNotePanel(panel)) setCurrent(panel);
      bump();
    });
    // Emptied groups go, except one place for notes when none is open (it
    // shows the empty state instead of the files panel taking the window).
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
      if (!anyNotes && !kept) {
        ensureNoteArea(dock);
        keepFilesWidth();
      }
    };
    dock.onDidRemovePanel((panel) => {
      views.current.delete(panel.id);
      queueMicrotask(tidyGroups);
      if (panel.id === currentPanelRef.current) {
        currentPanelRef.current = null;
        currentNotePanel();
      }
      // Checked a moment later: a reset removes the files panel and adds it
      // straight back.
      if (panel.id === 'files') queueMicrotask(() => {
        if (!dock.getPanel('files') && latest.current.settings.sidebarOpen) update({ sidebarOpen: false });
      });
      requestAnimationFrame(keepFilesWidth);
      bump();
    });
    dock.onDidMovePanel(() => queueMicrotask(tidyGroups));
    dock.onDidAddPanel((panel) => {
      if (panel.id === 'files') panel.group.api.setConstraints({ minimumWidth: 0 });
      queueMicrotask(tidyGroups);
      bump();
    });
    let timer = 0;
    dock.onDidLayoutChange(() => {
      const group = filesGroup();
      if (!sliding.current && group && group.api.location.type === 'grid' && group.api.isVisible) recordFilesWidth(group);
      clearTimeout(timer);
      timer = setTimeout(() => {
        persist();
        const width = Math.round(filesWidth.current);
        if (width !== latest.current.settings.sidebarWidth && width >= 160) update({ sidebarWidth: width });
      }, 400);
    });
    const first = currentNotePanel();
    if (first) pendingFocus.current = { panelId: first.id, select: false };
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
    keepFilesWidth();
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
    openGraph: () => togglePanel('graph'),
    togglePanel,
    toggleFiles: () => setFilesOpen(!filesShown()),
    split,
    closePanel,
    closeActive() {
      let panel = dockRef.current?.activePanel;
      if (panel?.id === 'files' && !filesShown()) panel = currentNotePanel();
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
      addFilesPanel();
      if (!latest.current.settings.sidebarOpen) update({ sidebarOpen: true });
      const first = (id && store.get(id) && id) || store.list.find((note) => !note.scratch)?.id;
      if (first) setCurrent(addNotePanel(first));
      keepFilesWidth();
      bump();
    },
    panelOpen: (kind) => (kind === 'files' ? filesShown() : Boolean(dockRef.current?.getPanel(kind))),
    activeIsFloating: () => dockRef.current?.activeGroup?.api.location.type === 'floating',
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

  // The sidebar setting, changed elsewhere (Settings, the palette).
  useEffect(() => {
    if (!dockRef.current) return;
    if (settings.sidebarOpen !== filesShown()) setFilesOpen(settings.sidebarOpen);
  }, [settings.sidebarOpen]);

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

  const chrome = {
    sidebarOpen: dockRef.current ? filesShown() : settings.sidebarOpen,
    onToggleSidebar: () => actions.toggleFiles(),
    canBack,
    canForward,
    onBack: () => go(-1),
    onForward: () => go(1),
    onSearch: () => setPalette({ pages: [] })
  };

  const dockValue = {
    chrome,
    store,
    settings,
    actions,
    editorContext,
    onDocChange,
    registerView,
    sidebarRef,
    activeId,
    sidebarProps: {
      store,
      vault,
      vaults,
      activeId,
      settings,
      updateSettings: update,
      expanded,
      setExpanded,
      actions
    }
  };

  return (
    <div className={`app${loaded ? '' : ' has-titlebar'}`}>
      {!loaded && <TitleBar {...chrome} />}
      <div className="main">
        {!loaded ? (
          <div className="loading"><div className="spinner" /></div>
        ) : (
          <Dock value={dockValue} onReady={onReady} onDidDrop={onDidDrop} onUnhandledDragOver={onUnhandledDragOver} />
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
          const view = attachView.current || currentView()?.editor?.view;
          if (view && files.length) attachFiles(view, files);
        }}
      />
    </div>
  );
}
