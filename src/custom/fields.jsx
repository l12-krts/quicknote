// The inspector's fields (custom/Inspector.jsx): one control for each type
// the catalog names, plus the look of the user's own components.
import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { fuzzyMatch } from '../lib/search.js';
import { noteTimestamp } from '../lib/noteFile.js';
import { TEMPLATE_VALUES } from '../lib/template.js';
import { tablesIn } from '../lib/noteTables.js';
import { showMenu } from '../ui/Menu.jsx';
import { Segmented, Select, Switch } from '../ui/controls.jsx';
import ColorPicker from '../ui/ColorPicker.jsx';
import { IconChevronDown, IconClose, IconPlus } from '../ui/icons.js';
import { ACTIONS, actionOf } from './actions.js';
import { PIECE_ICONS, pieceIcon } from './pieceIcons.js';

export function Field({ label, children, stacked = false, info = null }) {
  return (
    <div className={`inspect-field${stacked ? ' is-stacked' : ''}`}>
      <span className="inspect-label" data-tip={info || undefined}>{label}</span>
      <div className="inspect-control">{children}</div>
    </div>
  );
}

// Text applies as it's typed; `lazy` waits for a pause (a frame that starts
// over with every change).
export function TextInput({ value, onChange, label, placeholder = '', area = false, lazy = 0, mono = false, inputRef = null }) {
  const [draft, setDraft] = useState(value ?? '');
  const sent = useRef(value ?? '');
  const timer = useRef(0);
  const latest = useRef(onChange);
  latest.current = onChange;
  useEffect(() => {
    if ((value ?? '') === sent.current) return;
    sent.current = value ?? '';
    setDraft(value ?? '');
  }, [value]);
  const send = (text) => {
    clearTimeout(timer.current);
    timer.current = 0;
    if (text === sent.current) return;
    sent.current = text;
    latest.current(text);
  };
  const draftRef = useRef(draft);
  draftRef.current = draft;
  useEffect(() => () => {
    if (timer.current) send(draftRef.current);
  }, []);
  const Tag = area ? 'textarea' : 'input';
  return (
    <Tag
      ref={inputRef}
      className={`input${area ? ' is-area' : ''}${mono ? ' is-mono' : ''}`}
      value={draft}
      placeholder={placeholder}
      aria-label={label}
      spellCheck={false}
      onChange={(event) => {
        const text = event.target.value;
        setDraft(text);
        if (!lazy) send(text);
        else {
          clearTimeout(timer.current);
          timer.current = setTimeout(() => send(text), lazy);
        }
      }}
      onBlur={() => send(draft)}
      onKeyDown={(event) => {
        if (area && mono && event.key === 'Tab' && !event.shiftKey) {
          event.preventDefault();
          event.currentTarget.setRangeText('  ', event.currentTarget.selectionStart, event.currentTarget.selectionEnd, 'end');
          event.currentTarget.dispatchEvent(new Event('input', { bubbles: true }));
        } else if (!area && event.key === 'Enter') event.currentTarget.blur();
      }}
    />
  );
}

// A number: typed, or stepped with the arrow keys. `auto`: may be empty.
export function NumberInput({ value, onChange, label, min = 0, max = 10000, step = 1, auto = null }) {
  const shown = value == null ? '' : String(Math.round(value * 100) / 100);
  const [draft, setDraft] = useState(shown);
  useEffect(() => setDraft(shown), [shown]);
  const commit = (text) => {
    if (auto && !text.trim()) {
      if (value != null) onChange(null);
      return;
    }
    const number = Number(text.replace(',', '.'));
    if (!text.trim() || !Number.isFinite(number)) setDraft(shown);
    else {
      const next = Math.min(max, Math.max(min, number));
      setDraft(String(next));
      if (next !== value) onChange(next);
    }
  };
  return (
    <input
      className="input is-number"
      inputMode="decimal"
      value={draft}
      placeholder={auto || undefined}
      aria-label={label}
      onChange={(event) => setDraft(event.target.value)}
      onBlur={() => commit(draft)}
      onKeyDown={(event) => {
        if (event.key === 'Enter') commit(draft);
        if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return;
        event.preventDefault();
        const by = (event.key === 'ArrowUp' ? 1 : -1) * step * (event.shiftKey ? 10 : 1);
        commit(String(Math.round(((Number(draft.replace(',', '.')) || 0) + by) * 100) / 100));
      }}
    />
  );
}

