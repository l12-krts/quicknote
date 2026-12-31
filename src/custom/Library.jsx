// Customize mode's left side: everything that can be placed. A piece is
// dragged from here, or clicked to put it where it fits best. What's used
// most is shown as it looks, live; the rest is under a fold. The user's own
// components and windows open for editing from here.
import React, { memo, useMemo, useState } from 'react';
import { filterItems } from '../ui/CommandPalette.jsx';
import { showMenu } from '../ui/Menu.jsx';
import { IconChevronRight, IconComponent, IconMore, IconPlus, IconSearch, IconWindow } from '../ui/icons.js';
import { CATALOG, fits, sizeOf } from './catalog.js';
import { pieceIcon } from './pieceIcons.js';
import { Grid } from './pieces.jsx';
import { piece } from '../lib/interface.js';

// A new piece of a type, with the props and look it starts with.
export function newPiece(type) {
  const entry = CATALOG[type];
  return piece(type, { ...entry.props }, { ...(entry.style ? { style: { ...entry.style } } : {}), ...(type === 'stack' ? { children: [] } : {}) });
}

// What a bar or a column is laid out with.
const SPACES = [
  { id: 'divider', label: 'Divider', make: () => piece('divider') },
  { id: 'small', label: 'Small space', make: () => piece('spacer', { fill: false }) },
  { id: 'flexible', label: 'Flexible space', make: () => piece('spacer', { fill: true }) }
];

const TILE = { w: 98, h: 68 }; // the room for a miniature, about
const WHOLE = { cols: 1, rows: 1, gap: 0, pad: 0 };

// The piece itself, small. What doesn't fit fades out at the bottom.
const Miniature = memo(function Miniature({ type }) {
  const shown = useMemo(() => ({ ...newPiece(type), cell: { x: 0, y: 0, w: 1, h: 1 } }), [type]);
  const size = sizeOf(shown);
  const w = Math.min(size.w, 210);
  const scale = Math.min(0.85, TILE.w / w);
  const cut = size.h * scale > TILE.h;
  return (
    <div className={`library-miniature${cut ? ' is-cut' : ''}`} inert="" aria-hidden="true">
      <div style={{ width: w * scale, height: size.h * scale }}>
        <div style={{ width: w, height: size.h, transform: `scale(${scale})` }}><Grid kind="grid" pieces={[shown]} grid={WHOLE} /></div>
      </div>
    </div>
  );
});

function Item({ label, icon: Icon, off, tip, className = '', picture = null, onGrab, onPick, onMenu }) {
  return (
    <div className={`library-item${off ? ' is-off' : ''} ${className}`}>
      {picture}
      <button
        type="button"
        className="library-piece"
        data-tip={tip}
        data-tip-side="right"
        onPointerDown={(event) => !off && onGrab?.(event)}
        // A press that turned into a drag isn't a click (Customize.jsx).
        onClick={(event) => onPick(event)}
      >
        {Icon && <Icon aria-hidden="true" />}
        <span>{label}</span>
      </button>
      {onMenu && <button type="button" className="icon-button is-small library-more" aria-label={`More: ${label}`} onClick={(event) => showMenu(event.currentTarget.getBoundingClientRect(), onMenu(), { align: 'end' })}><IconMore /></button>}
    </div>
  );
}

