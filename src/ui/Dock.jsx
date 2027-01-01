// The dock: notes, outline, linked mentions, the graph, settings and the
// user's own windows are panels that can be tabbed, split, dragged to another
// place, floated over the window and docked again (the shell around it is
// drawn from the layout, see custom/Shell.jsx).
// Built on dockview; the workspace owns the dock's API and decides what
// opens where, this file renders the panels, their tabs and the group
// headers.
import React, { createContext, useCallback, useContext, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { DockviewReact } from 'dockview-react';
import NoteView from './NoteView.jsx';
import GraphView from './GraphView.jsx';
import { Mentions, Outline } from './NotePanels.jsx';
import { showMenu } from './Menu.jsx';
import SettingsTab from './Settings.jsx';
import { useProximity } from './proximity.js';
import { Canvas, EditableContext } from '../custom/pieces.jsx';
import { pieceIcon } from '../custom/pieceIcons.js';
import { useInterface } from '../state/interfaceStore.js';
import { TOOL_PANELS } from '../lib/layout.js';
import { keyLabel, SHORTCUTS } from '../lib/shortcuts.js';
import { IconClose, IconDock, IconFloat, IconGraph, IconLink, IconMaximizePanel, IconMore, IconNewNote, IconNote, IconOutline, IconRestore, IconScratch, IconSearch, IconSettings, IconCustomize, IconPopOut, IconSplit, IconSplitDown, IconWindow } from './icons.js';

// What the panels need from the workspace (see Workspace.jsx).
export const DockContext = createContext(null);
const useWorkspace = () => useContext(DockContext);

const TOOL_ICONS = {
  outline: IconOutline,
  backlinks: IconLink,
  graph: IconGraph
};

export const isNotePanel = (panel) => Boolean(panel?.id?.startsWith('note-'));

// Panels render in overlays that dockview moves over their group a frame
// after each layout. This puts the visible ones over their group now, as
// dockview is about to, so the dock can be measured in the frame it was
// laid out (see ui/columns.js).
export function placeOverlays(api) {
  const places = [];
  for (const panel of api?.panels || []) {
    const overlay = panel.view?.content?.element?.parentElement;
    const target = panel.group?.element?.querySelector(':scope > .dv-content-container');
    if (!panel.api.isVisible || !target || !overlay?.classList.contains('dv-render-overlay') || !overlay.parentElement) continue;
    const box = target.getBoundingClientRect();
    const root = overlay.parentElement.getBoundingClientRect();
    if (box.width && box.height) places.push([overlay, box, root]);
  }
  // All read, then all written: one layout.
  for (const [overlay, box, root] of places) {
    overlay.style.left = `${box.left - root.left}px`;
    overlay.style.top = `${box.top - root.top}px`;
    overlay.style.width = `${box.width}px`;
    overlay.style.height = `${box.height}px`;
  }
}

// The visible pages stay over their groups. dockview measures a group once
// per frame and can do it too early (a new group on a busy computer), which
// left its page 60px high: an empty note. So whenever a group or a page gets
// another size, by whoever, the pages are placed again: an observer hears of
// it after everything else in that frame.
function keepPlaced(api) {
  const observer = new ResizeObserver(() => placeOverlays(api));
  const followed = new WeakSet();
  const follow = (el) => {
    if (!el || followed.has(el)) return;
    followed.add(el);
    observer.observe(el);
  };
  const followAll = () => {
    for (const group of api.groups) follow(group.element?.querySelector(':scope > .dv-content-container'));
    for (const panel of api.panels) follow(panel.view?.content?.element?.closest('.dv-render-overlay'));
  };
  followAll();
  api.onDidLayoutChange(followAll);
  return () => observer.disconnect();
}

// ---- Panels ---------------------------------------------------------------------

function NotePanel({ params, api }) {
  const ws = useWorkspace();
  const note = ws.store.get(params.noteId);
  const register = useCallback((handle) => ws.registerView(api.id, handle), [api.id]);
  useEffect(() => {
    const title = note ? note.title || 'Untitled' : 'Missing note';
    if (api.title !== title) api.setTitle(title);
  }, [note?.title, Boolean(note)]);
  if (!note) {
    return (
      <div className="dock-empty">
        <p>This note no longer exists.</p>
      </div>
    );
  }
  return (
    <NoteView
      ref={register}
      note={note}
      store={ws.store}
      settings={ws.settings}
      context={ws.editorContext}
      parts={ws.parts}
      onDocChange={ws.onDocChange}
      onRename={(title) => ws.actions.renameNote(note.id, title)}
      onOpen={(id, options) => ws.actions.open(id, { focus: true, ...options })}
      onKeepScratch={() => ws.actions.keepScratch(note.id)}
    />
  );
}

function GraphPanel() {
  const ws = useWorkspace();
  return <GraphView store={ws.store} activeId={ws.activeId} onOpen={(id, options) => ws.actions.open(id, { focus: true, ...options })} />;
}

function OutlinePanel() {
  const ws = useWorkspace();
  return <Outline store={ws.store} activeId={ws.activeId} actions={ws.actions} />;
}

function BacklinksPanel() {
  const ws = useWorkspace();
  return <Mentions store={ws.store} activeId={ws.activeId} actions={ws.actions} />;
}

// The settings, as a tab like a note.
const SettingsPanel = ({ params }) => <SettingsTab section={params.section} at={params.at} />;

// One of the user's windows. Its pieces are arranged in Customize mode.
function CanvasPanel({ params, api }) {
  const ws = useWorkspace();
  const doc = useInterface((iface) => iface.doc('window', params.windowId));
  useEffect(() => {
    if (doc && api.title !== doc.name) api.setTitle(doc.name);
  }, [doc?.name]);
  if (!doc) return <div className="dock-empty"><p>This window was deleted.</p></div>;
  const empty = !doc.zones.canvas.length;
  return (
    <div className="canvas-panel">
      <EditableContext.Provider value={false}>
        <Canvas doc={doc} kind="window" fluid />
      </EditableContext.Provider>
      {empty && (
        <div className="dock-empty">
          <p>Nothing here yet.</p>
          <button type="button" className="button" onClick={() => ws.actions.customize({ kind: 'window', id: doc.id })}><IconCustomize /> Customize</button>
        </div>
      )}
    </div>
  );
}

// Layouts saved by earlier versions name a files panel; it is taken out
// right after they load.
const LegacyPanel = () => null;

const components = {
  note: NotePanel,
  files: LegacyPanel,
  graph: GraphPanel,
  outline: OutlinePanel,
  backlinks: BacklinksPanel,
  settings: SettingsPanel,
  canvas: CanvasPanel
};

// ---- Tabs and group headers ------------------------------------------------------

function useEvent(subscribe, deps) {
  const [, setTick] = useState(0);
  useEffect(() => {
    const disposables = subscribe(() => setTick((n) => n + 1)).filter(Boolean);
    return () => disposables.forEach((item) => item.dispose());
  }, deps);
}

// ---- Tab motion -------------------------------------------------------------------
// A tab opening grows in from nothing (its neighbours make room as it does),
// a tab closing shrinks away: a stand-in takes its place for the moment it
// takes, so the dock itself closes the panel at once. Tabs that come with a
// layout (startup, a restored vault) just appear.

const TAB_IN_MS = 180;
const TAB_OUT_MS = 140;
const TAB_EASE = 'cubic-bezier(0.23, 1, 0.32, 1)';
// What a tab needs besides its title: padding, icon, close button, gaps
// and its border (see .dock-tab in dock.css).
const TAB_CHROME = 10 + 14 + 6 + 6 + 18 + 6 + 1;
const TAB_MAX = 220;
const tabElements = new Map(); // panel id -> its .dv-tab element
const reducedMotion = () => document.documentElement.dataset.motion === 'reduced' || window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
const MotionContext = createContext(() => false);

// Held at nothing for a frame, while the strip settles around the new tab
// (its title, the squeeze), then grown to the width it gets.
function growIn(tab) {
  const settle = () => tab.getAnimations().forEach((animation) => animation.cancel());
  settle();
  tab.animate([{ maxWidth: '0px', minWidth: '0px', opacity: 0 }], { duration: 1000, fill: 'forwards' });
  requestAnimationFrame(() => {
    settle();
    if (!tab.isConnected) return;
    const width = tab.getBoundingClientRect().width;
    if (!width) return;
    tab.animate(
      [
        { maxWidth: '0px', minWidth: '0px', opacity: 0 },
        { maxWidth: `${width}px`, minWidth: '0px', opacity: 1 }
      ],
      { duration: TAB_IN_MS, easing: TAB_EASE }
    );
  });
}

// Called just before a panel closes.
export function leaveTab(panel) {
  const tab = tabElements.get(panel.id);
  const strip = tab?.parentElement;
  if (!tab || !strip || !tab.isConnected || reducedMotion()) return;
  // The last tab of a group goes with its group (or leaves the empty state).
  if (panel.group?.panels.length <= 1) return;
  const box = tab.getBoundingClientRect();
  if (!box.width) return;
  const ghost = tab.cloneNode(true);
  ghost.classList.remove('dv-active-tab', 'dv-tab--shifting');
  ghost.classList.add('dv-inactive-tab', 'dock-tab-leaving');
  ghost.removeAttribute('draggable');
  ghost.removeAttribute('tabindex');
  ghost.setAttribute('aria-hidden', 'true');
  ghost.style.width = `${box.width}px`;
  strip.insertBefore(ghost, tab.nextSibling);
  const animation = ghost.animate(
    [
      { width: `${box.width}px`, minWidth: '0px', opacity: 1 },
      { width: '0px', minWidth: '0px', opacity: 0 }
    ],
    { duration: TAB_OUT_MS, easing: TAB_EASE, fill: 'forwards' }
  );
  const remove = () => ghost.remove();
  animation.onfinish = remove;
  animation.oncancel = remove;
  setTimeout(remove, TAB_OUT_MS + 200);
}

function Tab({ api, params }) {
  const ws = useWorkspace();
  const animate = useContext(MotionContext);
  const ref = useRef(null);
  useEvent((bump) => [api.onDidTitleChange(bump)], [api]);
  useLayoutEffect(() => {
    const tab = ref.current?.closest('.dv-tab');
    if (!tab) return undefined;
    tabElements.set(api.id, tab);
    if (animate()) growIn(tab);
    return () => {
      if (tabElements.get(api.id) === tab) tabElements.delete(api.id);
    };
  }, [api]);
  const note = params?.noteId ? ws.store.get(params.noteId) : null;
  const canvasIcon = useInterface((iface) => (params?.windowId ? iface.doc('window', params.windowId)?.icon : null));
  const Icon = TOOL_ICONS[api.id]
    || (api.id.startsWith('settings-') ? IconSettings : params?.windowId ? pieceIcon(canvasIcon, IconWindow) : note?.scratch ? IconScratch : IconNote);
  const close = () => ws.actions.closePanel(api.id);
  return (
    <div
      ref={ref}
      className="dock-tab"
      title={api.title}
      onAuxClick={(event) => {
        if (event.button === 1) {
          event.preventDefault();
          close();
        }
      }}
      onMouseDown={(event) => {
        // Middle-click would otherwise start autoscroll on some platforms.
        if (event.button === 1) event.preventDefault();
      }}
    >
      <Icon className="dock-tab-icon" aria-hidden="true" />
      <span className="dock-tab-title">{api.title}</span>
      <button
        type="button"
        className="dock-tab-close"
        aria-label={`Close ${api.title}`}
        onPointerDown={(event) => event.stopPropagation()}
        onMouseDown={(event) => event.stopPropagation()}
        onClick={(event) => {
          event.stopPropagation();
          close();
        }}
      >
        <IconClose />
      </button>
    </div>
  );
}

// Where a group sits in the window: the top row's tab bars are the window's
// top bar (their empty space drags the window); the top-right one carries
// search and the window controls. `size` sorts the group's width into the
// bands that decide how much its header shows.
const sizeOf = (width) => (width < 360 ? 0 : width < 520 ? 1 : width < 680 ? 2 : 3);
const NO_EDGES = { top: false, left: false, right: false, size: 3 };
function useGroupEdges(group, containerApi) {
  const [edges, setEdges] = useState(NO_EDGES);
  useEffect(() => {
    let frame = 0;
    const measure = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        const root = group.element.closest('.dv-dockview');
        let next;
        const box = group.element.getBoundingClientRect();
        if (root && group.api.location.type === 'grid') {
          const outer = root.getBoundingClientRect();
          const shown = box.width > 1 && box.height > 1;
          next = {
            top: shown && Math.abs(box.top - outer.top) < 2,
            left: shown && Math.abs(box.left - outer.left) < 2,
            right: shown && Math.abs(box.right - outer.right) < 2,
            size: sizeOf(box.width)
          };
        } else {
          next = { ...NO_EDGES, size: sizeOf(box.width) };
        }
        const bar = group.element.querySelector('.dv-void-container');
        if (bar) {
          if (next.top) bar.setAttribute('data-tauri-drag-region', '');
          else bar.removeAttribute('data-tauri-drag-region');
        }
        setEdges((prev) => (prev.top === next.top && prev.left === next.left && prev.right === next.right && prev.size === next.size ? prev : next));
      });
    };
    measure();
    const disposables = [
      containerApi.onDidLayoutChange(measure),
      group.api.onDidLocationChange(measure),
      group.api.onDidDimensionsChange?.(measure),
      group.api.onDidVisibilityChange?.(measure)
    ].filter(Boolean);
    window.addEventListener('resize', measure);
    return () => {
      cancelAnimationFrame(frame);
      disposables.forEach((item) => item.dispose());
      window.removeEventListener('resize', measure);
    };
  }, [group, containerApi]);
  return edges;
}

