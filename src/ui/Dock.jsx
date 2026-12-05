// The dock: every part of the workspace is a panel (notes, files, outline,
// linked mentions, graph) that can be tabbed, split, dragged to another
// place, floated over the window and docked again. Built on dockview; the
// workspace (Workspace.jsx) owns the dock's API and decides what opens
// where, this file renders the panels, their tabs and the group headers.
import React, { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { DockviewReact } from 'dockview-react';
import NoteView from './NoteView.jsx';
import Sidebar from './Sidebar.jsx';
import GraphView from './GraphView.jsx';
import { outlineOf, TOOL_PANELS } from '../lib/layout.js';
import { plainText } from '../lib/search.js';
import { extractLinks } from '../lib/wikiLinks.js';
import { keyLabel, SHORTCUTS } from '../lib/shortcuts.js';
import { WindowEnd, WindowStart } from './TitleBar.jsx';
import { IconClose, IconDock, IconFloat, IconFolder, IconGraph, IconLink, IconMaximizePanel, IconNewNote, IconNote, IconOutline, IconRestore, IconScratch, IconSearch, IconSplit } from './icons.js';

// What the panels need from the workspace (see Workspace.jsx).
export const DockContext = createContext(null);
const useWorkspace = () => useContext(DockContext);

const TOOL_ICONS = {
  files: IconFolder,
  outline: IconOutline,
  backlinks: IconLink,
  graph: IconGraph
};

export const isNotePanel = (panel) => Boolean(panel?.id?.startsWith('note-'));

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
      onDocChange={ws.onDocChange}
      onRename={(title) => ws.actions.renameNote(note.id, title)}
      onOpen={(id, options) => ws.actions.open(id, { focus: true, ...options })}
      onKeepScratch={() => ws.actions.keepScratch(note.id)}
      saveState={ws.store.saveState}
    />
  );
}

function FilesPanel() {
  const ws = useWorkspace();
  return <Sidebar ref={ws.sidebarRef} {...ws.sidebarProps} />;
}

function GraphPanel() {
  const ws = useWorkspace();
  return <GraphView store={ws.store} activeId={ws.activeId} onOpen={(id, options) => ws.actions.open(id, { focus: true, ...options })} />;
}

function OutlinePanel() {
  const ws = useWorkspace();
  const note = ws.activeId ? ws.store.get(ws.activeId) : null;
  const items = useMemo(() => outlineOf(note?.content), [note?.content]);
  if (!note)
    return (
      <div className="dock-empty">
        <p>Open a note to see its outline.</p>
      </div>
    );
  if (!items.length)
    return (
      <div className="dock-empty">
        <p>No headings in “{note.title}”.</p>
      </div>
    );
  const top = Math.min(...items.map((item) => item.level));
  return (
    <nav className="tool-panel outline" aria-label="Outline">
      {items.map((item) => (
        <button key={`${item.line}:${item.text}`} type="button" className="outline-item" style={{ '--depth': item.level - top }} onClick={() => ws.actions.jumpToLine(item.line)}>
          {item.text}
        </button>
      ))}
    </nav>
  );
}

function linkContext(source, isTarget) {
  for (const link of extractLinks(source.content)) {
    if (!link.target || !isTarget(link.target)) continue;
    const start = source.content.lastIndexOf('\n', link.from - 1) + 1;
    let end = source.content.indexOf('\n', link.to);
    if (end === -1) end = source.content.length;
    const text = plainText(source.content.slice(start, end)).trim();
    return text.length > 140 ? `${text.slice(0, 140)}…` : text;
  }
  return '';
}

function BacklinksPanel() {
  const ws = useWorkspace();
  const note = ws.activeId ? ws.store.get(ws.activeId) : null;
  if (!note)
    return (
      <div className="dock-empty">
        <p>Open a note to see what links to it.</p>
      </div>
    );
  const links = ws.store.backlinks(note.id);
  if (!links.length)
    return (
      <div className="dock-empty">
        <p>No notes link to “{note.title}” yet.</p>
      </div>
    );
  const isTarget = (target) => ws.store.resolve(target)?.id === note.id;
  return (
    <ul className="tool-panel backlinks-panel">
      {links.map((source) => (
        <li key={source.id}>
          <button
            type="button"
            className="backlink"
            onClick={(event) =>
              ws.actions.open(source.id, {
                focus: true,
                where: event.ctrlKey || event.metaKey ? 'tab' : undefined
              })
            }
            onAuxClick={(event) => event.button === 1 && ws.actions.open(source.id, { where: 'tab' })}
          >
            <span className="backlink-title">{source.title}</span>
            <span className="backlink-context">{linkContext(source, isTarget)}</span>
          </button>
        </li>
      ))}
    </ul>
  );
}

const components = {
  note: NotePanel,
  files: FilesPanel,
  graph: GraphPanel,
  outline: OutlinePanel,
  backlinks: BacklinksPanel
};

