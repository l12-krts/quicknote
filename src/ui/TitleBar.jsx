// The window's chrome (the window has no system frame): the platform, the
// window controls, the edges that resize it, and a small bar of its own for
// the scratchpad. The shell (custom/Shell.jsx) puts the controls at the end
// of the top bar where the system has them; the bars' empty parts drag the
// window (a double click maximizes).
import React, { useEffect, useState } from 'react';
import { backend, isTauri } from '../lib/backend.js';
import { IconClose, IconMaximize, IconMinimize } from './icons.js';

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

// A bar on its own: the window controls around a title (the scratchpad, one of
// the user's windows on the desktop).
export function MinimalBar({ title, children = null }) {
  return (
    <header className="titlebar is-minimal" data-tauri-drag-region>
      <WindowControls side="left" />
      <div className="titlebar-title" data-tauri-drag-region>{title}</div>
      {children}
      <WindowControls side="right" />
    </header>
  );
}