// Before the tabs: room for the window's fixed top-left controls, in the
// top-left group only (dock.css works out which group that is, so it's
// right in the same frame as any layout change). After them the same for
// search and the window controls at the top-right.
function HeaderStart() {
  return <div className="dock-start-inset" data-tauri-drag-region />;
}

// When a group's tabs can't all show in full, they drop their icons (and
// their close buttons until hovered), so the room there is goes to the
// titles. Worked out from the titles' full widths and the room the bar
// leaves, neither of which this changes, so it can't flip back and forth.
function useTabFit(group) {
  useLayoutEffect(() => {
    const header = group.element.querySelector('.dv-tabs-and-actions-container');
    if (!header) return undefined;
    const fit = () => {
      let room = header.clientWidth;
      for (const el of header.querySelectorAll('.dv-pre-actions-container, .dv-right-actions-container, .dv-tabs-overflow-dropdown-root')) room -= el.offsetWidth;
      let need = 0;
      for (const title of header.querySelectorAll('.dv-tab:not(.dock-tab-leaving) .dock-tab-title')) need += Math.min(TAB_MAX, title.scrollWidth + TAB_CHROME);
      header.classList.toggle('is-squeezed', need > room + 0.5);
    };
    fit();
    const resize = new ResizeObserver(fit);
    resize.observe(header);
    const right = header.querySelector('.dv-right-actions-container');
    if (right) resize.observe(right);
    const mutations = new MutationObserver(fit);
    mutations.observe(header, { childList: true, subtree: true, characterData: true });
    return () => {
      resize.disconnect();
      mutations.disconnect();
    };
  }, [group]);
}

