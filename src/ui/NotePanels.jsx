// The open note's outline and what links to it: dock panels (Dock.jsx), and
// pieces of the interface (custom/pieces.jsx).
import React, { useMemo } from 'react';
import { outlineOf } from '../lib/layout.js';
import { plainText } from '../lib/search.js';
import { extractLinks } from '../lib/wikiLinks.js';

const Empty = ({ children }) => (
  <div className="dock-empty">
    <p>{children}</p>
  </div>
);

export function Outline({ store, activeId, actions }) {
  const note = activeId ? store.get(activeId) : null;
  const items = useMemo(() => outlineOf(note?.content), [note?.content]);
  if (!note) return <Empty>Open a note to see its outline.</Empty>;
  if (!items.length) return <Empty>No headings in “{note.title}”.</Empty>;
  const top = Math.min(...items.map((item) => item.level));
  return (
    <nav className="tool-panel outline" aria-label="Outline">
      {items.map((item) => (
        <button key={`${item.line}:${item.text}`} type="button" className="outline-item" style={{ '--depth': item.level - top }} onClick={() => actions.jumpToLine(item.line)}>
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

export function Mentions({ store, activeId, actions }) {
  const note = activeId ? store.get(activeId) : null;
  if (!note) return <Empty>Open a note to see what links to it.</Empty>;
  const links = store.backlinks(note.id);
  if (!links.length) return <Empty>No notes link to “{note.title}” yet.</Empty>;
  const isTarget = (target) => store.resolve(target)?.id === note.id;
  return (
    <ul className="tool-panel backlinks-panel">
      {links.map((source) => (
        <li key={source.id}>
          <button
            type="button"
            className="backlink"
            onClick={(event) =>
              actions.open(source.id, {
                focus: true,
                where: event.ctrlKey || event.metaKey ? 'tab' : undefined
              })
            }
            onAuxClick={(event) => event.button === 1 && actions.open(source.id, { where: 'tab' })}
          >
            <span className="backlink-title">{source.title}</span>
            <span className="backlink-context">{linkContext(source, isTarget)}</span>
          </button>
        </li>
      ))}
    </ul>
  );
}
