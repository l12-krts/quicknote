// The window's title bar (the window has no system frame): sidebar toggle,
// back/forward, where you are (folder › note), the search button and the
// window controls. Empty parts drag the window; a double click maximizes.
import React, { useEffect, useState } from 'react';
import { backend, isTauri } from '../lib/backend.js';
import { keyLabel, SHORTCUTS } from '../lib/shortcuts.js';
import {
  IconBack,
  IconChevronRight,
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

export default function TitleBar({
  sidebarOpen,
  sidebarWidth,
  onToggleSidebar,
  canBack,
  canForward,
  onBack,
  onForward,
  crumbs,
  onCrumb,
  onSearch
}) {
  return (
    <header className="titlebar" data-tauri-drag-region>
      <div className="titlebar-left" data-tauri-drag-region style={{ width: sidebarOpen ? sidebarWidth : undefined }}>
        <button
          type="button"
          className={`icon-button ${sidebarOpen ? '' : 'is-on'}`}
          aria-label="Toggle sidebar"
          data-tip={sidebarOpen ? 'Hide sidebar' : 'Show sidebar'}
          data-tip-key={keyLabel(SHORTCUTS.toggleSidebar)}
          data-tip-side="bottom"
          onClick={onToggleSidebar}
        >
          <IconSidebar />
        </button>
        <div className="titlebar-spacer" data-tauri-drag-region />
        <div className="nav-buttons">
          <button type="button" className="icon-button" aria-label="Back" data-tip="Back" data-tip-key={keyLabel(SHORTCUTS.back)} data-tip-side="bottom" disabled={!canBack} onClick={onBack}>
            <IconBack />
          </button>
          <button type="button" className="icon-button" aria-label="Forward" data-tip="Forward" data-tip-key={keyLabel(SHORTCUTS.forward)} data-tip-side="bottom" disabled={!canForward} onClick={onForward}>
            <IconForward />
          </button>
        </div>
      </div>

      <div className="titlebar-center" data-tauri-drag-region>
        {crumbs && (
          <nav className="crumbs" aria-label="Location">
            {crumbs.folders.map((folder) => (
              <React.Fragment key={folder.path}>
                <button type="button" className="crumb" onClick={() => onCrumb(folder.path)}>
                  {folder.name}
                </button>
                <IconChevronRight className="crumb-sep" aria-hidden="true" />
              </React.Fragment>
            ))}
            <span className="crumb is-current">{crumbs.title}</span>
            {crumbs.badge && <span className="crumb-badge">{crumbs.badge}</span>}
          </nav>
        )}
      </div>

      <div className="titlebar-right" data-tauri-drag-region>
        <button type="button" className="search-trigger" onClick={onSearch}>
          <IconSearch />
          <span>Search</span>
          <span className="keys">{keyLabel(SHORTCUTS.palette)}</span>
        </button>
        <WindowControls />
      </div>
    </header>
  );
}