// A panel under a button, for choosing from more than a menu holds.
function Popover({ anchor, onClose, className = '', children }) {
  const ref = useRef(null);
  const [place, setPlace] = useState(null);
  useLayoutEffect(() => {
    const el = ref.current;
    const box = anchor.getBoundingClientRect();
    const top = box.bottom + 4 + el.offsetHeight > window.innerHeight - 8 ? Math.max(8, box.top - el.offsetHeight - 4) : box.bottom + 4;
    setPlace({ left: Math.max(8, Math.min(window.innerWidth - el.offsetWidth - 8, box.right - el.offsetWidth)), top });
    (el.querySelector('input') || el).focus({ preventScroll: true });
  }, []);
  useEffect(() => {
    const onPointer = (event) => {
      if (!ref.current?.contains(event.target) && !anchor.contains(event.target)) onClose();
    };
    document.addEventListener('pointerdown', onPointer, true);
    return () => document.removeEventListener('pointerdown', onPointer, true);
  }, []);
  return createPortal(
    <div
      ref={ref}
      className={`inspect-popover ${className}`}
      tabIndex={-1}
      style={place || { left: -9999, top: -9999 }}
      onKeyDown={(event) => {
        event.stopPropagation();
        if (event.key !== 'Escape') return;
        event.preventDefault();
        onClose();
        anchor.focus();
      }}
    >
      {children}
    </div>,
    document.body
  );
}

const SHOWN = 60;

// Choosing one of many by name (a note, a folder, an image).
function Pick({ value, options, onChange, label, empty }) {
  const ref = useRef(null);
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [at, setAt] = useState(0);
  const current = options.find((option) => option.value === value);
  const shown = useMemo(() => {
    const q = query.trim();
    if (!open) return [];
    if (!q) return options.slice(0, SHOWN);
    return options.map((option) => ({ option, match: fuzzyMatch(q, option.label) })).filter((item) => item.match).sort((a, b) => b.match.score - a.match.score).slice(0, SHOWN).map((item) => item.option);
  }, [options, query, open]);
  const choose = (option) => {
    setOpen(false);
    setQuery('');
    if (option && option.value !== value) onChange(option.value);
    ref.current?.focus();
  };
  return (
    <>
      <button ref={ref} type="button" className="select-button" aria-haspopup="listbox" aria-expanded={open} aria-label={label} onClick={() => setOpen(!open)}>
        <span className={`select-button-label${current ? '' : ' muted'}`}>{current?.label || (value ? 'Not in this vault' : empty)}</span>
        <IconChevronDown className="select-button-chevron" aria-hidden="true" />
      </button>
      {open && (
        <Popover anchor={ref.current} onClose={() => setOpen(false)}>
          <input
            className="input"
            value={query}
            placeholder="Find…"
            aria-label={`Find: ${label}`}
            onChange={(event) => {
              setQuery(event.target.value);
              setAt(0);
            }}
            onKeyDown={(event) => {
              if (event.key === 'Enter') {
                event.preventDefault();
                choose(shown[at]);
              } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
                event.preventDefault();
                setAt((now) => Math.max(0, Math.min(shown.length - 1, now + (event.key === 'ArrowDown' ? 1 : -1))));
              }
            }}
          />
          <div className="inspect-options" role="listbox" aria-label={label}>
            {shown.map((option, index) => (
              <button
                key={option.value}
                type="button"
                role="option"
                aria-selected={option.value === value}
                className={`inspect-option${index === at ? ' is-active' : ''}`}
                ref={index === at ? (el) => el?.scrollIntoView({ block: 'nearest' }) : undefined}
                onPointerMove={() => setAt(index)}
                onClick={() => choose(option)}
              >
                <span>{option.label}</span>
                {option.detail && <span className="muted">{option.detail}</span>}
              </button>
            ))}
            {!shown.length && <p className="piece-hint">Nothing found.</p>}
          </div>
        </Popover>
      )}
    </>
  );
}