// A group's buttons stay out of sight until the pointer comes near them
// (or one has focus), the open note's too.
function HeaderActions({ group, containerApi, activePanel }) {
  const ws = useWorkspace();
  const edges = useGroupEdges(group, containerApi);
  const actionsRef = useRef(null);
  useTabFit(group);
  useProximity(actionsRef, 40);
  const atEnd = edges.top && edges.right;
  const windowEnd = atEnd && ws.corner;
  useEffect(() => {
    if (atEnd) ws.reportEnd?.(edges.size);
  }, [atEnd, edges.size]);
  useEvent((bump) => [group.api.onDidLocationChange(bump), group.api.onDidActivePanelChange(bump), containerApi.onDidMaximizedGroupChange?.(bump)], [group, containerApi]);
  const floating = group.api.location.type === 'floating';
  const maximized = group.api.isMaximized();
  const current = group.activePanel || activePanel;
  const note = isNotePanel(current);
  const canvas = current?.id.startsWith('canvas-') ? current.params?.windowId : null;
  // Narrow groups fold their buttons into one menu, so the tabs keep the
  // room; the top-right one (which also carries search and the window
  // controls) folds sooner.
  const folded = edges.size <= (windowEnd ? 2 : 0);
  const items = [
    // The narrowest top-right bar has no room for search either.
    windowEnd && edges.size === 0 && ws.hasSearch && { label: 'Search', icon: IconSearch, shortcut: keyLabel(SHORTCUTS.palette), run: () => ws.actions.openPalette() },
    canvas && { label: 'Customize', icon: IconCustomize, run: () => ws.actions.customize({ kind: 'window', id: canvas }) },
    canvas && { label: 'Open in its own window', icon: IconPopOut, run: () => {
      ws.actions.openWindow(canvas, 'desktop');
      ws.actions.closePanel(current.id);
    } },
    note && !floating && { label: 'Split right', icon: IconSplit, run: () => ws.actions.split(current.id, 'right') },
    folded && note && !floating && { label: 'Split down', icon: IconSplitDown, run: () => ws.actions.split(current.id, 'below') },
    { label: floating ? 'Dock' : 'Float', icon: floating ? IconDock : IconFloat, run: () => (floating ? ws.actions.dockGroup(group) : ws.actions.floatGroup(group)) },
    !floating && { label: maximized ? 'Restore' : 'Maximize', icon: maximized ? IconRestore : IconMaximizePanel, run: () => (maximized ? group.api.exitMaximized() : group.api.maximize()) }
  ].filter(Boolean);
  return (
    <div className="dock-header-end">
      <div className="dock-actions" ref={actionsRef}>
        {folded ? (
          <button
            type="button"
            className="icon-button is-small"
            aria-label="Panel actions"
            data-tip="Panel actions"
            data-tip-side="bottom"
            onClick={(event) => showMenu(event.currentTarget.getBoundingClientRect(), items, { align: 'end' })}
          >
            <IconMore />
          </button>
        ) : (
          items.map((item) => (
            <button key={item.label} type="button" className="icon-button is-small" aria-label={item.label} data-tip={item.label} data-tip-side="bottom" onClick={item.run}>
              <item.icon />
            </button>
          ))
        )}
      </div>
      <div className="dock-end-inset" data-tauri-drag-region />
    </div>
  );
}