export default function Library({ ctx }) {
  const { iface, target, doc, grabNew, addPiece, openDoc, newDoc, docMenu, select, canUse } = ctx;
  const [query, setQuery] = useState('');
  const [open, setOpen] = useState(false);
  const present = useMemo(() => {
    const map = new Map();
    const look = (list) => {
      for (const item of list) {
        map.set(item.type, item.id);
        if (item.children) look(item.children);
      }
    };
    Object.values(doc.zones).forEach(look);
    return map;
  }, [doc]);

  const kinds = target.kind === 'layout' ? ['bar', 'column', 'panel'] : ['grid'];
  const parts = Object.entries(CATALOG)
    .filter(([type, entry]) => entry.group && !entry.old && !(entry.parts && target.kind === 'layout') && kinds.some((kind) => fits(type, kind)))
    .map(([type, entry]) => ({ type, label: entry.label, icon: entry.icon, group: entry.group, one: entry.one, popular: entry.popular, keywords: entry.group }));
  const components = iface.components.filter((item) => canUse(item.id));
  const shownParts = filterItems(parts, query);
  const spaces = target.kind === 'layout' ? filterItems(SPACES, query) : [];
  const own = filterItems(components.map((item) => ({ id: item.id, label: item.name, icon: pieceIcon(item.icon, IconComponent), keywords: 'component' })), query);
  const windows = filterItems(iface.windows.map((item) => ({ id: item.id, label: item.name, icon: pieceIcon(item.icon, IconWindow), keywords: 'window' })), query);
  const searching = Boolean(query.trim());

  const partItem = (item, live = false) => {
    const there = item.one && present.has(item.type);
    return (
      <Item
        key={item.type}
        label={item.label}
        icon={live ? null : item.icon}
        className={live ? 'is-tile' : ''}
        picture={live ? <Miniature type={item.type} /> : null}
        off={there}
        tip={there ? 'Already in the layout' : undefined}
        onGrab={(event) => grabNew(event, () => newPiece(item.type))}
        onPick={() => (there ? select(present.get(item.type)) : addPiece(newPiece(item.type)))}
      />
    );
  };

  const heading = (text, kind) => (
    <h3>
      <span>{text}</span>
      <button type="button" className="icon-button is-small" aria-label={`New ${kind}`} data-tip={`New ${kind}`} onClick={() => newDoc(kind)}><IconPlus /></button>
    </h3>
  );
  return (
    <aside className="customize-side is-left" aria-label="Library">
      <div className="library-search">
        <IconSearch aria-hidden="true" />
        <input className="input" value={query} placeholder="Find a piece" aria-label="Find a piece" onChange={(event) => setQuery(event.target.value)} />
      </div>
      <div className="customize-scroll">
        {spaces.length > 0 && (
          <section className="library-group">
            <div className="library-spaces">
              {spaces.map((item) => <Item key={item.id} label={item.label} className="is-space" picture={<div className={`library-space is-${item.id}`} aria-hidden="true"><i /><b /><i /></div>} onGrab={(event) => grabNew(event, item.make)} onPick={() => addPiece(item.make())} />)}
            </div>
          </section>
        )}
        {searching ? (
          <section className="library-group"><div className="library-list">{shownParts.map((item) => partItem(item))}</div></section>
        ) : (
          <section className="library-group">
            <div className="library-grid">{parts.filter((item) => item.popular).map((item) => partItem(item, true))}</div>
            <button type="button" className={`fold-button${open ? ' is-open' : ''}`} aria-expanded={open} onClick={() => setOpen(!open)}><IconChevronRight aria-hidden="true" />More pieces</button>
            {open && <div className="library-list">{parts.filter((item) => !item.popular).map((item) => partItem(item))}</div>}
          </section>
        )}
        {(!searching || own.length > 0) && (
          <section className="library-group">
            {heading('Your components', 'component')}
            {own.length ? (
              <div className="library-list">
                {own.map((item) => {
                  const make = () => piece('custom', { component: item.id });
                  return <Item key={item.id} label={item.label} icon={item.icon} onGrab={(event) => grabNew(event, make)} onPick={() => addPiece(make())} onMenu={() => docMenu('component', item.id)} />;
                })}
              </div>
            ) : <p className="inspect-note">Build one out of parts, and use it anywhere.</p>}
          </section>
        )}
        {target.kind !== 'component' && (!searching || windows.length > 0) && (
          <section className="library-group">
            {heading('Your windows', 'window')}
            {windows.length ? (
              <div className="library-list">
                {windows.map((item) => (
                  <Item
                    key={item.id}
                    label={item.label}
                    icon={item.icon}
                    tip="Click to edit, drag for a button that opens it"
                    onGrab={(event) => grabNew(event, () => piece('button', { text: item.label, icon: iface.windows.find((other) => other.id === item.id)?.icon || 'window', look: 'ghost', action: { do: 'openWindow', arg: item.id } }))}
                    onPick={() => openDoc('window', item.id)}
                    onMenu={() => docMenu('window', item.id)}
                  />
                ))}
              </div>
            ) : <p className="inspect-note">A page of your own pieces, as a tab, floating, or on the desktop.</p>}
          </section>
        )}
        {searching && !shownParts.length && !spaces.length && !own.length && !windows.length && <p className="inspect-note library-none">Nothing by that name.</p>}
      </div>
    </aside>
  );
}
