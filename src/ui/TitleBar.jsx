// The window's chrome (the window has no system frame): the files toggle,
// back/forward, the search button and the window controls. They live in the
// dock's top tab bars, whose empty parts drag the window (a double click
// maximizes); TitleBar is the same on a bar of its own.
import React, { useEffect, useState } from 'react';
import { backend, isTauri } from '../lib/backend.js';
import { keyLabel, SHORTCUTS } from '../lib/shortcuts.js';
import Keys from './Keys.jsx';
import {
  IconBack,
  IconClose,
  IconForward,
  IconMaximize,
  IconMinimize,
  IconSearch,
  IconSidebar
} from './icons.js';

function RestoreIcon() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <rect x="4" y="8" width="12" height="12" rx="2" />
      <path d="M8 8V6a2 2 0 0 1 2-2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2h-2" />
    </svg>
  );
}

export function WindowControls() {
  const [maximized, setMaximized] = useState(false);
  useEffect(() => {
    if (!isTauri) return undefined;
    let unlisten = null;
    let alive = true;
    const check = () => backend.window.isMaximized().then((value) => alive && setMaximized(value)).catch(() => {});
    check();
    backend.window.onResized(check).then((fn) => {
      if (alive) unlisten = fn;
      else fn();
    });
    return () => {
      alive = false;
      unlisten?.();
    };
  }, []);
  if (!isTauri) return null;
  return (
    <div className="window-controls">
      <button type="button" className="window-control" aria-label="Minimize" onClick={() => backend.window.minimize()}>
        <IconMinimize />
      </button>
      <button type="button" className="window-control" aria-label={maximized ? 'Restore' : 'Maximize'} onClick={() => backend.window.toggleMaximize()}>
        {maximized ? <RestoreIcon /> : <IconMaximize />}
      </button>
      <button type="button" className="window-control is-close" aria-label="Close" onClick={() => backend.window.close()}>
        <IconClose />
      </button>
    </div>
  );
}

// Edges that resize the window (a frameless window has none of its own on
// Linux).
export function ResizeEdges({ platform }) {
  if (!isTauri || platform !== 'linux') return null;
  const edges = ['North', 'South', 'East', 'West', 'NorthEast', 'NorthWest', 'SouthEast', 'SouthWest'];
  return (
    <>
      {edges.map((edge) => (
        <div
          key={edge}
          className={`resize-edge resize-${edge.toLowerCase()}`}
          onPointerDown={(event) => {
            if (event.button !== 0) return;
            event.preventDefault();
            backend.window.startResize(edge).catch(() => {});
          }}
        />
      ))}
    </>
  );
}

// The left end of the top bar: the files toggle and back/forward. In the
// workspace it sits at the start of the top-left tab bar (see Dock.jsx).
export function WindowStart({ sidebarOpen, onToggleSidebar, canBack, canForward, onBack, onForward }) {
  return (
    <div className="window-start" data-tauri-drag-region>
      <button
        type="button"
        className={`icon-button ${sidebarOpen ? '' : 'is-on'}`}
        aria-label="Show or hide files"
        data-tip={sidebarOpen ? 'Hide files' : 'Show files'}
        data-tip-key={keyLabel(SHORTCUTS.toggleSidebar)}
        data-tip-side="bottom"
        onClick={onToggleSidebar}
      >
        <IconSidebar />
      </button>
      <div className="nav-buttons">
        <button type="button" className="icon-button" aria-label="Back" data-tip="Back" data-tip-key={keyLabel(SHORTCUTS.back)} data-tip-side="bottom" disabled={!canBack} onClick={onBack}>
          <IconBack />
        </button>
        <button type="button" className="icon-button" aria-label="Forward" data-tip="Forward" data-tip-key={keyLabel(SHORTCUTS.forward)} data-tip-side="bottom" disabled={!canForward} onClick={onForward}>
          <IconForward />
        </button>
      </div>
    </div>
  );
}

// The right end: search and the window controls (at the end of the
// top-right tab bar). `compact` shows search as an icon, for narrow panels.
export function WindowEnd({ onSearch, compact = false }) {
  return (
    <div className="window-end">
      {onSearch && (compact ? (
        <button type="button" className="icon-button" aria-label="Search" data-tip="Search" data-tip-key={keyLabel(SHORTCUTS.palette)} data-tip-side="bottom" onClick={onSearch}>
          <IconSearch />
        </button>
      ) : (
        <button type="button" className="search-trigger" onClick={onSearch}>
          <IconSearch />
          <span>Search</span>
          <Keys spec={SHORTCUTS.palette} small />
        </button>
      ))}
      <WindowControls />
    </div>
  );
}

// A bar on its own, for when there is no dock to carry these (loading).
export default function TitleBar({ onSearch, ...start }) {
  return (
    <header className="titlebar" data-tauri-drag-region>
      <WindowStart {...start} />
      <div className="titlebar-spacer" data-tauri-drag-region />
      <WindowEnd onSearch={onSearch} />
    </header>
  );
}
