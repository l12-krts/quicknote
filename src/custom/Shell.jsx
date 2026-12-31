// The window drawn from a layout: the top bar's three parts, the side
// columns, the bottom bar and whatever floats, around the dock (`children`).
//
// Without a bar of its own the top bar's ends (.shell-start, .shell-end) lie
// over the dock's top tab bars, which leave them room (see ui/columns.js).
// The window's controls stay at the end where the system has them.
import React from 'react';
import { WindowControls } from '../ui/TitleBar.jsx';
import { BOTTOM_ZONES } from '../lib/interface.js';
import { EditableContext, Zone } from './pieces.jsx';

export const hasOwnBar = (layout) => layout.ownBar || layout.zones.center.length > 0;
export { columnShownIn as columnShown } from '../lib/interface.js';

function Column({ side, layout, columns, inert }) {
  const pieces = layout.zones[side];
  return (
    <aside {...columns.columnProps(side)} className={`side-column is-${side}`} aria-label={side === 'left' ? 'Left column' : 'Right column'}>
      <div className="side-column-inner">
        <div className="side-column-bar" data-tauri-drag-region />
        <Zone id={side} kind="column" pieces={inert ? [] : pieces} />
      </div>
      <div className="side-sash" {...columns.sashProps(side)} />
    </aside>
  );
}

export default function Shell({ layout, columns, className = '', loaded = true, children, ...rest }) {
  const { zones } = layout;
  const ownBar = hasOwnBar(layout);
  const bottom = BOTTOM_ZONES.some((zone) => zones[zone].length);
  return (
    <EditableContext.Provider value>
      <div ref={columns.appRef} className={`app${ownBar ? ' has-own-bar' : ''}${className ? ` ${className}` : ''}`} {...rest}>
        <header className="shell-top" data-tauri-drag-region={ownBar ? '' : undefined}>
          <div className="shell-start" ref={columns.startRef} data-tauri-drag-region>
            <WindowControls side="left" />
            <Zone id="start" kind="bar" pieces={zones.start} />
          </div>
          <div className="shell-center" data-tauri-drag-region>
            <Zone id="center" kind="bar" pieces={zones.center} />
          </div>
          <div className="shell-end" ref={columns.endRef} data-tauri-drag-region>
            <Zone id="end" kind="bar" pieces={zones.end} />
            <WindowControls side="right" />
          </div>
        </header>
        <div className="app-body">
          <Column side="left" layout={layout} columns={columns} inert={!loaded} />
          <Column side="right" layout={layout} columns={columns} inert={!loaded} />
          <div className="main" ref={columns.mainRef}>{children}</div>
        </div>
        <footer className={`shell-bottom${bottom ? '' : ' is-empty'}`}>
          {BOTTOM_ZONES.map((zone) => <Zone key={zone} id={zone} kind="bar" pieces={zones[zone]} className={`is-${zone}`} />)}
        </footer>
        <Zone id="float" kind="free" pieces={loaded ? zones.float : []} className="shell-float" />
      </div>
    </EditableContext.Provider>
  );
}
