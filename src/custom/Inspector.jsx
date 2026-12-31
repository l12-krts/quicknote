// Customize mode's right side: what the selected piece can be, or, with none
// selected, the layout (or the component or window on the artboard) and the
// look of the whole app.
import React, { useState } from 'react';
import { find, SHELL_ZONES, stackZone, usedIn, walk } from '../lib/interface.js';
import { ACCENTS, THEME_CHOICES } from '../lib/themes.js';
import { Segmented, Select, Switch } from '../ui/controls.jsx';
import { ShapeControls, ThemeColors } from '../ui/ThemeEditor.jsx';
import { IconComponent, IconCopy, IconTrash } from '../ui/icons.js';
import { sizeOf, typeOf } from './catalog.js';
import { Field, IconField, NumberInput, PropField, StyleFields, TextInput } from './fields.jsx';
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

const SIDES_H = [{ value: 'left', label: 'Left' }, { value: 'center', label: 'Middle' }, { value: 'right', label: 'Right' }, { value: 'both', label: 'Both' }];
const SIDES_V = [{ value: 'top', label: 'Top' }, { value: 'center', label: 'Middle' }, { value: 'bottom', label: 'Bottom' }, { value: 'both', label: 'Both' }];

// Where a free piece is and what it holds on to when its area changes size.
function PlaceFields({ piece, component, box, onBox, onPins }) {
  const { place } = piece;
  const size = sizeOf(piece, component);
  const shown = box || { x: 0, y: 0, ...size };
  const number = (key, label, min) => <NumberInput label={label} value={shown[key]} min={min} max={4000} onChange={(value) => onBox({ ...shown, [key]: value })} />;
  return (
    <Section title="Place">
      <div className="inspect-grid">
        <label><span>X</span>{number('x', 'X', -4000)}</label>
        <label><span>Y</span>{number('y', 'Y', -4000)}</label>
        <label><span>W</span>{number('w', 'Width', 16)}</label>
        <label><span>H</span>{number('h', 'Height', 8)}</label>
      </div>
      <Field label="Holds on to" stacked info="What it stays next to when its area changes size">
        <Segmented label="Holds on to, across" value={place.h} options={SIDES_H} onChange={(h) => onPins({ h, v: place.v })} />
        <Segmented label="Holds on to, down" value={place.v} options={SIDES_V} onChange={(v) => onPins({ h: place.h, v })} />
      </Field>
    </Section>
  );
}

function PieceInspector({ piece, zone, zoneKind, ctx }) {
  const { iface, env, edit, change, remove, duplicate, openDoc, boxOf, setBox, setPins, firstField, makeComponent } = ctx;
  const entry = typeOf(piece.type);
  if (!entry) return <Section><p className="inspect-note">This piece comes from a later version of Quicknote.</p></Section>;
  const component = piece.type === 'custom' ? iface.components.find((doc) => doc.id === piece.props.component) : null;
  const Icon = pieceTypeIcon(piece, iface);
  const fields = entry.fields || [];
  const free = zoneKind === 'free' || zoneKind === 'canvas';
  const row = zoneKind === 'bar' || zoneKind === 'row';
  const firstText = fields.find((field) => field.type === 'template' || field.type === 'text');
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
      {fields.length > 0 && (
        <Section>
          {fields.map((field) => (
            <PropField key={field.key} field={field} piece={piece} kind={zoneKind} env={env} iface={iface} inputRef={field === firstText ? firstField : undefined} change={(props, key) => edit(piece.id, { props }, key)} />
          ))}
        </Section>
      )}
      {free ? (
        <PlaceFields piece={piece} component={component} box={boxOf(piece.id)} onBox={(box) => setBox(piece.id, box)} onPins={(pins) => setPins(piece.id, pins)} />
      ) : (
        <Section title="Size">
          {row && <Field label="Width"><NumberInput label="Width" value={piece.w} min={16} max={2000} auto="Auto" onChange={(w) => edit(piece.id, { w })} /></Field>}
          {!row && <Field label="Height"><NumberInput label="Height" value={piece.h} min={8} max={2000} auto={entry.fill ? 'Fills' : 'Auto'} onChange={(h) => edit(piece.id, { h })} /></Field>}
        </Section>
      )}
      {entry.styled && (
        <Section title="Look">
          <StyleFields type={piece.type} style={piece.style} id={piece.id} change={(style, key) => edit(piece.id, { style }, key)} />
        </Section>
      )}
      {piece.type === 'stack' && ctx.target.kind !== 'component' && (
        <Section>
          <button type="button" className="button is-wide" onClick={() => makeComponent(piece.id)}><IconComponent /> Make it a component</button>
          <p className="inspect-note">To use it again elsewhere.</p>
        </Section>
      )}
      <Pieces ctx={ctx} title={zone.startsWith('in:') || piece.type === 'stack' ? 'In this stack' : null} within={piece.type === 'stack' ? stackZone(piece.id) : zone.startsWith('in:') ? zone : null} />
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
  const labelOf = (zone) => (target.kind === 'layout' ? SHELL_ZONES.find((item) => item.id === zone)?.label : null);
  let last = null;
  return (
    <Section title={title}>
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
    </Section>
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
            <Field label="Top bar of its own" info="Instead of lying over the tabs"><Switch label="Top bar of its own" checked={doc.ownBar || doc.zones.center.length > 0} onChange={(ownBar) => editDoc({ ownBar })} /></Field>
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
        <div className="inspect-grid">
          <label><span>W</span><NumberInput label="Width" value={doc.width} min={24} max={2400} onChange={(width) => editDoc({ width })} /></label>
          <label><span>H</span><NumberInput label="Height" value={doc.height} min={16} max={2400} onChange={(height) => editDoc({ height })} /></label>
        </div>
      </Section>
      {target.kind === 'window' && (
        <Section title="Opens as">
          <Segmented label="Opens as" value={doc.opensAs} options={OPENS_AS} onChange={(opensAs) => editDoc({ opensAs })} />
          {doc.opensAs === 'desktop' && <Field label="Stays on top"><Switch label="Stays on top" checked={doc.onTop} onChange={(onTop) => editDoc({ onTop })} /></Field>}
        </Section>
      )}
      <Section title="Look">
        <StyleFields type="canvas" style={doc.style} id={doc.id} change={(style, key) => editDoc((now) => {
          const next = { ...now.style, ...style };
          for (const name of Object.keys(next)) if (next[name] == null) delete next[name];
          const { style: old, ...rest } = now;
          return Object.keys(next).length ? { ...rest, style: next } : rest;
        }, key)} />
      </Section>
      {uses.length > 0 && <Section title="Used in"><p className="inspect-note">{uses.join(', ')}</p></Section>}
      <Pieces ctx={ctx} />
    </>
  );
}

export default function Inspector({ ctx }) {
  const found = ctx.selected ? find(ctx.doc, ctx.selected) : null;
  const zoneKind = found ? ctx.kindOf(found) : null;
  return (
    <aside className="customize-side is-right" aria-label="Inspector">
      <div className="customize-scroll" key={found?.piece.id || ctx.target.id}>
        {found ? <PieceInspector piece={found.piece} zone={found.zone} zoneKind={zoneKind} ctx={ctx} />
          : ctx.target.kind === 'layout' ? <LayoutInspector ctx={ctx} /> : <CanvasInspector ctx={ctx} />}
      </div>
    </aside>
  );
}

