// The look of the whole app, made here rather than in a file: a theme's ten
// colors, and its shape (corners, density, lines, shadows). In Settings →
// Appearance, and in Customize mode.
import React from 'react';
import { BUILTIN_THEMES, resolveTheme, THEME_KEYS, themeFile } from '../lib/themes.js';
import { DEFAULT_SHAPE, isDefaultShape, SHAPE_LIMITS } from '../lib/shape.js';
import { contrast } from '../lib/color.js';
import { backend } from '../lib/backend.js';
import { toast } from '../lib/toast.js';
import ColorPicker, { cssToHex } from './ColorPicker.jsx';
import { promptDialog } from './Dialog.jsx';
import { IconExport, IconPalette, IconRename, IconUndo } from './icons.js';

const COLORS = [
  { key: 'bg', label: 'Page' },
  { key: 'surface', label: 'Bars and panels' },
  { key: 'surface2', label: 'Raised and hovered' },
  { key: 'text', label: 'Text', on: 'bg' },
  { key: 'textSoft', label: 'Soft text', on: 'bg' },
  { key: 'muted', label: 'Hints and icons', on: 'surface', least: 3 },
  { key: 'border', label: 'Lines' },
  { key: 'accent', label: 'Accent', on: 'bg', least: 3 },
  { key: 'accentSoft', label: 'Soft accent' },
  { key: 'danger', label: 'Danger' }
];

const systemDark = () => window.matchMedia('(prefers-color-scheme: dark)').matches;

const freeThemeName = (settings, name) => {
  const taken = new Set([...settings.customThemes, ...Object.values(BUILTIN_THEMES)].map((theme) => theme.name.toLowerCase()));
  if (!taken.has(name.toLowerCase())) return name;
  for (let n = 2; ; n += 1) if (!taken.has(`${name} ${n}`.toLowerCase())) return `${name} ${n}`;
};

export function ThemeColors({ settings, update }) {
  const custom = settings.theme.startsWith('custom:') ? settings.customThemes.find((theme) => `custom:${theme.name}` === settings.theme) : null;
  const theme = custom || resolveTheme(settings.theme, settings.customThemes, systemDark());

  // The app's own themes stay as they are: a changed one is a copy.
  const start = () => {
    const name = freeThemeName(settings, 'My theme');
    const copy = { name, scheme: theme.scheme, ...Object.fromEntries(THEME_KEYS.map((key) => [key, cssToHex(theme[key])])) };
    if (settings.accent) Object.assign(copy, { accent: settings.accent, accentSoft: settings.accent });
    update({ customThemes: [...settings.customThemes, copy], theme: `custom:${name}`, accent: null });
  };
  if (!custom) {
    return (
      <button type="button" className="button theme-edit" onClick={start}>
        <IconPalette /> Edit the colors
      </button>
    );
  }

  const change = (patch, options) => {
    const next = { ...custom, ...patch };
    // Light or dark goes by the page, as for a theme from a file.
    if (patch.bg) next.scheme = contrast(patch.bg, '#000000') > 9 ? 'light' : 'dark';
    update({
      customThemes: settings.customThemes.map((item) => (item === custom || item.name === custom.name ? next : item)),
      ...(patch.name ? { theme: `custom:${patch.name}` } : {}),
      // An accent chosen over the theme would hide the theme's own.
      ...(patch.accent && settings.accent ? { accent: null } : {})
    }, options);
  };
  return (
    <div className="theme-editor">
      <div className="theme-editor-head">
        <span className="theme-editor-name">{custom.name}</span>
        <button
          type="button"
          className="icon-button is-small"
          aria-label="Rename the theme"
          data-tip="Rename"
          onClick={async () => {
            const name = await promptDialog({ title: 'Rename theme', value: custom.name, confirm: 'Rename' });
            if (name && name !== custom.name) change({ name: freeThemeName(settings, name.slice(0, 40)) });
          }}
        >
          <IconRename />
        </button>
        <button
          type="button"
          className="icon-button is-small"
          aria-label="Export the theme"
          data-tip="Export"
          onClick={() => backend.jsonExport(custom.name, themeFile(custom, settings.shape))
            .then((saved) => saved && toast('Exported'))
            .catch((error) => toast(`Couldn’t export: ${error?.message || error}`, { tone: 'error' }))}
        >
          <IconExport />
        </button>
      </div>
      <div className="theme-editor-colors">
        {COLORS.map(({ key, label, on, least = 4.5 }) => {
          const ratio = on ? contrast(cssToHex(custom[key]), cssToHex(custom[on])) : 21;
          return (
            <div key={key} className="theme-editor-color">
              <ColorPicker label={label} value={cssToHex(custom[key])} onChange={(color, options) => change({ [key]: color }, options)} />
              <span>{label}</span>
              {ratio < least && <span className="theme-editor-hint">Hard to read</span>}
            </div>
          );
        })}
      </div>
    </div>
  );
}

const SHAPES = [
  { key: 'radius', label: 'Corners', name: (value) => (value === 0 ? 'Square' : value <= 60 ? 'Slight' : value <= 130 ? 'Standard' : value <= 190 ? 'Round' : 'Very round') },
  { key: 'density', label: 'Spacing', name: (value) => (value < 95 ? 'Compact' : value <= 105 ? 'Standard' : 'Roomy') },
  { key: 'lines', label: 'Lines', name: (value) => (value === 0 ? 'None' : value < 80 ? 'Faint' : value <= 130 ? 'Standard' : 'Strong') },
  { key: 'shadows', label: 'Shadows', name: (value) => (value === 0 ? 'None' : value < 80 ? 'Soft' : value <= 120 ? 'Standard' : 'Deep') }
];

export function ShapeControls({ settings, update, Row }) {
  const { shape } = settings;
  return (
    <>
      {SHAPES.map(({ key, label, name }) => (
        <Row key={key} label={label}>
          <div className="range-control">
            <input
              type="range"
              min={SHAPE_LIMITS[key][0]}
              max={SHAPE_LIMITS[key][1]}
              step={key === 'density' ? 5 : 10}
              value={shape[key]}
              aria-label={label}
              aria-valuetext={name(shape[key])}
              onChange={(event) => update({ shape: { ...shape, [key]: Number(event.target.value) } }, { dragging: true })}
            />
            <span className="range-value is-word">{name(shape[key])}</span>
          </div>
        </Row>
      ))}
      {!isDefaultShape(shape) && (
        <button type="button" className="button button-ghost settings-inline-action" onClick={() => update({ shape: DEFAULT_SHAPE })}>
          <IconUndo /> Standard shape
        </button>
      )}
    </>
  );
}