const IMAGE = /\.(png|jpe?g|gif|webp|svg|avif|bmp)$/i;

export function NoteField({ env, value, onChange, label = 'Note' }) {
  const options = useMemo(
    () => env.store.list.filter((note) => !note.scratch).sort((a, b) => noteTimestamp(b) - noteTimestamp(a)).map((note) => ({ value: note.id, label: note.title || 'Untitled', detail: note.folder })),
    [env.store, env.store.version]
  );
  return <Pick value={value} options={options} onChange={onChange} label={label} empty="Choose a note" />;
}

function FolderField({ env, value, onChange, label }) {
  const options = useMemo(
    () => ['', ...[...env.store.tree.keys()].filter((path) => path && !path.startsWith('.')).sort((a, b) => a.localeCompare(b))].map((path) => ({ value: path, label: path || 'The whole vault' })),
    [env.store, env.store.version]
  );
  return <Pick value={value || ''} options={options} onChange={onChange} label={label} empty="Choose a folder" />;
}

function ImageField({ env, value, onChange, label }) {
  const options = useMemo(
    () => [...env.store.files].filter((path) => IMAGE.test(path)).sort((a, b) => a.localeCompare(b)).map((path) => ({ value: path, label: path.split('/').pop(), detail: path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '' })),
    [env.store, env.store.version]
  );
  const input = useRef(null);
  return (
    <div className="inspect-pair">
      <Pick value={value} options={options} onChange={onChange} label={label} empty="From this vault" />
      <button type="button" className="icon-button" aria-label="Add an image" data-tip="Add an image" onClick={() => input.current.click()}><IconPlus /></button>
      <input
        ref={input}
        type="file"
        accept="image/*"
        hidden
        onChange={async (event) => {
          const file = event.target.files?.[0];
          event.target.value = '';
          if (!file) return;
          try {
            const path = await env.store.saveAttachment(file.name, new Uint8Array(await file.arrayBuffer()));
            if (path) onChange(path);
          } catch (error) {
            env.editorContext.notify(`Couldn’t add the image: ${error?.message || error}`, 'error');
          }
        }}
      />
    </div>
  );
}

export function IconField({ value, onChange, label = 'Icon' }) {
  const ref = useRef(null);
  const [open, setOpen] = useState(false);
  const Icon = pieceIcon(value);
  return (
    <div className="inspect-pair">
      <button ref={ref} type="button" className="icon-button is-framed" aria-label={`${label}: ${value || 'none'}`} aria-haspopup="dialog" onClick={() => setOpen(!open)}>
        {Icon ? <Icon /> : <IconPlus />}
      </button>
      {value && <button type="button" className="icon-button is-small" aria-label="No icon" data-tip="No icon" onClick={() => onChange('')}><IconClose /></button>}
      {open && (
        <Popover anchor={ref.current} onClose={() => setOpen(false)} className="is-icons">
          {Object.entries(PIECE_ICONS).map(([name, Item]) => (
            <button key={name} type="button" className={`icon-button${name === value ? ' is-on' : ''}`} aria-label={name} onClick={() => { onChange(name); setOpen(false); }}><Item /></button>
          ))}
        </Popover>
      )}
    </div>
  );
}

function TemplateField({ value, onChange, label, inputRef }) {
  return (
    <div className="inspect-pair is-top">
      <TextInput area value={value} onChange={onChange} label={label} inputRef={inputRef} />
      <button
        type="button"
        className="icon-button"
        aria-label="Insert a live value"
        data-tip="Insert a live value"
        onClick={(event) => showMenu(event.currentTarget.getBoundingClientRect(), [
          { heading: 'Live Values' },
          ...TEMPLATE_VALUES.map((item) => ({ label: item.label, run: () => onChange(`${value || ''}${value && !/\s$/.test(value) ? ' ' : ''}{${item.id}}`) }))
        ], { align: 'end' })}
      >
        <IconPlus />
      </button>
    </div>
  );
}

const NOTHING = { value: '', label: 'Nothing' };