// ---- Tabs and group headers ------------------------------------------------------

function useEvent(subscribe, deps) {
  const [, setTick] = useState(0);
  useEffect(() => {
    const disposables = subscribe(() => setTick((n) => n + 1)).filter(Boolean);
    return () => disposables.forEach((item) => item.dispose());
  }, deps);
}

function Tab({ api, params }) {
  const ws = useWorkspace();
  useEvent((bump) => [api.onDidTitleChange(bump)], [api]);
  const note = params?.noteId ? ws.store.get(params.noteId) : null;
  const Icon = TOOL_ICONS[api.id] || (note?.scratch ? IconScratch : IconNote);
  const close = () => ws.actions.closePanel(api.id);
  return (
    <div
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
// top bar (their empty space drags the window), the top-left one carries the
// files toggle and back/forward, the top-right one search and the window
// controls.
const NO_EDGES = { top: false, left: false, right: false, width: 0 };
function useGroupEdges(group, containerApi) {
  const [edges, setEdges] = useState(NO_EDGES);
  useEffect(() => {
    let frame = 0;
    const measure = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        const root = group.element.closest('.dv-dockview');
        let next = NO_EDGES;
        if (root && group.api.location.type === 'grid') {
          const box = group.element.getBoundingClientRect();
          const outer = root.getBoundingClientRect();
          const shown = box.width > 1 && box.height > 1;
          next = {
            top: shown && Math.abs(box.top - outer.top) < 2,
            left: shown && Math.abs(box.left - outer.left) < 2,
            right: shown && Math.abs(box.right - outer.right) < 2,
            width: Math.round(box.width)
          };
        }
        const bar = group.element.querySelector('.dv-void-container');
        if (bar) {
          if (next.top) bar.setAttribute('data-tauri-drag-region', '');
          else bar.removeAttribute('data-tauri-drag-region');
        }
        setEdges((prev) => (prev.top === next.top && prev.left === next.left && prev.right === next.right && prev.width > 420 === next.width > 420 ? prev : next));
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

function HeaderStart({ group, containerApi }) {
  const ws = useWorkspace();
  const edges = useGroupEdges(group, containerApi);
  if (!(edges.top && edges.left)) return null;
  return <WindowStart {...ws.chrome} />;
}

function HeaderActions({ group, containerApi, activePanel }) {
  const ws = useWorkspace();
  const edges = useGroupEdges(group, containerApi);
  useEvent((bump) => [group.api.onDidLocationChange(bump), group.api.onDidActivePanelChange(bump), containerApi.onDidMaximizedGroupChange?.(bump)], [group, containerApi]);
  const floating = group.api.location.type === 'floating';
  const maximized = group.api.isMaximized();
  const current = group.activePanel || activePanel;
  const note = isNotePanel(current);
  return (
    <div className="dock-header-end">
      <div className="dock-actions">
        {note && !floating && (
          <button type="button" className="icon-button is-small" aria-label="Split right" data-tip="Split right" data-tip-side="bottom" onClick={() => ws.actions.split(current.id, 'right')}>
            <IconSplit />
          </button>
        )}
        <button
          type="button"
          className="icon-button is-small"
          aria-label={floating ? 'Dock' : 'Float'}
          data-tip={floating ? 'Dock' : 'Float'}
          data-tip-side="bottom"
          onClick={() => (floating ? ws.actions.dockGroup(group) : ws.actions.floatGroup(group))}
        >
          {floating ? <IconDock /> : <IconFloat />}
        </button>
        {!floating && (
          <button
            type="button"
            className="icon-button is-small"
            aria-label={maximized ? 'Restore' : 'Maximize'}
            data-tip={maximized ? 'Restore' : 'Maximize'}
            data-tip-side="bottom"
            onClick={() => (maximized ? group.api.exitMaximized() : group.api.maximize())}
          >
            {maximized ? <IconRestore /> : <IconMaximizePanel />}
          </button>
        )}
      </div>
      {edges.top && edges.right && <WindowEnd onSearch={ws.chrome.onSearch} compact={edges.width <= 420} />}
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
          <WindowStart {...ws.chrome} />
          <div className="titlebar-spacer" data-tauri-drag-region />
          <WindowEnd onSearch={ws.chrome.onSearch} />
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
  dndOverlayMounting: 'absolute',
  dndPanelOverlay: 'group',
  dndTabIndicator: 'line',
  tabAnimation: 'smooth'
};

export default function Dock({ value, onReady, onDidDrop, onUnhandledDragOver }) {
  return (
    <DockContext.Provider value={value}>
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
        onReady={(event) => {
          if (onUnhandledDragOver) event.api.onUnhandledDragOver(onUnhandledDragOver);
          onReady(event.api);
        }}
        onDidDrop={onDidDrop}
      />
    </DockContext.Provider>
  );
}

export { TOOL_PANELS };
