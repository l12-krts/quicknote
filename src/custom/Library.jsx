// Customize mode's left side: everything that can be placed. A piece is
// dragged from here, or clicked to put it where it fits best. The user's own
// components and windows come first, and open for editing from here.
import React, { useMemo, useState } from 'react';
import { filterItems } from '../ui/CommandPalette.jsx';
import { showMenu } from '../ui/Menu.jsx';
import { IconComponent, IconMore, IconPlus, IconSearch, IconWindow } from '../ui/icons.js';
import { CATALOG, fits, GROUPS } from './catalog.js';
import { pieceIcon } from './pieceIcons.js';
import { piece } from '../lib/interface.js';

// A new piece of a type, with the props and look it starts with.
export function newPiece(type) {
  const entry = CATALOG[type];
  return piece(type, { ...entry.props }, { ...(entry.style ? { style: { ...entry.style } } : {}), ...(type === 'stack' ? { children: [] } : {}) });
}

function Item({ label, icon: Icon, off, tip, onGrab, onPick, onMenu }) {
  return (
    <div className={`library-item${off ? ' is-off' : ''}`}>
      <button
        type="button"
        className="library-piece"
        data-tip={tip}
        data-tip-side="right"
        onPointerDown={(event) => !off && onGrab?.(event)}
        // A press that turned into a drag isn't a click (Customize.jsx).
        onClick={(event) => onPick(event)}
      >
        <Icon aria-hidden="true" />
        <span>{label}</span>
      </button>
      {onMenu && <button type="button" className="icon-button is-small library-more" aria-label={`More: ${label}`} onClick={(event) => showMenu(event.currentTarget.getBoundingClientRect(), onMenu(), { align: 'end' })}><IconMore /></button>}
    </div>
  );
}

export default function Library({ ctx }) {
  const { iface, target, doc, grabNew, addPiece, openDoc, newDoc, docMenu, select, canUse } = ctx;
  const [query, setQuery] = useState('');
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

  const kinds = target.kind === 'layout' ? ['bar', 'column', 'free'] : ['canvas'];
  const parts = Object.entries(CATALOG)
    .filter(([type, entry]) => entry.group && kinds.some((kind) => fits(type, kind)))
    .map(([type, entry]) => ({ type, label: entry.label, icon: entry.icon, group: entry.group, one: entry.one, keywords: entry.group }));
  const components = iface.components.filter((item) => canUse(item.id));
  const shownParts = filterItems(parts, query);
  const own = filterItems(components.map((item) => ({ id: item.id, label: item.name, icon: pieceIcon(item.icon, IconComponent), keywords: 'component' })), query);
  const windows = filterItems(iface.windows.map((item) => ({ id: item.id, label: item.name, icon: pieceIcon(item.icon, IconWindow), keywords: 'window' })), query);
  const searching = Boolean(query.trim());

  const partItem = (item) => {
    const there = item.one && present.has(item.type);
    return (
      <Item
        key={item.type}
        label={item.label}
        icon={item.icon}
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
            ) : <p className="inspect-note">A canvas of its own, as a tab, floating, or on the desktop.</p>}
          </section>
        )}
        {searching ? (
          <section className="library-group"><div className="library-grid">{shownParts.map(partItem)}</div></section>
        ) : GROUPS.map((group) => {
          const items = parts.filter((item) => item.group === group);
          return items.length > 0 && (
            <section key={group} className="library-group">
              <h3><span>{group}</span></h3>
              <div className="library-grid">{items.map(partItem)}</div>
            </section>
          );
        })}
        {searching && !shownParts.length && !own.length && !windows.length && <p className="inspect-note">Nothing by that name.</p>}
      </div>
    </aside>
  );
}
