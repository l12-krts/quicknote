// Customize mode's right side: what the selected piece can be, or, with none
// selected, the layout (or the component or window on the artboard) and the
// look of the whole app.
import React, { useState } from 'react';
import { find, needsBar, SHELL_ZONES, stackZone, usedIn, walk } from '../lib/interface.js';
import { ACCENTS, THEME_CHOICES } from '../lib/themes.js';
import { Segmented, Select, Switch } from '../ui/controls.jsx';
import { ShapeControls, ThemeColors } from '../ui/ThemeEditor.jsx';
import { IconChevronRight, IconComponent, IconCopy, IconTrash, IconWindow } from '../ui/icons.js';
import { CORNERS, LOOKS, lookOf, showOf, SIZES, typeOf } from './catalog.js';
import { Field, IconField, PropField, StyleFields, TextInput } from './fields.jsx';
import { fillsIn, iconOf } from './pieces.jsx';
import { pieceIcon } from './pieceIcons.js';

const Section = ({ title, children }) => (
  <section className="inspect-section">
    {title && <h3>{title}</h3>}
    {children}
  </section>
);

// What a piece is called in lists: a component by its own name, text by what
// it says.
export function pieceName(piece, iface) {
  if (piece.type === 'custom') return iface.components.find((doc) => doc.id === piece.props.component)?.name || 'Component';
  const said = piece.type === 'text' || piece.type === 'button' ? piece.props.text : piece.props.title;
  const label = typeOf(piece.type)?.label || piece.type;
  return said && said !== label ? `${label}: ${said}` : label;
}

export const pieceTypeIcon = (piece, iface) =>
  (piece.type === 'custom' ? pieceIcon(iface.components.find((doc) => doc.id === piece.props.component)?.icon, IconComponent) : typeOf(piece.type)?.icon) || IconComponent;

// Something there's rarely a need for, closed until it's asked for.
function Fold({ title, children }) {
  const [open, setOpen] = useState(false);
  return (
    <section className="inspect-section inspect-fold">
      <button type="button" className={`fold-button${open ? ' is-open' : ''}`} aria-expanded={open} onClick={() => setOpen(!open)}><IconChevronRight aria-hidden="true" />{title}</button>
      {open && children}
    </section>
  );
}

// The four looks, as they are.
const LookTiles = ({ value, onChange }) => (
  <div className="look-tiles" role="radiogroup" aria-label="Look">
    {LOOKS.map((item) => (
      <button key={item.value} type="button" role="radio" aria-checked={item.value === value} className={`look-tile is-${item.value}`} onClick={() => onChange(item.value)}>
        <span aria-hidden="true">Aa</span>{item.label}
      </button>
    ))}
  </div>
);

const SHOW_NAMES = { icon: 'Icon', text: 'Text', both: 'Both', none: 'None' };
const SIZING = [{ value: 'fit', label: 'Fit' }, { value: 'fill', label: 'Fill' }];