// Shown in an empty group, or over the whole dock when there are no groups
// (then with a top bar of its own).
function Watermark({ group }) {
  const ws = useWorkspace();
  const hasNotes = ws.store.list.some((note) => !note.scratch);
  return (
    <div className="empty-state is-dock-empty">
      {!group && (
        <div className="dock-bare-bar" data-tauri-drag-region>
          <div className="dock-start-inset is-bare" data-tauri-drag-region />
          <div className="titlebar-spacer" data-tauri-drag-region />
          <div className="dock-end-inset is-bare" data-tauri-drag-region />
        </div>
      )}
      <div className="empty-state-inner">
        <h2>{hasNotes ? 'No note open' : 'Start your first note'}</h2>
        <p>{hasNotes ? 'Pick a note from Files, or find one by name.' : 'Notes are saved as Markdown files in this vault’s folder.'}</p>
        <div className="empty-state-actions">
          <button type="button" className="button button-primary" onClick={() => ws.actions.newNote(null)}>
            <IconNewNote /> New note <span className="keys">{keyLabel(SHORTCUTS.newNote)}</span>
          </button>
          {hasNotes && (
            <button type="button" className="button" onClick={() => ws.actions.openPalette()}>
              <IconSearch /> Find a note <span className="keys">{keyLabel(SHORTCUTS.palette)}</span>
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

const theme = {
  name: 'quicknote',
  className: 'dockview-theme-qn',
  gap: 0,
  // Each group draws its own drop overlay over its content: one shared
  // overlay ('absolute') flew from group to group and, at the dock's edges,
  // lost its place.
  dndOverlayMounting: 'relative',
  dndPanelOverlay: 'content',
  dndTabIndicator: 'line',
  tabAnimation: 'smooth'
};

export default function Dock({ value, onReady, onDidDrop, onUnhandledDragOver }) {
  // Tabs animate once the layout that came with the dock has settled.
  const settledAt = useRef(Infinity);
  const stopPlacing = useRef(null);
  useEffect(() => () => stopPlacing.current?.(), []);
  const animateTabs = useCallback(() => performance.now() > settledAt.current && !reducedMotion(), []);
  return (
    <DockContext.Provider value={value}>
      <MotionContext.Provider value={animateTabs}>
        <DockviewReact
          className="dock"
          theme={theme}
          components={components}
          defaultTabComponent={Tab}
          rightHeaderActionsComponent={HeaderActions}
          prefixHeaderActionsComponent={HeaderStart}
          watermarkComponent={Watermark}
          defaultRenderer="always"
          proportionalLayout={false}
          closeEmptyGroups={false}
          floatingGroupBounds="boundedWithinViewport"
          floatingGroupDragHandle="tabbar"
          disableTabsOverflowList={false}
          // The workspace lays the dock out itself, in the same frame as the
          // files column moves (dockview's own observer lags a frame).
          disableAutoResizing
          onReady={(event) => {
            if (onUnhandledDragOver) event.api.onUnhandledDragOver(onUnhandledDragOver);
            onReady(event.api);
            stopPlacing.current?.();
            stopPlacing.current = keepPlaced(event.api);
            settledAt.current = performance.now() + 400;
          }}
          onDidDrop={onDidDrop}
        />
      </MotionContext.Provider>
    </DockContext.Provider>
  );
}

export { TOOL_PANELS };