function ActionField({ env, value, onChange, iface }) {
  const found = actionOf(value);
  const arg = value?.arg || '';
  const set = (next) => onChange({ ...value, arg: next });
  const docs = (list) => [{ value: '', label: 'Choose…' }, ...list.map((doc) => ({ value: doc.id, label: doc.name }))];
  return (
    <>
      <Select label="When clicked" value={found?.id || ''} options={[NOTHING, ...ACTIONS.map((item) => ({ value: item.id, label: item.label }))]} onChange={(id) => onChange(id ? { do: id, arg: '' } : null)} />
      {found?.arg === 'note' && <NoteField env={env} value={arg} onChange={set} />}
      {found?.arg === 'window' && <Select label="Window" value={arg} options={docs(iface.windows)} onChange={set} />}
      {found?.arg === 'layout' && <Select label="Layout" value={arg} options={docs(iface.layouts)} onChange={set} />}
      {found?.arg === 'url' && <TextInput label="Address" value={arg} placeholder="https://" onChange={set} />}
    </>
  );
}

const CODE_TABS = [{ value: 'html', label: 'HTML' }, { value: 'css', label: 'CSS' }, { value: 'js', label: 'JavaScript' }];

function CodeField({ props, onChange }) {
  const [tab, setTab] = useState('html');
  return (
    <div className="inspect-code">
      <Segmented label="Language" value={tab} options={CODE_TABS} onChange={setTab} />
      <TextInput key={tab} area mono lazy={500} label={tab.toUpperCase()} value={props[tab] || ''} placeholder={tab === 'js' ? 'const notes = await quicknote.notes()' : ''} onChange={(text) => onChange({ [tab]: text })} />
      <p className="inspect-note">
        It can read notes with <code>quicknote.notes()</code>, <code>note(name)</code>, <code>current()</code>, <code>tasks()</code> and <code>onChange(fn)</code>. It can’t change them, or reach the internet.
      </p>
    </div>
  );
}

const STACKED = new Set(['template', 'action', 'code', 'note', 'folder', 'image', 'text', 'table', 'column']);

// One of the catalog's fields for a piece. `change(patch, key)`: props to set.
export function PropField({ field, piece, kind, env, iface, change, inputRef }) {
  const { props } = piece;
  if (field.when && !field.when(props, kind)) return null;
  const value = props[field.key];
  const set = (next) => change({ [field.key]: next }, `${piece.id}:${field.key}`);
  const note = field.type === 'table' || field.type === 'column' ? env.store.get(props.note) : null;
  const tables = note ? tablesIn(note.content) : [];
  let control = null;
  if (field.type === 'text') control = <TextInput label={field.label} value={value} placeholder={field.placeholder} onChange={set} />;
  else if (field.type === 'template') control = <TemplateField label={field.label} value={value} onChange={set} inputRef={inputRef} />;
  else if (field.type === 'select') control = <Select label={field.label} value={value ?? field.options[0].value} options={field.options} onChange={set} />;
  else if (field.type === 'segmented') control = <Segmented label={field.label} value={value ?? field.options[0].value} options={field.options} onChange={set} />;
  else if (field.type === 'switch') control = <Switch label={field.label} checked={field.invert ? !value : Boolean(value)} onChange={(on) => set(field.invert ? !on : on)} />;
  else if (field.type === 'number') control = <NumberInput label={field.label} value={value} min={field.min} max={field.max} onChange={set} />;
  else if (field.type === 'note') control = <NoteField env={env} label={field.label} value={value} onChange={set} />;
  else if (field.type === 'folder') control = <FolderField env={env} label={field.label} value={value} onChange={set} />;
  else if (field.type === 'image') control = <ImageField env={env} label={field.label} value={value} onChange={set} />;
  else if (field.type === 'icon') control = <IconField label={field.label} value={value} onChange={set} />;
  else if (field.type === 'action') control = <ActionField env={env} value={value} onChange={set} iface={iface} />;
  else if (field.type === 'code') return <CodeField props={props} onChange={(patch) => change(patch, `${piece.id}:code`)} />;
  else if (field.type === 'table') {
    if (!tables.length) return null;
    control = <Select label={field.label} value={value || tables[0].name} options={tables.map((table) => ({ value: table.name, label: table.name }))} onChange={set} />;
  } else if (field.type === 'column') {
    const table = tables.find((item) => item.name === props.table) || tables[0];
    if (!table) return null;
    const options = table.rows[0].map((name, index) => ({ value: index, label: name || `Column ${index + 1}` }));
    control = <Select label={field.label} value={value ?? field.fallback} options={field.fallback === null ? [{ value: null, label: 'Automatic' }, ...options] : options} onChange={set} />;
  }
  return control && <Field label={field.label} stacked={STACKED.has(field.type) || (field.type === 'segmented' && field.options.length > 3)} info={field.info}>{control}</Field>;
}