function PieceInspector({ piece, zoneKind, parents, ctx }) {
  const { iface, env, edit, remove, duplicate, openDoc, firstField, makeComponent, select } = ctx;
  const entry = typeOf(piece.type);
  if (!entry) return <Section><p className="inspect-note">This piece comes from a later version of Quicknote.</p></Section>;
  const component = piece.type === 'custom' ? iface.components.find((doc) => doc.id === piece.props.component) : null;
  const Icon = pieceTypeIcon(piece, iface);
  const holder = parents[parents.length - 1];
  const panel = holder?.type === 'panel' ? holder : null;
  const alone = panel?.children.length === 1 ? panel : null;
  const fields = entry.fields || [];
  const firstText = fields.find((field) => field.type === 'template' || field.type === 'text');
  const inBar = zoneKind === 'bar' || zoneKind === 'row';
  const listed = (zoneKind === 'bar' || zoneKind === 'column') && !entry.parts;
  const shows = Object.keys(SHOW_NAMES).filter((show) => entry.shows?.includes(show)).filter((show) => !inBar || !entry.shows.includes('none') || show === 'text' || show === 'both');
  const show = showOf(piece, zoneKind);
  const hasLook = entry.looks !== false;
  const hasSize = entry.sizes !== false;
  const hasCorners = !entry.parts;
  // Alone in its panel, a piece and what it floats on are one thing.
  const look = alone && entry.card ? lookOf(alone, 'float') : lookOf(piece, zoneKind);
  const setLook = (value) => {
    const plain = { background: null, color: null, borderColor: null };
    if (!alone) edit(piece.id, { props: { look: value }, style: plain });
    else {
      ctx.editDoc((doc) => {
        const next = ctx.patched(doc, piece.id, { props: { look: entry.card ? undefined : value }, style: plain });
        return ctx.patched(next, alone.id, { props: { look: entry.card || value === 'ghost' ? value : undefined } });
      });
    }
  };
  return (
    <>
      <header className="inspect-head">
        <Icon aria-hidden="true" />
        <span>{component?.name || entry.label}</span>
        {!entry.one && <button type="button" className="icon-button is-small" aria-label="Duplicate" data-tip="Duplicate" data-tip-key="Mod-D" onClick={duplicate}><IconCopy /></button>}
        <button type="button" className="icon-button is-small" aria-label="Remove" data-tip="Remove" data-tip-key="Del" onClick={remove}><IconTrash /></button>
      </header>
      {component && (
        <Section>
          <button type="button" className="button is-wide" onClick={() => openDoc('component', component.id)}><IconComponent /> Edit this component</button>
          <p className="inspect-note">Every copy changes with it.</p>
        </Section>
      )}
      {(shows.length > 0 || hasLook || hasSize || hasCorners || listed) && (
        <Section>
          {shows.length > 1 && (
            <Field label="Show" stacked>
              <div className="inspect-pair">
                <Segmented label="Show" value={show} options={shows.map((value) => ({ value, label: SHOW_NAMES[value] }))} onChange={(value) => edit(piece.id, { props: { show: value } })} />
                {entry.icons !== 'fixed' && (show === 'icon' || show === 'both') && <IconField value={piece.props.icon} fallback={iconOf(piece)} onChange={(icon) => edit(piece.id, { props: { icon: icon || undefined } })} />}
              </div>
            </Field>
          )}
          {hasLook && <Field label="Look" stacked><LookTiles value={look} onChange={setLook} /></Field>}
          {hasSize && <Field label="Size"><Segmented label="Size" value={piece.props.size || 'm'} options={SIZES} onChange={(size) => edit(piece.id, { props: { size: size === 'm' ? undefined : size }, ...(entry.styled ? { style: { size: null } } : {}) })} /></Field>}
          {hasCorners && <Field label="Corners"><Segmented label="Corners" value={piece.props.corners || 'soft'} options={CORNERS} onChange={(corners) => edit(piece.id, { props: { corners: corners === 'soft' ? undefined : corners }, ...(entry.styled ? { style: { radius: null } } : {}) })} /></Field>}
          {listed && (
            <Field label={zoneKind === 'bar' ? 'Width' : 'Height'} info="Or drag its edge; double-click the edge to undo that">
              <Segmented label={zoneKind === 'bar' ? 'Width' : 'Height'} value={(zoneKind === 'bar' ? piece.w : piece.h) != null ? null : fillsIn(piece, zoneKind) ? 'fill' : 'fit'} options={SIZING} onChange={(value) => edit(piece.id, { w: null, h: null, props: { fill: value === 'fill' } })} />
            </Field>
          )}
        </Section>
      )}
      {fields.length > 0 && (
        <Section>
          {fields.map((field) => (
            <PropField key={field.key} field={field} piece={piece} kind={zoneKind} env={env} iface={iface} inputRef={field === firstText ? firstField : undefined} change={(props, key) => edit(piece.id, { props }, key)} />
          ))}
        </Section>
      )}
      {piece.type === 'stack' && ctx.target.kind !== 'component' && (
        <Section>
          <button type="button" className="button is-wide" onClick={() => makeComponent(piece.id)}><IconComponent /> Make it a component</button>
        </Section>
      )}
      {piece.children && <Pieces ctx={ctx} title={piece.type === 'panel' ? 'In this panel' : 'In this stack'} within={stackZone(piece.id)} />}
      {panel && !alone && (
        <Section>
          <button type="button" className="button is-wide" onClick={() => select(panel.id)}><IconWindow /> The panel it’s in</button>
        </Section>
      )}
      {entry.styled && (
        <Fold title="More">
          <StyleFields type={piece.type} style={piece.style} id={piece.id} change={(style, key) => edit(piece.id, { style }, key)} />
        </Fold>
      )}
    </>
  );
}

