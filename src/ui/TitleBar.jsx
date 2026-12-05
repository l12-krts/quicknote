// The window's chrome (the window has no system frame): the files toggle,
// back/forward, the search button and the window controls. The workspace
// keeps the left end (WindowStart) fixed at the window's top-left corner and
// puts the right end (WindowEnd) at the end of the top-right tab bar; the
// tab bars' empty parts drag the window (a double click maximizes). TitleBar
// is the same on a bar of its own.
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

// ---- Platform ------------------------------------------------------------------
// The backend reports the OS ('linux', 'macos', 'windows'; 'browser' for the
// in-browser stand-in). `?platform=mac` (or linux, windows) forces one, to
// look at another platform's layout in a browser.

const forcedPlatform = (() => {
  try {
    const value = new URLSearchParams(globalThis.location?.search || '').get('platform');
    if (!value) return '';
    return /^mac/i.test(value) ? 'macos' : /^win/i.test(value) ? 'windows' : value.toLowerCase();
  } catch {
    return '';
  }
})();

export function detectPlatform(reported) {
  if (forcedPlatform) return forcedPlatform;
  if (reported && reported !== 'browser') return reported;
  const nav = globalThis.navigator || {};
  const hint = nav.userAgentData?.platform || nav.platform || nav.userAgent || '';
  if (/mac/i.test(hint)) return 'macos';
  if (/win/i.test(hint)) return 'windows';
  if (/linux|x11/i.test(hint)) return 'linux';
  return reported || '';
}

let shellPlatform = detectPlatform('');
export const setShellPlatform = (platform) => {
  shellPlatform = platform || shellPlatform;
  document.documentElement.dataset.platform = shellPlatform;
};
export const isMac = () => shellPlatform === 'macos';

// The controls show in the app, and in a browser when a platform is forced
// (to see the layout; there they do nothing).
const showControls = () => isTauri || Boolean(forcedPlatform);

const run = (fn) => () => {
  if (!isTauri) return;
  Promise.resolve()
    .then(fn)
    .catch((error) => console.error('[window]', error));
};

function RestoreIcon() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <rect x="4" y="8" width="12" height="12" rx="2" />
      <path d="M8 8V6a2 2 0 0 1 2-2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2h-2" />
    </svg>
  );
}

function useMaximized() {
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
    }).catch(() => {});
    return () => {
      alive = false;
      unlisten?.();
    };
  }, []);
  return maximized;
}

// Buttons never start a window drag or take the focus from the note.
const keepFocus = (event) => {
  if (event.button === 0) event.preventDefault();
};

// macOS: close, minimize and zoom as three small circles, at the left.
function TrafficLights() {
  return (
    <div className="window-controls is-mac" role="group" aria-label="Window">
      <button type="button" className="traffic-light is-close" aria-label="Close" onMouseDown={keepFocus} onClick={run(() => backend.window.close())}>
        <svg viewBox="0 0 12 12" aria-hidden="true"><path d="M3.5 3.5l5 5M8.5 3.5l-5 5" /></svg>
      </button>
      <button type="button" className="traffic-light is-minimize" aria-label="Minimize" onMouseDown={keepFocus} onClick={run(() => backend.window.minimize())}>
        <svg viewBox="0 0 12 12" aria-hidden="true"><path d="M3 6h6" /></svg>
      </button>
      <button type="button" className="traffic-light is-zoom" aria-label="Zoom" onMouseDown={keepFocus} onClick={run(() => backend.window.toggleMaximize())}>
        <svg viewBox="0 0 12 12" aria-hidden="true"><path d="M4 3.5h4.5V8M8 4l-4 4" /></svg>
      </button>
    </div>
  );
}

function WindowButtons() {
  const maximized = useMaximized();
  return (
    <div className="window-controls" role="group" aria-label="Window">
      <button type="button" className="window-control" aria-label="Minimize" onMouseDown={keepFocus} onClick={run(() => backend.window.minimize())}>
        <IconMinimize />
      </button>
      <button type="button" className="window-control" aria-label={maximized ? 'Restore' : 'Maximize'} onMouseDown={keepFocus} onClick={run(() => backend.window.toggleMaximize())}>
        {maximized ? <RestoreIcon /> : <IconMaximize />}
      </button>
      <button type="button" className="window-control is-close" aria-label="Close" onMouseDown={keepFocus} onClick={run(() => backend.window.close())}>
        <IconClose />
      </button>
    </div>
  );
}

// `side`: where the caller puts them. On macOS they belong at the left, on
// other systems at the right; each side renders only its own.
export function WindowControls({ side = 'right' }) {
  if (!showControls()) return null;
  if (isMac()) return side === 'left' ? <TrafficLights /> : null;
  return side === 'right' ? <WindowButtons /> : null;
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

// The left end of the top bar: (on macOS the window controls,) the files
// toggle and back/forward.
export function WindowStart({ sidebarOpen, onToggleSidebar, canBack, canForward, onBack, onForward }) {
  return (
    <div className="window-start" data-tauri-drag-region>
      <WindowControls side="left" />
      <button
        type="button"
        className={`icon-button files-toggle${sidebarOpen ? '' : ' is-on'}`}
        aria-label="Show or hide files"
        aria-pressed={sidebarOpen}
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

// The right end: search and (except on macOS) the window controls, at the
// end of the top-right tab bar. `compact` shows search as an icon, for
// narrow panels.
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
      <WindowControls side="right" />
    </div>
  );
}

// A bar on its own: the window controls around a title (the scratchpad), or
// the whole top bar.
export function MinimalBar({ title }) {
  return (
    <header className="titlebar is-minimal" data-tauri-drag-region>
      <WindowControls side="left" />
      <div className="titlebar-title" data-tauri-drag-region>{title}</div>
      <WindowControls side="right" />
    </header>
  );
}

export default function TitleBar({ onSearch, ...start }) {
  return (
    <header className="titlebar" data-tauri-drag-region>
      <WindowStart {...start} />
      <div className="titlebar-spacer" data-tauri-drag-region />
      <WindowEnd onSearch={onSearch} />
    </header>
  );
}