// ---- The look of a piece, component or window ------------------------------------------------

const WEIGHTS = [{ value: '', label: 'Standard' }, { value: 400, label: 'Regular' }, { value: 500, label: 'Medium' }, { value: 600, label: 'Semibold' }, { value: 700, label: 'Bold' }];
const FONTS = [{ value: '', label: 'Standard' }, { value: 'ui', label: 'Interface' }, { value: 'note', label: 'Notes' }, { value: 'mono', label: 'Monospace' }];
const SHADOWS = [{ value: '', label: 'Standard' }, { value: 'none', label: 'None' }, { value: 'sm', label: 'Small' }, { value: 'md', label: 'Medium' }, { value: 'lg', label: 'Large' }];
const ALIGNS = [{ value: 'start', label: 'Start' }, { value: 'center', label: 'Middle' }, { value: 'end', label: 'End' }];

// `type`: a piece's type, or 'canvas' for a component or window itself.
export function StyleFields({ type, style = {}, id, change }) {
  const texty = type === 'text' || type === 'button' || type === 'input';
  const set = (key, value) => change({ [key]: value === '' ? null : value }, `${id}:style:${key}`);
  const color = (key, label) => (
    <Field label={label}>
      <div className="inspect-pair is-end">
        {style[key] && <button type="button" className="icon-button is-small" aria-label={`Standard ${label.toLowerCase()}`} data-tip="Standard" onClick={() => set(key, null)}><IconClose /></button>}
        <ColorPicker themed label={label} value={style[key]} empty={!style[key]} onChange={(value) => set(key, value)} />
      </div>
    </Field>
  );
  const number = (key, label, max, extra = {}) => <Field label={label}><NumberInput label={label} value={style[key]} max={max} auto="Auto" onChange={(value) => set(key, value)} {...extra} /></Field>;
  return (
    <>
      {type !== 'image' && color('background', 'Background')}
      {texty && color('color', 'Text')}
      {color('borderColor', 'Border')}
      {number('borderWidth', 'Border width', 12)}
      {number('radius', 'Corners', 200)}
      {type !== 'image' && type !== 'box' && number('padding', 'Padding', 80)}
      {type === 'stack' && number('gap', 'Gap', 80)}
      {texty && number('size', 'Text size', 160, { min: 8 })}
      {texty && <Field label="Weight"><Select label="Weight" value={style.weight ?? ''} options={WEIGHTS} onChange={(value) => set('weight', value)} /></Field>}
      {texty && <Field label="Font"><Select label="Font" value={style.font ?? ''} options={FONTS} onChange={(value) => set('font', value)} /></Field>}
      {(type === 'text' || type === 'button') && <Field label="Align"><Segmented label="Align" value={style.align ?? (type === 'button' ? 'center' : 'start')} options={ALIGNS} onChange={(value) => set('align', value)} /></Field>}
      <Field label="Shadow"><Select label="Shadow" value={style.shadow ?? ''} options={SHADOWS} onChange={(value) => set('shadow', value)} /></Field>
      {type !== 'canvas' && (
        <Field label="Opacity">
          <input type="range" min="10" max="100" step="5" value={Math.round((style.opacity ?? 1) * 100)} aria-label="Opacity" onChange={(event) => set('opacity', Number(event.target.value) === 100 ? null : Number(event.target.value) / 100)} />
        </Field>
      )}
    </>
  );
}