// The pieces as a list: for the keyboard, and for what can't be seen (a
// closed column).
function Pieces({ ctx, title = 'Pieces', within = null }) {
  const { doc, iface, selected, select, target } = ctx;
  if (title === null) return null;
  const all = [...walk(doc)].filter((item) => !within || item.zone === within);
  if (!all.length) return null;
  const Around = within ? Section : Fold;
  const labelOf = (zone) => (target.kind === 'layout' ? SHELL_ZONES.find((item) => item.id === zone)?.label : null);
  let last = null;
  return (
    <Around title={title}>
      <div className="inspect-pieces">
        {all.map(({ piece, zone, parents }) => {
          const Icon = pieceTypeIcon(piece, iface);
          const top = parents[0] ? last : zone;
          const heading = !within && top !== last ? labelOf(top) : null;
          last = top;
          return (
            <React.Fragment key={piece.id}>
              {heading && <div className="inspect-zone">{heading}</div>}
              <button type="button" className={`inspect-piece${piece.id === selected ? ' is-active' : ''}`} style={within ? undefined : { paddingLeft: 8 + parents.length * 14 }} onClick={() => select(piece.id)}>
                <Icon aria-hidden="true" /><span>{pieceName(piece, iface)}</span>
              </button>
            </React.Fragment>
          );
        })}
      </div>
    </Around>
  );
}

const LAYOUT_TABS = [{ value: 'layout', label: 'Layout' }, { value: 'look', label: 'Look' }];

function LayoutInspector({ ctx }) {
  const { doc, iface, editDoc } = ctx;
  const [tab, setTab] = useState('layout');
  const column = (side, label) => (
    <Field label={label}>
      <Switch label={label} disabled={!doc.zones[side].length} checked={doc.columns[side].open && doc.zones[side].length > 0} onChange={(open) => editDoc({ columns: { ...doc.columns, [side]: { ...doc.columns[side], open } } })} />
    </Field>
  );
  const note = (key, label) => (
    <Field label={label}><Switch label={label} checked={doc.note[key]} onChange={(on) => editDoc({ note: { ...doc.note, [key]: on } })} /></Field>
  );
  return (
    <>
      <div className="inspect-tabs"><Segmented label="Show" value={tab} options={LAYOUT_TABS} onChange={setTab} /></div>
      {tab === 'layout' ? (
        <>
          <Section title="Window">
            {column('left', 'Left column')}
            {column('right', 'Right column')}
            <Field label="Top bar of its own" info="Instead of lying over the tabs"><Switch label="Top bar of its own" disabled={needsBar({ ...doc, ownBar: false })} checked={needsBar(doc)} onChange={(ownBar) => editDoc({ ownBar })} /></Field>
          </Section>
          <Section title="Notes">
            {note('status', 'Status line')}
            {note('mentions', 'Linked mentions')}
            {note('handles', 'Copy and drag handles')}
          </Section>
          <Section title="Opens with it">
            <Select label="Opens with it" value={doc.opens || ''} options={[{ value: '', label: 'Nothing' }, ...iface.windows.map((item) => ({ value: item.id, label: item.name }))]} onChange={(id) => editDoc({ opens: id || null })} />
          </Section>
          <Pieces ctx={ctx} />
        </>
      ) : <Look ctx={ctx} />}
    </>
  );
}

