// The window drawn from a layout: the top bar's three parts, the side
// columns, the bottom bar and whatever floats, around the dock (`children`).
//
// Without a bar of its own the top bar's ends (.shell-start, .shell-end) lie
// over the dock's top tab bars, which leave them room (see ui/columns.js).
// The window's controls stay at the end where the system has them.
//
// `layout` stays the same object while only pieces move (state/
// interfaceStore.js): each zone reads its own.
import React, { useLayoutEffect, useRef } from 'react';
import { WindowControls } from '../ui/TitleBar.jsx';
import { BOTTOM_ZONES, columnShownIn, needsBar } from '../lib/interface.js';
import { prefersReducedMotion } from '../lib/motion.js';
import { useInterface } from '../state/interfaceStore.js';
import { EditableContext, Zone } from './pieces.jsx';
import { onStage } from './stage.js';

export { columnShownIn as columnShown, needsBar as hasOwnBar } from '../lib/interface.js';

const NONE = [];
function ShellZone({ id, vaultId, inert = false, ...rest }) {
  const pieces = useInterface((store) => store.layout(vaultId).zones[id]);
  return <Zone id={id} pieces={inert ? NONE : pieces} {...rest} />;
}

function Column({ side, vaultId, columns, inert }) {
  return (
    <aside {...columns.columnProps(side)} className={`side-column is-${side}`} aria-label={side === 'left' ? 'Left column' : 'Right column'}>
      <div className="side-column-inner">
        <div className="side-column-bar" data-tauri-drag-region />
        <ShellZone id={side} vaultId={vaultId} kind="column" inert={inert} />
      </div>
      <div className="side-sash" {...columns.sashProps(side)} />
    </aside>
  );
}

// What floats lies over the notes, so it moves along when a column opens or
// closes beside them: it glides there like the notes do (ui/columns.js).
const SLIDE = { duration: 200, easing: 'cubic-bezier(0.23, 1, 0.32, 1)' };
function FloatLayer({ vaultId, inert, shown }) {
  const ref = useRef(null);
  const before = useRef(null);
  const panels = () => [...(ref.current?.querySelectorAll('.shell-float > .piece') || [])];
  // Rendering for another `shown`: where they are, before the columns move.
  if (before.current?.shown !== shown) before.current = { shown, boxes: new Map(panels().map((el) => [el, el.getBoundingClientRect().left])) };
  useLayoutEffect(() => {
    const { boxes } = before.current;
    if (!boxes.size || onStage() || prefersReducedMotion()) return;
    // Once the columns have moved, in this same frame.
    queueMicrotask(() => {
      for (const [el, left] of boxes) {
        const dx = el.isConnected ? left - el.getBoundingClientRect().left : 0;
        if (Math.abs(dx) > 0.5) el.animate([{ transform: `translateX(${dx}px)` }, { transform: 'none' }], SLIDE);
      }
    });
  }, [shown]);
  return <div ref={ref} className="shell-float-layer"><ShellZone id="float" vaultId={vaultId} kind="float" inert={inert} className="shell-float" /></div>;
}

export default function Shell({ layout, vaultId, columns, className = '', loaded = true, children, ...rest }) {
  const { zones } = layout;
  const shown = `${columnShownIn(layout, 'left')} ${columnShownIn(layout, 'right')} ${layout.id}`;
  const ownBar = needsBar(layout);
  const bottom = BOTTOM_ZONES.some((zone) => zones[zone].length);
  return (
    <EditableContext.Provider value>
      <div ref={columns.appRef} className={`app${ownBar ? ' has-own-bar' : ''}${className ? ` ${className}` : ''}`} {...rest}>
        <header className="shell-top" data-tauri-drag-region={ownBar ? '' : undefined}>
          <div className="shell-start" ref={columns.startRef} data-tauri-drag-region>
            <WindowControls side="left" />
            <ShellZone id="start" vaultId={vaultId} kind="bar" />
          </div>
          <div className="shell-center" data-tauri-drag-region>
            <ShellZone id="center" vaultId={vaultId} kind="bar" />
          </div>
          <div className="shell-end" ref={columns.endRef} data-tauri-drag-region>
            <ShellZone id="end" vaultId={vaultId} kind="bar" />
            <WindowControls side="right" />
          </div>
        </header>
        <div className="app-body">
          <Column side="left" vaultId={vaultId} columns={columns} inert={!loaded} />
          <Column side="right" vaultId={vaultId} columns={columns} inert={!loaded} />
          <div className="main" ref={columns.mainRef}>
            {children}
            <FloatLayer vaultId={vaultId} inert={!loaded} shown={shown} />
          </div>
        </div>
        <footer className={`shell-bottom${bottom ? '' : ' is-empty'}`}>
          {BOTTOM_ZONES.map((zone) => <ShellZone key={zone} id={zone} vaultId={vaultId} kind="bar" className={`is-${zone}`} />)}
        </footer>
      </div>
    </EditableContext.Provider>
  );
}
