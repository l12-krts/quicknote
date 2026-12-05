import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  SHORTCUTS,
  DEFAULT_SHORTCUTS,
  bindingProblem,
  effectiveShortcuts,
  eventToSpec,
  findConflicts,
  isBound,
  keyLabel,
  keyParts,
  matches,
  normalizeSpec,
  sanitizeOverrides,
  setShortcutOverrides,
  shortcutParts,
  usesOf
} from '../src/lib/shortcuts.js';

const key = (k, code, mods = {}) => ({ key: k, code, ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, ...mods });

test('specs show as key caps', () => {
  assert.deepEqual(keyParts('Mod-Shift-p'), ['Ctrl', 'Shift', 'P']);
  assert.deepEqual(keyParts('Mod-Comma'), ['Ctrl', ',']);
  assert.deepEqual(keyParts('Alt-ArrowLeft'), ['Alt', '←']);
  assert.deepEqual(keyParts(null), []);
  assert.equal(keyLabel('Mod-Backslash'), 'Ctrl+\\');
  assert.equal(keyLabel(null), '');
});

test('labels and specs both split into caps', () => {
  assert.deepEqual(shortcutParts('Ctrl+Shift+F'), ['Ctrl', 'Shift', 'F']);
  assert.deepEqual(shortcutParts('⌘⇧F'), ['⌘', '⇧', 'F']);
  assert.deepEqual(shortcutParts('Mod-Click'), ['Ctrl', 'Click']);
  assert.deepEqual(shortcutParts('F2'), ['F2']);
  assert.deepEqual(shortcutParts('Del'), ['Del']);
  assert.deepEqual(shortcutParts('Ctrl++'), ['Ctrl', '+']);
  assert.deepEqual(shortcutParts(''), []);
});

test('specs normalize to one modifier order and named punctuation', () => {
  assert.equal(normalizeSpec('Shift-Mod-P'), 'Mod-Shift-p');
  assert.equal(normalizeSpec('Mod-,'), 'Mod-Comma');
  assert.equal(normalizeSpec('Alt-Mod-1'), 'Mod-Alt-1');
  assert.equal(normalizeSpec('Hyper-p'), null);
  assert.equal(normalizeSpec(''), null);
  assert.equal(normalizeSpec(42), null);
});

test('recording turns key presses into specs', () => {
  assert.equal(eventToSpec(key('P', 'KeyP', { ctrlKey: true, shiftKey: true })), 'Mod-Shift-p');
  assert.equal(eventToSpec(key(',', 'Comma', { ctrlKey: true })), 'Mod-Comma');
  assert.equal(eventToSpec(key('!', 'Digit1', { ctrlKey: true, shiftKey: true })), 'Mod-Shift-1');
  assert.equal(eventToSpec(key('π', 'KeyP', { altKey: true })), 'Alt-p');
  assert.equal(eventToSpec(key('F2', 'F2')), 'F2');
  assert.equal(eventToSpec(key('ArrowLeft', 'ArrowLeft', { altKey: true })), 'Alt-ArrowLeft');
  assert.equal(eventToSpec(key(' ', 'Space', { ctrlKey: true })), 'Mod-Space');
  // Only modifiers held: nothing yet.
  assert.equal(eventToSpec(key('Control', 'ControlLeft', { ctrlKey: true })), null);
  assert.equal(eventToSpec(key('Shift', 'ShiftLeft', { shiftKey: true })), null);
  // A layout where the key's character differs from its position (AZERTY).
  assert.equal(eventToSpec(key('a', 'KeyQ', { ctrlKey: true })), 'Mod-a');
});

test('recorded specs match the same key press', () => {
  const presses = [
    key('P', 'KeyP', { ctrlKey: true, shiftKey: true }),
    key(',', 'Comma', { ctrlKey: true }),
    key('!', 'Digit1', { ctrlKey: true, shiftKey: true }),
    key('ArrowLeft', 'ArrowLeft', { altKey: true }),
    key(' ', 'Space', { ctrlKey: true }),
    key('-', 'Minus', { ctrlKey: true }),
    key('F7', 'F7')
  ];
  for (const press of presses) assert.equal(matches(press, eventToSpec(press)), true, eventToSpec(press));
  assert.equal(matches(key('p', 'KeyP', { ctrlKey: true }), 'Mod-Shift-p'), false);
  assert.equal(matches(key('p', 'KeyP', { ctrlKey: true }), null), false);
});

test('a shortcut needs Ctrl or Alt unless it is a function key', () => {
  assert.equal(bindingProblem('Mod-k'), null);
  assert.equal(bindingProblem('Alt-ArrowLeft'), null);
  assert.equal(bindingProblem('F2'), null);
  assert.match(bindingProblem('k'), /typing/);
  assert.match(bindingProblem('Shift-k'), /typing/);
  assert.match(bindingProblem('Mod-Escape'), /Esc/);
  assert.ok(bindingProblem('nonsense-'));
});

test('overrides keep only known commands and real keys', () => {
  assert.deepEqual(
    sanitizeOverrides({ graph: 'Shift-Mod-G', palette: null, nope: 'Mod-x', newNote: 'n', search: 7, settings: 'Mod-Comma' }),
    { graph: 'Mod-Shift-g', palette: null }
  );
  assert.deepEqual(sanitizeOverrides('junk'), {});
  assert.deepEqual(sanitizeOverrides(['Mod-x']), {});
});

test('effective bindings put overrides over the defaults', () => {
  const bindings = effectiveShortcuts({ graph: 'Mod-Shift-g', palette: null });
  assert.equal(bindings.graph, 'Mod-Shift-g');
  assert.equal(bindings.palette, null);
  assert.equal(bindings.newNote, DEFAULT_SHORTCUTS.newNote);
});

test('conflicts list the commands that share a key', () => {
  assert.equal(findConflicts(DEFAULT_SHORTCUTS).size, 0);
  const conflicts = findConflicts(effectiveShortcuts({ graph: 'Mod-n' }));
  assert.deepEqual(conflicts.get('Mod-n').sort(), ['graph', 'newNote']);
  // Editor formatting keys are commands too, so they can be changed.
  assert.deepEqual(usesOf('Mod-b', DEFAULT_SHORTCUTS).commands, ['bold']);
  assert.deepEqual(usesOf('Mod-f', DEFAULT_SHORTCUTS).editor, ['Find in note']);
  assert.deepEqual(usesOf('Mod-n', DEFAULT_SHORTCUTS, 'newNote').commands, []);
  assert.deepEqual(usesOf('Mod-n', DEFAULT_SHORTCUTS, 'graph').commands, ['newNote']);
  assert.deepEqual(usesOf('Mod-Alt-2', DEFAULT_SHORTCUTS).commands, ['heading2']);
  assert.deepEqual(effectiveShortcuts({ bold: 'Mod-Shift-b' }).bold, 'Mod-Shift-b');
});

test('the live bindings follow the overrides', () => {
  setShortcutOverrides({ graph: 'Mod-Shift-g' });
  assert.equal(SHORTCUTS.graph, 'Mod-Shift-g');
  assert.equal(isBound('Mod-Shift-g'), true);
  assert.equal(isBound('Mod-g'), false);
  setShortcutOverrides({});
  assert.equal(SHORTCUTS.graph, 'Mod-g');
  assert.equal(SHORTCUTS.find, 'Mod-f');
});