const LookRow = ({ label, children }) => <Field label={label} stacked>{children}</Field>;

function Look({ ctx }) {
  const { settings, look } = ctx;
  const themes = [
    ...THEME_CHOICES.map((item) => ({ value: item.id, label: item.label })),
    ...settings.customThemes.map((theme) => ({ value: `custom:${theme.name}`, label: theme.name }))
  ];
  const accent = settings.accent || '';
  return (
    <>
      <Section title="Theme">
        <Select label="Theme" value={settings.theme} options={themes} onChange={(theme) => look({ theme })} />
        <ThemeColors settings={settings} update={(patch, options) => look(patch, options?.dragging ? 'colors' : null)} />
        <Field label="Accent">
          <Select label="Accent" value={accent} options={ACCENTS.map((item) => ({ value: item.id || '', label: item.label }))} onChange={(id) => look({ accent: id || null })} />
        </Field>
      </Section>
      <Section title="Shape"><ShapeControls settings={settings} update={(patch) => look(patch, 'shape')} Row={LookRow} /></Section>
    </>
  );
}

const OPENS_AS = [{ value: 'tab', label: 'Tab' }, { value: 'float', label: 'Floating' }, { value: 'desktop', label: 'Window' }];

function CanvasInspector({ ctx }) {
  const { doc, target, iface, editDoc } = ctx;
  const uses = usedIn(iface, target.kind, doc.id);
  return (
    <>
      <Section title={target.kind === 'window' ? 'Window' : 'Component'}>
        <Field label="Name" stacked><TextInput label="Name" value={doc.name} onChange={(name) => name.trim() && editDoc({ name: name.trim().slice(0, 80) }, 'name')} /></Field>
        <Field label="Icon"><IconField value={doc.icon} onChange={(icon) => editDoc({ icon })} /></Field>
        <p className="inspect-note">Drag its edges to give it another size.</p>
      </Section>
      {target.kind === 'window' && (
        <Section title="Opens as">
          <Segmented label="Opens as" value={doc.opensAs} options={OPENS_AS} onChange={(opensAs) => editDoc({ opensAs })} />
          {doc.opensAs === 'desktop' && <Field label="Stays on top"><Switch label="Stays on top" checked={doc.onTop} onChange={(onTop) => editDoc({ onTop })} /></Field>}
        </Section>
      )}
      {uses.length > 0 && <Section title="Used in"><p className="inspect-note">{uses.join(', ')}</p></Section>}
      <Pieces ctx={ctx} />
      <Fold title="More">
        <StyleFields type="canvas" style={doc.style} id={doc.id} change={(style, key) => editDoc((now) => {
          const next = { ...now.style, ...style };
          for (const name of Object.keys(next)) if (next[name] == null) delete next[name];
          const { style: old, ...rest } = now;
          return Object.keys(next).length ? { ...rest, style: next } : rest;
        }, key)} />
      </Fold>
    </>
  );
}

export default function Inspector({ ctx }) {
  const found = ctx.selected ? find(ctx.doc, ctx.selected) : null;
  const zoneKind = found ? ctx.kindOf(found) : null;
  return (
    <aside className="customize-side is-right" aria-label="Inspector">
      <div className="customize-scroll" key={found?.piece.id || ctx.target.id}>
        {found ? <PieceInspector piece={found.piece} zoneKind={zoneKind} parents={found.parents} ctx={ctx} />
          : ctx.target.kind === 'layout' ? <LayoutInspector ctx={ctx} /> : <CanvasInspector ctx={ctx} />}
      </div>
    </aside>
  );
}

