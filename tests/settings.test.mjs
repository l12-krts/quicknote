import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_SETTINGS, normalizeSettings } from '../src/lib/settings.js';
import {
  MONO_FONTS,
  NOTE_FONTS,
  UI_FONTS,
  fontFeatures,
  fontOption,
  monoFontStack,
  noteFontStack,
  uiFontStack
} from '../src/lib/fonts.js';

const v2 = (settings) => ({ version: 2, settings });

test('font options: ids and names on the list are kept, anything else is the default', () => {
  assert.equal(fontOption(UI_FONTS, 'inter', 'allo'), 'inter');
  assert.equal(fontOption(UI_FONTS, 'Inter', 'allo'), 'inter');
  assert.equal(fontOption(UI_FONTS, ' "System UI" ', 'allo'), 'system');
  assert.equal(fontOption(UI_FONTS, 'Comic Sans MS', 'allo'), 'allo');
  assert.equal(fontOption(UI_FONTS, '', 'allo'), 'allo');
  assert.equal(fontOption(UI_FONTS, null, 'allo'), 'allo');
  assert.equal(fontOption(NOTE_FONTS, 'Literata', 'allo'), 'literata');
  assert.equal(fontOption(NOTE_FONTS, 'JetBrains Mono', 'allo'), 'allo');
  assert.equal(fontOption(MONO_FONTS, 'IBM Plex Mono', 'jetbrains'), 'plex');
});

test('note fonts are proportional and the monospace list is monospace only', () => {
  assert.deepEqual(NOTE_FONTS.map((font) => font.id), ['allo', 'inter', 'literata']);
  assert.deepEqual(MONO_FONTS.map((font) => font.id), ['jetbrains', 'plex', 'commit']);
  assert.deepEqual(UI_FONTS.map((font) => font.id), ['allo', 'inter', 'system']);
});

test('font stacks fall back sensibly', () => {
  assert.match(uiFontStack('allo'), /^"Allo", system-ui/);
  assert.match(uiFontStack('system'), /^system-ui/);
  assert.match(uiFontStack('nope'), /^"Allo"/);
  assert.match(noteFontStack({ editorFont: 'literata', monospaceNotes: false }), /^"Literata Variable"/);
  assert.match(noteFontStack({ editorFont: 'literata', monoFont: 'plex', monospaceNotes: true }), /^"IBM Plex Mono", ui-monospace/);
  assert.match(monoFontStack('nope'), /^"JetBrains Mono Variable"/);
});

test('the a toggle switches Allo’s ss01 feature', () => {
  assert.equal(fontFeatures('single'), '"ss01", "cv11"');
  assert.equal(fontFeatures('double'), 'normal');
});

test('settings migration: free-text fonts become list ids or the default', () => {
  const settings = normalizeSettings(v2({ uiFont: 'Inter', editorFont: 'Georgia', monospaceNotes: true }));
  assert.equal(settings.uiFont, 'inter');
  assert.equal(settings.editorFont, 'allo');
  assert.equal(settings.monoFont, 'jetbrains');
  assert.equal(settings.monospaceNotes, true);
  assert.equal(normalizeSettings(v2({ uiFont: '', editorFont: '' })).uiFont, 'allo');
});

test('settings migration: shortcuts and the a style are validated', () => {
  const settings = normalizeSettings(v2({ shortcuts: { graph: 'Mod-Shift-g', bogus: 'Mod-x', newNote: 'q' }, aStyle: 'curly' }));
  assert.deepEqual(settings.shortcuts, { graph: 'Mod-Shift-g' });
  assert.equal(settings.aStyle, 'single');
  assert.deepEqual(normalizeSettings(v2({ shortcuts: 'junk' })).shortcuts, {});
});

test('missing settings are the defaults', () => {
  const settings = normalizeSettings(null);
  assert.deepEqual(settings, { ...DEFAULT_SETTINGS, shortcuts: {} });
  const old = normalizeSettings({ settings: { theme: 'mulish', useMonospaceNotes: true, uiFont: 'Mulish' } });
  assert.equal(old.theme, 'dark');
  assert.equal(old.uiFont, 'allo');
  assert.equal(old.monospaceNotes, true);
});
